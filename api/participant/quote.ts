import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

/**
 * Authenticated quote boundary. The trusted market provider and market identity
 * are intentionally unset, so valid requests fail closed with HTTP 503.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleVercelParticipantEndpoint("quote", req, res);
}
