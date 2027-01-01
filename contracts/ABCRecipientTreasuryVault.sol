// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

/// @notice Non-custodial-policy Treasury vault for exact, signed ABC USDG payouts.
/// @dev Holds USDG itself. It exposes no arbitrary-call, approval, rescue, or withdrawal method.
///      Only the configured executor can submit a payout, and every payout needs a fresh
///      EIP-712 authorization from the immutable payout signer.
interface IABCVaultUSDG {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

contract ABCRecipientTreasuryVault {
    address public constant USDG_TOKEN = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    uint256 public constant MAX_CONFIGURED_PAYOUT_AMOUNT = 105_000_000;

    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant PAYOUT_TYPEHASH = keccak256(
        "Payout(address vault,address token,address recipient,uint256 amount,bytes32 payoutId,uint256 nonce,uint256 expiry)"
    );
    bytes32 private constant NAME_HASH = keccak256("ABCRecipientTreasuryVault");
    bytes32 private constant VERSION_HASH = keccak256("1");
    uint256 private constant SECP256K1_HALF_N =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    IABCVaultUSDG public immutable usdg;
    address public immutable owner;
    address public immutable payoutExecutor;
    address public immutable payoutSigner;
    uint256 public immutable maxPayoutAmount;

    bool public paused = true;
    bool private _entered;
    mapping(uint256 nonce => bool used) public usedNonce;
    mapping(bytes32 payoutId => bool used) public usedPayoutId;

    error WrongChain();
    error Unauthorized();
    error InvalidConfiguration();
    error Paused();
    error ReentrantCall();
    error InvalidRecipient();
    error InvalidAmount();
    error AmountAboveLimit();
    error AuthorizationExpired();
    error AuthorizationReplay();
    error InvalidSignature();
    error InsufficientVaultBalance();
    error TokenTransferFailed();
    error InexactTokenTransfer();
    error NativeCurrencyRejected();

    event PayoutExecuted(
        bytes32 indexed payoutId,
        uint256 indexed nonce,
        address indexed recipient,
        uint256 amount
    );
    event VaultPauseChanged(bool paused);

    constructor(
        address usdgToken,
        address owner_,
        address payoutExecutor_,
        address payoutSigner_,
        uint256 maxPayoutAmount_
    ) {
        if (
            block.chainid != 4663 || usdgToken != USDG_TOKEN || usdgToken.code.length == 0 || owner_ == address(0) ||
            payoutExecutor_ == address(0) || payoutSigner_ == address(0) ||
            owner_ == payoutExecutor_ || owner_ == payoutSigner_ || payoutExecutor_ == payoutSigner_ ||
            maxPayoutAmount_ == 0 || maxPayoutAmount_ > MAX_CONFIGURED_PAYOUT_AMOUNT
        ) revert InvalidConfiguration();

        usdg = IABCVaultUSDG(usdgToken);
        owner = owner_;
        payoutExecutor = payoutExecutor_;
        payoutSigner = payoutSigner_;
        maxPayoutAmount = maxPayoutAmount_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyExecutor() {
        if (msg.sender != payoutExecutor) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (_entered) revert ReentrantCall();
        _entered = true;
        _;
        _entered = false;
    }

    function pause() external onlyOwner {
        paused = true;
        emit VaultPauseChanged(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit VaultPauseChanged(false);
    }

    /// @notice Execute one exact USDG transfer after verifying its independent policy signature.
    /// @dev The signature binds chain, vault, token, recipient, amount, payout ID, nonce and expiry.
    function executePayout(
        address recipient,
        uint256 amount,
        bytes32 payoutId,
        uint256 nonce,
        uint256 expiry,
        bytes calldata signature
    ) external onlyExecutor nonReentrant {
        if (paused) revert Paused();
        if (recipient == address(0) || recipient == address(this)) revert InvalidRecipient();
        if (amount == 0) revert InvalidAmount();
        if (amount > maxPayoutAmount) revert AmountAboveLimit();
        if (expiry <= block.timestamp) revert AuthorizationExpired();
        if (usedNonce[nonce] || usedPayoutId[payoutId]) revert AuthorizationReplay();

        bytes32 digest = _payoutDigest(recipient, amount, payoutId, nonce, expiry);
        if (_recover(digest, signature) != payoutSigner) revert InvalidSignature();

        uint256 vaultBefore = usdg.balanceOf(address(this));
        uint256 recipientBefore = usdg.balanceOf(recipient);
        if (vaultBefore < amount) revert InsufficientVaultBalance();

        // Effects before interaction; any token failure reverts the replay markers atomically.
        usedNonce[nonce] = true;
        usedPayoutId[payoutId] = true;

        (bool success, bytes memory result) = address(usdg).call(
            abi.encodeCall(IABCVaultUSDG.transfer, (recipient, amount))
        );
        if (!success || (result.length != 0 && (result.length < 32 || !abi.decode(result, (bool))))) {
            revert TokenTransferFailed();
        }

        if (
            usdg.balanceOf(address(this)) != vaultBefore - amount ||
            usdg.balanceOf(recipient) != recipientBefore + amount
        ) revert InexactTokenTransfer();

        emit PayoutExecuted(payoutId, nonce, recipient, amount);
    }

    function payoutDigest(
        address recipient,
        uint256 amount,
        bytes32 payoutId,
        uint256 nonce,
        uint256 expiry
    ) external view returns (bytes32) {
        return _payoutDigest(recipient, amount, payoutId, nonce, expiry);
    }

    function _payoutDigest(
        address recipient,
        uint256 amount,
        bytes32 payoutId,
        uint256 nonce,
        uint256 expiry
    ) private view returns (bytes32) {
        bytes32 domainSeparator = keccak256(abi.encode(
            DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)
        ));
        bytes32 structHash = keccak256(abi.encode(
            PAYOUT_TYPEHASH, address(this), address(usdg), recipient, amount, payoutId, nonce, expiry
        ));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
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
        if (uint256(s) > SECP256K1_HALF_N || (v != 27 && v != 28)) return address(0);
        signer = ecrecover(digest, v, r, s);
    }

    receive() external payable {
        revert NativeCurrencyRejected();
    }

    fallback() external payable {
        revert NativeCurrencyRejected();
    }
}
