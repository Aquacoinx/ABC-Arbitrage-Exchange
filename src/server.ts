import { createServer } from "node:http";
import { Pool } from "pg";
import { createParticipantStatusHandler, createSupabaseAccessTokenVerifier } from "./application/participant-api.js";
import {
  createParticipantRegistrationHandler,
  createSupabaseParticipantIdentityVerifier,
} from "./application/participant-registration-api.js";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY must be configured");
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  host: process.env.PGHOST,
  port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
  user: process.env.PGUSER,
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE,
  max: 10,
});
const statusHandler = createParticipantStatusHandler(
  pool,
  createSupabaseAccessTokenVerifier(supabaseUrl, supabaseAnonKey),
);
const registrationHandler = createParticipantRegistrationHandler(
  pool,
  createSupabaseParticipantIdentityVerifier(supabaseUrl, supabaseAnonKey),
);

const server = createServer(async (incoming, outgoing) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const host = incoming.headers.host ?? "localhost";
  const url = "http://" + host + (incoming.url ?? "/");
  let body: string | undefined;
  if (incoming.method === "POST" && new URL(url).pathname === "/api/participant/register") {
    const declaredLength = Number(incoming.headers["content-length"] ?? 0);
    if (declaredLength > 8_192) {
      outgoing.writeHead(413, { "content-type": "application/json", "cache-control": "no-store" });
      outgoing.end(JSON.stringify({ error: "REQUEST_TOO_LARGE" }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of incoming) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > 8_192) {
        outgoing.writeHead(413, { "content-type": "application/json", "cache-control": "no-store" });
        outgoing.end(JSON.stringify({ error: "REQUEST_TOO_LARGE" }));
        return;
      }
      chunks.push(buffer);
    }
    body = Buffer.concat(chunks).toString("utf8");
  }
  const request = new Request(url, {
    method: incoming.method ?? "GET",
    headers,
    ...(body === undefined ? {} : { body }),
  });
  const path = new URL(url).pathname;
  const response = path === "/api/participant/status"
    ? await statusHandler(request)
    : path === "/api/participant/register"
      ? await registrationHandler(request)
      : new Response(JSON.stringify({ error: "NOT_FOUND" }), {
          status: 404, headers: { "content-type": "application/json" },
        });
  outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, "0.0.0.0");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => { void pool.end().finally(() => process.exit(0)); });
  });
}
