import { Pool } from "pg";
import {
  createParticipantStatusHandler,
  createSupabaseAccessTokenVerifier,
} from "../../src/application/participant-api.js";

interface VercelRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
}
interface VercelResponse {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: string | Uint8Array): void;
}

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY must be configured");
}

// Reuse the pool across warm serverless invocations. Keep the per-instance
// connection count low so concurrent preview instances do not exhaust Postgres.
const pool = new Pool({
  ...(process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
        host: process.env.PGHOST,
        port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
        user: process.env.PGUSER,
        password: process.env.PGPASSWORD,
        database: process.env.PGDATABASE,
      }),
  max: 2,
  idleTimeoutMillis: 5_000,
  connectionTimeoutMillis: 5_000,
  allowExitOnIdle: true,
});

const handleStatus = createParticipantStatusHandler(
  pool,
  createSupabaseAccessTokenVerifier(supabaseUrl, supabaseAnonKey),
);

export default async function participantStatus(
  incoming: VercelRequest,
  outgoing: VercelResponse,
): Promise<void> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }

  const host = headers.get("host") ?? "localhost";
  const url = new URL(incoming.url ?? "/api/participant/status", `https://${host}`);
  const request = new Request(url, {
    method: incoming.method ?? "GET",
    headers,
  });

  try {
    const response = await handleStatus(request);
    outgoing.statusCode = response.status;
    response.headers.forEach((value, name) => outgoing.setHeader(name, value));
    outgoing.end(new Uint8Array(await response.arrayBuffer()));
  } catch {
    outgoing.statusCode = 503;
    outgoing.setHeader("content-type", "application/json; charset=utf-8");
    outgoing.setHeader("cache-control", "private, no-store");
    outgoing.end(JSON.stringify({ error: "PARTICIPANT_STATUS_TEMPORARILY_UNAVAILABLE" }));
  }
}
