-- Persistent wallet-cap quote reservation.
-- Caller supplies wallet, amount and configured limit as psql variables.
-- The trader row lock serializes every quote attempt for this wallet.
BEGIN;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;

SELECT id AS trader_id
FROM abc_private.traders
WHERE wallet_address = lower(:'wallet')
  AND status = 'ACTIVE'
FOR UPDATE
\gset

-- Global lock order: trader row first, then singleton treasury row.
SELECT singleton AS treasury_locked
FROM abc_private.treasury_state
WHERE singleton = true
FOR UPDATE
\gset

SELECT id AS queue_entry_id
FROM abc_private.queue_entries
WHERE trader_id = :'trader_id'::uuid
ORDER BY enqueued_at, id
LIMIT 1
\gset

-- Use wall-clock time only after acquiring the wallet lock. now() is fixed at
-- transaction start and can be stale after waiting behind another transaction.
WITH parameters AS (
  SELECT clock_timestamp() AS now_at
),
usage AS (
  SELECT COALESCE(sum(q.purchase_cost_usdg_atomic), 0) AS used_usdg
  FROM abc_private.quotes q
  CROSS JOIN parameters p
  WHERE q.trader_id = :'trader_id'::uuid
    AND q.issued_at > p.now_at - interval '24 hours'
    AND q.issued_at <= p.now_at
    AND (
      q.status IN ('ACCEPTED', 'SETTLED')
      OR (q.status = 'ISSUED' AND q.expires_at > p.now_at)
    )
),
inserted AS (
  INSERT INTO abc_private.quotes (
    queue_entry_id, trader_id, status,
    purchase_cost_usdg_atomic, buyback_amount_usdg_atomic,
    abc_quantity_atomic, execution_costs_usdg_atomic,
    net_return_usdg_atomic, net_return_bps,
    issued_at, expires_at, analysis_evidence
  )
  SELECT
    :'queue_entry_id'::uuid, :'trader_id'::uuid, 'ISSUED',
    :'amount'::numeric, :'amount'::numeric,
    1, 0, 0, 0,
    p.now_at, p.now_at + interval '5 minutes', '{}'::jsonb
  FROM parameters p
  CROSS JOIN usage u
  CROSS JOIN abc_private.treasury_state t
  WHERE t.singleton = true
    AND :'amount'::numeric > 0
    AND :'wallet_limit'::numeric > 0
    AND :'buyback_amount'::numeric > 0
    AND u.used_usdg + :'amount'::numeric <= :'wallet_limit'::numeric
    AND t.buyback_available_usdg >= :'buyback_amount'::numeric
  RETURNING id, buyback_amount_usdg_atomic
),
reserved AS (
  UPDATE abc_private.treasury_state t
  SET buyback_available_usdg = t.buyback_available_usdg - i.buyback_amount_usdg_atomic,
      buyback_committed_usdg = t.buyback_committed_usdg + i.buyback_amount_usdg_atomic,
      updated_at = clock_timestamp()
  FROM inserted i
  WHERE t.singleton = true
  RETURNING i.id AS quote_id, i.buyback_amount_usdg_atomic
),
reservation AS (
  INSERT INTO abc_private.quote_reservations(quote_id, amount_usdg_atomic)
  SELECT quote_id, buyback_amount_usdg_atomic
  FROM reserved
  RETURNING quote_id, amount_usdg_atomic
),
journal AS (
  SELECT gen_random_uuid() AS journal_id
  FROM reservation
  LIMIT 1
),
ledger AS (
  INSERT INTO abc_private.treasury_ledger(
    journal_id, account, delta_usdg_atomic, event_type, reference_id, idempotency_key
  )
  SELECT
    j.journal_id, entry.account, entry.delta_usdg_atomic,
    'QUOTE_RESERVATION', r.quote_id,
    'quote-reservation:' || r.quote_id::text || ':' || entry.account
  FROM reservation r
  CROSS JOIN journal j
  CROSS JOIN LATERAL (
    VALUES
      ('BUYBACK_AVAILABLE'::text, -r.amount_usdg_atomic),
      ('BUYBACK_COMMITTED'::text, r.amount_usdg_atomic)
  ) AS entry(account, delta_usdg_atomic)
  RETURNING id
)
SELECT EXISTS (SELECT 1 FROM ledger) AS accepted;

COMMIT;
