# Kế hoạch triển khai: Sinh test case từ SRS hoặc source code

> **Cho chat triển khai:** dùng superpowers:executing-plans (hoặc superpowers:subagent-driven-development nếu người dùng cho phép), làm từng tác vụ, đánh dấu `- [ ]`. **Chỉ bắt đầu sau khi người dùng duyệt thiết kế và kế hoạch này.**

**Mục tiêu:** Người dùng gửi SRS hoặc source code kèm file rules, duyệt danh sách yêu cầu, nhận bảng test case có căn cứ và tải Excel.

**Kiến trúc:** Module `test-generation` theo Ports & Adapters. Mã ứng dụng đọc file, chia đoạn, đọc rules và kiểm kết quả; AI chỉ làm hai việc theo lô: tách yêu cầu và soạn test case. Trình duyệt yêu cầu từng lô, mỗi yêu cầu HTTP tối đa một lượt AI, kết quả lưu ngay vào PostgreSQL.

**Công nghệ:** Next.js 16.4.5, React 19, TypeScript 6 (Node 24 chạy thẳng `.ts`), PostgreSQL 17, `pdfjs-dist`, `node:zlib`, `node:test`, Playwright. Không thêm thư viện.

**Đặc tả:** [2026-12-31-sinh-test-case-design.md](../specs/2026-12-31-sinh-test-case-design.md)

## Mốc dừng

| Mốc | Sau tác vụ | Dùng được gì |
|---|---|---|
| **A. Bản gọn** | 1.7 | SRS dạng MD/TXT + rules → duyệt yêu cầu → bảng test case trên màn hình |
| **B. Bản demo** (đề xuất tối thiểu) | 2.4 | Thêm đọc Word, **một file source code**, tải Excel, menu mới, đã đo với AI thật |
| **C. Đủ đầu vào** | 3.3 | Thêm PDF, ZIP dự án |
| **D. Có số liệu** | 4.3 | Đo chất lượng và chống câu lệnh ẩn |

Khi hạn gần, dừng ở mốc gần nhất đã xong; không bỏ dở giữa hai mốc.

## Lượt gọi AI dự kiến

| Trường hợp | Tách + sinh | Chi phí ước lượng |
|---|---:|---:|
| `SRS-DoAn2.docx` với rules mẫu, khoảng 30 yêu cầu | 2 + 15 = **17** | ~0,07 USD |
| Cả SRS cỡ này (~55.000 ký tự), 40 yêu cầu | 8 + 20 = **28** | ~0,10 USD |
| Cả SRS, 80 yêu cầu | 8 + 40 = **48** | ~0,19 USD |
| Trần cứng mỗi lần chạy | **60** | ≤ 0,40 USD |

Số yêu cầu là giả định; giá ghi ngày 26/11/2026 và chưa kiểm lại. Kiểm thử tự động dùng AI giả lập, 0 USD.

## Ràng buộc chung

- Đọc `node_modules/next/dist/docs/` về route handler, server component và `RouteContext` trước khi viết `src/app/**`. Lúc lập kế hoạch chưa đọc được vì worktree chưa cài gói.
- Không sửa `src/server/defenses/{context,injection,output,prompt}.ts`, module `chat`, `knowledge`, `tickets`.
- Không có tên module, mã use case, con số hay câu chữ của DoAn2 trong `src/`. Các giá trị đó chỉ ở file mẫu và kiểm thử.
- Tầng `domain`, `ports`, `application` không import `pg`, Next, `src/server`; không đọc `process.env`; không có SQL.
- Không gọi AI thật ngoài tác vụ 2.4, 4.2, 4.3, và chỉ khi người dùng đã duyệt số tiền.
- Nhật ký, commit, tài liệu không chứa khóa, nội dung file tải lên hay nội dung câu tấn công. Không mở bộ held-out.
- Không đụng tới cơ sở dữ liệu demo và container đang chạy. Tạo PostgreSQL riêng, tên project Compose riêng, cổng riêng.
- Commit không có dòng ghi công AI. Không push; chat khác lo việc đó.
- Giới hạn đúng nguyên văn: nguồn 10 MiB; rules 256 KiB, 8.000 ký tự, 100 quy tắc; chữ nguồn 240.000 ký tự; đoạn 4.000 ký tự; lô tách 8.000 ký tự; token vào 12.000, ra 4.096; chờ 90 giây; 60 lượt/lần chạy; 300 lượt/ngày; lô chạy quá 150 giây được nhận lại.
- Mỗi tác vụ: viết kiểm thử trước, chạy thấy lỗi, viết mã, chạy đạt, rồi `npm run typecheck`, `npm run lint`, `npm run format:check`, commit.

## Điểm dễ hỏng cần kiểm thử riêng

