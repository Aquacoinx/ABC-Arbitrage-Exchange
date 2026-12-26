import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

/**
 * Verifies participant purchase/transfer receipts and the later manual treasury
 * payout. This endpoint never signs or broadcasts transactions.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleVercelParticipantEndpoint("settlement", req, res);
}
