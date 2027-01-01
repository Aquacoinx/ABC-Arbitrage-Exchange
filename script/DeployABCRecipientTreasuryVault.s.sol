// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import { ABCRecipientTreasuryVault } from "../contracts/ABCRecipientTreasuryVault.sol";

interface VmVaultDeploy {
    function envAddress(string calldata name) external returns (address);
    function envUint(string calldata name) external returns (uint256);
    function envBool(string calldata name) external returns (bool);
    function startBroadcast() external;
    function stopBroadcast() external;
}

interface IUSDGDeploymentMetadata {
    function decimals() external view returns (uint8);
}

/// @notice Reproducible ABC vault deployment. Defaults to a Foundry simulation.
/// @dev Broadcasting is impossible unless ABC_VAULT_DEPLOYMENT_BROADCAST_APPROVED=true.
///      That switch is a future operator gate, not authorization by this source change.
contract DeployABCRecipientTreasuryVault {
    VmVaultDeploy private constant vm =
        VmVaultDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant EXPECTED_OWNER = 0xDD9bf2400F154f5fE67eA0C553652BeB53b478b1;
    address private constant EXPECTED_USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    uint256 private constant EXPECTED_CHAIN_ID = 4663;
    uint256 private constant EXPECTED_DECIMALS = 6;
    uint256 private constant EXPECTED_MAX_PAYOUT = 105_000_000;

    function run() external returns (address deployedVault) {
        require(block.chainid == EXPECTED_CHAIN_ID, "wrong chain");
        address token = vm.envAddress("ABC_VAULT_USDG_TOKEN");
        address owner = vm.envAddress("ABC_VAULT_OWNER");
        address executor = vm.envAddress("ABC_VAULT_EXECUTOR");
        address signer = vm.envAddress("ABC_VAULT_POLICY_SIGNER");
        uint256 maxPayout = vm.envUint("ABC_VAULT_MAX_PAYOUT_AMOUNT");
        uint256 expectedDecimals = vm.envUint("ABC_VAULT_USDG_DECIMALS");
        address deployer = vm.envAddress("ABC_VAULT_DEPLOYER_ADDRESS");
        bool broadcastApproved = vm.envBool("ABC_VAULT_DEPLOYMENT_BROADCAST_APPROVED");

        require(token == EXPECTED_USDG, "unexpected USDG token");
        require(owner == EXPECTED_OWNER, "unexpected Treasury owner");
        require(executor != address(0) && signer != address(0), "zero signer role");
        require(owner != executor && owner != signer && executor != signer, "roles must be distinct");
        require(deployer == owner, "deployer must be Treasury owner");
        require(expectedDecimals == EXPECTED_DECIMALS, "expected USDG decimals must be 6");
        require(IUSDGDeploymentMetadata(token).decimals() == EXPECTED_DECIMALS, "live USDG decimals mismatch");
        require(maxPayout == EXPECTED_MAX_PAYOUT, "max payout must be 105 USDG atomic units");
        require(maxPayout == 105 * (10 ** expectedDecimals), "max payout decimal conversion mismatch");

        if (broadcastApproved) vm.startBroadcast();
        deployedVault = address(new ABCRecipientTreasuryVault(token, owner, executor, signer, maxPayout));
        if (broadcastApproved) vm.stopBroadcast();

        require(ABCRecipientTreasuryVault(payable(deployedVault)).paused(), "new vault must remain paused");
        require(ABCRecipientTreasuryVault(payable(deployedVault)).owner() == owner, "owner readback mismatch");
        require(ABCRecipientTreasuryVault(payable(deployedVault)).payoutExecutor() == executor, "executor readback mismatch");
        require(ABCRecipientTreasuryVault(payable(deployedVault)).payoutSigner() == signer, "signer readback mismatch");
        require(address(ABCRecipientTreasuryVault(payable(deployedVault)).usdg()) == token, "token readback mismatch");
        require(ABCRecipientTreasuryVault(payable(deployedVault)).maxPayoutAmount() == maxPayout, "limit readback mismatch");
    }
}
