import type { PoolClient } from "pg";
import type {
  Permission,
  RequestContext,
} from "../../../contracts/identity.ts";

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

export async function assertActiveStudentAdminInTx(
  client: PoolClient,
  actorId: string,
  sessionBindingHash: string,
  now: Date,
  permission: Permission = "students:manage",
): Promise<boolean> {
  const { rowCount } = await client.query(
    `SELECT 1
     FROM public.users u
     JOIN public.auth_sessions s ON s.user_id = u.id
     JOIN public.user_permissions up ON up.user_id = u.id
     WHERE u.id = $1
       AND u.active = true
       AND u.role = 'staff'
       AND up.permission = $4
       AND s.token_hash = $2
       AND s.status = 'authenticated'
       AND s.created_at <= $3
       AND s.expires_at > $3
       AND s.last_seen_at > $3 - interval '30 minutes'
     FOR SHARE OF u`,
    [actorId, sessionBindingHash, now, permission],
  );
  return (rowCount ?? 0) === 1;
}

export async function upsertProvisionedStudentUserInTx(
  client: PoolClient,
  input: {
    issuer: string;
    subject: string;
    displayName: string;
    now: Date;
    expectedRole?: "student" | "teacher";
  },
): Promise<{ userId: string } | { status: "role_mismatch" | "inactive" }> {
  const existing = await client.query<{
    id: string;
    role: string;
    active: boolean;
  }>(
    `SELECT id, role, active
     FROM public.users
     WHERE issuer = $1 AND subject = $2
     FOR UPDATE`,
    [input.issuer, input.subject],
  );
  if (existing.rows[0]) {
    if (!existing.rows[0].active) {
      return { status: "inactive" };
    }
    if (existing.rows[0].role !== (input.expectedRole ?? "student")) {
      return { status: "role_mismatch" };
    }
    const updated = await client.query<{ id: string }>(
      `UPDATE public.users
       SET display_name = $2
       WHERE id = $1
       RETURNING id`,
      [existing.rows[0].id, input.displayName],
    );
    return { userId: updated.rows[0].id };
  }

  const inserted = await client.query<{ id: string; role: string }>(
    `INSERT INTO public.users (issuer, subject, display_name, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (issuer, subject)
     DO UPDATE SET display_name = EXCLUDED.display_name
     WHERE users.active = true AND users.role = $5
     RETURNING id, role`,
    [
      input.issuer,
      input.subject,
      input.displayName,
      input.now,
      input.expectedRole ?? "student",
    ],
  );
  if (
    !inserted.rows[0] ||
    inserted.rows[0].role !== (input.expectedRole ?? "student")
  ) {
    return { status: "role_mismatch" };
  }
  return { userId: inserted.rows[0].id };
}
