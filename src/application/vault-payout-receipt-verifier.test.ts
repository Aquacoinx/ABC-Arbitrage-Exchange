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
const abc="0x31f557aaa9d3190501f7e55b8c6638e02dbd7fa2";
const central="0x7d2fdbd9d99287c866f97fa161469ce828f52dfa";
const hash="0x"+"a".repeat(64), blockHash="0x"+"b".repeat(64);
const returnHash="0x"+"e".repeat(64), returnBlockHash="0x"+"f".repeat(64);
const abcAmount=2_000_000_000_000_000_000n;
const payoutId=("0x"+"c".repeat(64)) as `0x${string}`;
const amount=1_000_000n, nonce=4n, expiry=1_900_000_000n;
const signature=("0x"+"1".repeat(130)) as `0x${string}`;
const data=encodeVaultPayoutCall({recipient,amountUsdGAtomic:amount,payoutId,nonce,expiry,policySignature:signature});
const request:ExecutionRequest={chainId:4663,to:vault,data,valueWei:0n,gasLimit:200_000n,maxFeePerGasWei:1_000_000_000n,maxPriorityFeePerGasWei:100_000_000n,nonce:9n,amountUsdGAtomic:amount,expiresAtMs:1_800_000_000_000,idempotencyKey:"abc-payout:00000000-0000-4000-8000-000000000001"};
const topicAddress=(a:string)=>"0x"+a.slice(2).toLowerCase().padStart(64,"0");
const payoutTopic=keccak256(toHex("PayoutExecuted(bytes32,uint256,address,uint256)"));
const transferTopic=keccak256(toHex("Transfer(address,address,uint256)"));
const participantReturn={transactionHash:returnHash,blockNumber:15n,participantWallet:recipient,amountAbcAtomic:abcAmount};

function rpcWith(transferRecipient=recipient):RpcTransport{
 return async(method,params)=>{
  if(method==="eth_chainId")return "0x1237";
  if(method==="eth_getTransactionReceipt"&&String(params[0]).toLowerCase()!==hash.toLowerCase())return {
   transactionHash:returnHash,blockNumber:"0xf",blockHash:returnBlockHash,status:"0x1",from:recipient,to:abc,
   gasUsed:"0x5208",effectiveGasPrice:"0x1",transactionIndex:"0x0",
   logs:[{address:abc,topics:[transferTopic,topicAddress(recipient),topicAddress(central)],data:"0x"+abcAmount.toString(16).padStart(64,"0"),logIndex:"0x0"}]
  };
  if(method==="eth_getTransactionReceipt")return {
   transactionHash:hash,blockNumber:"0x10",blockHash,status:"0x1",from:executor,to:vault,
   gasUsed:"0x5208",effectiveGasPrice:"0x1",transactionIndex:"0x1",
   logs:[
    {address:vault,topics:[payoutTopic,payoutId,"0x"+nonce.toString(16).padStart(64,"0"),topicAddress(recipient)],data:"0x"+amount.toString(16).padStart(64,"0"),logIndex:"0x1"},
    {address:usdg,topics:[transferTopic,topicAddress(vault),topicAddress(transferRecipient)],data:"0x"+amount.toString(16).padStart(64,"0"),logIndex:"0x2"}
   ]
  };
  if(method==="eth_getTransactionByHash"&&params[0]===hash)return {
   hash,from:executor,to:vault,input:data,value:"0x0",nonce:"0x9",chainId:"0x1237",gas:"0x30d40",maxFeePerGas:"0x3b9aca00",maxPriorityFeePerGas:"0x5f5e100"
  };
  if(method==="eth_getTransactionByHash")return {
   hash:returnHash,from:recipient,to:abc,input:"0xa9059cbb"+central.slice(2).padStart(64,"0")+abcAmount.toString(16).padStart(64,"0"),value:"0x0",nonce:"0x1"
  };
  if(method==="eth_getBlockByNumber")return params[0]==="finalized"
   ?{number:"0x20",hash:"0x"+"d".repeat(64),timestamp:"0x65000010"}
   :params[0]==="0xf"?{number:"0xf",hash:returnBlockHash,timestamp:"0x64ffffff"}
   :{number:"0x10",hash:blockHash,timestamp:"0x65000000"};
  if(method==="eth_call") {
   const call=params[0] as {to:string;data:string};
   if(call.data==="0x313ce567")return "0x8";
   const updated=BigInt("0x65000000");
   const answer=call.to.toLowerCase()=== "0x78f3556b67e17df817d51ef5a990cdaF09e8d3a9".toLowerCase()?2000n*10n**8n:10n**8n;
   return "0x"+[1n,answer,updated,updated,1n].map(v=>v.toString(16).padStart(64,"0")).join("");
  }
  throw new Error("Unexpected RPC "+method);
 };
}

test("vault receipt verifier requires exact finalized executePayout and USDG transfer",async()=>{
 const result=await createVaultPayoutReceiptVerifier(rpcWith(),executor,vault).verify({transactionHash:hash,request,participantReturn});
 assert.equal(result.status,"FINALIZED_SUCCESS");
 assert.equal(result.recipient,recipient);
 assert.equal(result.amountUsdGAtomic,amount.toString());
 assert.equal(result.payoutId,payoutId);
 assert.equal(result.confirmations,"17");
});

test("vault receipt verifier rejects a mismatched USDG recipient",async()=>{
 await assert.rejects(createVaultPayoutReceiptVerifier(rpcWith(executor),executor,vault).verify({transactionHash:hash,request,participantReturn}),/exact vault payout and USDG transfer/);
});

test("vault receipt verifier rejects a non-vault target before interpreting events",async()=>{
 const other={...request,to:usdg};
 await assert.rejects(createVaultPayoutReceiptVerifier(rpcWith(),executor,vault).verify({transactionHash:hash,request:other,participantReturn}),/not the configured vault/);
});