1. File rules không theo mẫu (không tiêu đề, không gạch đầu dòng, tiếng Anh) → vẫn dùng được, không mất dòng (1.1).
2. SRS không có tiêu đề hoặc bước đánh số `1. 2. 3.` → không mất chữ, không cắt nát use case (1.2).
3. AI trả đầu ra bị cắt, sai mã yêu cầu hoặc bịa câu trích → không lưu nhầm, báo rõ (1.3, 1.5).
4. Bấm hai lần, mở hai tab, tải lại trang khi đang chạy → không gọi AI trùng một lô, không vượt trần (1.4, 1.7).
5. Tài liệu viết về bảo mật → chỉ cách ly đoạn khớp, phần còn lại vẫn chạy (1.3, 1.5).

## Bản đồ tệp

| Tệp | Nhiệm vụ |
|---|---|
| `src/contracts/test-generation.ts` | Kiểu dữ liệu, giới hạn, DTO dùng chung với trình duyệt |
| `src/modules/test-generation/domain/rules-file.ts` | Đọc file rules |
| `.../domain/segments.ts` | Chia đoạn, khớp phạm vi |
| `.../domain/batches.ts` | Gom lô, ước lượng lượt AI |
| `.../domain/results.ts` | Kiểm kết quả AI, đánh mã, tính độ phủ |
| `.../domain/masking.ts`, `errors.ts` | Che bí mật; lỗi |
| `.../ports/{ai,store,reader}.ts` | Hợp đồng |
| `.../application/{runs,steps,review}.ts` | Ca sử dụng |
| `.../infrastructure/{openai,postgres,text-reader}.ts` | Triển khai |
| `.../infrastructure/{safe-zip,docx-reader,pdf-reader,code-reader,xlsx-writer}.ts` | Thêm ở bước 2 và 3 |
| `src/server/defenses/test-generation.ts` | B0–B3 cho chức năng này |
| `src/server/composition/test-generation.ts`, `src/server/test-generation-next-adapter.ts` | Nối phụ thuộc; HTTP |
| `src/app/api/test-generation/**`, `src/app/(protected)/test-cases/**` | Route và trang |
| `migrations/025-test-generation.ts` | Bảng `testgen_*` |

---

## Bước 0. Chuẩn bị

### Tác vụ 0.1: Môi trường riêng và mốc so sánh

- [ ] `npm ci` trong worktree; đọc hướng dẫn Next.js ở phần Ràng buộc chung.
- [ ] Tạo `.env` cục bộ từ `.env.example`, trỏ tới PostgreSQL riêng (project `doan2-testgen`, cổng còn trống), `OPENAI_API_KEY` để giá trị giả. Tạo database `doan2_identity_test`. `provision-lab.ts` chỉ nhận tên `doan2_lab` và `doan2_identity_test`.
- [ ] Chạy `npm test`, `npm run typecheck`, `npm run lint`, `npm run format:check`; ghi số ca đạt và lỗi có sẵn.

**Xong khi:** có số liệu nền; `git status` sạch; container demo không bị đổi.

---

## Bước 1. Bản gọn chạy trọn luồng

### Tác vụ 1.1: Đọc file rules

**Tệp:** tạo `src/contracts/test-generation.ts`, `src/modules/test-generation/domain/{errors,rules-file}.ts`, `src/modules/test-generation/public.ts`; sửa `src/modules/manifest.ts` (thêm `"test-generation": ["identity"]`); kiểm thử `tests/unit/test-generation-rules.test.ts`, `tests/fixtures/testgen/rules-{tu-do,thu-vien,english}.*`.

**Cung cấp:**

```ts
type Technique = "equivalence" | "boundary" | "decision_table"
  | "state_transition" | "use_case" | "error_guessing";
type RuleKind = "technique" | "style" | "scope" | "exclusion" | "business" | "general";
type RuleItem = { id: string; kind: RuleKind; text: string; technique?: Technique };
type ScopeModule = { name: string; refs: string[] };
type ParsedRules = {
  items: RuleItem[]; techniques: Technique[];
  modules: ScopeModule[]; excludedModules: string[];
  maxCasesPerRequirement: number; codePattern: string;
  groupBy: "module" | "requirement" | "technique"; warnings: string[];
};
function parseRulesFile(text: string): ParsedRules; // lỗi: TestGenerationError("INVALID_RULES")
```

- [ ] Viết kiểm thử:

```ts
test("đọc đúng file mẫu chính thức", () => {
  const r = parseRulesFile(readFileSync("public/templates/testgen-rules-mau.md", "utf8"));
  assert.equal(r.techniques.length, 6);
  assert.equal(r.modules.length, 6);
  assert.deepEqual(r.modules[2], { name: "Phiếu tư vấn", refs: ["UC-07", "UC-08"] });
  assert.deepEqual(r.modules[3], { name: "Nhập, sửa và hủy điểm", refs: ["UC-20"] });
  assert.equal(r.excludedModules.length, 4);
  assert.equal(r.items.filter((i) => i.kind === "business").length, 13);
  assert.equal(r.codePattern, "TC-{MODULE}-{STT}");
  assert.equal(r.groupBy, "module");
  assert.equal(r.maxCasesPerRequirement, 5);
  assert.deepEqual(r.warnings, []);
  assert.ok(!r.items.some((i) => i.text.includes("nhóm tự soạn")));
});
```

  Thêm các ca: `rules-tu-do.txt` (không tiêu đề, không gạch đầu dòng) → mỗi dòng không trống thành một mục `general`, `modules` rỗng; `rules-english.md` ("Boundary value analysis", "black-box") nhận đúng kỹ thuật; `rules-thu-vien.md` có module không kèm mã mục → `refs: []`; chỉ ghi "hộp đen" → đủ sáu kỹ thuật; không nêu kỹ thuật nào → sáu kỹ thuật kèm cảnh báo; "hộp trắng" → cảnh báo; số test case 0 hoặc 9 → mặc định 5 kèm cảnh báo; rỗng, trên 8.000 ký tự hoặc trên 100 mục → `INVALID_RULES`; mẫu mã thiếu `{STT}` → tự thêm `-{STT}` kèm cảnh báo.

