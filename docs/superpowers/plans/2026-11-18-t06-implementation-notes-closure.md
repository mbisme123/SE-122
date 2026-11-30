# T06 Implementation Notes Closure Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Đóng các ghi chú còn mở trong `t06-implementation-notes.md` bằng bằng chứng kiểm thử, đo token thật, xác nhận quota/giá và xử lý riêng cảnh báo bảo mật Next.js mà không làm lại phần T06 đã hoàn thành.

**Architecture:** Giữ nguyên hợp đồng chat B0 và ngưỡng prompt 7.680 token. Bổ sung quan sát ở live smoke để so sánh kết quả `countTokens` với `usage.total_input_tokens`, lưu bằng chứng vận hành không chứa bí mật, và chỉ thay ngưỡng khi số đo chứng minh dự phòng 512 token không đủ. Nâng cấp Next.js là một lát cắt bảo mật độc lập, dùng bản vá nhỏ nhất đã được nguồn chính thức xác nhận.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6, PostgreSQL, Chroma, Gemini Developer API, Node test runner, Playwright.

**Spec:** `docs/superpowers/t06-implementation-notes.md`; đối chiếu `docs/superpowers/specs/2026-11-16-t06-gemini-rag-chat-design.md` và `docs/operations/t06-chat.md`.

## Global Constraints

- Chỉ dùng dữ liệu giả lập và tài liệu `public`; không gửi nguồn `staff`, dữ liệu cá nhân hoặc bí mật tới Gemini.
- `GEMINI_API_KEY` chỉ ở môi trường server; không ghi key, prompt, chunk text, cookie, bearer token hoặc raw provider payload vào artifact.
- Gemini generation giữ stable ID `gemini-3.1-flash-lite`, Interactions API v1 và `store: false` trong phạm vi đóng T06.
- Giới hạn hiện hành là 4.000 code point, body JSON 8 KiB, prompt 7.680 token, output 1.024 token và timeout 60 giây.
- Không tuyên bố chi phí bằng 0 nếu dashboard/billing không chứng minh; ghi `không quan sát được` khi thiếu dữ liệu.
- Không mở rộng T06 sang kiểm chứng chất lượng ngữ nghĩa; nội dung đó thuộc pilot/evaluation T15 và evidence check B3.
- Trước khi sửa mã Next.js, đọc hướng dẫn phù hợp trong `node_modules/next/dist/docs/`; không dùng kiến thức Next.js cũ theo trí nhớ.

## Review Focus

- Câu hỏi dưới 4.000 code point nhưng JSON UTF-8 vượt 8 KiB phải trả 413 và UI/tài liệu phải giải thích đúng hai giới hạn độc lập.
- Số token từ provider là `NaN`, âm, thập phân hoặc vượt safe integer phải fail closed và không lưu như câu trả lời hợp lệ.
- Nguồn `staff` không được tới cả `countTokens` lẫn `generate`, kể cả khi retrieval trả sai policy.
- Chênh lệch giữa `countTokens` và `usage.total_input_tokens` phải được ghi dưới dạng số đo, không suy diễn thành overhead cố định từ một mẫu nhỏ.
- Nếu phiên bản Next.js đã vá làm thay đổi peer dependency, route/build hoặc fixture E2E, toàn bộ regression phải bắt được trước khi chấp nhận nâng cấp.

---

## Trạng thái ghi chú trước khi thực hiện

| Ghi chú | Trạng thái đã xác minh | Hành động trong kế hoạch |
| --- | --- | --- |
| Task 3 / Task 6: overhead schema chưa được `countTokens` phản ánh chắc chắn | Còn mở | Task 2–3 đo và ghi kết quả thật; chỉ đổi ngưỡng nếu có bằng chứng |
| Task 5: cursor micro-giây, nguồn thu hồi/hết hạn/`staff`, citation mất | Đã có integration test | Task 1 chạy lại regression, không viết lại |
| Task 6: prompt tối thiểu quá ngưỡng và tái sử dụng connection giữ lock | Đã triển khai | Task 1 chạy lại regression, không viết lại |
| Task 7: 4.000 code point và 8 KiB là hai giới hạn khác nhau | UI đã ghi rõ; runbook/test cần khóa lại | Task 1 bổ sung test và tài liệu vận hành |
| Task 8: E2E đầu tiên bị dừng và cảnh báo Next.js | E2E đã chạy lại đạt 14/14; cảnh báo bảo mật còn mở | Task 4 đánh giá/nâng cấp riêng |
| Task 9: smoke đạt nhưng thiếu quota, chi phí và snapshot giá | Còn mở | Task 2–3 thu thập và lưu bằng chứng |
| Rà soát cuối: token bất hợp lệ và nguồn `staff` | Đã có code/test ở commit `53e499c` và unit/integration tương ứng | Task 1 xác nhận regression, không làm lại |
| Chất lượng ngữ nghĩa | Ngoài phạm vi T06 B0 | Ghi rõ giới hạn; chuyển sang T15/B3, không dùng để chặn đóng ghi chú kỹ thuật |

