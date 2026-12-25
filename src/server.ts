import { createServer } from "node:http";
import { Pool } from "pg";
import { createParticipantStatusHandler, createSupabaseAccessTokenVerifier } from "./application/participant-api.js";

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
const handler = createParticipantStatusHandler(
  pool,
  createSupabaseAccessTokenVerifier(supabaseUrl, supabaseAnonKey),
);

const server = createServer(async (incoming, outgoing) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const host = incoming.headers.host ?? "localhost";
  const request = new Request("http://" + host + (incoming.url ?? "/"), {
    method: incoming.method ?? "GET",
    headers,
  });
  const response = request.url.endsWith("/api/participant/status")
    ? await handler(request)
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
