import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

/**
 * Authenticated quote boundary. The trusted Pons v4 provider and market identity
 * are injected server-side; issuance fails closed unless the RPC and bounded
 * quote policy are configured and verified. This endpoint never signs or broadcasts.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleVercelParticipantEndpoint("quote", req, res);
}
