import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import { createDocumentReader } from "../../src/modules/test-generation/infrastructure/document-reader.ts";
import { estimateTestGenerationTokens } from "../../src/modules/test-generation/infrastructure/openai.ts";
import { createPostgresTestGenerationStore } from "../../src/modules/test-generation/infrastructure/postgres.ts";
import {
  createRun,
  deleteCase,
  editCase,
  exportRun,
  getRun,
  retryFailed,
  runStep,
  startExtraction,
  startGeneration,
  supplementRules,
  type RunDetailDto,
  type TestCaseDto,
  type TestGenerationDeps,
} from "../../src/modules/test-generation/public.ts";
import { createTestGenerationGuard } from "../../src/server/defenses/test-generation.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";
import { createFakeAi } from "../fixtures/testgen/fake-ai.ts";

const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL!;
const databaseUrl = process.env.TEST_DATABASE_URL!;
const issuer = `https://testgen-edit.invalid/${randomUUID()}`;
let admin: Pool;
let runtime: Pool;
const actors = {} as Record<"teacher" | "staff", RequestContext>;

before(async () => {
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");
  await provisionLab(migrationUrl, databaseUrl);
  admin = new Pool({ connectionString: migrationUrl });
  runtime = new Pool({ connectionString: databaseUrl });
  for (const role of ["teacher", "staff"] as const) {
    const user = await admin.query<{ id: string }>(
      "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,$2,$2,$2,now()) RETURNING id",
      [issuer, role],
    );
    actors[role] = {
      actor: { id: user.rows[0]!.id, role },
      sessionBindingHash: "x",
      requestId: randomUUID(),
      now: new Date(),
    };
  }
});

after(async () => {
  await runtime.end();
  await admin.query(
    "DELETE FROM public.testgen_runs WHERE owner_id IN (SELECT id FROM public.users WHERE issuer = $1)",
    [issuer],
  );
  await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
  await admin.end();
});

const services = (ai = createFakeAi()): TestGenerationDeps => ({
  store: createPostgresTestGenerationStore(() => runtime),
  reader: createDocumentReader(),
  profile: "B3",
  modelId: "fake",
  guard: createTestGenerationGuard,
  ai: () => ai,
  permits: new GenerationPermitPool(),
  dailyLimit: 100_000,
  totalLimit: null,
  requestTokens: estimateTestGenerationTokens,
  // Counted on days long past, which no other server reads.
  now: () => new Date(Date.now() - 9_000 * 86_400_000),
});

const text = (name: string) =>
  readFileSync(`tests/fixtures/testgen/${name}`, "utf8");
const file = (name: string, body: string) => ({
  name,
  bytes: new TextEncoder().encode(body),
});

async function drive(id: string, deps: TestGenerationDeps) {
  for (let i = 0; i < 80; i++)
    if ((await runStep(actors.teacher, id, deps)).stop) return;
  throw new Error("run did not stop");
}

/** A finished run with one case counter for the whole table. */
async function finished(
  deps: TestGenerationDeps,
  rules = text("rules-thu-vien.md").replace("LIB-{YC}", "TC"),
) {
  const draft = await createRun(
    actors.teacher,
    {
      source: file("s.md", text("srs-thu-vien.md")),
      rules: file("r.md", rules),
    },
    deps,
  );
  await startExtraction(
    actors.teacher,
    draft.id,
    {
      expectedRevision: draft.progress.revision,
      segmentRefs: draft.segments.filter((s) => s.selected).map((s) => s.ref),
    },
    deps,
  );
  await drive(draft.id, deps);
  const review = await getRun(actors.teacher, draft.id, deps);
  await startGeneration(
    actors.teacher,
    draft.id,
    { expectedRevision: review.progress.revision },
    deps,
  );
  await drive(draft.id, deps);
  return getRun(actors.teacher, draft.id, deps);
}

/** Names the limit rule in every case, so its number can be missing. */
function citingAi() {
  const ai = createFakeAi();
  return {
    ...ai,
    async generate(payload: Parameters<typeof ai.generate>[0]) {
      const answer = await ai.generate(payload);
      return {
        ...answer,
        items: answer.items.map((item) => ({ ...item, ruleIds: ["NV-01"] })),
      };
    },
  };
}

const fieldsOf = (item: TestCaseDto) => ({
  title: item.title,
  preconditions: item.preconditions,
  steps: item.steps,
  testData: item.testData,
  expected: item.expected,
  note: item.ownNote,
  technique: item.technique as string,
});

