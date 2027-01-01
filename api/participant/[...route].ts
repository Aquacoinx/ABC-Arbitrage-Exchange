import type { IncomingMessage, ServerResponse } from "node:http";
import { handleVercelParticipantEndpoint } from "../../src/application/vercel-runtime.js";

const endpoints = {
  quote: "quote",
  consent: "consent",
  register: "register",
  settlement: "settlement",
  status: "status",
  referrals: "referrals",
} as const;

/** Consolidated participant API route to stay within Vercel Hobby function limits. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  const action = pathname.split("/").filter(Boolean).at(-1) ?? "";
  const endpoint = endpoints[action as keyof typeof endpoints];
  if (!endpoint) {
    res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "PARTICIPANT_ENDPOINT_NOT_FOUND" }));
    return;
  }
  await handleVercelParticipantEndpoint(endpoint, req, res);
}
