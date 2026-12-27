import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

/** Scheduled retry of referral accruals; never sends or signs a blockchain transaction. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleVercelParticipantEndpoint("referral-retry", req, res);
}
