// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

/// @dev Offline EIP-7702 authorization hash/signature checks. These tests
/// construct and verify the authorization tuple only; they do not submit a
/// type-4 transaction, change account code, or broadcast anything.
interface VmEIP7702 {
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
}

contract ABCEIP7702AuthorizationEncodingTest {
    VmEIP7702 private constant vm = VmEIP7702(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant OWNER_KEY = 0x7702;
    uint256 private constant RH_CHAIN_ID = 4663;
    address private constant DELEGATOR_IMPLEMENTATION = 0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B;

    function testSignsAndRecoversRobinhoodChainAuthorizationOffline() public {
        bytes32 digest = _authorizationDigest(RH_CHAIN_ID, DELEGATOR_IMPLEMENTATION, 0);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_KEY, digest);
        address recovered = ecrecover(digest, v, r, s);
        require(recovered == vm.addr(OWNER_KEY), "authorization signer mismatch");
        require(v == 27 || v == 28, "invalid recovery parity");
        require(r != bytes32(0) && s != bytes32(0), "empty authorization signature");
    }

    function testAuthorizationIsBoundToChainAndImplementation() public {
        bytes32 correct = _authorizationDigest(RH_CHAIN_ID, DELEGATOR_IMPLEMENTATION, 0);
        bytes32 wrongChain = _authorizationDigest(1, DELEGATOR_IMPLEMENTATION, 0);
        bytes32 wrongImplementation = _authorizationDigest(RH_CHAIN_ID, address(0xBEEF), 0);
        require(correct != wrongChain, "chain id not bound");
        require(correct != wrongImplementation, "implementation not bound");
    }

    function testAuthorizationIsBoundToNonce() public {
        bytes32 nonceZero = _authorizationDigest(RH_CHAIN_ID, DELEGATOR_IMPLEMENTATION, 0);
        bytes32 nonceOne = _authorizationDigest(RH_CHAIN_ID, DELEGATOR_IMPLEMENTATION, 1);
        require(nonceZero != nonceOne, "nonce not bound");
    }

    function _authorizationDigest(uint256 chainId, address implementation, uint256 nonce)
        private
        pure
        returns (bytes32)
    {
        // EIP-7702 signing preimage: 0x05 || rlp([chain_id, address, nonce]).
        // For chainId 4663 (0x1237), a 20-byte address and nonce zero:
        // 0x05 || 0xd9 || 0x82 0x12 0x37 || 0x94 || address || 0x80.
        bytes memory encoded;
        bytes memory chainPrefix;
        if (chainId == RH_CHAIN_ID) {
            chainPrefix = hex"05d982123794";
        } else if (chainId == 1) {
            chainPrefix = hex"05d794";
        } else {
            revert("test chain encoding out of scope");
        }
        if (nonce == 0) {
            encoded = abi.encodePacked(chainPrefix, implementation, hex"80");
        } else if (nonce < 0x80) {
            encoded = abi.encodePacked(chainPrefix, implementation, bytes1(uint8(nonce)));
        } else {
            revert("test nonce encoding out of scope");
        }
        return keccak256(encoded);
    }
}