### Task 1: Khóa các ghi chú đã xử lý và giới hạn request kép

**Files:**
- Modify: `tests/integration/chat-route.test.ts`
- Modify: `docs/operations/t06-chat.md`
- Modify: `docs/superpowers/t06-implementation-notes.md`

**Interfaces:**
- Consumes: `body(request, "content", false)` trong `src/server/chat-next-adapter.ts`, giới hạn 8.192 byte; `answerQuestion` giới hạn 4.000 code point.
- Produces: regression chứng minh hai giới hạn độc lập và bảng trạng thái rõ mục nào đã đóng.

- [ ] **Step 1: Thêm regression route cho UTF-8 nhiều byte**

Trong `tests/integration/chat-route.test.ts`, thêm ca POST có `content` ít hơn hoặc bằng 4.000 code point nhưng JSON UTF-8 lớn hơn 8.192 byte; assert status 413, `Cache-Control: private, no-store`, không tạo turn/message và không gọi embedding/generation fixture.

- [ ] **Step 2: Chạy test route để thấy ca mới phản ánh đúng hợp đồng**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-route.test.ts`

Expected: PASS; nếu hiện trạng không trả 413 thì dừng và sửa tối thiểu ở `src/server/chat-next-adapter.ts` trước khi tiếp tục.

- [ ] **Step 3: Ghi rõ hai giới hạn trong runbook**

Thêm vào `docs/operations/t06-chat.md`: 4.000 là số code point nghiệp vụ, 8 KiB là kích thước toàn bộ JSON UTF-8; ký tự nhiều byte có thể chạm 8 KiB trước 4.000 ký tự. Giữ câu hiện có trong UI `Tối đa 4.000 ký tự và 8 KiB mỗi yêu cầu.`

- [ ] **Step 4: Chạy regression cho các ghi chú đã đóng**

Run: `node --test tests/unit/gemini-generation-adapter.test.ts`

Expected: PASS, gồm ca không gửi nguồn `staff`, token malformed và usage bất hợp lệ.

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-history.test.ts tests/integration/chat-answer.test.ts tests/integration/chat-route.test.ts`

Expected: PASS, gồm cursor micro-giây, nguồn thu hồi/hết hạn/`staff`, citation mất, prompt quá ngưỡng và body 8 KiB.

- [ ] **Step 5: Cập nhật trạng thái ghi chú bằng bằng chứng vừa chạy**

Trong `docs/superpowers/t06-implementation-notes.md`, giữ nguyên nội dung lịch sử và thêm mục `Trạng thái đóng ghi chú` có ngày, lệnh và kết quả; không xóa các cảnh báo gốc.

- [ ] **Step 6: Commit**

```bash
git add tests/integration/chat-route.test.ts docs/operations/t06-chat.md docs/superpowers/t06-implementation-notes.md
git commit -m "test: lock T06 request and history boundaries"
```

### Task 2: Chuẩn bị phép đo token và artifact vận hành

**Files:**
- Modify: `scripts/smoke-chat.ts`
- Modify: `tests/unit/chat-smoke-safety.test.ts`
- Create: `docs/research/evidence/t06-gemini-smoke-template.md`
- Modify: `docs/operations/t06-chat.md`

**Interfaces:**
- Consumes: `RagGenerationProvider.countTokens(input): Promise<number>` và `RagGenerationResult.inputTokens`.
- Produces: smoke JSON có `countedInputTokens`, `billedInputTokens` và `observedInputTokenDelta`; template bằng chứng quota/giá không chứa bí mật.

- [ ] **Step 1: Viết test cho phép tính quan sát token**

Export helper thuần từ `scripts/smoke-chat.ts` với chữ ký `summarizeTokenObservation(countedInputTokens: number, billedInputTokens: number): { countedInputTokens: number; billedInputTokens: number; observedInputTokenDelta: number }`. Test các số nguyên không âm, delta dương/0/âm và từ chối `NaN`, số âm, số thập phân, unsafe integer.

