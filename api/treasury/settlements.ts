import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  return handleVercelParticipantEndpoint("treasury-settlements", request, response);
}
