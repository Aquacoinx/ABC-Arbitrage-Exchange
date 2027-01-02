import type { IncomingMessage, ServerResponse } from "node:http";

/** Legacy USDG participant-payout endpoint retired; participant returns are ABC-native. */
export default async function handler(_request: IncomingMessage, response: ServerResponse): Promise<void> {
  response.writeHead(410, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify({ error: "LEGACY_USDG_PARTICIPANT_SETTLEMENT_RETIRED", settlementAsset: "ABC" }));
}
