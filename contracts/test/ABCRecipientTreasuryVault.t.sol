// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import { ABCRecipientTreasuryVault } from "../ABCRecipientTreasuryVault.sol";

interface VmVault {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function warp(uint256 timestamp) external;
    function chainId(uint256 newChainId) external;
    function prank(address sender) external;
    function deal(address account, uint256 newBalance) external;
    function etch(address target, bytes calldata code) external;
}

contract VaultMockUSDG {
    mapping(address => uint256) public balanceOf;
    bool public returnFalse;
    bool public chargeFee;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function burn(address from, uint256 amount) external {
        require(balanceOf[from] >= amount, "burn balance");
        balanceOf[from] -= amount;
    }

    function setReturnFalse(bool value) external {
        returnFalse = value;
    }

    function setChargeFee(bool value) external {
        chargeFee = value;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (returnFalse) return false;
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        uint256 received = chargeFee ? amount - 1 : amount;
        balanceOf[to] += received;
        return true;
    }
}

contract ABCRecipientTreasuryVaultTest {
    VmVault private constant vm = VmVault(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant SIGNER_KEY = 0xA11CE;
    uint256 private constant NOW = 2_000_000_000;
    uint256 private constant MAX_PAYOUT = 105_000_000;
    address private constant RECIPIENT = address(0xABC);
    address private constant OTHER_RECIPIENT = address(0xBAD);
    address private constant USDG_TOKEN = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    VaultMockUSDG private token;
    ABCRecipientTreasuryVault private vault;
    address private owner;
    address private signer;

    function setUp() public {
        vm.chainId(4663);
        vm.warp(NOW);
        owner = address(0x0B0B);
        signer = vm.addr(SIGNER_KEY);
        token = new VaultMockUSDG();
        vm.etch(USDG_TOKEN, address(token).code);
        token = VaultMockUSDG(USDG_TOKEN);
        vault = new ABCRecipientTreasuryVault(
            USDG_TOKEN, owner, address(this), signer, MAX_PAYOUT
        );
        require(vault.paused(), "vault must start paused");
        vm.prank(owner);
        vault.unpause();
        token.mint(address(vault), 1_000_000_000);
    }


    function testFreshDeploymentReadbackMatchesExplicitConstructorArguments() public {
        ABCRecipientTreasuryVault freshVault = new ABCRecipientTreasuryVault(
            USDG_TOKEN, owner, address(this), signer, MAX_PAYOUT
        );
        require(freshVault.owner() == owner, "owner mismatch");
        require(freshVault.payoutExecutor() == address(this), "executor mismatch");
        require(freshVault.payoutSigner() == signer, "signer mismatch");
        require(address(freshVault.usdg()) == USDG_TOKEN, "token mismatch");
        require(freshVault.maxPayoutAmount() == MAX_PAYOUT, "max payout mismatch");
        require(freshVault.paused(), "fresh deployment must remain paused");
        require(block.chainid == 4663, "wrong chain in deployment test");
    }

    function testConstructorRejectsPayoutCeilingAbove105USDG() public {
        require(
            _deployWithMaxPayout(owner, address(this), signer, MAX_PAYOUT + 1) == address(0),
            "constructor accepted payout ceiling above 105 USDG"
        );
    }

    function testConstructorAcceptsConfiguredPayoutCeilingAt105USDG() public {
        address deployed = _deployWithMaxPayout(owner, address(this), signer, MAX_PAYOUT);
        require(deployed != address(0), "constructor rejected exact 105 USDG ceiling");
        require(ABCRecipientTreasuryVault(payable(deployed)).maxPayoutAmount() == MAX_PAYOUT, "wrong payout ceiling");
    }

    function testConstructorRejectsAliasedSecurityRoles() public {
        require(_deployWithRoles(owner, owner, signer) == address(0), "owner/executor alias accepted");
        require(_deployWithRoles(owner, address(this), owner) == address(0), "owner/signer alias accepted");
        require(_deployWithRoles(owner, address(this), address(this)) == address(0), "executor/signer alias accepted");
    }

    function _deployWithRoles(address owner_, address executor_, address signer_) private returns (address deployed) {
        return _deployWithMaxPayout(owner_, executor_, signer_, MAX_PAYOUT);
    }

    function _deployWithMaxPayout(address owner_, address executor_, address signer_, uint256 maxPayout)
        private returns (address deployed)
    {
        bytes memory creationCode = abi.encodePacked(
            type(ABCRecipientTreasuryVault).creationCode,
            abi.encode(USDG_TOKEN, owner_, executor_, signer_, maxPayout)
        );
        assembly {
            deployed := create(0, add(creationCode, 32), mload(creationCode))
        }
    }

    function testRejectsMalformedSignatureAndInvalidRecipients() public {
        (bool malformed,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, keccak256("bad-signature"), 90, NOW + 100, hex"1234")
        ));
        require(!malformed, "malformed signature passed");

        bytes memory zeroRecipientSig = _signature(address(0), 100, keccak256("zero-recipient"), 91, NOW + 100);
        (bool zeroRecipient,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (address(0), 100, keccak256("zero-recipient"), 91, NOW + 100, zeroRecipientSig)
        ));
        require(!zeroRecipient, "zero recipient passed");

        bytes memory selfRecipientSig = _signature(address(vault), 100, keccak256("self-recipient"), 92, NOW + 100);
        (bool selfRecipient,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (address(vault), 100, keccak256("self-recipient"), 92, NOW + 100, selfRecipientSig)
        ));
        require(!selfRecipient, "vault recipient passed");
    }

    function testRejectsInsufficientVaultBalance() public {
        uint256 balance = token.balanceOf(address(vault));
        token.burn(address(vault), balance);
        bytes memory signature = _signature(RECIPIENT, balance + 1, keccak256("insufficient"), 93, NOW + 100);
        (bool ok,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, balance + 1, keccak256("insufficient"), 93, NOW + 100, signature)
        ));
        require(!ok, "insufficient balance passed");
    }

    function testExecutesOnlyExactAuthorizedPayout() public {
        uint256 beforeBalance = token.balanceOf(RECIPIENT);
        _execute(RECIPIENT, 1_250_000, keccak256("payout-1"), 1, NOW + 100);
        require(token.balanceOf(RECIPIENT) == beforeBalance + 1_250_000, "wrong recipient amount");
        require(vault.usedNonce(1), "nonce not consumed");
        require(vault.usedPayoutId(keccak256("payout-1")), "payout ID not consumed");
    }

    function testRejectsUnauthorizedCaller() public {
        bytes memory signature = _signature(RECIPIENT, 100, keccak256("payout-2"), 2, NOW + 100);
        vm.prank(address(0xBEEF));
        (bool ok,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, keccak256("payout-2"), 2, NOW + 100, signature)
        ));
        require(!ok, "non-executor called payout");
    }

    function testRejectsChangedRecipientAmountAndVaultBinding() public {
        bytes memory signature = _signature(RECIPIENT, 100, keccak256("payout-3"), 3, NOW + 100);
        (bool wrongRecipient,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (OTHER_RECIPIENT, 100, keccak256("payout-3"), 3, NOW + 100, signature)
        ));
        require(!wrongRecipient, "recipient substitution passed");

        (bool wrongAmount,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 101, keccak256("payout-3"), 3, NOW + 100, signature)
        ));
        require(!wrongAmount, "amount substitution passed");
    }

    function testRejectsExpiredAndReplayAuthorizations() public {
        bytes32 firstId = keccak256("payout-4");
        bytes memory expired = _signature(RECIPIENT, 100, firstId, 4, NOW);
        (bool expiredOk,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, firstId, 4, NOW, expired)
        ));
        require(!expiredOk, "expired authorization passed");

        _execute(RECIPIENT, 100, firstId, 4, NOW + 100);
        bytes memory replay = _signature(RECIPIENT, 100, firstId, 4, NOW + 100);
        (bool replayOk,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, firstId, 4, NOW + 100, replay)
        ));
        require(!replayOk, "replay passed");
    }

    function testRejectsPauseAndUnauthorizedPauseChanges() public {
        vm.prank(address(0xBEEF));
        (bool unauthorized,) = address(vault).call(abi.encodeCall(vault.pause, ()));
        require(!unauthorized, "non-owner paused vault");
        vm.prank(owner);
        vault.pause();
        bytes memory signature = _signature(RECIPIENT, 100, keccak256("payout-5"), 5, NOW + 100);
        (bool ok,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, keccak256("payout-5"), 5, NOW + 100, signature)
        ));
        require(!ok, "payout passed while paused");
    }

    function testAcceptsPayoutAtConfiguredMaximum() public {
        uint256 beforeBalance = token.balanceOf(RECIPIENT);
        _execute(RECIPIENT, MAX_PAYOUT, keccak256("payout-at-limit"), 60, NOW + 100);
        require(token.balanceOf(RECIPIENT) == beforeBalance + MAX_PAYOUT, "maximum payout not exact");
    }

    function testRejectsAmountsAboveConfiguredMaximum() public {
        bytes memory signature = _signature(RECIPIENT, MAX_PAYOUT + 1, keccak256("payout-6"), 6, NOW + 100);
        (bool ok,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, MAX_PAYOUT + 1, keccak256("payout-6"), 6, NOW + 100, signature)
        ));
        require(!ok, "over-limit payout passed");
    }

    function testRejectsFalseReturnAndFeeOnTransferTokens() public {
        token.setReturnFalse(true);
        bytes memory falseReturnSig = _signature(RECIPIENT, 100, keccak256("payout-7"), 7, NOW + 100);
        (bool falseReturnOk,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, keccak256("payout-7"), 7, NOW + 100, falseReturnSig)
        ));
        require(!falseReturnOk, "false-return token passed");
        token.setReturnFalse(false);
        token.setChargeFee(true);
        bytes memory feeSig = _signature(RECIPIENT, 100, keccak256("payout-8"), 8, NOW + 100);
        (bool feeOk,) = address(vault).call(abi.encodeCall(
            vault.executePayout, (RECIPIENT, 100, keccak256("payout-8"), 8, NOW + 100, feeSig)
        ));
        require(!feeOk, "inexact transfer passed");
    }

    function testVaultHasNoArbitraryCallOrNativeWithdrawalSurface() public {
        bytes memory tokenTransfer = abi.encodeCall(token.transfer, (RECIPIENT, 100));
        (bool arbitraryCall,) = address(vault).call(tokenTransfer);
        require(!arbitraryCall, "vault exposed token-call fallback");
        vm.deal(address(this), 1);
        (bool nativeCall,) = address(vault).call{ value: 1 }("");
        require(!nativeCall, "vault accepted native currency");
        require(token.balanceOf(address(vault)) == 1_000_000_000, "vault balance changed");
    }

    function _execute(address recipient, uint256 amount, bytes32 payoutId, uint256 nonce, uint256 expiry) private {
        bytes memory signature = _signature(recipient, amount, payoutId, nonce, expiry);
        vault.executePayout(recipient, amount, payoutId, nonce, expiry, signature);
    }

    function _signature(address recipient, uint256 amount, bytes32 payoutId, uint256 nonce, uint256 expiry)
        private
        returns (bytes memory)
    {
        bytes32 digest = vault.payoutDigest(recipient, amount, payoutId, nonce, expiry);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_KEY, digest);
        return abi.encodePacked(r, s, v);
    }
}
