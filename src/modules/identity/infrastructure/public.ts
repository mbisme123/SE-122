import type { PoolClient } from "pg";
import type { RequestContext } from "../../../contracts/identity.ts";

export type AuthenticatedSessionTimestamps = {
  createdAt: Date;
  expiresAt: Date;
  lastSeenAt: Date;
};

export async function lockAuthenticatedSessionForShare(
  client: Pick<PoolClient, "query">,
  sessionBindingHash: string,
  actorId: string,
): Promise<AuthenticatedSessionTimestamps | null> {
  const res = await client.query<AuthenticatedSessionTimestamps>(
    `SELECT s.created_at AS "createdAt",
            s.expires_at AS "expiresAt",
            s.last_seen_at AS "lastSeenAt"
     FROM public.auth_sessions s
     WHERE s.token_hash = $1
       AND s.user_id = $2
       AND s.status = 'authenticated'
     FOR SHARE OF s`,
    [sessionBindingHash, actorId],
  );
  return res.rows[0] ?? null;
}

export async function verifyReadActorSession(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
  at: Date,
): Promise<"ok" | "unauthenticated" | "forbidden"> {
  const {
    rows: [actor],
  } = await client.query<{ role: string }>(
    `SELECT u.role
     FROM public.auth_sessions s
     JOIN public.users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.user_id = $2
       AND s.status = 'authenticated' AND u.active
       AND s.created_at <= $3 AND s.expires_at > $3
       AND s.last_seen_at > $3 - interval '30 minutes'`,
    [ctx.sessionBindingHash, ctx.actor.id, at],
  );
  if (!actor) return "unauthenticated";
  if (actor.role !== ctx.actor.role) return "forbidden";
  return "ok";
}

export async function findUserIdByOidcIdentity(
  client: Pick<PoolClient, "query">,
  issuer: string,
  subject: string,
): Promise<string | null> {
  const res = await client.query<{ id: string }>(
    `SELECT id
     FROM public.users
     WHERE issuer = $1
       AND subject = $2`,
    [issuer, subject],
  );
  return res.rows[0]?.id ?? null;
}

export type LockedUserRow = {
  id: string;
  role: string;
  active: boolean;
};

export async function lockUsersForShare(
  client: Pick<PoolClient, "query">,
  userIds: readonly string[],
): Promise<LockedUserRow[]> {
  const ids = Array.from(new Set(userIds)).sort();
  if (ids.length === 0) return [];
  const res = await client.query<LockedUserRow>(
    `SELECT id, role, active
     FROM public.users
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC
     FOR SHARE`,
    [ids],
  );
  return res.rows;
}