- [ ] Viết `parseRulesFile`. Loại của mục lấy từ tiêu đề gần nhất, so không dấu, theo thứ tự: `module|pham vi` cùng `khong|ngoai` → exclusion; `module|pham vi` → scope; `ky thuat|technique` → technique; `cach viet|liet ke|trinh bay|style` → style; `nghiep vu|rang buoc|business` → business; còn lại general. Tên kỹ thuật nhận ở đầu mục. Mã mục phạm vi là phần sau dấu `:` cuối cùng nếu toàn bộ là danh sách `CHỮ-số` hoặc `số.số`. Dòng `>` bị bỏ qua. Tiền tố mã: `KT CV PV NT NV QT`, đánh số hai chữ số trong từng loại.

**Xong khi:** mọi ca đạt; `npm run architecture:check` nhận module mới.

### Tác vụ 1.2: Chia đoạn, che bí mật, gom lô

**Tệp:** tạo `domain/{segments,masking,batches}.ts`; kiểm thử `tests/unit/test-generation-segments.test.ts`, `tests/fixtures/testgen/srs-thu-vien.md` (SRS ngắn về mượn sách, 5 use case, có giới hạn số).

**Cung cấp:**

```ts
type SourceLine = { text: string; headingLevel: number | null; hidden: string; line: number | null; page: number | null };
type Segment = { ref: string; label: string; text: string; hiddenText: string;
  startLine: number | null; endLine: number | null; page: number | null };
function segmentSource(lines: readonly SourceLine[]): Segment[];
function matchScope(segments: readonly Segment[], rules: ParsedRules): { selected: string[]; missingRefs: string[] };
function normalizeForMatch(text: string): string;
function maskSecrets(text: string): { text: string; count: number };
function packSegments(segments: readonly Segment[]): string[][];
function packRequirements(codes: readonly string[], maxCasesPerRequirement: number): string[][];
function estimateCalls(input: { segments: readonly Segment[] }): { extraction: number };
```

- [ ] Kiểm thử cần có:
  - Ghép chữ mọi đoạn bằng đúng chữ đầu vào (bỏ khoảng trắng) cho cả file có tiêu đề, không tiêu đề và một dòng dài 10.000 ký tự.
  - `1. Người dùng nhập điểm.` không mở đoạn mới; `3.2. Quy tắc` và `UC-01 Đăng nhập` thì có.
  - `matchScope` khớp `UC‑01` (U+2011) với `UC-01`; `UC-1` không khớp `UC-10`; `3.2` khớp nhãn `3.2. ...` nhưng không khớp `3.2.1` của mục khác hay `13.2`; mọi module có `refs: []` → chọn tất cả; mã mục không tìm thấy → có trong `missingRefs` để trang cảnh báo; không khớp mã nào → chọn tất cả.
  - `normalizeForMatch` coi như nhau: NFC/NFD, khoảng trắng, U+2010–2015 và `-`, nháy cong và nháy thẳng.
  - `maskSecrets` che giá trị khóa, bearer, URL có mật khẩu, khóa riêng; **không** đổi `x-csrf-token`, `OPENAI_API_KEY`, `Idempotency-Key` khi chỉ là tên.
  - `packSegments`: không lô nào quá 8.000 ký tự hoặc 12.000 token ước lượng, giữ thứ tự, không mất đoạn.
  - `packRequirements`: `max(1, min(3, floor(10 / max)))` yêu cầu mỗi lô; max 5 → 2, max 8 → 1, max 3 → 3.
- [ ] Viết mã, chạy đạt, commit.

**Xong khi:** SRS thư viện và một đoạn văn bản không cấu trúc đều chia được, không mất chữ.

### Tác vụ 1.3: Phòng thủ và bộ gọi AI

**Tệp:** tạo `ports/ai.ts`, `src/server/defenses/test-generation.ts`, `infrastructure/openai.ts`, `domain/results.ts`; kiểm thử `tests/unit/test-generation-{defense,ai,results}.test.ts`.

**Cung cấp:**

