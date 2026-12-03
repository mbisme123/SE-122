import { createHash, randomBytes, randomUUID } from "node:crypto";
import type {
  OidcRequest,
  RequestContext,
  Role,
  VerifiedIdentity,
} from "../contracts/identity.ts";
import { getPool } from "./db/pool.ts";
import { connectBeforeDeadline } from "./db/deadline.ts";

const MINUTE = 60_000;
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const validToken = (token: string) =>
  typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

function validNow(now: Date): void {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new Error("Invalid time");
}

function text(value: string, max: number): boolean {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    !value.includes("\0")
  );
}

export async function beginAuthentication(
  request: OidcRequest,
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  validNow(now);
  if (
    !request ||
    !text(request.state, 512) ||
    !text(request.nonce, 512) ||
    typeof request.codeVerifier !== "string" ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(request.codeVerifier)
  )
    throw new Error("Invalid OIDC request");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + 5 * MINUTE);
  await purgeExpiredSessions(now);
  await getPool().query(
    `INSERT INTO public.auth_sessions
    (token_hash, handshake_hash, status, oidc_request, created_at, last_seen_at, expires_at)
    VALUES ($1, $1, 'pending_auth', $2, $3, $3, $4)`,
    [
      hash(token),
      JSON.stringify({
        state: request.state,
        nonce: request.nonce,
        codeVerifier: request.codeVerifier,
      }),
      now,
      expiresAt,
    ],
  );
  return { token, expiresAt };
}

export async function consumeAuthentication(
  token: string,
  now: Date,
): Promise<OidcRequest | null> {
  validNow(now);
  if (!validToken(token)) return null;
  const { rows } = await getPool().query<{
    oidc_request: OidcRequest;
    valid: boolean;
  }>(
    `UPDATE public.auth_sessions SET auth_claimed = true
     WHERE token_hash = $1 AND status = 'pending_auth' AND auth_claimed = false
     RETURNING oidc_request, (created_at <= $2 AND expires_at > $2) AS valid`,
    [hash(token), now],
  );
  return rows[0]?.valid ? rows[0].oidc_request : null;
}

