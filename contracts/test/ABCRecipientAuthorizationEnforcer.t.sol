// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import { ABCRecipientAuthorizationEnforcer, ModeCode } from "../ABCRecipientAuthorizationEnforcer.sol";

interface Vm {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function warp(uint256 timestamp) external;
    function chainId(uint256 newChainId) external;
    function prank(address sender) external;
}

contract ABCRecipientAuthorizationEnforcerTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant POLICY_KEY = 0xA11CE;
    address private constant MANAGER = address(0xBEEF);
    address private constant TREASURY = address(0xDD9);
    address private constant USDG = address(0x5FC);
    address private constant RECIPIENT = address(0xABC);
    bytes32 private constant DELEGATION_HASH = keccak256("abc-test-root-delegation");

    ABCRecipientAuthorizationEnforcer private enforcer;
    address private policySigner;

    function setUp() public {
        vm.chainId(4663);
        vm.warp(2_000_000_000);
        enforcer = new ABCRecipientAuthorizationEnforcer();
        policySigner = vm.addr(POLICY_KEY);
    }

    function testAcceptsOneValidSignedPayout() public {
        bytes32 payoutId = keccak256("payout-001");
        bytes memory signature = _sign(1, 2_000_000_100, payoutId, RECIPIENT, 1_250_000);
        _call(abi.encode(1, 2_000_000_100, payoutId, signature), RECIPIENT, 1_250_000);
        require(enforcer.usedNonce(DELEGATION_HASH, 1), "nonce not consumed");
        require(enforcer.usedPayoutId(DELEGATION_HASH, payoutId), "payout id not consumed");
    }

    function testRejectsReplayOfNonceOrPayoutId() public {
        bytes32 payoutId = keccak256("payout-replay");
        bytes memory args = abi.encode(2, 2_000_000_100, payoutId,
            _sign(2, 2_000_000_100, payoutId, RECIPIENT, 1_000_000));
        _call(args, RECIPIENT, 1_000_000);
        (bool ok,) = address(this).call(abi.encodeCall(this.callHook, (args, RECIPIENT, 1_000_000)));
        require(!ok, "replay unexpectedly accepted");
    }

    function testRejectsExpiredAuthorization() public {
        bytes32 payoutId = keccak256("expired");
        bytes memory args = abi.encode(3, 1_999_999_999,
            payoutId, _sign(3, 1_999_999_999, payoutId, RECIPIENT, 1));
        (bool ok,) = address(this).call(abi.encodeCall(this.callHook, (args, RECIPIENT, 1)));
        require(!ok, "expired authorization accepted");
    }

    function testRejectsWrongRecipientAmountOrInvalidSignature() public {
        bytes32 payoutId = keccak256("recipient-bound");
        bytes memory signature = _sign(4, 2_000_000_100, payoutId, RECIPIENT, 1_000_000);
        (bool wrongRecipient,) = address(this).call(abi.encodeCall(this.callHook,
            (abi.encode(4, 2_000_000_100, payoutId, signature), address(0xBAD), 1_000_000)));
        require(!wrongRecipient, "wrong recipient accepted");
        bytes memory amountBoundSignature = _sign(5, 2_000_000_100, payoutId, RECIPIENT, 1_000_000);
        (bool wrongAmount,) = address(this).call(abi.encodeCall(this.callHook,
            (abi.encode(5, 2_000_000_100, payoutId, amountBoundSignature), RECIPIENT, 2_000_000)));
        require(!wrongAmount, "wrong amount accepted");
    }

    function testRejectsNativeValueAndNonTransferSelector() public {
        bytes32 payoutId = keccak256("bad-call");
        bytes memory signature = _sign(6, 2_000_000_100, payoutId, RECIPIENT, 1);
        bytes memory args = abi.encode(6, 2_000_000_100, payoutId, signature);
        (bool valueOk,) = address(this).call(abi.encodeCall(this.callHookWithValue, (args, RECIPIENT, 1, 1)));
        require(!valueOk, "native value accepted");
        (bool selectorOk,) = address(this).call(abi.encodeCall(this.callHookWithSelector, (args, bytes4(0x095ea7b3))));
        require(!selectorOk, "approve selector accepted");
    }

    function testRejectsWrongChainAndPerPayoutLimit() public {
        bytes32 payoutId = keccak256("chain-bound");
        bytes memory signature = _sign(7, 2_000_000_100, payoutId, RECIPIENT, 3_000_000);
        bytes memory args = abi.encode(7, 2_000_000_100, payoutId, signature);
        vm.chainId(1);
        (bool chainOk,) = address(this).call(abi.encodeCall(this.callHook, (args, RECIPIENT, 3_000_000)));
        require(!chainOk, "wrong chain accepted");
        vm.chainId(4663);
        (bool limitOk,) = address(this).call(abi.encodeCall(this.callHook, (args, RECIPIENT, 3_000_000)));
        require(!limitOk, "per-payout limit exceeded");
    }

    function callHook(bytes calldata args, address recipient, uint256 amount) external {
        _invoke(args, _execution(USDG, 0, _transfer(recipient, amount)));
    }

    function callHookWithValue(bytes calldata args, address recipient, uint256 amount, uint256 value) external {
        _invoke(args, _execution(USDG, value, _transfer(recipient, amount)));
    }

    function callHookWithSelector(bytes calldata args, bytes4 selector) external {
        _invoke(args, _execution(USDG, 0, abi.encodePacked(selector, bytes32(uint256(uint160(RECIPIENT))), bytes32(uint256(1)))));
    }

    function _call(bytes memory args, address recipient, uint256 amount) private {
        _invoke(args, _execution(USDG, 0, _transfer(recipient, amount)));
    }

    function _invoke(bytes memory args, bytes memory execution) private {
        vm.prank(MANAGER);
        enforcer.beforeHook(
            abi.encode(MANAGER, TREASURY, USDG, policySigner, uint256(2_000_000)),
            args,
            ModeCode.wrap(bytes32(0)),
            execution,
            DELEGATION_HASH,
            TREASURY,
            address(this)
        );
    }

    function _execution(address token, uint256 value, bytes memory data) private pure returns (bytes memory) {
        return abi.encodePacked(token, bytes32(value), data);
    }

    function _transfer(address recipient, uint256 amount) private pure returns (bytes memory) {
        return abi.encodeWithSelector(0xa9059cbb, recipient, amount);
    }

    function _sign(uint256 nonce, uint256 expiry, bytes32 payoutId, address recipient, uint256 amount)
        private returns (bytes memory)
    {
        bytes32 domain = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("ABCRecipientAuthorizationEnforcer"), keccak256("1"), uint256(4663), address(enforcer)
        ));
        bytes32 structHash = keccak256(abi.encode(
            keccak256("PayoutAuthorization(bytes32 delegationHash,uint256 chainId,address delegator,address token,address recipient,uint256 amount,bytes32 payoutId,uint256 nonce,uint256 expiry)"),
            DELEGATION_HASH, uint256(4663), TREASURY, USDG, recipient, amount, payoutId, nonce, expiry
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domain, structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(POLICY_KEY, digest);
        return abi.encodePacked(r, s, v);
    }
}
