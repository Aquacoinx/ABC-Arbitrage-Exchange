import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

/** Daily treasury maintenance; releases only safely expired quotes and performs a read-only reconciliation. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await handleVercelParticipantEndpoint("treasury-maintenance", req, res);
}
