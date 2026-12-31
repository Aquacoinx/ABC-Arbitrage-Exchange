import test from "node:test";
import assert from "node:assert/strict";
import { createEvmWalletExecutionAdapter, getInjectedMetaMaskProvider } from "./metamask-wallet-execution.js";
import { createExecutionReceiptVerifier } from "./execution-receipt-verifier.js";
import type { ExecutionPolicy, ExecutionJournal, ExecutionRequest } from "./execution-controller.js";
import type { RpcTransport } from "./pons-v4-readonly-provider.js";

const treasury = "0x7d2fdbd9d99287c866f97fa161469ce828f52dfa";
const target = "0x1111111111111111111111111111111111111111";
const request: ExecutionRequest = {
 chainId:4663,to:target,data:"0x12345678aabb",valueWei:0n,gasLimit:250000n,
 maxFeePerGasWei:1000000000n, maxPriorityFeePerGasWei: 100000000n,nonce:7n,amountUsdGAtomic:1000000n,
 expiresAtMs:2000000,idempotencyKey:"abc-evm-execution-key-0001"
};
const policy:ExecutionPolicy = {
 environment:"production",chainId:4663,executionEnabled:true,signingEnabled:true,
 broadcastingEnabled:true,quoteIssuanceEnabled:true,emergencyPaused:false,
 maxGasLimit:300000n,maxFeePerGasWei:2000000000n, maxPriorityFeePerGasWei: 500000000n,maxUsdGPerTransactionAtomic:2000000n,
 allowedTargets:[target],allowedFunctionSelectors:["0x12345678"]
};
function journal(): ExecutionJournal {
 const rows=new Map<string,{hash:string,status:string}>();
 return {
  async reserve(k,h){const old=rows.get(k);if(!old){rows.set(k,{hash:h,status:"RESERVED"});return "RESERVED";}return old.hash!==h||old.status!=="SUBMITTED"?"CONFLICT":"ALREADY_SUBMITTED";},
  async markSubmitted(k){const r=rows.get(k);if(!r)throw Error("missing");r.status="SUBMITTED";},
  async markFailed(k){const r=rows.get(k);if(!r)throw Error("missing");r.status="FAILED";}
 };
}
test("MetaMask-compatible EVM adapter checks chain and connected treasury, then requests wallet confirmation",async()=>{
 const calls:string[]=[];
 const adapter=createEvmWalletExecutionAdapter({
  provider:{async request({method}){calls.push(method);if(method==="eth_chainId")return "0x1237";if(method==="eth_accounts")return [treasury];if(method==="eth_sendTransaction")return "0x"+"a".repeat(64);throw Error("unexpected");}},
  getPolicy:async()=>policy,journal:journal(),treasuryAddress:treasury,now:()=>1000000
 });
 const result=await adapter.submit(request);
 assert.equal(result.status,"SUBMITTED");
 assert.deepEqual(calls,["eth_chainId","eth_accounts","eth_sendTransaction"]);
});
test("MetaMask-compatible EVM adapter refuses wrong chain before reservation and wallet prompt",async()=>{
 let sent=0;
 const adapter=createEvmWalletExecutionAdapter({
  provider:{async request({method}){if(method==="eth_chainId")return "0x1";if(method==="eth_accounts")return [treasury];if(method==="eth_sendTransaction"){sent++;return "0x"+"a".repeat(64);}throw Error("unexpected");}},
  getPolicy:async()=>policy,journal:journal(),treasuryAddress:treasury,now:()=>1000000
 });
 await assert.rejects(adapter.submit(request),/not connected to Robinhood Chain/);
 assert.equal(sent,0);
});
test("MetaMask-compatible EVM adapter leaves reservation reserved if hash persistence fails after wallet broadcast",async()=>{
 let failed=0, submitted=0;
 const j:ExecutionJournal={
  async reserve(){return "RESERVED";},
  async markSubmitted(){submitted++;throw Error("database unavailable");},
  async markFailed(){failed++;}
 };
 const adapter=createEvmWalletExecutionAdapter({
  provider:{async request({method}){if(method==="eth_chainId")return "0x1237";if(method==="eth_accounts")return [treasury];if(method==="eth_sendTransaction")return "0x"+"a".repeat(64);throw Error("unexpected");}},
  getPolicy:async()=>policy,journal:j,treasuryAddress:treasury,now:()=>1000000
 });
 await assert.rejects(adapter.submit(request),/database unavailable/);
 assert.equal(submitted,1);assert.equal(failed,0);
});
test("receipt verifier accepts only matching finalized successful transaction",async()=>{
 const hash="0x"+"a".repeat(64), blockHash="0x"+"b".repeat(64);
 const usdg="0x5fc5360d0400a0fd4f2af552add042d716f1d168";
 const amount=1000000n;
 const payoutRequest:ExecutionRequest={...request,to:usdg,data:"0xa9059cbb"+target.slice(2).padStart(64,"0")+amount.toString(16).padStart(64,"0"),amountUsdGAtomic:amount};
 const topicAddress=(address:string)=>"0x"+address.slice(2).toLowerCase().padStart(64,"0");
 const transferTopic="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
 const receipt={transactionHash:hash,transactionIndex:"0x0",blockNumber:"0x64",blockHash,status:"0x1",from:treasury,to:usdg,cumulativeGasUsed:"0x5208",gasUsed:"0x5208",effectiveGasPrice:"0x3b9aca00",logs:[{address:usdg,topics:[transferTopic,topicAddress(treasury),topicAddress(target)],data:"0x"+amount.toString(16).padStart(64,"0")}]};
 const tx={hash,from:treasury,to:usdg,input:payoutRequest.data,value:"0x0",nonce:"0x7",chainId:"0x1237",gas:"0x3d090",maxFeePerGas:"0x3b9aca00",maxPriorityFeePerGas:"0x5f5e100"};
 const block={number:"0x64",hash:blockHash,timestamp:"0x6553f100"};
 const rpc:RpcTransport=async(method,params)=>{if(method==="eth_chainId")return "0x1237";if(method==="eth_getTransactionReceipt")return receipt;if(method==="eth_getTransactionByHash")return tx;if(method==="eth_getBlockByNumber")return params[0]==="finalized"?{number:"0x70",hash:"0x"+"c".repeat(64),timestamp:"0x6553f200"}:block;throw Error("unexpected RPC "+method);};
 const verified=await createExecutionReceiptVerifier(rpc,treasury).verify({transactionHash:hash,request:payoutRequest});
 assert.equal(verified.status,"FINALIZED_SUCCESS");assert.equal(verified.confirmations,"13");
});
test("receipt verifier rejects pending transaction receipts",async()=>{
 const hash="0x"+"a".repeat(64);
 const rpc:RpcTransport=async(method)=>{if(method==="eth_chainId")return "0x1237";if(method==="eth_getTransactionReceipt")return null;if(method==="eth_getTransactionByHash")return {};if(method==="eth_getBlockByNumber")return {number:"0x70",hash:"0x"+"c".repeat(64),timestamp:"0x1"};throw Error("unexpected");};
 await assert.rejects(createExecutionReceiptVerifier(rpc,treasury).verify({transactionHash:hash,request}),/receipt is not yet available/);
});


