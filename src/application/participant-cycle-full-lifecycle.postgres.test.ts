import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createParticipantCycleHandler } from "./participant-cycle-api.js";
import { createTreasurySettlementOperatorHandler } from "./settlement-api.js";
import { ABC_PONS_V4_MARKET as market } from "./abc-pons-v4-market.js";
import type { QuoteMarketConfiguration, TrustedCycleQuoteEvidence } from "./participant-quote-api.js";

const pool = new Pool({
  host: process.env.PGHOST ?? "localhost",
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "abc_test",
  password: process.env.PGPASSWORD ?? "abc_test",
  database: process.env.PGDATABASE ?? "abc_test",
  max: 4,
});
test.after(async () => { await pool.end(); });
const hash = () => "0x" + randomBytes(32).toString("hex");
const config: QuoteMarketConfiguration = {
  chainId: market.chainId,
  protocolVersion: "UNISWAP_V4_PONS_HOOK",
  poolType: "UNISWAP_V4_SINGLETON",
  tokenAddress: market.tokenAddress,
  poolAddress: market.poolManagerAddress,
  poolId: market.poolId,
  hookAddress: market.hookAddress,
  quoteAssetAddress: market.quoteAssetAddress,
  tokenDecimals: 18,
  quoteAssetDecimals: 6,
};

