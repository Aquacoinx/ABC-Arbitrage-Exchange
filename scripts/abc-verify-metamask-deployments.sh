#!/usr/bin/env bash
set -euo pipefail
RPC="${ABC_VERIFY_RPC_URL:-https://rpc.mainnet.chain.robinhood.com}"
EXPECTED_CHAIN_ID=4663
MANAGER="0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3"
# Addresses published by MetaMask for Delegation Framework v1.3.0.
ADDRESSES=(
  "0x69Aa2f9fe1572F1B640E1bbc512f5c3a734fc77c"
  "$MANAGER"
  "0x56a9EdB16a0105eb5a4C54f4C062e2868844f3A7"
  "0x48dBe696A4D990079e039489bA2053B36E8FFEC4"
  "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B"
)
CHAIN_ID="$(cast chain-id --rpc-url "$RPC")"
test "$CHAIN_ID" = "$EXPECTED_CHAIN_ID"
for address in "${ADDRESSES[@]}"; do
  code="$(cast code "$address" --rpc-url "$RPC")"
  if [[ -z "$code" || "$code" == "0x" ]]; then
    echo "Missing v1.3.0 framework bytecode at $address" >&2
    exit 1
  fi
done
version="$(cast call "$MANAGER" "VERSION()(string)" --rpc-url "$RPC" | tr -d '"\n')"
test "$version" = "1.3.0"
echo "Verified chain $CHAIN_ID; MetaMask DelegationManager $MANAGER reports v$version; all required v1.3.0 core addresses contain bytecode."