test("MetaMask-compatible EVM adapter does not mark ambiguous provider errors failed",async()=>{
 let failed=0;
 const j:ExecutionJournal={
  async reserve(){return "RESERVED";},async markSubmitted(){},
  async markFailed(){failed++;}
 };
 const adapter=createEvmWalletExecutionAdapter({
  provider:{async request({method}){if(method==="eth_chainId")return "0x1237";if(method==="eth_accounts")return [treasury];if(method==="eth_sendTransaction")throw new Error("provider connection lost");throw Error("unexpected");}},
  getPolicy:async()=>policy,journal:j,treasuryAddress:treasury,now:()=>1000000
 });
 await assert.rejects(adapter.submit({...request,idempotencyKey:"abc-ambiguous-wallet-0001"}),/provider connection lost/);
 assert.equal(failed,0);
});

test("MetaMask-compatible EVM adapter marks an explicit EIP-1193 user rejection failed",async()=>{
 let failed=0;
 const j:ExecutionJournal={
  async reserve(){return "RESERVED";},async markSubmitted(){},
  async markFailed(_key,reason){failed++;assert.match(reason,/rejected/i);}
 };
 const rejected=Object.assign(new Error("User rejected the request"),{code:4001});
 const adapter=createEvmWalletExecutionAdapter({
  provider:{async request({method}){if(method==="eth_chainId")return "0x1237";if(method==="eth_accounts")return [treasury];if(method==="eth_sendTransaction")throw rejected;throw Error("unexpected");}},
  getPolicy:async()=>policy,journal:j,treasuryAddress:treasury,now:()=>1000000
 });
 await assert.rejects(adapter.submit({...request,idempotencyKey:"abc-user-reject-0001"}),/User rejected/);
 assert.equal(failed,1);
});


