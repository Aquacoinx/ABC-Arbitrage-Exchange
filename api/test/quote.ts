import type { IncomingMessage, ServerResponse } from "node:http";
import { createSyntheticQuoteRehearsalHandler } from "../../src/application/synthetic-quote-rehearsal.js";

/** Preview/local rehearsal route. It is intentionally unavailable on production deployments. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "TEST_ENDPOINT_DISABLED_IN_PRODUCTION" }));
    return;
  }
  try {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(", "));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += part.length;
      if (size > 4096) {
        res.writeHead(413, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "REQUEST_TOO_LARGE" }));
        return;
      }
      chunks.push(part);
    }
    const request = new Request("http://localhost" + (req.url ?? "/"), {
      method: req.method ?? "GET",
      headers,
      ...(chunks.length ? { body: Buffer.concat(chunks).toString("utf8") } : {}),
    });
    const response = await createSyntheticQuoteRehearsalHandler()(request);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: "TEST_REHEARSAL_UNAVAILABLE" }));
  }
}
