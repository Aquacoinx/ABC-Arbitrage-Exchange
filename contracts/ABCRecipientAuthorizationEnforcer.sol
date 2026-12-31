// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import { CaveatEnforcer } from "../lib/delegation-framework/src/enforcers/CaveatEnforcer.sol";
import { ModeCode } from "../lib/delegation-framework/src/utils/Types.sol";

interface IABCUSDG {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Test-only per-payout authorization caveat for delegated ABC USDG payouts.
/// @dev Compiled against the pinned MetaMask Delegation Framework v1.3.0.
///      This contract is not deployed and is not approved for production use.
contract ABCRecipientAuthorizationEnforcer is CaveatEnforcer {
    address private constant USDG_TOKEN = 0x5fc5360d0400a0fd4f2af552add042d716f1d168;
    bytes4 private constant ERC20_TRANSFER = 0xa9059cbb;
    uint256 private constant SECP256K1_HALF_N =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant AUTHORIZATION_TYPEHASH = keccak256(
        "PayoutAuthorization(bytes32 delegationHash,uint256 chainId,address delegator,address token,address recipient,uint256 amount,bytes32 payoutId,uint256 nonce,uint256 expiry)"
    );
    bytes32 private constant NAME_HASH = keccak256("ABCRecipientAuthorizationEnforcer");
    bytes32 private constant VERSION_HASH = keccak256("1");

    mapping(bytes32 delegationHash => mapping(uint256 nonce => bool used)) public usedNonce;
    mapping(bytes32 delegationHash => mapping(bytes32 payoutId => bool used)) public usedPayoutId;
    mapping(bytes32 payoutKey => uint256 recipientBalanceBefore) private _recipientBalanceBefore;
    mapping(bytes32 payoutKey => uint256 expectedAmount) private _expectedAmount;
    mapping(bytes32 payoutKey => address recipient) private _expectedRecipient;
    mapping(bytes32 payoutKey => address token) private _expectedToken;

    error WrongChain();
    error WrongManager();
    error WrongDelegator();
    error UnauthorizedRedeemer();
    error InvalidExecution();
    error InvalidToken();
    error NativeValueForbidden();
    error InvalidRecipient();
    error InvalidAmount();
    error AmountAbovePerPayoutLimit();
    error AuthorizationExpired();
    error AuthorizationReplay();
    error InvalidPolicySignature();
    error ExecutionNotCompleted();

    event PayoutAuthorizationConsumed(
        bytes32 indexed delegationHash,
        bytes32 indexed payoutId,
        uint256 indexed nonce,
        address recipient,
        uint256 amount
    );

    /// @param _terms abi.encode(manager, delegator, token, policySigner, allowedRedeemer, maxPerPayout)
    /// @param _args abi.encode(nonce, expiry, payoutId, policySignature)
    function beforeHook(
        bytes calldata _terms,
        bytes calldata _args,
        ModeCode _mode,
        bytes calldata _executionCalldata,
        bytes32 _delegationHash,
        address _delegator,
        address _redeemer
    )
        public
        override
        onlySingleCallTypeMode(_mode)
        onlyDefaultExecutionMode(_mode)
    {
        if (block.chainid != 4663) revert WrongChain();

        (
            address manager,
            address treasury,
            address token,
            address policySigner,
            address allowedRedeemer,
            uint256 maxPerPayout
        ) = abi.decode(_terms, (address, address, address, address, address, uint256));

        if (msg.sender != manager) revert WrongManager();
        if (token != USDG_TOKEN) revert InvalidToken();
        if (_delegator != treasury) revert WrongDelegator();
        if (_redeemer != allowedRedeemer) revert UnauthorizedRedeemer();

        if (_executionCalldata.length < 120) revert InvalidExecution();
        address target = address(bytes20(_executionCalldata[0:20]));
        uint256 value = uint256(bytes32(_executionCalldata[20:52]));
        bytes calldata callData = _executionCalldata[52:];
        if (target != USDG_TOKEN || callData.length != 68 || bytes4(callData[0:4]) != ERC20_TRANSFER) {
            revert InvalidToken();
        }
        if (value != 0) revert NativeValueForbidden();

        address recipient = address(uint160(uint256(bytes32(callData[4:36]))));
        uint256 amount = uint256(bytes32(callData[36:68]));
        if (recipient == address(0) || recipient == treasury) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        if (amount > maxPerPayout) revert AmountAbovePerPayoutLimit();

        (uint256 nonce, uint256 expiry, bytes32 payoutId, bytes memory signature) =
            abi.decode(_args, (uint256, uint256, bytes32, bytes));
        if (expiry <= block.timestamp) revert AuthorizationExpired();
        if (usedNonce[_delegationHash][nonce] || usedPayoutId[_delegationHash][payoutId]) {
            revert AuthorizationReplay();
        }

        bytes32 domainSeparator = keccak256(abi.encode(
            DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)
        ));
        bytes32 structHash = keccak256(abi.encode(
            AUTHORIZATION_TYPEHASH, _delegationHash, block.chainid, treasury, token,
            recipient, amount, payoutId, nonce, expiry
        ));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
        if (_recover(digest, signature) != policySigner || policySigner == address(0)) {
            revert InvalidPolicySignature();
        }

        bytes32 payoutKey = keccak256(abi.encode(_delegationHash, payoutId));
        _recipientBalanceBefore[payoutKey] = IABCUSDG(token).balanceOf(recipient);
        _expectedAmount[payoutKey] = amount;
        _expectedRecipient[payoutKey] = recipient;
        _expectedToken[payoutKey] = token;
        usedNonce[_delegationHash][nonce] = true;
        usedPayoutId[_delegationHash][payoutId] = true;

        emit PayoutAuthorizationConsumed(_delegationHash, payoutId, nonce, recipient, amount);
    }

    function afterHook(
        bytes calldata,
        bytes calldata _args,
        ModeCode _mode,
        bytes calldata,
        bytes32 _delegationHash,
        address,
        address
    )
        public
        override
        onlySingleCallTypeMode(_mode)
        onlyDefaultExecutionMode(_mode)
    {
        (, , bytes32 payoutId,) = abi.decode(_args, (uint256, uint256, bytes32, bytes));
        bytes32 payoutKey = keccak256(abi.encode(_delegationHash, payoutId));
        address recipient = _expectedRecipient[payoutKey];
        uint256 expectedAmount = _expectedAmount[payoutKey];
        address token = _expectedToken[payoutKey];
        if (
            recipient == address(0) ||
            IABCUSDG(token).balanceOf(recipient) != _recipientBalanceBefore[payoutKey] + expectedAmount
        ) revert ExecutionNotCompleted();

        delete _recipientBalanceBefore[payoutKey];
        delete _expectedAmount[payoutKey];
        delete _expectedRecipient[payoutKey];
        delete _expectedToken[payoutKey];
    }

    function _recover(bytes32 digest, bytes memory signature) private pure returns (address signer) {
        if (signature.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(signature, 0x20))
            s := mload(add(signature, 0x40))
            v := byte(0, mload(add(signature, 0x60)))
        }
        if (uint256(s) > SECP256K1_HALF_N || (v != 27 && v != 28)) return address(0);
        signer = ecrecover(digest, v, r, s);
    }
}