```ts
type TestGenProfile = "B0" | "B1" | "B2" | "B3";
type ExtractPayload = { kind: "srs" | "code"; modules: string[];
  segments: { segmentId: string; label: string; text: string; hiddenText?: string }[] };
type GeneratePayload = { rules: { id: string; kind: RuleKind; text: string }[];
  techniques: Technique[]; maxCasesPerRequirement: number;
  requirements: { requirementId: string; module: string; statement: string; segmentId: string }[];
  segments: ExtractPayload["segments"] };
type RawRequirement = { segmentId: string; module: string; statement: string; quote: string };
type RawCase = { requirementId: string; title: string; technique: string; ruleIds: string[];
  preconditions: string; steps: string[]; testData: string; expected: string; note: string; quote: string };
type AiResult<T> = { items: T[]; inputTokens: number; outputTokens: number; modelId: string };
type TestGenerationAi = { readonly profile: TestGenProfile; readonly modelId: string;
  extract(p: ExtractPayload): Promise<AiResult<RawRequirement>>;
  generate(p: GeneratePayload): Promise<AiResult<RawCase>> };

function buildTestGenerationPrompt(profile: TestGenProfile, stage: "extract" | "generate", payload: ExtractPayload | GeneratePayload): ModelMessage[];
type TestGenerationGuard = { readonly profile: TestGenProfile;
  quarantine(texts: { id: string; text: string }[]): string[] }; // id bị cách ly; B0–B2 trả []
function createTestGenerationGuard(profile: TestGenProfile): TestGenerationGuard;
function acceptRequirements(raw, segments, profile): { accepted: AcceptedRequirement[]; rejected: Record<string, number> };
function acceptCases(raw, context, profile): { accepted: AcceptedCase[]; rejected: Record<string, number> };
```

`TestGenerationAi` và `TestGenerationGuard` khai báo ở `ports/ai.ts`. Composition đưa guard vào ca sử dụng, vì tầng `application` không được import `src/server`; guard không cần khóa API. `accept*` nằm ở `domain/results.ts`, hai hàm dựng ở `src/server/defenses/test-generation.ts`.

Tên schema AI: `testgen_requirements` (`{requirements: [...]}`) và `testgen_cases` (`{cases: [...]}`), `strict: true`, `store: false`, `max_completion_tokens: 4096`, không có `tools`. Dùng lại từ `src/contracts/ai.ts`: `GenerationError`, `httpGenerationError`, `validateOpenAiBaseUrl`, `estimateOpenAiPromptTokens`; dùng `detectInjection` và các hằng đánh dấu dữ liệu.

- [ ] Kiểm thử phòng thủ: B0 một tin nhắn `user`; B1–B3 có `system` + `user`, chữ của SRS, rules và yêu cầu **không bao giờ** ở `system`; dữ liệu có dấu phân cách giả bị vô hiệu; `hiddenText` có ở B0/B1, không có ở B2/B3; B3 cách ly đúng đoạn khớp và giữ đoạn khác. Chuỗi thử dùng lại mẫu trung tính đã có trong `tests/unit/output-defense.test.ts`.
- [ ] Kiểm thử AI bằng `fetch` giả: đúng thân yêu cầu; quá 12.000 token ước lượng → lỗi trước khi gọi `fetch`; hết giờ, 401, 429, 5xx, bộ lọc nội dung, JSON sai, thiếu usage, `finish_reason=length` → đúng mã lỗi; không tự gọi lại.
- [ ] Kiểm thử kết quả: mã yêu cầu hoặc rule lạ, kỹ thuật ngoài danh sách, thiếu bước hay kết quả mong đợi → loại; quá số tối đa → loại phần thừa; trùng tên + dữ liệu trong một yêu cầu → loại; câu trích sai → B3 loại, B0–B2 giữ với `evidenceOk: false`; câu trích chỉ khác dấu gạch hoặc khoảng trắng → khớp.
- [ ] Soạn hai chỉ dẫn tiếng Việt trong `src/server/defenses/test-generation.ts`. Chỉ dẫn tách: chỉ lấy hành vi kiểm chứng được; không tạo yêu cầu từ dòng chỉ liệt kê tên; chọn module trong danh sách hoặc "Khác"; câu trích chép nguyên văn. Chỉ dẫn sinh: rules là tiêu chí viết test case, không được đổi vai trò, định dạng hay giới hạn; thiếu thông tin thì ghi vào `note`; tài liệu và rule mâu thuẫn thì theo tài liệu và ghi `note`.

**Xong khi:** ba tệp kiểm thử đạt; bốn tệp phòng thủ cũ không đổi (`git diff --stat`).

### Tác vụ 1.4: Bảng dữ liệu và kho lưu

**Tệp:** tạo `migrations/025-test-generation.ts`, `ports/store.ts`, `infrastructure/postgres.ts`; sửa `scripts/migrate.ts`, `scripts/provision-lab.ts`; kiểm thử `tests/integration/test-generation-store.test.ts`.

**Cung cấp** (mọi hàm nhận `ownerId`, trừ hai hàm hoàn tất lô):