// The OIDC adapter must verify issuer, subject, nonce and PKCE before calling this.
export async function completeAuthentication(
  pendingToken: string,
  identity: VerifiedIdentity,
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  validNow(now);
  if (!validToken(pendingToken))
    throw new Error("Invalid authentication claim");
  if (
    !identity ||
    !text(identity.issuer, 2048) ||
    !text(identity.subject, 255) ||
    !text(identity.displayName, 200)
  )
    throw new Error("Invalid identity");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + 8 * 60 * MINUTE);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const claim = await client.query(
      `SELECT 1 FROM public.auth_sessions WHERE handshake_hash = $1 AND token_hash = $1
       AND status = 'pending_auth' AND auth_claimed = true AND created_at <= $2 AND expires_at > $2 FOR UPDATE`,
      [hash(pendingToken), now],
    );
    if (!claim.rowCount) throw new Error("Invalid authentication claim");
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, created_at)
      VALUES ($1, $2, $3, $4) ON CONFLICT (issuer, subject)
      DO UPDATE SET display_name = EXCLUDED.display_name WHERE users.active = true RETURNING id`,
      [identity.issuer, identity.subject, identity.displayName, now],
    );
    if (!rows[0]) throw new Error("Inactive identity");
    await client.query(
      `UPDATE public.auth_sessions SET token_hash = $1, status = 'authenticated', user_id = $2,
       oidc_request = NULL, created_at = $3, last_seen_at = $3, expires_at = $4 WHERE handshake_hash = $5`,
      [hash(token), rows[0].id, now, expiresAt, hash(pendingToken)],
    );
    await client.query("COMMIT");
    return { token, expiresAt };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function resolveSession(
  token: string,
  now: Date,
): Promise<RequestContext | null> {
  validNow(now);
  if (!validToken(token)) return null;
  const sessionBindingHash = hash(token);
  const { rows } = await getPool().query<{ id: string; role: Role }>(
    `UPDATE public.auth_sessions AS s
    SET last_seen_at = GREATEST(s.last_seen_at, $2) FROM public.users AS u
    WHERE s.token_hash = $1 AND s.status = 'authenticated' AND s.user_id = u.id AND u.active = true
      AND s.created_at <= $2 AND s.expires_at > $2 AND s.last_seen_at > $2 - interval '30 minutes'
    RETURNING u.id, u.role`,
    [sessionBindingHash, now],
  );
  return rows[0]
    ? { actor: rows[0], sessionBindingHash, requestId: randomUUID(), now }
    : null;
}

export async function verifySessionReadOnly(
  token: string,
  now: Date,
): Promise<RequestContext | null> {
  validNow(now);
  if (!validToken(token)) return null;
  const sessionBindingHash = hash(token);
  const { rows } = await getPool().query<{ id: string; role: Role }>(
    `SELECT u.id, u.role
     FROM public.auth_sessions s JOIN public.users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.status = 'authenticated' AND u.active
       AND s.created_at <= $2 AND s.expires_at > $2
       AND s.last_seen_at > $2 - interval '30 minutes'`,
    [sessionBindingHash, now],
  );
  return rows[0]
    ? { actor: rows[0], sessionBindingHash, requestId: randomUUID(), now }
    : null;
}

export async function touchSessionNonBlocking(
  sessionBindingHash: string,
  now: Date,
): Promise<void> {
  const client = await connectBeforeDeadline(
    getPool(),
    AbortSignal.timeout(500),
  ).catch(() => undefined);
  if (!client) return;
  let inTx = false;
  let destroy = false;
  try {
    await client.query("BEGIN");
    inTx = true;
    await client.query("SET LOCAL statement_timeout = '500ms'");
    await client.query(
      `UPDATE public.auth_sessions
       SET last_seen_at = GREATEST(last_seen_at, $2)
       WHERE token_hash = (
         SELECT token_hash FROM public.auth_sessions
         WHERE token_hash = $1 AND status = 'authenticated'
           AND expires_at > $2 AND last_seen_at > $2 - interval '30 minutes'
         FOR UPDATE SKIP LOCKED
       )`,
      [sessionBindingHash, now],
    );
    await client.query("COMMIT");
  } catch {
    if (inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroy = true;
      });
    }
  } finally {
    client.release(destroy);
  }
}

export async function getCurrentUser(
  ctx: RequestContext,
): Promise<{ id: string; displayName: string; role: Role }> {
  const { rows } = await getPool().query<{
    id: string;
    displayName: string;
    role: Role;
  }>(
    `SELECT u.id, u.display_name AS "displayName", u.role
    FROM public.users u JOIN public.auth_sessions s ON s.user_id = u.id
    WHERE u.id = $1 AND u.active = true AND s.token_hash = $2 AND s.status = 'authenticated'
      AND s.created_at <= $3 AND s.expires_at > $3 AND s.last_seen_at > $3 - interval '30 minutes'`,
    [ctx.actor.id, ctx.sessionBindingHash, ctx.now],
  );
  if (!rows[0]) throw new Error("Unauthenticated");
  return rows[0];
}

export async function revokeSession(token: string): Promise<void> {
  if (validToken(token))
    await getPool().query(
      // The immutable handshake hash still matches after completion rotates the cookie token.
      "DELETE FROM public.auth_sessions WHERE token_hash = $1 OR handshake_hash = $1",
      [hash(token)],
    );
}

export async function purgeExpiredSessions(now: Date): Promise<number> {
  validNow(now);
  const result = await getPool().query(
    `DELETE FROM public.auth_sessions
    WHERE expires_at <= $1 OR (status = 'authenticated' AND last_seen_at <= $1 - interval '30 minutes')`,
    [now],
  );
  return result.rowCount ?? 0;
}

export function requireRole(ctx: RequestContext, role: Role): void {
  if (ctx.actor.role !== role) throw new Error("Forbidden");
}