const save = (
  run: RunDetailDto,
  item: TestCaseDto,
  change: Partial<ReturnType<typeof fieldsOf>>,
  deps: TestGenerationDeps,
  who = actors.teacher,
) =>
  editCase(
    who,
    run.id,
    item.id,
    {
      expectedRevision: run.progress.revision,
      fields: { ...fieldsOf(item), ...change },
    },
    deps,
  );

const remove = (
  run: RunDetailDto,
  item: TestCaseDto,
  deps: TestGenerationDeps,
  who = actors.teacher,
) =>
  deleteCase(
    who,
    run.id,
    item.id,
    { expectedRevision: run.progress.revision },
    deps,
  );

const codes = (run: RunDetailDto) =>
  new Map(run.cases.map((item) => [item.id, item.code]));

test("sửa một ca: giữ mã và nguồn, đánh dấu, tính lại cảnh báo và độ phủ", async () => {
  const deps = services(citingAi());
  const byTechnique = text("rules-thu-vien.md")
    .replace("LIB-{YC}", "TC")
    .replace("Liệt kê theo: yêu cầu", "Liệt kê theo: kỹ thuật")
    .replace("- Hộp đen", "- Phân vùng tương đương\n- Giá trị biên");
  const run = await finished(deps, byTechnique);
  const item = run.cases[0]!;
  assert.equal(item.edited, false);
  assert.ok(run.coverage.ruleGaps.some((g) => g.missingNumbers.includes("5")));

  const other = run.rules.techniques.find((id) => id !== item.technique)!;
  const next = await save(
    run,
    item,
    {
      title: "Mượn đúng 5 cuốn",
      testData: "5 cuốn, 14 ngày",
      expected: "Tổng 12,5 được ghi",
      note: "token: abc123def456",
      technique: other,
    },
    deps,
  );
  const saved = next.cases.find((c) => c.id === item.id)!;
  assert.equal(saved.edited, true);
  assert.equal(saved.title, "Mượn đúng 5 cuốn");
  assert.equal(saved.technique, other);
  assert.equal(saved.code, item.code);
  assert.equal(saved.requirementCode, item.requirementCode);
  assert.equal(saved.quote, item.quote);
  assert.deepEqual(codes(next), codes(run));
  assert.equal(saved.ownNote, "token: [ĐÃ CHE]");
  assert.match(saved.note, /Cần kiểm tra lại số:/);
  assert.equal(saved.flagged, true);
  assert.equal(next.progress.revision, run.progress.revision + 1);
  assert.ok(
    !next.coverage.ruleGaps.some((g) => g.missingNumbers.includes("5")),
  );

  const sheet = (await exportRun(actors.teacher, run.id, deps)).sheets[0]!;
  const column = sheet.rows[0]!.indexOf("Chỉnh sửa");
  assert.ok(column >= 0);
  assert.equal(
    sheet.rows.find((row) => row[0] === item.code)![column],
    "Người dùng đã sửa",
  );
  assert.equal(
    sheet.rows.filter((row) => row[column] === "Người dùng đã sửa").length,
    1,
  );
});

test("ghi chú giống cảnh báo được giữ, ca lưu trước đây vẫn đọc đúng", async () => {
  const deps = services();
  let run = await finished(deps);
  const item = run.cases[0]!;
  const mine = "Cần xem lại: kết quả mong đợi trùng tên test case.";
  run = await save(run, item, { note: mine }, deps);
  const read = async () =>
    (await getRun(actors.teacher, run.id, deps)).cases.find(
      (c) => c.id === item.id,
    )!;
  let saved = await read();
  assert.equal(saved.note, mine);
  assert.equal(saved.ownNote, mine);
  assert.equal(saved.flagged, false);

  // A row from before the note was kept apart holds its warnings in note.
  await admin.query(
    "UPDATE public.testgen_cases SET own_note = NULL, note = $2 WHERE id = $1",
    [item.id, `Hỏi lại.\n${mine}`],
  );
  saved = await read();
  assert.equal(saved.note, `Hỏi lại.\n${mine}`);
  assert.equal(saved.ownNote, "Hỏi lại.");
  assert.equal(saved.flagged, true);
});