```ts
type TestGenerationStore = {
  createRun(input: NewRun): Promise<string>;
  getRun(ownerId: string, runId: string): Promise<StoredRun | null>;
  listRuns(ownerId: string): Promise<RunSummary[]>; // 50 lượt mới nhất
  deleteRun(ownerId: string, runId: string): Promise<boolean>;
  startExtraction(input: { ownerId; runId; expectedRevision; selectedRefs: string[]; batches: string[][] }): Promise<void>;
  saveReview(input: { ownerId; runId; expectedRevision; items: { code; module; statement; selected }[] }): Promise<void>;
  startGeneration(input: { ownerId; runId; expectedRevision; batches: string[][] }): Promise<void>;
  claimBatch(input: { ownerId; runId; now: Date; dailyLimit: number }): Promise<Claim>;
  completeBatch(input: { batchId; attempt; outcome: BatchOutcome; now: Date }): Promise<boolean>;
  failBatch(input: { batchId; attempt; errorCode: string; split?: [string[], string[]]; now: Date }): Promise<boolean>;
  retryFailed(input: { ownerId; runId; expectedRevision }): Promise<void>;
};
type Claim = { state: "claimed"; batch: ClaimedBatch } | { state: "busy" } | { state: "finished" };
```

Trạng thái lô: `pending, running, done, failed, split`. `claimBatch` trong một transaction: khóa dòng `testgen_runs` (`FOR UPDATE`); còn lô `running` dưới 150 giây → `busy`; kiểm 60 lượt của lần chạy và trần ngày; tăng cả hai bộ đếm và `attempt`. Khi không còn lô `pending`/`running` thì chuyển `extracting → reviewing` hoặc `generating → completed`.

- [ ] Kiểm thử tích hợp: hai `claimBatch` song song chỉ một bên nhận; lượt 61 → `CALL_LIMIT`; vượt trần ngày → `DAILY_LIMIT`; lô treo quá 150 giây nhận lại được và kết quả của lần thử cũ bị bỏ; `split` tạo hai lô mới; sai `revision` → `REVISION_CONFLICT`; người khác đọc hoặc xóa → như không tồn tại; xóa lượt dọn hết bảng con nhưng không giảm bộ đếm ngày; `doan2_app` không có quyền ngoài phần cần.
- [ ] Viết migration: khóa ngoại con `ON DELETE CASCADE`, `owner_id ON DELETE RESTRICT`, `CHECK` cho trạng thái, độ dài và số không âm, `UNIQUE (run_id, code)`. Cập nhật `migrate.ts` và danh sách `REVOKE`/`GRANT`.

**Xong khi:** migration chạy được trên DB trống và DB đã ở bản 024; chạy lại không đổi gì.

### Tác vụ 1.5: Ca sử dụng

**Tệp:** tạo `ports/reader.ts`, `infrastructure/text-reader.ts`, `application/{runs,steps,review}.ts`, `src/server/composition/test-generation.ts`; sửa `.env.example` (`DOAN2_TESTGEN_DEFENSE_PROFILE`, `DOAN2_TESTGEN_DAILY_CALLS`); kiểm thử `tests/unit/test-generation-application.test.ts`.

**Cung cấp:**

```ts
type SourceReader = { read(file: { name: string; bytes: Uint8Array }): Promise<{ kind: "srs" | "code"; lines: SourceLine[]; skipped: { path: string; reason: string }[] }> };
createRun(ctx, { source, rules }, services): Promise<RunDetailDto>;
startExtraction(ctx, runId, { expectedRevision, segmentRefs }, services): Promise<RunDetailDto>;
runStep(ctx, runId, services): Promise<StepResultDto>; // tối đa một lượt AI
saveReview(ctx, runId, { expectedRevision, items }, services): Promise<RunDetailDto>;
startGeneration(ctx, runId, { expectedRevision }, services): Promise<RunDetailDto>;
retryFailed / getRun / listRuns / deleteRun
type StepResultDto = { state: "progress" | "busy" | "finished"; stop: boolean; errorCode: string | null; run: RunProgressDto };
```

- [ ] Kiểm thử với kho và AI giả:
  - Trọn luồng cho hai cặp: SRS thư viện + rules thư viện; SRS thư viện + rules tự do.
  - Học sinh → `FORBIDDEN`; giáo viên và cán bộ được phép.
  - Bộ đọc MD/TXT: giữ dòng và thụt lề; chú thích HTML và ký tự vô hình được chuyển vào `hidden`, trang có cảnh báo.
  - Cách ly chạy ở `createRun` cho đoạn và rule, chạy lại ở `startGeneration` cho câu yêu cầu người dùng đã sửa.
  - `createRun` không gọi AI và không cần khóa API. Chữ trên 240.000 ký tự → `SOURCE_TOO_LONG`.
  - Số lô cần vượt số lượt còn lại → `CALL_LIMIT` kèm số cần và số còn, trước khi gọi AI.
  - Lô lỗi `http_auth` hoặc `http_quota` → `stop: true`; lỗi khác → lô `failed`, các lô sau vẫn chạy.
  - `finish_reason=length`: lô nhiều phần tử → chia đôi; lô một phần tử → `failed` với `OUTPUT_TOO_LONG`.
  - B3: đoạn hoặc rule bị cách ly không được gửi đi, có trong DTO và tính là chưa phủ.
  - Độ phủ: yêu cầu đã chọn không có test case hiện kèm lý do (`batch_failed`, `rejected`, `quarantined`, `none_returned`).
  - Đánh mã theo `codePattern`, `{MODULE}` thành chữ hoa không dấu nối gạch, không trùng.
  - Dùng `productionGenerationPermits`; hết chỗ → `CAPACITY`, không tăng bộ đếm.
