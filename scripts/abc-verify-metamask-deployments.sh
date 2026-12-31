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
  "0xc2b0d624c1a4319760C96503BA27C347F3260f55"
  "0x2c21fD0Cb9DC8445CB3fb0DC5E7Bb0Aca01842B5"
  "0x7F20f61b1f09b08D970938F6fa563634d65c4EeB"
  "0x5d9818dF0AE3f66e9c3D0c5029DAF99d1823ca6c"
  "0xf100b0819427117EcF76Ed94B358B1A5b5C6D2Fc"
  "0x474e3Ae7E169e940607cC624Da8A15Eb120139aB"
  "0x99F2e9bF15ce5eC84685604836F71aB835DBBdED"
  "0x04658B29F6b82ed55274221a06Fc97D318E25416"
  "0xDE4f2FAC4B3D87A1d9953Ca5FC09FCa7F366254f"
  "0xE144b0b2618071B4E56f746313528a669c7E65c5"
  "0x1046bb45C8d673d4ea75321280DB34899413c069"
  "0x92Bf12322527cAA612fd31a0e810472BBB106A8F"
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
echo "Verified chain $CHAIN_ID; MetaMask DelegationManager $MANAGER reports v$version; all published v1.3.0 addresses contain bytecode."