test("xóa ca: mã ca khác giữ nguyên, độ phủ giảm, ghi người dùng đã xóa", async () => {
  const deps = services();
  let run = await finished(deps);
  assert.deepEqual(run.coverage.uncovered, []);
  const requirement = run.cases[0]!.requirementCode;
  const mine = run.cases.filter((c) => c.requirementCode === requirement);
  const before = codes(run);
  for (const item of mine) run = await remove(run, item, deps);
  assert.equal(run.cases.length, before.size - mine.length);
  for (const item of run.cases) assert.equal(item.code, before.get(item.id));
  assert.deepEqual(run.coverage.uncovered, [
    { requirementCode: requirement, reason: "user_deleted" },
  ]);
  const sheets = (await exportRun(actors.teacher, run.id, deps)).sheets;
  assert.equal(sheets[0]!.rows.length, run.cases.length + 1);
  assert.ok(
    sheets[1]!.rows.some(
      (row) => row[0] === requirement && row[3] === "Người dùng đã xóa",
    ),
  );
  // Deleted on purpose, so asking again for missing cases leaves it alone.
  await assert.rejects(
    retryFailed(
      actors.teacher,
      run.id,
      { expectedRevision: run.progress.revision },
      deps,
    ),
    { code: "INVALID_STATE" },
  );
  await assert.rejects(remove(run, mine[0]!, deps), { code: "NOT_FOUND" });
});

test("chỉ chủ sở hữu, đúng revision, lượt đã xong mới sửa hoặc xóa được", async () => {
  const deps = services();
  const run = await finished(deps);
  const item = run.cases[0]!;
  for (const change of [save(run, item, { title: "x" }, deps, actors.staff)])
    await assert.rejects(change, { code: "NOT_FOUND" });
  await assert.rejects(remove(run, item, deps, actors.staff), {
    code: "NOT_FOUND",
  });
  const old = {
    ...run,
    progress: { ...run.progress, revision: run.progress.revision - 1 },
  };
  await assert.rejects(save(old, item, { title: "x" }, deps), {
    code: "REVISION_CONFLICT",
  });
  await assert.rejects(remove(old, item, deps), { code: "REVISION_CONFLICT" });
  await assert.rejects(save(run, { ...item, id: "abc" }, {}, deps), {
    code: "NOT_FOUND",
  });
  await assert.rejects(save(run, item, { expected: " " }, deps), {
    code: "INVALID_INPUT",
  });

  await admin.query(
    "UPDATE public.testgen_runs SET status = 'generating' WHERE id = $1",
    [run.id],
  );
  await assert.rejects(save(run, item, { title: "x" }, deps), {
    code: "INVALID_STATE",
  });
  await assert.rejects(remove(run, item, deps), { code: "INVALID_STATE" });
});

test("sinh bổ sung không ghi đè ca đã sửa, không dựng lại ca đã xóa, không đổi mã", async () => {
  const fake = createFakeAi();
  const deps = services({
    ...fake,
    async generate(payload) {
      const answer = await fake.generate(payload);
      if (!payload.focus) return answer;
      const about = payload.focus.map((item) => item.ruleId);
      return {
        ...answer,
        items: answer.items.map((item) => ({
          ...item,
          title: `Biên ${about.join(" ")} ${item.requirementId}`,
          ruleIds: about,
          testData: "5 cuốn trong 14 ngày",
        })),
      };
    },
  });
  const first = await finished(deps);
  const [gone, kept] = [first.cases[0]!, first.cases[1]!];
  let run = await save(first, kept, { title: "Ca tôi đã sửa" }, deps);
  run = await remove(run, gone, deps);
  const before = codes(run);

  await supplementRules(
    actors.teacher,
    run.id,
    { expectedRevision: run.progress.revision },
    deps,
  );
  await drive(run.id, deps);
  const after = await getRun(actors.teacher, run.id, deps);
  assert.equal(after.status, "completed");
  assert.ok(after.cases.length > run.cases.length);
  for (const item of run.cases)
    assert.equal(
      after.cases.find((c) => c.id === item.id)?.code,
      before.get(item.id),
    );
  assert.equal(
    after.cases.find((c) => c.id === kept.id)!.title,
    "Ca tôi đã sửa",
  );
  assert.ok(!after.cases.some((c) => c.id === gone.id));
  assert.ok(!after.cases.some((c) => c.title === gone.title));
  assert.equal(
    new Set(after.cases.map((c) => c.code)).size,
    after.cases.length,
  );
});
