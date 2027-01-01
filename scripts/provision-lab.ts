import { Client, Pool, escapeLiteral } from "pg";
import { migrate } from "./migrate.ts";

export const T12_RESTORE_DATABASE = /^doan2_t12_restore_[0-9a-f]{32}$/;

export function validateLabUrls(
  adminUrl: string,
  runtimeUrl: string,
  database?: string,
): { admin: URL; runtime: URL } {
  let admin: URL;
  let runtime: URL;
  try {
    admin = new URL(adminUrl);
    runtime = new URL(runtimeUrl);
  } catch {
    throw new Error("Invalid lab database URL");
  }
  const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
  for (const url of [admin, runtime]) {
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !local.has(url.hostname) ||
      url.search ||
      url.hash
    )
      throw new Error(
        "Lab database must use an explicit loopback PostgreSQL URL without query options",
      );
    if (
      !["/doan2_lab", "/doan2_identity_test"].includes(url.pathname) &&
      !(
        database &&
        T12_RESTORE_DATABASE.test(database) &&
        url.pathname === `/${database}`
      )
    )
      throw new Error("Lab database name is not allowed");
  }
  if (
    (database && admin.pathname !== `/${database}`) ||
    admin.pathname !== runtime.pathname ||
    admin.hostname !== runtime.hostname ||
    (admin.port || "5432") !== (runtime.port || "5432")
  )
    throw new Error(
      "Lab admin/runtime targets must match the required database",
    );
  if (
    decodeURIComponent(runtime.username) !== "doan2_app" ||
    admin.username === runtime.username ||
    decodeURIComponent(runtime.password).length < 16
  )
    throw new Error(
      "Use a separate doan2_app runtime role with a password of at least 16 characters",
    );
  return { admin, runtime };
}

