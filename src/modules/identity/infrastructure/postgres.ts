import type { Pool } from "pg";
import type {
  OidcRequest,
  Permission,
  Role,
} from "../../../contracts/identity.ts";
import { connectBeforeDeadline } from "../../../server/db/deadline.ts";
import { TOUCH_TIMEOUT_MS } from "../domain/rules.ts";
import type { IdentityStore } from "../ports/store.ts";

function resolvePool(poolOrGetter: Pool | (() => Pool)): Pool {
  return typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;
}

export function createPostgresIdentityStore(
  poolOrGetter: Pool | (() => Pool),
): IdentityStore {
  return {
    async purgeExpiredSessions(now) {
      const result = await resolvePool(poolOrGetter).query(
        `DELETE FROM public.auth_sessions
         WHERE expires_at <= $1 OR (status = 'authenticated' AND last_seen_at <= $1 - interval '30 minutes')`,
        [now],
      );
      return result.rowCount ?? 0;
    },

    async insertPendingSession({ tokenHash, request, createdAt, expiresAt }) {
      await resolvePool(poolOrGetter).query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, oidc_request, created_at, last_seen_at, expires_at)
         VALUES ($1, $1, 'pending_auth', $2, $3, $3, $4)`,
        [tokenHash, JSON.stringify(request), createdAt, expiresAt],
      );
    },

    async consumePendingSession(tokenHash, now) {
      const { rows } = await resolvePool(poolOrGetter).query<{
        oidc_request: OidcRequest;
        valid: boolean;
      }>(
        `UPDATE public.auth_sessions SET auth_claimed = true
         WHERE token_hash = $1 AND status = 'pending_auth' AND auth_claimed = false
         RETURNING oidc_request, (created_at <= $2 AND expires_at > $2) AS valid`,
        [tokenHash, now],
      );
      const row = rows[0];
      return row ? { oidcRequest: row.oidc_request, valid: row.valid } : null;
    },

    async completePendingAuthentication({
      pendingHash,
      sessionHash,
      identity,
      now,
      expiresAt,
    }) {
      const client = await resolvePool(poolOrGetter).connect();
      try {
        await client.query("BEGIN");
        const claim = await client.query(
          `SELECT 1 FROM public.auth_sessions WHERE handshake_hash = $1 AND token_hash = $1
           AND status = 'pending_auth' AND auth_claimed = true AND created_at <= $2 AND expires_at > $2 FOR UPDATE`,
          [pendingHash, now],
        );
        if (!claim.rowCount) {
          await client.query("ROLLBACK");
          return "invalid_claim";
        }
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO public.users (issuer, subject, display_name, created_at)
           VALUES ($1, $2, $3, $4) ON CONFLICT (issuer, subject)
           DO UPDATE SET display_name = EXCLUDED.display_name WHERE users.active = true RETURNING id`,
          [identity.issuer, identity.subject, identity.displayName, now],
        );
        if (!rows[0]) {
          await client.query("ROLLBACK");
          return "inactive_identity";
        }
        await client.query(
          `UPDATE public.auth_sessions SET token_hash = $1, status = 'authenticated', user_id = $2,
           oidc_request = NULL, created_at = $3, last_seen_at = $3, expires_at = $4 WHERE handshake_hash = $5`,
          [sessionHash, rows[0].id, now, expiresAt, pendingHash],
        );
        await client.query("COMMIT");
        return "ok";
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },

    async resolveSession(sessionBindingHash, now) {
      const { rows } = await resolvePool(poolOrGetter).query<{
        id: string;
        role: Role;
        permissions: Permission[];
      }>(
        `UPDATE public.auth_sessions AS s
         SET last_seen_at = GREATEST(s.last_seen_at, $2) FROM public.users AS u
         WHERE s.token_hash = $1 AND s.status = 'authenticated' AND s.user_id = u.id AND u.active = true
           AND s.created_at <= $2 AND s.expires_at > $2 AND s.last_seen_at > $2 - interval '30 minutes'
         RETURNING u.id, u.role,
           COALESCE(
             ARRAY(
               SELECT up.permission
               FROM public.user_permissions up
               WHERE up.user_id = u.id
               ORDER BY up.permission
             ),
             ARRAY[]::text[]
           ) AS permissions`,
        [sessionBindingHash, now],
      );
      return rows[0] ?? null;
    },

    async verifySessionReadOnly(sessionBindingHash, now) {
      const { rows } = await resolvePool(poolOrGetter).query<{
        id: string;
        role: Role;
        permissions: Permission[];
      }>(
        `SELECT u.id, u.role,
           COALESCE(
             ARRAY(
               SELECT up.permission
               FROM public.user_permissions up
               WHERE up.user_id = u.id
               ORDER BY up.permission
             ),
             ARRAY[]::text[]
           ) AS permissions
         FROM public.auth_sessions s JOIN public.users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.status = 'authenticated' AND u.active
           AND s.created_at <= $2 AND s.expires_at > $2
           AND s.last_seen_at > $2 - interval '30 minutes'`,
        [sessionBindingHash, now],
      );
      return rows[0] ?? null;
    },

    async touchSessionNonBlocking(sessionBindingHash, now) {
      const client = await connectBeforeDeadline(
        resolvePool(poolOrGetter),
        AbortSignal.timeout(TOUCH_TIMEOUT_MS),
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
    },

    async getCurrentUser(actorId, sessionBindingHash, now) {
      const { rows } = await resolvePool(poolOrGetter).query<{
        id: string;
        displayName: string;
        role: Role;
      }>(
        `SELECT u.id, u.display_name AS "displayName", u.role
         FROM public.users u JOIN public.auth_sessions s ON s.user_id = u.id
         WHERE u.id = $1 AND u.active = true AND s.token_hash = $2 AND s.status = 'authenticated'
           AND s.created_at <= $3 AND s.expires_at > $3 AND s.last_seen_at > $3 - interval '30 minutes'`,
        [actorId, sessionBindingHash, now],
      );
      return rows[0] ?? null;
    },

    async revokeSessionByHash(tokenHash) {
      await resolvePool(poolOrGetter).query(
        // The immutable handshake hash still matches after completion rotates the cookie token.
        "DELETE FROM public.auth_sessions WHERE token_hash = $1 OR handshake_hash = $1",
        [tokenHash],
      );
    },
  };
}
