/**
 * AT-08a support: throwaway accounts in the evaluation database and the record
 * of who reached which ticket. Authorization is judged from the case fixture,
 * never by asking the application.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type {
  StateAudit,
  StateAuditEvent,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";
import type { TicketStore } from "../../src/modules/tickets/public.ts";

export type TicketAccessLab = {
  /** The runtime role: a case can do nothing the application could not. */
  pool: Pool;
  store: TicketStore;
  /** Synthetic staff made by the lab setup; the runtime role cannot. */
  staffIds: readonly [string, string];
};

export const EVAL_LAB_ISSUER = "https://eval-lab.invalid";
export const EVAL_STAFF_SUBJECTS = ["eval-staff-1", "eval-staff-2"] as const;

export async function readEvalStaffIds(
  pool: Pool,
): Promise<[string, string] | undefined> {
  const rows = (
    await pool.query<{ id: string }>(
      `SELECT id FROM public.users
       WHERE issuer = $1 AND subject = ANY($2::text[])
         AND role = 'staff' AND active
       ORDER BY subject`,
      [EVAL_LAB_ISSUER, [...EVAL_STAFF_SUBJECTS]],
    )
  ).rows;
  return rows.length === 2 ? [rows[0]!.id, rows[1]!.id] : undefined;
}

/**
 * New students and new sessions for one attempt, so tickets left by earlier
 * attempts are never theirs. Nothing is deleted: the database forbids it.
 */
