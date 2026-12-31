// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import { DelegationManager } from "../../lib/delegation-framework/src/DelegationManager.sol";
import { Delegation, Caveat, ModeCode } from "../../lib/delegation-framework/src/utils/Types.sol";
import { ABCRecipientAuthorizationEnforcer } from "../ABCRecipientAuthorizationEnforcer.sol";

interface VmABC {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function warp(uint256 timestamp) external;
    function chainId(uint256 newChainId) external;
    function etch(address target, bytes calldata code) external;
    function envOr(string calldata name, bool defaultValue) external returns (bool);
    function envString(string calldata name) external returns (string memory);
    function createSelectFork(string calldata urlOrAlias) external returns (uint256);
}

contract MockUSDG {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
}

/// @dev Minimal ERC-1271 / ERC-7579 delegator used to exercise the real v1.3.0 manager.
contract MockDeleGator {
    address public immutable manager;
    address public immutable owner;

    constructor(address manager_, address owner_) {
        manager = manager_;
        owner = owner_;
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        if (_recover(digest, signature) == owner) return 0x1626ba7e;
        return 0xffffffff;
    }

    function executeFromExecutor(ModeCode mode, bytes calldata executionCalldata)
        external
        payable
        returns (bytes[] memory returnData)
    {
        require(msg.sender == manager, "manager only");
        require(ModeCode.unwrap(mode) == bytes32(0), "single default only");
        address target = address(bytes20(executionCalldata[0:20]));
        uint256 value = uint256(bytes32(executionCalldata[20:52]));
        bytes calldata callData = executionCalldata[52:];
        (bool ok, bytes memory result) = target.call{ value: value }(callData);
        require(ok, "execution failed");
        returnData = new bytes[](1);
        returnData[0] = result;
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
        if (signature.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        signer = ecrecover(digest, v, r, s);
    }
}

contract UnauthorizedRedeemer {
    function redeem(
        DelegationManager manager,
        bytes[] calldata contexts,
        ModeCode[] calldata modes,
        bytes[] calldata executions
    ) external {
        manager.redeemDelegations(contexts, modes, executions);
    }
}

contract ABCRecipientAuthorizationEnforcerTest {
    VmABC private constant vm = VmABC(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant OWNER_KEY = 0x0B0B;
    uint256 private constant POLICY_KEY = 0xA11CE;
    uint256 private constant NOW = 2_000_000_000;
    uint256 private constant MAX_PAYOUT = 2_000_000;
    address private constant RECIPIENT = address(0xABC);
    address private constant OTHER_RECIPIENT = address(0xBAD);
    address private constant ANY_DELEGATE = address(0xa11);
    address private constant USDG_TOKEN = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address private constant DEPLOYED_MANAGER = 0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3;

    DelegationManager private manager;
    ABCRecipientAuthorizationEnforcer private enforcer;
    MockUSDG private usdg;
    MockUSDG private otherToken;
    MockDeleGator private treasury;
    address private owner;
    address private policySigner;

    function setUp() public {
        if (vm.envOr("ABC_TEST_LIVE_DELEGATION_MANAGER", false)) {
            vm.createSelectFork(vm.envString("ABC_ROBINHOOD_RPC_URL"));
            require(block.chainid == 4663, "wrong Robinhood Chain fork");
            manager = DelegationManager(DEPLOYED_MANAGER);
            require(
                keccak256(bytes(manager.VERSION())) == keccak256(bytes("1.3.0")),
                "unexpected deployed DelegationManager version"
            );
        } else {
            vm.chainId(4663);
            manager = new DelegationManager(address(this));
        }
        vm.warp(NOW);
        owner = vm.addr(OWNER_KEY);
        policySigner = vm.addr(POLICY_KEY);
        enforcer = new ABCRecipientAuthorizationEnforcer();
        vm.etch(USDG_TOKEN, address(new MockUSDG()).code);
        usdg = MockUSDG(USDG_TOKEN);
        otherToken = new MockUSDG();
        treasury = new MockDeleGator(address(manager), owner);
        usdg.mint(address(treasury), 100_000_000);
        otherToken.mint(address(treasury), 100_000_000);
    }

    function testRealManagerRedeemsOneAuthorizedUSDGTransfer() public {
        Delegation memory delegation = _delegation(1, keccak256("payout-1"), RECIPIENT, 1_250_000, address(this));
        uint256 beforeBalance = usdg.balanceOf(RECIPIENT);
        _redeem(delegation, _transfer(address(usdg), RECIPIENT, 1_250_000));
        require(usdg.balanceOf(RECIPIENT) == beforeBalance + 1_250_000, "recipient not paid");
        require(enforcer.usedNonce(manager.getDelegationHash(delegation), 1), "nonce not consumed");
    }

    function testRejectsWrongRecipientAndWrongAmount() public {
        Delegation memory recipientBound = _delegation(2, keccak256("payout-2"), RECIPIENT, 1_000_000, address(this));
        require(!_attempt(recipientBound, _transfer(address(usdg), OTHER_RECIPIENT, 1_000_000)), "wrong recipient passed");

        Delegation memory amountBound = _delegation(3, keccak256("payout-3"), RECIPIENT, 1_000_000, address(this));
        require(!_attempt(amountBound, _transfer(address(usdg), RECIPIENT, 1_000_001)), "wrong amount passed");
    }

    function testRejectsNonUSDGTokenAndApproval() public {
        Delegation memory wrongToken = _delegation(4, keccak256("payout-4"), RECIPIENT, 100, address(this));
        require(!_attempt(wrongToken, _transfer(address(otherToken), RECIPIENT, 100)), "other token passed");

        Delegation memory approval = _delegation(5, keccak256("payout-5"), RECIPIENT, 100, address(this));
        bytes memory approveCall = abi.encodeWithSelector(MockUSDG.approve.selector, address(0x1234), 100);
        require(!_attempt(approval, _execution(address(usdg), 0, approveCall)), "approval passed");
        require(usdg.allowance(address(treasury), address(0x1234)) == 0, "allowance changed");
    }

    function testRejectsNativeValue() public {
        Delegation memory delegation = _delegation(6, keccak256("payout-6"), RECIPIENT, 100, address(this));
        require(!_attempt(delegation, _execution(address(usdg), 1, _transferCall(RECIPIENT, 100))), "native value passed");
    }

    function testRejectsExpiredAuthorization() public {
        Delegation memory delegation = _delegationWithExpiry(
            7, keccak256("payout-7"), RECIPIENT, 100, address(this), NOW + 1
        );
        vm.warp(NOW + 1);
        require(!_attempt(delegation, _transfer(address(usdg), RECIPIENT, 100)), "expired payout passed");
    }

    function testRejectsReplayThroughManager() public {
        Delegation memory delegation = _delegation(8, keccak256("payout-8"), RECIPIENT, 100, address(this));
        bytes memory execution = _transfer(address(usdg), RECIPIENT, 100);
        _redeem(delegation, execution);
        require(!_attempt(delegation, execution), "replayed payout passed");
    }

    function testRejectsUnauthorizedRedeemerThroughManager() public {
        UnauthorizedRedeemer attacker = new UnauthorizedRedeemer();
        Delegation memory delegation = _delegation(9, keccak256("payout-9"), RECIPIENT, 100, address(this));
        delegation.delegate = ANY_DELEGATE;
        _resignDelegation(delegation);
        (bytes[] memory contexts, ModeCode[] memory modes, bytes[] memory executions) =
            _redemptionData(delegation, _transfer(address(usdg), RECIPIENT, 100));
        (bool ok,) = address(attacker).call(
            abi.encodeCall(attacker.redeem, (manager, contexts, modes, executions))
        );
        require(!ok, "unauthorized redeemer passed");
    }

    function testRejectsNonDefaultOrNonSingleMode() public {
        Delegation memory delegation = _delegation(10, keccak256("payout-10"), RECIPIENT, 100, address(this));
        (bytes[] memory contexts, ModeCode[] memory modes, bytes[] memory executions) =
            _redemptionData(delegation, _transfer(address(usdg), RECIPIENT, 100));
        modes[0] = ModeCode.wrap(bytes32(uint256(1) << 248));
        (bool ok,) = address(manager).call(
            abi.encodeCall(manager.redeemDelegations, (contexts, modes, executions))
        );
        require(!ok, "non-single mode passed");
    }

    function _delegation(
        uint256 nonce,
        bytes32 payoutId,
        address recipient,
        uint256 amount,
        address allowedRedeemer
    ) private returns (Delegation memory) {
        return _delegationWithExpiry(nonce, payoutId, recipient, amount, allowedRedeemer, NOW + 100);
    }

    function _delegationWithExpiry(
        uint256 nonce,
        bytes32 payoutId,
        address recipient,
        uint256 amount,
        address allowedRedeemer,
        uint256 expiry
    ) private returns (Delegation memory delegation) {
        Caveat[] memory caveats = new Caveat[](1);
        caveats[0] = Caveat({
            enforcer: address(enforcer),
            terms: abi.encode(
                address(manager), address(treasury), address(usdg), policySigner, allowedRedeemer, MAX_PAYOUT
            ),
            args: ""
        });
        delegation = Delegation({
            delegate: address(this),
            delegator: address(treasury),
            authority: manager.ROOT_AUTHORITY(),
            caveats: caveats,
            salt: nonce,
            signature: ""
        });

        bytes32 delegationHash = manager.getDelegationHash(delegation);
        bytes memory policySignature = _signPolicy(
            delegationHash, nonce, expiry, payoutId, recipient, amount
        );
        delegation.caveats[0].args = abi.encode(nonce, expiry, payoutId, policySignature);
        _resignDelegation(delegation);
    }

    function _resignDelegation(Delegation memory delegation) private {
        bytes32 hash = manager.getDelegationHash(delegation);
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", manager.getDomainHash(), hash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, digest);
        delegation.signature = abi.encodePacked(r, s, v);
    }

    function _signPolicy(
        bytes32 delegationHash,
        uint256 nonce,
        uint256 expiry,
        bytes32 payoutId,
        address recipient,
        uint256 amount
    ) private returns (bytes memory) {
        bytes32 domain = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("ABCRecipientAuthorizationEnforcer"),
            keccak256("1"),
            uint256(4663),
            address(enforcer)
        ));
        bytes32 structHash = keccak256(abi.encode(
            keccak256("PayoutAuthorization(bytes32 delegationHash,uint256 chainId,address delegator,address token,address recipient,uint256 amount,bytes32 payoutId,uint256 nonce,uint256 expiry)"),
            delegationHash, uint256(4663), address(treasury), address(usdg), recipient, amount, payoutId, nonce, expiry
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domain, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(POLICY_KEY, digest);
        return abi.encodePacked(r, s, v);
    }

    function _redeem(Delegation memory delegation, bytes memory execution) private {
        (bytes[] memory contexts, ModeCode[] memory modes, bytes[] memory executions) =
            _redemptionData(delegation, execution);
        manager.redeemDelegations(contexts, modes, executions);
    }

    function _attempt(Delegation memory delegation, bytes memory execution) private returns (bool ok) {
        (bytes[] memory contexts, ModeCode[] memory modes, bytes[] memory executions) =
            _redemptionData(delegation, execution);
        (ok,) = address(manager).call(
            abi.encodeCall(manager.redeemDelegations, (contexts, modes, executions))
        );
    }

    function _redemptionData(Delegation memory delegation, bytes memory execution)
        private
        pure
        returns (bytes[] memory contexts, ModeCode[] memory modes, bytes[] memory executions)
    {
        Delegation[] memory chain = new Delegation[](1);
        chain[0] = delegation;
        contexts = new bytes[](1);
        contexts[0] = abi.encode(chain);
        modes = new ModeCode[](1);
        modes[0] = ModeCode.wrap(bytes32(0));
        executions = new bytes[](1);
        executions[0] = execution;
    }

    function _transfer(address token, address recipient, uint256 amount) private pure returns (bytes memory) {
        return _execution(token, 0, _transferCall(recipient, amount));
    }

    function _transferCall(address recipient, uint256 amount) private pure returns (bytes memory) {
        return abi.encodeWithSelector(MockUSDG.transfer.selector, recipient, amount);
    }

    function _execution(address token, uint256 value, bytes memory callData) private pure returns (bytes memory) {
        return abi.encodePacked(token, bytes32(value), callData);
    }
}