test("participant purchase, quote, ABC return and treasury payout finalize one verified cycle end-to-end", async () => {
  const participantWallet = "0x" + randomBytes(20).toString("hex");
  const referrerWallet = "0x" + randomBytes(20).toString("hex");
  const participantAuthId = randomUUID();
  const operatorAuthId = randomUUID();
  const purchaseTxHash = hash();
  const feeReceiptTxHash = hash();
  const returnTxHash = hash();
  const payoutTxHash = hash();
  const journalId = randomUUID();
  let idempotencyKey = "";
  const principal = 50_000_000n;
  const abcAmount = 10n ** 18n;
  const purchaseExecutionCost = 10_000n;
  const returnExecutionCost = 10_000n;
  const payoutExecutionCost = 30_000n;
  const executionReserve = 100_000n;
  const treasuryBefore = (await pool.query<{
    creator_fees_received_usdg: string; buyback_available_usdg: string;
    buyback_committed_usdg: string; buyback_spent_usdg: string; operations_retained_usdg: string;
    buyback_accrued_committed_usdg: string; buyback_accrued_spent_usdg: string;
  }>(`SELECT creator_fees_received_usdg::text,buyback_available_usdg::text,
             buyback_committed_usdg::text,buyback_spent_usdg::text,operations_retained_usdg::text,
             buyback_accrued_committed_usdg::text,buyback_accrued_spent_usdg::text
        FROM abc_private.treasury_state WHERE singleton=true`)).rows[0];
  assert.ok(treasuryBefore);
  let participantTraderId: string | null = null;
  let referrerTraderId: string | null = null;
  let operatorTraderId: string | null = null;
  let cycleId: string | null = null;
  try {
    const referrer = await pool.query<{id:string}>(
      "INSERT INTO abc_private.traders(wallet_address) VALUES ($1) RETURNING id",[referrerWallet],
    );
    referrerTraderId = referrer.rows[0]!.id;
    const participant = await pool.query<{id:string}>(
      "INSERT INTO abc_private.traders(auth_user_id,wallet_address,referred_by_trader_id,status) VALUES ($1,$2,$3,'ACTIVE') RETURNING id",
      [participantAuthId,participantWallet,referrerTraderId],
    );
    participantTraderId = participant.rows[0]!.id;
    const operator = await pool.query<{id:string}>(
      "INSERT INTO abc_private.traders(auth_user_id,wallet_address,status) VALUES ($1,$2,'ACTIVE') RETURNING id",
      [operatorAuthId,market.centralWallet.toLowerCase()],
    );
    operatorTraderId = operator.rows[0]!.id;
    await pool.query(
      `UPDATE abc_private.treasury_state
          SET creator_fees_received_usdg=65000000,buyback_available_usdg=100000000,
              buyback_committed_usdg=0,buyback_spent_usdg=0,operations_retained_usdg=13000000,
              buyback_accrued_committed_usdg=0,buyback_accrued_spent_usdg=0,
              updated_at=clock_timestamp() WHERE singleton=true`,
    );
    await pool.query(
      `INSERT INTO abc_private.creator_fee_receipts
         (chain_id,transaction_hash,log_index,recipient_wallet,fee_bps,total_fee_bps,
          pons_protocol_fee_bps,gross_trade_usdg_atomic,amount_usdg_atomic,eligible_abc_trade,finalized,block_number)
       VALUES ('4663',$1,0,$2,270,300,30,2407407407,65000000,true,true,1)`,
      [feeReceiptTxHash,market.centralWallet.toLowerCase()],
    );

    const now = Date.now();
    const verifier = {
      verifyParticipantPurchase: async (input: { participantWallet: string; purchaseTxHash: string; maximumPurchaseCostUsdGAtomic: bigint }) => {
        assert.equal(input.participantWallet.toLowerCase(),participantWallet.toLowerCase());
        assert.equal(input.purchaseTxHash,purchaseTxHash);
        assert.equal(input.maximumPurchaseCostUsdGAtomic,100_000_000n);
        return {
          purchaseTxHash,purchaseSwapLogIndex:1,purchaseAbcLogIndex:3,purchaseUsdGLogIndices:[4],
          purchaseCostUsdGAtomic:principal,abcAcquiredAtomic:abcAmount,
          purchaseGasCostWei:1_000_000n,purchaseExecutionCostUsdGAtomic:purchaseExecutionCost,
          purchaseBlockNumber:100n,purchaseBlockTimestamp:Math.floor(now/1000)-3*60*60,
        };
      },
      verifyParticipantReturn: async (input: {participantWallet:string;purchaseTxHash:string;abcQuantityAtomic:bigint;returnTxHash:string}) => {
        assert.equal(input.participantWallet.toLowerCase(),participantWallet.toLowerCase());
        assert.equal(input.purchaseTxHash,purchaseTxHash);
        assert.equal(input.abcQuantityAtomic,abcAmount);
        assert.equal(input.returnTxHash,returnTxHash);
        return {
          returnTxHash,returnLogIndex:5,abcReturnedAtomic:abcAmount,
          returnGasCostWei:1_000_000n,returnExecutionCostUsdGAtomic:returnExecutionCost,
          returnBlockNumber:200n,returnBlockTimestamp:Math.floor(now/1000),
        };
      },
      verifyTreasuryPayout: async (input: {
        participantWallet:string;minimumBlockNumber:bigint;participantTransferTxHash:string;
        buybackAmountUsdGAtomic:bigint;payoutTxHash:string;
      }) => {
        assert.equal(input.participantWallet.toLowerCase(),participantWallet.toLowerCase());
        assert.equal(input.minimumBlockNumber,200n);
        assert.equal(input.participantTransferTxHash,returnTxHash);
        assert.equal(input.buybackAmountUsdGAtomic,payoutAmount);
        assert.equal(input.payoutTxHash,payoutTxHash);
        return {
          payoutTxHash,payoutLogIndex:8,payoutAmountUsdGAtomic:payoutAmount,
          payoutGasCostWei:1_000_000n,payoutExecutionCostUsdGAtomic:payoutExecutionCost,
          payoutBlockNumber:201n,payoutBlockTimestamp:Math.floor(now/1000)+1,
        };
      },
    };
    const evidence: TrustedCycleQuoteEvidence = {
      source:"PONS_FAMILY",chainId:market.chainId,protocolVersion:config.protocolVersion,poolType:config.poolType,
      tokenAddress:market.tokenAddress,poolAddress:market.poolManagerAddress,poolId:market.poolId,
      hookAddress:market.hookAddress,quoteAssetAddress:market.quoteAssetAddress,
      tokenDecimals:18,quoteAssetDecimals:6,inputUsdGAtomic:principal,
      expectedAbcOutputAtomic:abcAmount,minimumAbcOutputAtomic:abcAmount*99n/100n,
      expectedUsdGReturnAtomic:49_000_000n,minimumUsdGReturnAtomic:48_000_000n,
      executionCostsUsdGAtomic:executionReserve,priceImpactBps:100n,
      availableDepthUsdGAtomic:principal*2n,treasuryBalanceUsdGAtomic:200_000_000n,
      observedAtMs:now-1_000,expiresAtMs:now+20_000,poolIdentityVerified:true,
      hookFeeConfiguration:{
        creatorTaxBps:200,protocolFeeShareBps:3000,hookFeeBps:100,creatorFeeBps:270,
        protocolFeeBps:30,buybackBurnBps:5000,maxInternalPriceImpactBps:300,
        buybackEnabled:false,buybackVestingSeconds:BigInt(market.expectedBuybackVestingSeconds),
      },
      executionCostEvidence:{safetyMultiplier:"2"},
    };
    const participantHandler = createParticipantCycleHandler({
      pool,
      verifyAccessToken:async(token)=>token==="participant-test"?{id:participantAuthId}:null,
      verifier:verifier as never,
      provider:{readCycleEvidence:async()=>evidence},
      configuration:config,
      quoteEnabled:true,
      purchaseEnabled:true,
      returnEnabled:true,
      now:()=>now,
    });
    const callParticipant = (body:Record<string,unknown>) => participantHandler(new Request("https://abc.test/api/participant/cycle",{
      method:"POST",headers:{authorization:"Bearer participant-test","content-type":"application/json"},body:JSON.stringify(body),
    }));

    const purchaseResponse = await callParticipant({action:"purchase",purchaseTxHash});
    const purchaseBody = await purchaseResponse.json() as Record<string,unknown>;
    assert.equal(purchaseResponse.status,200);
    assert.equal(purchaseBody.status,"PURCHASE_VERIFIED");
    cycleId = String(purchaseBody.cycleId);
    assert.ok(cycleId);
    idempotencyKey = "abc-payout:" + cycleId + ":integration:" + randomUUID();

    const quoteResponse = await callParticipant({action:"quote",cycleId,waitBand:"1_6_HOURS"});
    const quoteBody = await quoteResponse.json() as Record<string,unknown>;
    assert.equal(quoteResponse.status,200);
    assert.equal(quoteBody.status,"RETURN_QUOTED");
    assert.equal(quoteBody.waitBand,"1–6 hours");
    const payoutAmount = BigInt(String(quoteBody.totalPayoutUsdGAtomic));
    assert.ok(payoutAmount > principal);
    const cycleAfterQuote = (await pool.query<{reserved:string;status:string}>(
      "SELECT reserved_usdg_atomic::text AS reserved,status FROM abc_private.participant_cycles WHERE id=$1",[cycleId],
    )).rows[0]!;
    assert.equal(cycleAfterQuote.status,"RETURN_QUOTED");
    const reserved = BigInt(cycleAfterQuote.reserved);

    const returnResponse = await callParticipant({action:"return",cycleId,returnTxHash});
    const returnBody = await returnResponse.json() as Record<string,unknown>;
    assert.equal(returnResponse.status,200);
    assert.equal(returnBody.status,"PAYOUT_QUEUED");
    assert.equal(returnBody.cycleId,cycleId);

    const expectedTransferData = "0xa9059cbb" +
      participantWallet.slice(2).toLowerCase().padStart(64,"0") +
      payoutAmount.toString(16).padStart(64,"0");
    const requestPayload = {
      chainId:4663,to:market.quoteAssetAddress,data:expectedTransferData,valueWei:"0",
      gasLimit:"65000",maxFeePerGasWei:"1000000000",nonce:"1",
      amountUsdGAtomic:payoutAmount.toString(),expiresAtMs:Date.now()+60_000,idempotencyKey,
    };
    await pool.query(
      `INSERT INTO abc_private.execution_journal
         (id,idempotency_key,request_hash,status,transaction_hash,submitted_at,request_payload)
       VALUES ($1,$2,$3,'SUBMITTED',$4,clock_timestamp(),$5::jsonb)`,
      [journalId,idempotencyKey,"b".repeat(64),payoutTxHash,JSON.stringify(requestPayload)],
    );
    await pool.query(
      `INSERT INTO abc_private.execution_receipt_reconciliations
         (execution_journal_id,transaction_hash,receipt_evidence)
       VALUES ($1,$2,$3::jsonb)`,
      [journalId,payoutTxHash,JSON.stringify({status:"FINALIZED_SUCCESS",transactionHash:payoutTxHash,chainId:"4663"})],
    );

    const operatorHandler = createTreasurySettlementOperatorHandler({
      pool,verifier:verifier as never,rpc:null,
      verifyIdentity:async(token)=>token==="operator-test"
        ?{id:operatorAuthId,walletAddress:market.centralWallet}:null,
    });
    const settlementResponse = await operatorHandler(new Request("https://abc.test/api/treasury/settlements",{
      method:"POST",headers:{authorization:"Bearer operator-test","content-type":"application/json"},
      body:JSON.stringify({quoteId:cycleId,payoutTxHash}),
    }));
    const settlementBody = await settlementResponse.json() as Record<string,unknown>;
    assert.equal(settlementResponse.status,200);
    assert.equal(settlementBody.status,"SETTLED");
    assert.equal(settlementBody.cycleId,cycleId);
    const actualSpent = payoutAmount+payoutExecutionCost;
    const realized = payoutAmount-principal-purchaseExecutionCost-returnExecutionCost-payoutExecutionCost;
    assert.equal(settlementBody.actualSpentUsdGAtomic,actualSpent.toString());
    assert.equal(settlementBody.realizedReturnUsdGAtomic,realized.toString());
    const saved = await pool.query<{
      status:string;payout_tx_hash:string;actual_payout_usdg_atomic:string;reserved_usdg_atomic:string|null;
    }>(
      "SELECT status,payout_tx_hash,actual_payout_usdg_atomic::text,reserved_usdg_atomic::text FROM abc_private.participant_cycles WHERE id=$1",
      [cycleId],
    );
    assert.equal(saved.rows[0]?.status,"SETTLED");
    assert.equal(saved.rows[0]?.payout_tx_hash,payoutTxHash);
    assert.equal(saved.rows[0]?.actual_payout_usdg_atomic,payoutAmount.toString());
    assert.equal(saved.rows[0]?.reserved_usdg_atomic,null);
    const referral = await pool.query<{reward:string;ledger:string}>(
      `SELECT (SELECT reward_usdg_atomic::text FROM abc_private.referral_rewards WHERE participant_cycle_id=$1) AS reward,
              (SELECT COALESCE(sum(delta_usdg_atomic),0)::text FROM abc_private.referral_ledger WHERE referrer_trader_id=$2) AS ledger`,
      [cycleId,referrerTraderId],
    );
    assert.equal(referral.rows[0]?.reward,(realized/10n).toString());
    assert.equal(referral.rows[0]?.ledger,(realized/10n).toString());
    const ledger = await pool.query<{account:string;delta:string}>(
      "SELECT account,delta_usdg_atomic::text AS delta FROM abc_private.treasury_ledger WHERE reference_id=$1 ORDER BY account",
      [cycleId],
    );
    assert.equal(ledger.rows.length,3);
    const committed = ledger.rows.filter(row=>row.account==="BUYBACK_ACCRUED_COMMITTED").reduce((s,row)=>s+BigInt(row.delta),0n);
    const spent = ledger.rows.filter(row=>row.account==="BUYBACK_ACCRUED_SPENT").reduce((s,row)=>s+BigInt(row.delta),0n);
    assert.equal(committed,0n);
    assert.equal(spent,actualSpent);
    assert.ok(reserved>=actualSpent);
  } finally {
    await pool.query("DELETE FROM abc_private.execution_receipt_reconciliations WHERE execution_journal_id=$1",[journalId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.execution_journal WHERE id=$1",[journalId]).catch(()=>{});
    await pool.query("DELETE FROM abc_private.creator_fee_receipts WHERE transaction_hash=$1",[feeReceiptTxHash]).catch(()=>{});
    if(cycleId){
      await pool.query("DELETE FROM abc_private.treasury_ledger WHERE reference_id=$1",[cycleId]).catch(()=>{});
      await pool.query("DELETE FROM abc_private.referral_ledger WHERE referrer_trader_id=$1",[referrerTraderId]).catch(()=>{});
      await pool.query("DELETE FROM abc_private.referral_rewards WHERE participant_cycle_id=$1",[cycleId]).catch(()=>{});
      await pool.query("DELETE FROM abc_private.participant_cycles WHERE id=$1",[cycleId]).catch(()=>{});
    }
    if(participantTraderId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[participantTraderId]).catch(()=>{});
    if(referrerTraderId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[referrerTraderId]).catch(()=>{});
    if(operatorTraderId) await pool.query("DELETE FROM abc_private.traders WHERE id=$1",[operatorTraderId]).catch(()=>{});
    await pool.query(
      `UPDATE abc_private.treasury_state
          SET creator_fees_received_usdg=$1,buyback_available_usdg=$2,buyback_committed_usdg=$3,
              buyback_spent_usdg=$4,operations_retained_usdg=$5,
              buyback_accrued_committed_usdg=$6,buyback_accrued_spent_usdg=$7,updated_at=clock_timestamp()
        WHERE singleton=true`,
      [treasuryBefore.creator_fees_received_usdg,treasuryBefore.buyback_available_usdg,
       treasuryBefore.buyback_committed_usdg,treasuryBefore.buyback_spent_usdg,treasuryBefore.operations_retained_usdg,
       treasuryBefore.buyback_accrued_committed_usdg,treasuryBefore.buyback_accrued_spent_usdg],
    );
  }
});
