import test from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex } from "viem";
import { createVaultPayoutReceiptVerifier } from "./vault-payout-receipt-verifier.js";
import { encodeVaultPayoutCall } from "./treasury-vault-call.js";
import type { ExecutionRequest } from "./execution-controller.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const executor="0x2222222222222222222222222222222222222222";
const vault="0x3333333333333333333333333333333333333333";
const recipient="0x1111111111111111111111111111111111111111";
const usdg="0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const hash="0x"+"a".repeat(64), blockHash="0x"+"b".repeat(64);
const payoutId=("0x"+"c".repeat(64)) as `0x${string}`;
const amount=1_000_000n, nonce=4n, expiry=1_900_000_000n;
const signature=("0x"+"1".repeat(130)) as `0x${string}`;
const data=encodeVaultPayoutCall({recipient,amountUsdGAtomic:amount,payoutId,nonce,expiry,policySignature:signature});
const request:ExecutionRequest={chainId:4663,to:vault,data,valueWei:0n,gasLimit:200_000n,maxFeePerGasWei:1_000_000_000n,maxPriorityFeePerGasWei:100_000_000n,nonce:9n,amountUsdGAtomic:amount,expiresAtMs:1_800_000_000_000,idempotencyKey:"abc-payout:00000000-0000-4000-8000-000000000001"};
const topicAddress=(a:string)=>"0x"+a.slice(2).toLowerCase().padStart(64,"0");
const payoutTopic=keccak256(toHex("PayoutExecuted(bytes32,uint256,address,uint256)"));
const transferTopic=keccak256(toHex("Transfer(address,address,uint256)"));

function rpcWith(transferRecipient=recipient):RpcTransport{
 return async(method,params)=>{
  if(method==="eth_chainId")return "0x1237";
  if(method==="eth_getTransactionReceipt")return {transactionHash:hash,blockNumber:"0x10",blockHash,status:"0x1",from:executor,to:vault,gasUsed:"0x5208",effectiveGasPrice:"0x1",transactionIndex:"0x0",logs:[
   {address:vault,topics:[payoutTopic,payoutId,"0x"+nonce.toString(16).padStart(64,"0"),topicAddress(recipient)],data:"0x"+amount.toString(16).padStart(64,"0")},
   {address:usdg,topics:[transferTopic,topicAddress(vault),topicAddress(transferRecipient)],data:"0x"+amount.toString(16).padStart(64,"0")}
  ]};
  if(method==="eth_getTransactionByHash")return {hash,from:executor,to:vault,input:data,value:"0x0",nonce:"0x9",chainId:"0x1237",gas:"0x30d40",maxFeePerGas:"0x3b9aca00",maxPriorityFeePerGas:"0x5f5e100"};
  if(method==="eth_getBlockByNumber")return params[0]==="finalized"?{number:"0x20",hash:"0x"+"d".repeat(64),timestamp:"0x65000010"}:{number:"0x10",hash:blockHash,timestamp:"0x65000000"};
  throw new Error("Unexpected RPC "+method);
 };
}

test("vault receipt verifier requires exact finalized executePayout and USDG transfer",async()=>{
 const result=await createVaultPayoutReceiptVerifier(rpcWith(),executor,vault).verify({transactionHash:hash,request});
 assert.equal(result.status,"FINALIZED_SUCCESS");
 assert.equal(result.recipient,recipient);
 assert.equal(result.amountUsdGAtomic,amount.toString());
 assert.equal(result.payoutId,payoutId);
 assert.equal(result.confirmations,"17");
});

test("vault receipt verifier rejects a mismatched USDG recipient",async()=>{
 await assert.rejects(createVaultPayoutReceiptVerifier(rpcWith(executor),executor,vault).verify({transactionHash:hash,request}),/exact vault payout and USDG transfer/);
});

test("vault receipt verifier rejects a non-vault target before interpreting events",async()=>{
 const other={...request,to:usdg};
 await assert.rejects(createVaultPayoutReceiptVerifier(rpcWith(),executor,vault).verify({transactionHash:hash,request:other}),/not the configured vault/);
});