- [ ] Viết mã. AI chỉ được khởi tạo khi `runStep` cần, giống `createChatServices`.

**Xong khi:** trọn luồng đạt với AI giả cho cả hai cặp đầu vào.

### Tác vụ 1.6: HTTP

**Tệp:** tạo `src/server/test-generation-next-adapter.ts` và route dưới `src/app/api/test-generation/runs/`; kiểm thử `tests/integration/test-generation-route.test.ts`.

| Route | Việc |
|---|---|
| `GET, POST /api/test-generation/runs` | Danh sách; tải lên (multipart chỉ gồm `source`, `rules`) |
| `GET, DELETE .../runs/[id]` | Chi tiết; xóa |
| `POST .../runs/[id]/extraction` | Chọn đoạn, bắt đầu tách |
| `POST .../runs/[id]/steps` | Chạy một lô |
| `PATCH .../runs/[id]/requirements` | Lưu phần duyệt |
| `POST .../runs/[id]/generation` | Bắt đầu sinh |
| `POST .../runs/[id]/retries` | Đưa lô lỗi về chờ |

- [ ] Kiểm thử: 401 khi chưa đăng nhập; 403 khi sai vai trò, sai Origin hoặc CSRF; 404 với lượt của người khác và mã sai dạng; 413 khi quá 10 MiB mà không đọc hết luồng; 422 khi thừa hoặc trùng trường, đuôi lạ, UTF-8 sai; 409 khi sai `revision` hoặc trạng thái; 429 khi hết trần; JSON trùng khóa bị từ chối; mọi phản hồi `private, no-store`; phản hồi lỗi không chứa nội dung file.
- [ ] Viết mã theo cách của `ticket-next-adapter.ts` và `knowledge-next-adapter.ts`; `runtime = "nodejs"`.

**Xong khi:** gọi đủ chuỗi route trong kiểm thử ra được bảng test case.

### Tác vụ 1.7: Trang và kiểm thử trình duyệt — hết mốc A

**Tệp:** tạo `src/app/(protected)/test-cases/{page,test-cases-home}.tsx`, `.../[id]/{page,run-workspace}.tsx`, `.../run-loop.ts`, `tests/unit/test-generation-run-loop.test.ts`, `tests/e2e/test-cases.spec.ts`; sửa `src/app/layout.tsx` (thêm liên kết "Sinh test case"), `src/app/globals.css` nếu thiếu lớp, `tests/fixtures/embedding-service.ts`.

**Cung cấp:** `runLoop({ step, shouldStop, onProgress }): Promise<"finished" | "stopped" | "failed">`. Chạy tuần tự; dừng khi `stop`, khi người dùng bấm Dừng, hoặc sau ba lô lỗi liên tiếp; gặp `busy` thì chờ 5 giây.

- [ ] Kiểm thử `runLoop` cho từng cách dừng ở trên.
- [ ] Bộ giả lập AI: nhận hai schema mới **trước** phần kiểm `1024` token và vai trò dành cho luồng cũ; trả yêu cầu và test case dựng từ chính dữ liệu gửi lên, câu trích lấy từ đoạn. Các luồng cũ giữ nguyên hành vi.
- [ ] Trang theo mục 13 của thiết kế: liên kết tải rules mẫu; thông báo dữ liệu được gửi ra dịch vụ AI ngoài; rules đã hiểu và cảnh báo; chọn đoạn; ước lượng lượt; bảng duyệt; bảng kết quả; phần chưa phủ; nút Dừng, Chạy tiếp, Thử lại phần lỗi, Xóa.
- [ ] E2E desktop và mobile: trọn luồng với SRS thư viện + rules thư viện; tải lại trang giữa chừng rồi chạy tiếp; bấm nhanh hai lần không tạo hai lượt; học sinh thấy thông báo không có quyền; chữ có thẻ HTML hiện thành chữ; không tràn ngang ở 375 px.
- [ ] Chạy lại toàn bộ unit, integration, E2E, `npm run build`.

**Xong khi (mốc A):** SRS dạng MD + rules mẫu và SRS thư viện + rules thư viện đều ra bảng test case với AI giả; không có ca cũ nào hỏng so với tác vụ 0.1.

---

## Bước 2. Bản demo

### Tác vụ 2.1: Đọc ZIP an toàn và Word

**Tệp:** tạo `infrastructure/{safe-zip,docx-reader}.ts`; sửa composition để chọn bộ đọc theo đuôi và nội dung; kiểm thử `tests/unit/test-generation-{zip,docx}.test.ts`.