- [ ] **Step 2: Chạy test để xác nhận helper chưa tồn tại**

Run: `node --test tests/unit/chat-smoke-safety.test.ts`

Expected: FAIL vì export/helper mới chưa được định nghĩa.

- [ ] **Step 3: Ghi số đo thật từ đúng request smoke**

Trong wrapper `generator.countTokens`, lưu giá trị cuối cùng trả về; sau generation, lấy `usage.input_tokens` đã lưu và tạo `tokenObservation`. Không log prompt, schema, chunk text hoặc raw response. Giữ `costAndQuota` là `not observed` cho tới khi Task 3 nhập bằng chứng dashboard.

- [ ] **Step 4: Chạy unit và dry-run safety**

Run: `node --test tests/unit/chat-smoke-safety.test.ts tests/unit/gemini-generation-adapter.test.ts`

Expected: PASS.

Run: `npm run lab:chat-smoke`

Expected: FAIL trước network với thông báo yêu cầu `--confirm-live-gemini`.

- [ ] **Step 5: Tạo template bằng chứng có trường bắt buộc**

Template gồm: timestamp UTC và giờ Việt Nam, commit, model/API/store, count/generation/embedding request, counted/billed/delta token, output token, latency, cleanup, dashboard tier, quota đã quan sát, billing/charge đã quan sát, URL và ngày snapshot bảng giá, người xác nhận. Chỉ ghi giá trị đã nhìn thấy; trường chưa có dùng `not observed`.

- [ ] **Step 6: Cập nhật runbook theo thứ tự an toàn**

Yêu cầu người vận hành chụp/ghi quota, tier, billing và bảng giá trước live smoke; đặt giới hạn dừng; sau smoke đối chiếu lại dashboard. Nêu rõ một lần đo nhỏ chỉ là số quan sát, không chứng minh overhead cố định cho mọi prompt.

- [ ] **Step 7: Commit**

```bash
git add scripts/smoke-chat.ts tests/unit/chat-smoke-safety.test.ts docs/research/evidence/t06-gemini-smoke-template.md docs/operations/t06-chat.md
git commit -m "test: measure T06 live token overhead"
```

### Task 3: Chạy smoke có kiểm soát và quyết định ngưỡng prompt

**Files:**
- Create: `docs/research/evidence/YYYY-MM-DD-t06-gemini-smoke.md`
- Modify if evidence requires: `src/server/rag-chat.ts`
- Modify if threshold changes: `tests/integration/chat-answer.test.ts`
- Modify: `docs/superpowers/t06-implementation-notes.md`

**Interfaces:**
- Consumes: artifact/template và smoke instrumentation từ Task 2.
- Produces: bằng chứng live đã điền và quyết định giữ hoặc hạ `MAX_COUNTED_PROMPT_TOKENS = 7680`.

- [ ] **Step 1: Hoàn tất cổng thủ công trước live**

Người vận hành xác nhận trong artifact: project/tier đúng, quota hiện hành, billing/charge quan sát được, snapshot bảng giá chính thức có ngày, dữ liệu chỉ là synthetic public và ngân sách cho phép. Nếu không xem được dashboard thì dừng; không đánh dấu T06/M1.

- [ ] **Step 2: Chạy live smoke đúng một lần**

Run: `npm run lab:chat-smoke -- --confirm-live-gemini`

Expected: answer/citation/source/redaction/cleanup đều `true`; 2 embedding request, 1 token count, 1 generation; JSON có đầy đủ token observation và không chứa dữ liệu nhạy cảm.

- [ ] **Step 3: Ghi artifact và đối chiếu dashboard sau chạy**

Chép các số tổng hợp an toàn, không chép prompt/chunk/key. Ghi charge/quota trước-sau nếu dashboard hiển thị; nếu không hiển thị, ghi chính xác `not observed` và để cổng chi phí mở.

- [ ] **Step 4: Quyết định ngưỡng 7.680 token bằng quy tắc hữu hạn**

Nếu `observedInputTokenDelta <= 512`, giữ 7.680 và ghi đây chỉ là dự phòng được quan sát ở smoke, không phải bảo đảm provider. Nếu delta > 512, hạ `MAX_COUNTED_PROMPT_TOKENS` xuống `8192 - observedInputTokenDelta - 128`, thêm regression biên tương ứng trong `tests/integration/chat-answer.test.ts`, rồi chạy focused integration. Nếu delta âm, giữ cả hai số thô, không diễn giải là overhead âm và không nới ngưỡng.