test("receipt verifier rejects transaction evidence that differs from the reserved request", async () => {
 const hash="0x"+"e".repeat(64), blockHash="0x"+"f".repeat(64);
 const usdg="0x5fc5360d0400a0fd4f2af552add042d716f1d168";
 const amount=1000000n;
 const payoutRequest:ExecutionRequest={...request,to:usdg,data:"0xa9059cbb"+target.slice(2).padStart(64,"0")+amount.toString(16).padStart(64,"0"),amountUsdGAtomic:amount};
 const topicAddress=(address:string)=>"0x"+address.slice(2).toLowerCase().padStart(64,"0");
 const transferTopic="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const receipt = {
    transactionHash: hash, transactionIndex: "0x0", blockNumber: "0x64", blockHash,
    status: "0x1", from: treasury, to: usdg, cumulativeGasUsed: "0x5208",
    gasUsed: "0x5208", effectiveGasPrice: "0x3b9aca00",
    logs: [{
      address: usdg,
      topics: [transferTopic, topicAddress(treasury), topicAddress(target)],
      data: "0x" + amount.toString(16).padStart(64, "0"),
    }],
  };
 const baseTx={hash,from:treasury,to:usdg,input:payoutRequest.data,value:"0x0",nonce:"0x7",chainId:"0x1237",gas:"0x3d090",maxFeePerGas:"0x3b9aca00"};
 const block={number:"0x64",hash:blockHash,timestamp:"0x6553f100"};
 const cases: Array<[string,Record<string,unknown>]>=[
  ["wrong sender",{...baseTx,from:target}],
  ["wrong recipient",{...baseTx,to:treasury}],
  ["wrong calldata",{...baseTx,input:"0xdeadbeef"}],
  ["nonzero value",{...baseTx,value:"0x1"}],
  ["wrong nonce",{...baseTx,nonce:"0x8"}],
  ["wrong chain",{...baseTx,chainId:"0x1"}],
  ["wrong gas limit",{...baseTx,gas:"0x3d091"}],
  ["fee above authorization",{...baseTx,maxFeePerGas:"0x77359401"}],
  ["missing chain evidence",(({chainId: _omit, ...rest})=>rest)(baseTx)],
 ];
 for (const [label,tx] of cases) {
  const rpc:RpcTransport=async(method,params)=>{
   if(method==="eth_chainId")return "0x1237";
   if(method==="eth_getTransactionReceipt")return receipt;
   if(method==="eth_getTransactionByHash")return tx;
   if(method==="eth_getBlockByNumber")return params[0]==="finalized"?{number:"0x70",hash:"0x"+"c".repeat(64),timestamp:"0x6553f200"}:block;
   throw Error("unexpected RPC "+method);
  };
  await assert.rejects(
   createExecutionReceiptVerifier(rpc,treasury).verify({transactionHash:hash,request:payoutRequest}),
   (error: unknown) => error instanceof Error,
   label,
  );
 }
});

test("MetaMask EIP-1193 provider can authorize treasury execution", async () => {
 const calls: string[] = [];
 const adapter = createEvmWalletExecutionAdapter({
  provider: { async request({ method }) {
   calls.push(method);
   if (method === "eth_chainId") return "0x1237";
   if (method === "eth_accounts") return [treasury];
   if (method === "eth_sendTransaction") return "0x" + "b".repeat(64);
   throw new Error("unexpected method");
  } },
  getPolicy: async () => policy, journal: journal(), treasuryAddress: treasury, now: () => 1000000
 });
 const result = await adapter.submit({ ...request, idempotencyKey: "abc-generic-evm-wallet-0001" });
 assert.equal(result.status, "SUBMITTED");
 assert.deepEqual(calls, ["eth_chainId", "eth_accounts", "eth_sendTransaction"]);
});


test("injected browser provider must identify itself as MetaMask", () => {
 const provider = { isMetaMask: true, async request() { return null; } };
 assert.equal(getInjectedMetaMaskProvider(provider), provider);
 assert.throws(
  () => getInjectedMetaMaskProvider({ async request() { return null; } }),
  /MetaMask Mobile or MetaMask extension provider is not available/
 );
});