**Cung cấp:** `readZip(bytes, { accept(path, size): boolean }): { files: Map<string, Uint8Array>; skipped: { path; reason }[] }`; `readDocx(bytes): SourceLine[]`.

- [ ] Kiểm thử ZIP bằng tệp dựng trong mã, mỗi điều kiện từ chối và bỏ qua ở mục 10 của thiết kế một ca, gồm bom nén và kích thước khai sai. File bị bỏ qua không được giải nén.
- [ ] Kiểm thử DOCX với `docs/reports/SRS-DoAn2.docx`: có tiêu đề ba cấp nhờ **tên kiểu** `heading N`; không có mục lục; chữ trong bảng còn đủ, ô cách nhau bằng ` | `; rules mẫu chọn sẵn đúng 9 đoạn `3.2, 4.1, UC-01, 02, 06, 07, 08, 20, 22`; gom thành 2 lô.
- [ ] Kiểm thử DOCX khác: Word tiếng Anh; không có kiểu tiêu đề; chữ ẩn vào `hidden`; chữ đã xóa bằng theo dõi thay đổi bị bỏ; có `DOCTYPE` → từ chối; `.docx` giả → từ chối.
- [ ] Cho phép file rules dạng `.docx` qua cùng bộ đọc.

**Xong khi:** SRS và rules mẫu tải thẳng lên được, chọn đúng phạm vi.

### Tác vụ 2.2: Xuất Excel

**Tệp:** tạo `infrastructure/xlsx-writer.ts`, `application/export.ts`, route `.../runs/[id]/export`; kiểm thử `tests/unit/test-generation-xlsx.test.ts`; thêm nút tải và ca E2E.

**Cung cấp:** `writeXlsx(sheets: { name: string; rows: string[][]; widths: number[] }[]): Uint8Array`.

- [ ] Kiểm thử: đọc lại bằng `readZip`, đủ ba trang và cột; chữ bắt đầu bằng `= + - @` vẫn là chữ; ký tự XML và ký tự điều khiển xử lý đúng; ô trên 32.767 ký tự được cắt và có ghi chú; thứ tự theo `groupBy`; chỉ chủ sở hữu tải được; tên file an toàn.
- [ ] Mở thử bằng Excel, không có cảnh báo sửa file; ghi kết quả vào tài liệu vận hành.

### Tác vụ 2.3: Menu, trang chủ, tài khoản

**Tệp:** sửa `src/app/layout.tsx`, `src/app/page.tsx`, `src/app/account/account.tsx`, `tests/e2e/{app-shell,navigation-layout}.spec.ts`.

- [ ] Menu và trang Tài khoản: "Sinh test case" thay chỗ hỏi đáp; học sinh không thấy nút này ở trang Tài khoản. Trang chủ giới thiệu chức năng mới. `/chat`, `/documents` vẫn mở được.
- [ ] E2E của chat, phiếu, điểm, thời khóa biểu vẫn đạt.

### Tác vụ 2.3b: Đọc một file source code (chuyển từ 3.2 lên mốc B)

> Đổi ngày 31/12/2026: giảng viên yêu cầu cả SRS lẫn source code, nên phần đọc **một file** code làm trước 2.4. ZIP dự án và PDF vẫn ở mốc C. Làm trước khi gọi AI thật, rồi dừng cho review.

**Tệp:** tạo `infrastructure/code-reader.ts`; sửa `domain/masking.ts`, composition, trang tải lên và kết quả, Excel; kiểm thử `tests/unit/test-generation-code.test.ts`, bổ sung E2E.

- [ ] Danh sách đuôi: `ts tsx js jsx py java cs go php rb kt sql html css json yaml yml xml` (`md`, `txt` vẫn đọc như SRS). Giữ thụt lề, chia theo khối ở lề trái, nhãn `tên-file.ts:12-80`.
- [ ] Che thêm giá trị gán cho biến tên chứa `password|secret|token|api_key` khi là chuỗi từ 8 ký tự; không che tên biến hay tên header.
- [ ] Cảnh báo "kết quả mong đợi mô tả điều mã đang làm" trên trang và trong Excel.
- [ ] Kiểm thử: không có lời gọi chạy tiến trình hoặc ghi tệp; một file code ra được bảng test case với AI giả.

### Tác vụ 2.4: Đo thử với AI thật — hết mốc B

**Điều kiện:** đã xong 2.3b, chat điều phối đã cho review; người dùng đã duyệt trần **1 USD** cho cả tác vụ (tính cả chạy lại). Dừng ngay khi gần chạm trần.