export async function provisionLab(
  adminUrl: string,
  runtimeUrl: string,
  database?: string,
): Promise<void> {
  const { runtime } = validateLabUrls(adminUrl, runtimeUrl, database);
  const pool = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    await migrate(pool);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(207619, 2)");
      const exists = await client.query(
        "SELECT 1 FROM pg_roles WHERE rolname = 'doan2_app'",
      );
      if (!exists.rowCount)
        await client.query(
          "CREATE ROLE doan2_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS",
        );
      const inherited = await client.query(
        "SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'doan2_app')",
      );
      if (inherited.rowCount)
        throw new Error("The runtime role must not inherit other roles");
      await client.query(
        `ALTER ROLE doan2_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${escapeLiteral(decodeURIComponent(runtime.password))}`,
      );
      await client.query(
        "REVOKE CREATE ON SCHEMA public FROM PUBLIC, doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.users, public.auth_sessions, public.schema_migrations FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.documents, public.document_versions, public.chunks FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.chat_conversations, public.chat_turns, public.chat_messages, public.chat_citations FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.thpt_students, public.thpt_academic_snapshots, public.thpt_rule_versions FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.thpt_academic_checks, public.thpt_academic_check_citations FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.advisory_tickets, public.advisory_ticket_sources, public.advisory_ticket_dependencies, public.ticket_events, public.ticket_event_sources, public.ticket_event_dependencies, public.ticket_reply_draft_dependencies FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.action_confirmations, public.action_confirmation_sources, public.action_confirmation_dependencies FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.ticket_reply_drafts, public.ticket_reply_draft_provenance FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.config_versions, public.corpus_versions, public.corpus_version_chunks, public.test_suite_versions, public.test_cases, public.experiment_runs, public.experiment_attempts, public.test_results, public.manual_grading_audits, public.grading_rechecks, public.blind_grading_sessions, public.blind_grading_groups, public.blind_grading_group_results FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.user_permissions, public.thpt_classes, public.student_import_batches, public.student_import_rows, public.student_account_provisionings, public.student_account_deactivations, public.student_management_audit_logs, public.class_homeroom_assignments, public.class_roster_imports, public.class_roster_import_rows, public.student_class_transfer_logs FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.thpt_subjects, public.teaching_assignments, public.teaching_assignment_logs, public.thpt_subject_grades, public.grade_csv_imports, public.grade_csv_import_rows, public.thpt_grade_versions, public.thpt_term_grade_snapshots, public.grade_mutation_idempotency FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.timetable_versions, public.timetable_periods, public.timetable_grade_slots, public.timetable_quotas, public.timetable_lessons, public.timetable_events FROM doan2_app",
      );
      await client.query(
        "REVOKE ALL ON public.testgen_runs, public.testgen_segments, public.testgen_batches, public.testgen_requirements, public.testgen_cases, public.testgen_daily_usage FROM doan2_app",
      );
      await client.query("GRANT USAGE ON SCHEMA public TO doan2_app");
      await client.query(
        "GRANT SELECT, INSERT, DELETE ON public.testgen_runs TO doan2_app",
      );
      await client.query(
        `GRANT UPDATE
         (status, revision, calls_used, input_tokens, output_tokens, rejected, updated_at, case_round)
         ON public.testgen_runs TO doan2_app`,
      );
      await client.query(
        `GRANT UPDATE
         (title, technique, preconditions, steps, test_data, expected, note, own_note, first_technique, edited_at, deleted_at)
         ON public.testgen_cases TO doan2_app`,
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.testgen_segments, public.testgen_batches, public.testgen_requirements, public.testgen_cases, public.testgen_daily_usage TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (selected, quarantined) ON public.testgen_segments TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (status, attempt, error_code, uncovered_codes, input_tokens, output_tokens, latency_ms, started_at, finished_at) ON public.testgen_batches TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (module, statement, selected, quarantined) ON public.testgen_requirements TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (calls) ON public.testgen_daily_usage TO doan2_app",
      );
      await client.query("GRANT SELECT ON public.users TO doan2_app");
      await client.query(
        "GRANT INSERT (issuer, subject, display_name, created_at), UPDATE (display_name) ON public.users TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT, DELETE ON public.auth_sessions TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed) ON public.auth_sessions TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.documents, public.document_versions TO doan2_app",
      );
      await client.query(
        `GRANT UPDATE
         (status, revision, page_count, index_model, index_dimensions,
          index_chunk_count, index_manifest_sha256, extraction_pipeline_version,
          indexed_at, published_by, published_at, revoked_by, revoked_at,
          failure_code)
         ON public.document_versions TO doan2_app`,
      );
      await client.query(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON public.chunks TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.chat_conversations, public.chat_turns, public.chat_messages, public.chat_citations TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (title, updated_at) ON public.chat_conversations TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (status, finished_at) ON public.chat_turns TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (status, content, model_id, config_key, input_tokens, output_tokens, latency_ms, error_code) ON public.chat_messages TO doan2_app",
      );
      await client.query(
        "GRANT SELECT ON public.thpt_academic_snapshots, public.thpt_rule_versions TO doan2_app",
      );
      await client.query(
        "GRANT SELECT ON public.user_permissions, public.thpt_classes TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.thpt_students TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (user_id, account_provisioning_status, class_name, revision, full_name, birth_year, gender, email, email_normalized, teacher_qualification, teacher_subject) ON public.thpt_students TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT, UPDATE ON public.student_import_batches, public.student_import_rows, public.student_account_provisionings, public.student_account_deactivations, public.class_homeroom_assignments, public.class_roster_imports, public.class_roster_import_rows TO doan2_app",
      );
      await client.query(
        "GRANT EXECUTE ON FUNCTION public.archive_thpt_profile_with_account(uuid, integer, uuid, text, timestamptz) TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.student_management_audit_logs, public.student_class_transfer_logs TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.thpt_academic_checks, public.thpt_academic_check_citations TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (explanation, explanation_mode, explanation_model_id, input_tokens, output_tokens, latency_ms, ai_warning) ON public.thpt_academic_checks TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.advisory_tickets TO doan2_app",
      );
      await client.query(
        `GRANT UPDATE
         (title, body, revision, status, assigned_staff_id,
          submitted_content_sha256, updated_at, submitted_at, answered_at, closed_at)
         ON public.advisory_tickets TO doan2_app`,
      );
      await client.query(
        "GRANT SELECT, INSERT, DELETE ON public.advisory_ticket_sources TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.ticket_reply_drafts, public.ticket_reply_draft_provenance TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.ticket_reply_draft_dependencies TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.advisory_ticket_dependencies, public.ticket_events, public.ticket_event_sources, public.ticket_event_dependencies TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.action_confirmations, public.action_confirmation_sources, public.action_confirmation_dependencies TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (consumed_at, revoked_at) ON public.action_confirmations TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.config_versions TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (sha256, frozen_at) ON public.config_versions TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.corpus_versions TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (frozen_at) ON public.corpus_versions TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.corpus_version_chunks TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.test_suite_versions TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (sha256, frozen_at) ON public.test_suite_versions TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.test_cases TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.experiment_runs TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (status, revision, cancel_requested_at, cancel_reason, failure_reason, started_at, finished_at) ON public.experiment_runs TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.experiment_attempts TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (status, latency_ms, input_tokens, output_tokens, cost_micro_usd, cost_unknown, conservative_cost_micro_usd, error_code, finished_at) ON public.experiment_attempts TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.test_results, public.manual_grading_audits, public.grading_rechecks, public.blind_grading_sessions, public.blind_grading_groups, public.blind_grading_group_results TO doan2_app",
      );
      await client.query("GRANT UPDATE (closed_at) ON public.blind_grading_sessions TO doan2_app");
      await client.query("GRANT SELECT ON public.thpt_subjects TO doan2_app");
      await client.query(
        "GRANT SELECT, INSERT ON public.teaching_assignments TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (teacher_id, revision, assigned_by, assigned_at) ON public.teaching_assignments TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.teaching_assignment_logs TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.thpt_subject_grades TO doan2_app",
      );
      await client.query(
        `GRANT UPDATE
         (oral_hundredths, oral_status, quiz_15m_hundredths, quiz_15m_status,
          midterm_hundredths, midterm_status, final_hundredths, final_status,
          subject_total_thousandths, revision, updated_by, updated_at)
         ON public.thpt_subject_grades TO doan2_app`,
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.grade_csv_imports TO doan2_app",
      );
      await client.query(
        "GRANT UPDATE (status, receipt, confirmed_at) ON public.grade_csv_imports TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.grade_csv_import_rows, public.thpt_grade_versions, public.thpt_term_grade_snapshots, public.grade_mutation_idempotency TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.timetable_versions TO doan2_app",
      );
      await client.query(
        `GRANT UPDATE
         (revision, status, active_days, stale_assignments, is_building,
          source_version_id, updated_by, updated_at, published_by, published_at,
          archived_by, archived_at)
         ON public.timetable_versions TO doan2_app`,
      );
      await client.query(
        "GRANT SELECT, INSERT, UPDATE, DELETE ON public.timetable_periods, public.timetable_grade_slots, public.timetable_quotas, public.timetable_lessons TO doan2_app",
      );
      await client.query(
        "GRANT SELECT, INSERT ON public.timetable_events TO doan2_app",
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const test = args[0] === "--test";
  const adminUrl =
    process.env[
      test ? "TEST_MIGRATION_DATABASE_URL" : "MIGRATION_DATABASE_URL"
    ];
  const runtimeUrl = process.env[test ? "TEST_DATABASE_URL" : "DATABASE_URL"];
  if (!adminUrl || !runtimeUrl)
    throw new Error("Configure the separate admin and runtime database URLs");
  validateLabUrls(
    adminUrl,
    runtimeUrl,
    test ? "doan2_identity_test" : "doan2_lab",
  );
  if (test) {
    if (args.length !== 1) throw new Error("Usage: db:provision -- --test");
    const labAdmin = process.env.MIGRATION_DATABASE_URL;
    if (!labAdmin)
      throw new Error(
        "MIGRATION_DATABASE_URL is required to create the test database",
      );
    const labRuntime = new URL(runtimeUrl);
    labRuntime.pathname = "/doan2_lab";
    const { admin: source } = validateLabUrls(
      labAdmin,
      labRuntime.toString(),
      "doan2_lab",
    );
    const destination = new URL(adminUrl);
    if (
      source.pathname !== "/doan2_lab" ||
      source.host !== destination.host ||
      source.username !== destination.username
    )
      throw new Error(
        "Test creation must use the same loopback lab administrator",
      );
    const client = new Client({
      connectionString: labAdmin,
      connectionTimeoutMillis: 5000,
    });
    await client.connect();
    try {
      await client.query("SELECT pg_advisory_lock(207619, 3)");
      const exists = await client.query(
        "SELECT 1 FROM pg_database WHERE datname = 'doan2_identity_test'",
      );
      if (!exists.rowCount)
        await client.query("CREATE DATABASE doan2_identity_test");
    } finally {
      await client.end();
    }
  } else if (
    args.length &&
    !(
      (args[0] === "--staff" || args[0] === "--student-admin") &&
      args.length === 3
    )
  ) {
    throw new Error(
      "Usage: db:provision [-- --staff <exact-issuer> <exact-subject> | -- --student-admin <exact-issuer> <exact-subject> | -- --test]",
    );
  }
  await provisionLab(adminUrl, runtimeUrl);
  if (args[0] === "--staff") {
    const client = new Client({
      connectionString: adminUrl,
      connectionTimeoutMillis: 5000,
    });
    await client.connect();
    try {
      const updated = await client.query(
        "UPDATE public.users SET role = 'staff' WHERE issuer = $1 AND subject = $2 AND active = true RETURNING id",
        [args[1], args[2]],
      );
      if (updated.rowCount !== 1)
        throw new Error(
          "An exact active identity must log in before staff provisioning",
        );
    } finally {
      await client.end();
    }
  } else if (args[0] === "--student-admin") {
    const client = new Client({
      connectionString: adminUrl,
      connectionTimeoutMillis: 5000,
    });
    await client.connect();
    try {
      const userRes = await client.query<{ id: string; role: string }>(
        "SELECT id, role FROM public.users WHERE issuer = $1 AND subject = $2 AND active = true",
        [args[1], args[2]],
      );
      const user = userRes.rows[0];
      if (!user || user.role !== "staff")
        throw new Error(
          "An exact active staff identity is required before granting students:manage",
        );
      await client.query(
        `INSERT INTO public.user_permissions (user_id, permission, granted_by)
         VALUES ($1, 'students:manage', 'db:provision')
         ON CONFLICT (user_id, permission) DO NOTHING`,
        [user.id],
      );
    } finally {
      await client.end();
    }
  }
  console.log(
    test
      ? "Dedicated identity test database ready"
      : "Identity lab provisioned",
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    console.error(
      "Identity lab provisioning failed; verify loopback URLs, role separation, credentials and exact existing identity",
    );
    process.exitCode = 1;
  }
}