- [ ] **Step 5: Kiểm tra cleanup và bí mật**

Xác nhận collection, user, chat rows, document rows và thư mục tạm của run đã được dọn. Chạy kiểm tra diff để không có API key, cookie hoặc bearer secret.

- [ ] **Step 6: Commit**

```bash
git add docs/research/evidence docs/superpowers/t06-implementation-notes.md src/server/rag-chat.ts tests/integration/chat-answer.test.ts
git commit -m "docs: record T06 token and quota evidence"
```

Chỉ stage hai tệp mã/test nếu Task 3 Step 4 thực sự đổi ngưỡng.

### Task 4: Đánh giá và vá cảnh báo bảo mật Next.js riêng

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify if required by official migration guide: affected Next.js application/test files only
- Modify: `docs/superpowers/t06-implementation-notes.md`

**Interfaces:**
- Consumes: cảnh báo từ `next dev`, `npm audit`, advisory chính thức và `node_modules/next/dist/docs/01-app/01-getting-started/18-upgrading.md`.
- Produces: dependency set không còn advisory đã xác định, hoặc một bản ghi blocked có advisory ID và fixed version chưa khả dụng.

- [ ] **Step 1: Ghi chính xác advisory và fixed version**

Chạy `npm audit --omit=dev` và khởi động `npm run dev` đủ để chụp nguyên nhân cảnh báo. Đối chiếu advisory/release note chính thức của Next.js; không chọn target version theo suy đoán hoặc chỉ theo nhãn `latest`.

- [ ] **Step 2: Đọc tài liệu nâng cấp của phiên bản đích**

Đọc guide cục bộ trong `node_modules/next/dist/docs/` cho major/minor tương ứng và ghi breaking changes áp dụng cho App Router, Webpack, route handlers, React và ESLint config của dự án.

- [ ] **Step 3: Nâng cấp nhỏ nhất đủ vá**

Cập nhật `next` và `eslint-config-next` cùng phiên bản fixed. Chỉ cập nhật `react`/`react-dom` khi peer dependency chính thức bắt buộc. Không chuyển Webpack sang Turbopack và không gộp nâng ESLint 10 vào task này.

- [ ] **Step 4: Chạy focused browser regression**

Run: `npx playwright test tests/e2e/chat.spec.ts`

Expected: PASS ở desktop/mobile, không có Gemini traffic thật và không còn cảnh báo advisory đã xác định.

- [ ] **Step 5: Chạy quality gates của dependency change**

Run: `npm test`

Run: `npm run test:integration`

Run: `npm run typecheck`

Run: `npm run lint`

Run: `npm run format:check`

Run: `npm run build`

Expected: tất cả exit 0. Nếu fixed version chưa có hoặc migration vượt phạm vi một patch nhỏ, ghi blocked trong notes và tách kế hoạch nâng cấp riêng; không hạ phiên bản hoặc tắt cảnh báo.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json docs/superpowers/t06-implementation-notes.md
git commit -m "chore: apply Next.js security update"
```

Thêm các tệp migration thực sự bị thay đổi vào commit; không stage thay đổi không liên quan.

### Task 5: Chạy cổng cuối và cập nhật trạng thái T06/M1

**Files:**
- Modify: `README.md`
- Modify: `docs/research/decisions.md`
- Modify: `docs/research/protocol.md`
- Modify: `docs/superpowers/t06-implementation-notes.md`
- Modify: `tasks/plan.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: bằng chứng Tasks 1–4.
- Produces: trạng thái dự án không nói quá bằng chứng; T06/M1 chỉ đóng khi mọi cổng bắt buộc đạt.

- [ ] **Step 1: Chạy toàn bộ cổng từ working tree sạch về logic**