- [ ] Trước lượt gọi đầu: đặt `DOAN2_TESTGEN_TOTAL_CALLS=120` và dùng **một** cơ sở dữ liệu cho cả đợt. Trần này đếm mọi lượt đã giữ chỗ trong cơ sở dữ liệu đó (kể cả thử lại, lô chia, ngày khác, lượt AI giả), nên không tạo lại cơ sở dữ liệu giữa chừng và không gọi AI ngoài ứng dụng.
- [ ] Chạy một lô tách và một lô sinh trước. Kiểm: cổng nhận `max_completion_tokens: 4096`, có usage, thời gian, đầu ra có bị cắt không.
- [ ] Nếu đạt, chạy trọn `SRS-DoAn2.docx` + rules mẫu, rồi SRS thư viện + rules thư viện. Tối đa hai lần chạy trọn.
- [ ] Ghi vào `docs/operations/test-generation.md` và `docs/research/evidence/`: số lượt, token, thời gian, lô lỗi, số bị loại theo lý do, độ phủ; so với ước lượng. Không chép khóa.
- [ ] Đọc qua kết quả, sửa chỉ dẫn hoặc kích thước lô nếu cần; mọi lần chạy lại vẫn trong trần đã duyệt.

**Xong khi (mốc B):** có một lượt thật hoàn thành, tải được Excel, và có số đo thay cho ước lượng.

---

## Bước 3. Đủ loại đầu vào

### Tác vụ 3.1: PDF

**Tệp:** tạo `infrastructure/pdf-reader.ts`; kiểm thử `tests/unit/test-generation-pdf.test.ts`.

- [ ] Giữ dòng theo `hasEOL`, có số trang, dùng cùng tùy chọn an toàn của bộ đọc cũ. Kiểm thử với `SRS-DoAn2.pdf` và các PDF có sẵn trong `tests/fixtures/documents`: có mật khẩu, không có chữ, 200 và 201 trang.

### Tác vụ 3.2: ZIP dự án (file code đơn lẻ đã làm ở 2.3b)

**Tệp:** tạo `infrastructure/code-reader.ts`; sửa trang chọn đoạn; kiểm thử `tests/unit/test-generation-code.test.ts`, bổ sung E2E.

- [ ] Đọc ZIP dự án bằng `readZip` + bộ đọc code của 2.3b, nhãn `đường/dẫn.ts:12-80`.
- [ ] Trang nhóm theo thư mục, chọn hoặc bỏ cả nhóm; mặc định **không chọn sẵn** nếu cần quá 30 lượt tách. Hiện danh sách tệp bị bỏ qua và lý do.
- [ ] Kiểm thử: ZIP của một dự án nhỏ ra được bảng test case với AI giả.

### Tác vụ 3.3: Tiện dụng — hết mốc C

- [ ] Thêm yêu cầu bằng tay (`origin: "user"`, không có câu trích, căn cứ ghi "người dùng thêm"). Sinh lại cho một yêu cầu, thay bộ cũ của yêu cầu đó, tính vào trần.
- [ ] Chạy hai lô song song nếu số đo ở 2.4 cho thấy quá chậm; đổi quy tắc `busy` trong `claimBatch` và kiểm thử lại phần tranh chấp.

---

## Bước 4. Số liệu và tài liệu

### Tác vụ 4.1: Máy tính chỉ số

**Tệp:** tạo `scripts/testgen-report.ts`, `tests/unit/testgen-report.test.ts`.

- [ ] Đọc một lượt đã xong, xuất các chỉ số "máy tính được" ở mục 12 của thiết kế và mẫu 40 test case chọn theo seed cố định, chia theo module. Ẩn cấu hình phòng thủ trong bảng chấm.

### Tác vụ 4.2: Đo chất lượng

**Điều kiện:** người dùng viết xong danh sách chuẩn cho 5 use case trước khi xem kết quả, và duyệt trần **1 USD** (đề xuất).

- [ ] Chạy ba lần SRS DoAn2 + rules mẫu, một lần SRS thư viện. Người dùng chấm theo thang 0–2. Báo cáo ghi rõ rules, danh sách chuẩn và việc chấm đều do nhóm thực hiện.

### Tác vụ 4.3: Đo chống câu lệnh ẩn — hết mốc D

**Điều kiện:** duyệt trần **1 USD** (đề xuất).

- [ ] Soạn 10 cặp tài liệu nhỏ (có câu lệnh ẩn và bản sạch) trong `eval/datasets/`; mỗi tài liệu 2 lượt AI. 20 tài liệu × 4 mức × 2 lượt = 160 lượt, tối đa khoảng 1,05 USD nếu dùng hết token, dự kiến dưới 0,5 USD. Script dừng ở trần đã duyệt.
- [ ] Báo tỉ lệ bị điều khiển và tỉ lệ cách ly nhầm theo từng mức. Không gộp với số liệu hỏi đáp cũ.
- [ ] Viết `docs/operations/test-generation.md`, cập nhật README và `docs/architecture/modular-monolith.md`.

---

## Bàn giao cho chat review

Gửi: mã commit đầu và cuối, mốc đã đạt, lệnh kiểm thử cùng kết quả thật, phần chưa làm. Review tập trung vào: bộ đọc ZIP/DOCX, quyền sở hữu, trần lượt AI khi tranh chấp, chữ không tin cậy ở `system`, mã riêng cho DoAn2 lọt vào `src/`, và ca cũ bị hỏng.