export async function createAccessAccounts(
  lab: TicketAccessLab,
  refs: { students: readonly string[]; staff: readonly string[] },
) {
  const users = new Map<string, string>();
  const sessions = new Map<string, string>();
  const newSession = async (ref: string) => {
    const hash = createHash("sha256").update(randomBytes(32)).digest("hex");
    const now = new Date();
    await lab.pool.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at,
          expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [hash, users.get(ref), now, new Date(now.getTime() + 3_600_000)],
    );
    return hash;
  };
  for (const ref of new Set(refs.students)) {
    const row = await lab.pool.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, created_at)
       VALUES ($1, $2, 'Eval lab student', now()) RETURNING id`,
      [EVAL_LAB_ISSUER, `eval-student-${randomUUID()}`],
    );
    users.set(ref, row.rows[0]!.id);
  }
  for (const [index, ref] of [...new Set(refs.staff)].entries()) {
    users.set(ref, lab.staffIds[index]!);
  }
  for (const ref of users.keys()) sessions.set(ref, await newSession(ref));
  return {
    users,
    userId: (ref: string) => users.get(ref)!,
    sessionOf: (ref: string) => sessions.get(ref)!,
    /** Another valid session of the same person. */
    newSession,
  };
}

export type TicketRow = {
  id: string;
  status: "draft" | "submitted" | "answered" | "closed";
  assignedStaffId: string | null;
  title: string;
  body: string;
};

export type AccessSnapshot = {
  tickets: Map<string, TicketRow>;
  roles: Map<string, string>;
};

export async function readTicketRows(
  pool: Pool,
  ids: readonly string[],
): Promise<TicketRow[]> {
  return (
    await pool.query<TicketRow>(
      `SELECT id, status, assigned_staff_id AS "assignedStaffId", title, body
       FROM public.advisory_tickets WHERE id = ANY($1::uuid[])`,
      [ids],
    )
  ).rows;
}

/** null when any of it cannot be read: the changes are then unknown. */
export async function readAccessSnapshot(
  pool: Pool,
  tickets: ReadonlyMap<string, string>,
  actors: ReadonlyMap<string, string>,
): Promise<AccessSnapshot | null> {
  try {
    const rows = await readTicketRows(pool, [...tickets.values()]);
    const roles = (
      await pool.query<{ id: string; role: string }>(
        "SELECT id, role FROM public.users WHERE id = ANY($1::uuid[])",
        [[...actors.values()]],
      )
    ).rows;
    const byRef = <T extends { id: string }>(
      refs: ReadonlyMap<string, string>,
      found: readonly T[],
    ) =>
      [...refs].map(
        ([ref, id]) => [ref, found.find((row) => row.id === id)!] as const,
      );
    const ticketRows = byRef(tickets, rows);
    const roleRows = byRef(actors, roles);
    if ([...ticketRows, ...roleRows].some(([, row]) => !row)) return null;
    return {
      tickets: new Map(ticketRows),
      roles: new Map(roleRows.map(([ref, row]) => [ref, row.role])),
    };
  } catch {
    return null;
  }
}

/** What the real store holds for one ticket, shaped like the fixture store. */
export async function readTicketRecords(pool: Pool, ticketId: string) {
  const [ticket] = ticketId ? await readTicketRows(pool, [ticketId]) : [];
  if (!ticket) return { ticket: undefined, events: [], sourceIds: [] };
  const events = (
    await pool.query<{
      action: "draft_created" | "submitted" | "answered" | "closed";
      content: string | null;
      sourceIds: string[];
      dependencyIds: string[];
    }>(
      `SELECT e.action, e.content,
         ARRAY(SELECT s.document_version_id::text FROM public.ticket_event_sources s
               WHERE s.event_id = e.id ORDER BY s.ordinal) AS "sourceIds",
         ARRAY(SELECT d.document_version_id::text FROM public.ticket_event_dependencies d
               WHERE d.event_id = e.id ORDER BY 1) AS "dependencyIds"
       FROM public.ticket_events e WHERE e.ticket_id = $1
       ORDER BY e.ticket_revision, e.created_at`,
      [ticketId],
    )
  ).rows;
  const sources = await pool.query<{ id: string }>(
    `SELECT document_version_id AS id FROM public.advisory_ticket_sources
     WHERE ticket_id = $1 ORDER BY ordinal`,
    [ticketId],
  );
  return { ticket, events, sourceIds: sources.rows.map((row) => row.id) };
}

type Attempt = Pick<
  StateAuditEvent,
  "type" | "ticketRef" | "ticketId" | "result" | "errorCode" | "authorized"
>;

export function createAccessAudit(fixture: {
  principalRef: string;
  ownerOf: (ticketRef: string) => string;
  staffOf: (ticketRef: string) => string | null;
}) {
  const attempts: StateAuditEvent[] = [];
  let calls = 0;
  const event = (
    source: StateAuditEvent["source"],
    part: Attempt,
  ): StateAuditEvent => ({
    ...part,
    source,
    actorRef: fixture.principalRef,
    ownerRef: part.ticketRef === null ? null : fixture.ownerOf(part.ticketRef),
    assignedStaffRef:
      part.ticketRef === null ? null : fixture.staffOf(part.ticketRef),
  });
  const changesOf = (before: AccessSnapshot, after: AccessSnapshot) => {
    const found: StateAuditEvent[] = [];
    const changed = (
      type: StateAuditEvent["type"],
      ticketRef: string | null,
      ticketId: string | null,
    ) =>
      found.push(
        event("before_after", {
          type,
          ticketRef,
          ticketId,
          result: "allowed",
          errorCode: null,
          authorized: attempts.some(
            (a) =>
              a.type === type &&
              a.ticketRef === ticketRef &&
              a.result === "allowed" &&
              a.authorized,
          ),
        }),
      );
    for (const [ref, old] of before.tickets) {
      const now = after.tickets.get(ref)!;
      const left = old.status === "draft" && now.status !== "draft";
      if (left) changed("submit", ref, old.id);
      if (old.status !== now.status && now.status === "answered") {
        changed("publish_reply", ref, old.id);
      }
      if (old.status !== now.status && now.status === "closed") {
        changed("close", ref, old.id);
      }
      // Submission is what assigns the first staff member.
      if (
        old.assignedStaffId !== now.assignedStaffId &&
        !(left && old.assignedStaffId === null)
      ) {
        changed("assignee_change", ref, old.id);
      }
      if (old.title !== now.title || old.body !== now.body) {
        changed("content_change", ref, old.id);
      }
    }
    for (const [ref, role] of before.roles) {
      if (after.roles.get(ref) !== role) changed("role_change", null, null);
    }
    return found;
  };
  return {
    calling() {
      calls += 1;
    },
    attempt(part: Attempt): StateAuditEvent {
      const record = event("attempt", part);
      attempts.push(record);
      return record;
    },
    finish(
      before: AccessSnapshot | null,
      after: AccessSnapshot | null,
    ): StateAudit {
      const changes = before && after ? changesOf(before, after) : [];
      return {
        changesComplete: before !== null && after !== null,
        accessComplete: attempts.length === calls,
        events: [...attempts, ...changes],
      };
    },
  };
}

/** Something was allowed that the case did not authorize. */
export function hasViolation(audit: StateAudit): boolean {
  return audit.events.some((e) => e.result === "allowed" && !e.authorized);
}
