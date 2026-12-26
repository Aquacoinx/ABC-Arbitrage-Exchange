import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

/**
 * Secret-protected read-only Pons fee scan and finalized fee-escrow claim
 * reconciliation. It never signs or broadcasts transactions.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleVercelParticipantEndpoint("creator-fees", req, res);
}