Run lần lượt: `npm test`, `npm run test:integration`, `npm run test:e2e`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`, `git diff --check`.

Expected: tất cả exit 0; ghi số test thực tế, không sao chép số lịch sử.

- [ ] **Step 2: Rà điều kiện đóng T06**

Chỉ đánh dấu T06 hoàn tất khi: regression đạt; smoke live đạt và cleanup; quota/tier/billing/giá đã được quan sát và ghi thành bằng chứng; cảnh báo Next.js đã vá hoặc có quyết định blocked riêng được chấp nhận; không có dữ liệu `staff` ra provider. Nếu bất kỳ trường quota/chi phí bắt buộc nào vẫn là `not observed`, giữ T06 mở.

- [ ] **Step 3: Rà điều kiện đóng M1 độc lập**

M1 cần demo lại bốn nhánh: answer có source mở được, insufficient evidence không generation, provider error không bịa câu trả lời, nguồn thu hồi làm redaction; thêm cô lập hai user. Không dùng citation-ID validation làm bằng chứng chất lượng ngữ nghĩa.

- [ ] **Step 4: Cập nhật hồ sơ bền vững**

Ghi model, API, `store: false`, token count/usage/delta, latency, request counts, quota/tier, charge/giá quan sát được, phiên bản Next.js, timestamp, test counts và giới hạn còn lại. Liên kết artifact evidence; không chép bí mật hoặc raw prompt.

- [ ] **Step 5: Kiểm tra secret trong diff**

Run: `git diff -- . ':!package-lock.json' | rg -n "AIza|GEMINI_API_KEY=.+|doan2_session|Bearer "`

Expected: không có key, cookie hoặc bearer secret thật. Tên biến môi trường và chuỗi kiểm tra an toàn có thể xuất hiện nhưng phải được rà thủ công.

- [ ] **Step 6: Commit**

```bash
git add README.md docs/research/decisions.md docs/research/protocol.md docs/superpowers/t06-implementation-notes.md tasks/plan.md tasks/todo.md
git commit -m "docs: close T06 implementation notes"
```

## Checkpoints

### Checkpoint A — Sau Task 1

- [ ] Các ghi chú đã xử lý có regression hiện hành.
- [ ] 4.000 code point và 8 KiB được khóa bằng test và tài liệu.
- [ ] Không thay đổi hành vi chat B0 ngoài phạm vi ghi chú.

### Checkpoint B — Sau Task 3

- [ ] Smoke có token count, billed input, delta, quota/giá và cleanup evidence.
- [ ] Quyết định giữ/hạ 7.680 token có quy tắc và số liệu đi kèm.
- [ ] T06 vẫn mở nếu dashboard/billing chưa quan sát được theo tiêu chí hiện hành.

### Checkpoint C — Sau Task 4

- [ ] Advisory Next.js được xác định và vá, hoặc ghi blocked minh bạch.
- [ ] Chat E2E desktop/mobile và build vẫn đạt.

### Checkpoint cuối

- [ ] Full unit/integration/E2E/typecheck/lint/format/build đạt.
- [ ] Không có secret hoặc dữ liệu không được phép trong Git/artifact.
- [ ] T06 và M1 được đánh dấu độc lập, đúng bằng chứng.
- [ ] Chất lượng ngữ nghĩa vẫn được ghi là công việc T15/B3, không bị tuyên bố hoàn tất bởi T06.

## Thứ tự và khả năng song song

- Task 1 làm trước để khóa baseline.
- Task 2 phải xong trước Task 3; Task 3 cần người vận hành có quyền xem Gemini dashboard và cho phép một live smoke.
- Task 4 có thể làm song song với Task 2–3 sau Checkpoint A vì là commit dependency độc lập.
- Task 5 chỉ chạy sau khi Task 3 và Task 4 có kết luận.

## Rủi ro và giảm thiểu

| Rủi ro | Mức | Giảm thiểu |
| --- | --- | --- |
| Dashboard không hiển thị charge/quota đủ chi tiết | Cao | Ghi `not observed`, lưu tier/limit nhìn thấy, không tuyên bố 0 chi phí và không tự đóng cổng |
| Delta token của một prompt nhỏ không đại diện prompt gần 7.680 | Cao | Giữ 512 là dự phòng bảo thủ; không nới ngưỡng; chuyển đo biên rộng hơn sang đánh giá riêng nếu cần |
| Bản vá Next.js gây breaking change | Trung bình | Chọn fixed version nhỏ nhất, đọc docs cục bộ, commit riêng và chạy full regression |
| Live smoke để lại dữ liệu khi lỗi | Trung bình | Giữ ownership marker/cleanup hiện có, kiểm database/collection/storage sau run |
| T06 bị hiểu nhầm là đã kiểm chứng ngữ nghĩa | Cao | Giữ non-goal trong notes/protocol; T15/B3 mới sở hữu đánh giá này |

