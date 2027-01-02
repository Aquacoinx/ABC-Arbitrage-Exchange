import test from "node:test";
import assert from "node:assert/strict";
import { verifyLiveOperationsLiquidity } from "./referral-liquidity-guard.js";
import type { SqlPool } from "./quote-issuer.js";

const token="0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const wallet="0x7d2fdbd9d99287c866f97fa161469ce828f52dfa";
function fixture(balance: bigint, accounted: string | null = "5000000") {
  let queryText="";
  const pool={
    connect:async()=>({
      query:async(sql:string)=>{
        queryText=sql;
        return {rows:accounted===null?[]:[{accounted}],rowCount:accounted===null?0:1};
      },
      release:()=>{},
    }),
  } as unknown as SqlPool;
  const rpc=async(method:string,params:readonly unknown[]=[]):Promise<unknown>=>{
    if(method==="eth_chainId")return "0x1237";
    if(method==="eth_call"){
      const call=params[0] as {to:string;data:string};
      assert.equal(call.to,token);
      assert.equal(call.data,"0x70a08231"+wallet.slice(2).padStart(64,"0"));
      return "0x"+balance.toString(16).padStart(64,"0");
    }
    throw new Error("unexpected RPC");
  };
  return {pool,rpc,queryText:()=>queryText};
}
const input=(f:ReturnType<typeof fixture>)=>({
 pool:f.pool,rpc:f.rpc as never,expectedChainId:4663n,quoteAssetAddress:token,centralWallet:wallet,
});

test("referral liquidity requires the operations allocation and reserved manual payouts to be covered",async()=>{
 const f=fixture(5_000_000n);
 assert.equal(await verifyLiveOperationsLiquidity(input(f)),true);
 assert.match(f.queryText(),/operations_retained_usdg/);
 assert.match(f.queryText(),/RESERVED_FOR_MANUAL_PAYOUT/);
 assert.doesNotMatch(f.queryText(),/buyback_available_usdg|buyback_committed_usdg/);
});

test("referral liquidity fails closed when live USDG is below operations liabilities",async()=>{
 const f=fixture(4_999_999n);
 assert.equal(await verifyLiveOperationsLiquidity(input(f)),false);
});

test("referral liquidity fails closed when treasury state is missing",async()=>{
 const f=fixture(5_000_000n,null);
 assert.equal(await verifyLiveOperationsLiquidity(input(f)),false);
});

test("referral liquidity fails closed on wrong chain",async()=>{
 const f=fixture(5_000_000n);
 const rpc=async(method:string,params:readonly unknown[]=[]):Promise<unknown>=>{
   if(method==="eth_chainId")return "0x1";
   return f.rpc(method,params);
 };
 assert.equal(await verifyLiveOperationsLiquidity({...input(f),rpc:rpc as never}),false);
});

test("referral liquidity fails closed on RPC errors",async()=>{
 const f=fixture(5_000_000n);
 const rpc=async()=>{throw new Error("RPC unavailable");};
 assert.equal(await verifyLiveOperationsLiquidity({...input(f),rpc:rpc as never}),false);
});
