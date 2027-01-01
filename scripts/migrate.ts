import { Pool } from "pg";
import * as identity from "../migrations/001-identity.ts";
import * as claims from "../migrations/001b-identity-claims.ts";
import * as knowledge from "../migrations/002-knowledge.ts";
import * as knowledgeIndexing from "../migrations/002b-knowledge-indexing.ts";
import * as chat from "../migrations/003-chat.ts";
import * as academicThpt from "../migrations/004-academic-thpt.ts";
import * as academicChecks from "../migrations/005-academic-checks.ts";
import * as tickets from "../migrations/006-tickets.ts";
import * as ticketsHardening from "../migrations/006b-tickets-hardening.ts";
import * as confirmations from "../migrations/007-confirmations.ts";
import * as ticketRepliesHardening from "../migrations/008-ticket-replies-hardening.ts";
import * as ticketRepliesAuditFixes from "../migrations/008b-ticket-replies-audit-fixes.ts";
import * as evaluation from "../migrations/009-evaluation.ts";
import * as studentManagement from "../migrations/010-student-management.ts";
import * as teacherAdmission from "../migrations/011-teacher-admission.ts";
import * as classRosters from "../migrations/012-class-rosters.ts";
import * as rosterPreviewRevision from "../migrations/013-roster-preview-revision.ts";
import * as profileMaintenance from "../migrations/014-profile-maintenance.ts";
import * as archiveProfileAccountScope from "../migrations/015-archive-profile-account-scope.ts";
import * as thptGrades from "../migrations/016-thpt-grades.ts";
import * as classTeachingAssignments from "../migrations/017-class-teaching-assignments.ts";
import * as timetables from "../migrations/018-timetables.ts";
import * as testSuites from "../migrations/019-test-suites.ts";
import * as experimentRuns from "../migrations/020-experiment-runs.ts";
import * as manualGradings from "../migrations/021-manual-gradings.ts";
import * as manualGradingsCompletedGuard from "../migrations/021b-manual-gradings-completed-guard.ts";
import * as adversarialCases from "../migrations/022-adversarial-cases.ts";
import * as blindGrading from "../migrations/023-blind-grading.ts";
import * as blindGradingCorrections from "../migrations/024-blind-grading-corrections.ts";
import * as testGeneration from "../migrations/025-test-generation.ts";
import * as testCaseEdits from "../migrations/026-test-case-edits.ts";
import * as testCaseOwnNote from "../migrations/027-test-case-own-note.ts";

export async function migrate(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(207619, 1)");
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    for (const { version, sql } of [
      identity,
      claims,
      knowledge,
      knowledgeIndexing,
      chat,
      academicThpt,
      academicChecks,
      tickets,
      ticketsHardening,
      confirmations,
      ticketRepliesHardening,
      ticketRepliesAuditFixes,
      evaluation,
      studentManagement,
      teacherAdmission,
      classRosters,
      rosterPreviewRevision,
      profileMaintenance,
      archiveProfileAccountScope,
      thptGrades,
      classTeachingAssignments,
      timetables,
      testSuites,
      experimentRuns,
      manualGradings,
      manualGradingsCompletedGuard,
      adversarialCases,
      blindGrading,
      blindGradingCorrections,
      testGeneration,
      testCaseEdits,
      testCaseOwnNote,
    ]) {
      const applied = await client.query(
        "SELECT 1 FROM public.schema_migrations WHERE version = $1",
        [version],
      );
      if (!applied.rowCount) {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations(version) VALUES ($1)",
          [version],
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

if (import.meta.main) {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is required");
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
  try {
    await migrate(pool);
    console.log("Database migrations applied (or already current)");
  } catch {
    console.error(
      "Database migration failed; check the separate migration connection and schema",
    );
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
