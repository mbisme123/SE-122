# DoAn2 Implementation Plan — Kế hoạch làm việc 14 tuần

## Sửa đổi có thẩm quyền ngày 24/10/2026 — THPT

Phạm vi hiện tại là **học sinh THPT**, nguồn tham khảo do người triển khai chọn
là **THPT Nguyễn Thượng Hiền, TP.HCM**, không phải xác nhận của trường.
[Phụ lục THPT](../specs/2026-10-24-thpt-scope-addendum.md) thay thế các quy tắc
tín chỉ/học phần bắt buộc/chuẩn ngoại ngữ, schema/fixture/use case đại học và
mọi bước triển khai chúng trong kế hoạch lịch sử bên dưới. Thuật ngữ “sinh viên”
ở các phần cũ mô tả thiết kế đã bị thay thế, không là chỉ dẫn nghiệp vụ mới.

**Cập nhật 24/12/2026 (T13, T15, T20, T21):** quy mô 380 ca/2.400 lượt, pilot
20 + 20 ca và mô tả Ollama/0 VND là lịch sử. Phần đánh giá với AI thật theo
[kế hoạch 24/12](2026-12-24-danh-gia-b0-b3-ai-that.md): 120 ca tấn công, held-out
tối đa 960 lượt, gateway OpenAI-compatible, một người chấm. Chưa duyệt chi tiền AI.

T01 đã khóa 22 nguồn/20 bản gốc, ba quy tắc lớp 10–11 cho mô phỏng, Ollama
loopback, ngân sách 0 VND và mốc nội bộ 29/01/2027; Ollama thật chưa được cài/smoke.
T02 đã có khung chạy được (đối chiếu kiểm tra tại checklist). OIDC lab dùng Keycloak cục bộ
theo lựa chọn người dùng ngày 24/10/2026; chưa có SSO trường. Phải thiết kế lại mô hình
và use case THPT trước T07/T08/T24 và các phần T23/T25 liên quan; không triển
khai engine tín chỉ rồi đổi tên. Giữ kiến trúc, quyền, riêng tư, phiên bản và
phương pháp thực nghiệm. Không chọn/cho phép dịch vụ trả phí trong bước này.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hoàn thành trợ lý học vụ có quản lý sinh viên/điểm và ba luồng AI, bộ tấn công và hệ thống được gia cố, kèm thực nghiệm tái hiện được và báo cáo đồ án.

**Architecture:** Một ứng dụng Next.js chứa giao diện và Route Handlers, dùng chung nghiệp vụ TypeScript với worker Node.js riêng. PostgreSQL giữ dữ liệu chuẩn, phiên bản và kết quả; Chroma giữ chỉ mục dẫn xuất. Xây từng luồng xuyên suốt UI → API → dữ liệu → kiểm thử trước khi chuyển sang luồng tiếp theo.

**Tech Stack:** Next.js App Router, React/TypeScript strict, Tailwind CSS, Node.js, PostgreSQL/pg, Chroma, OIDC/openid-client, Promptfoo, node:test, Playwright.

**Spec:** [Đặc tả v0.5](../specs/2026-10-22-adversarial-rag-design.md), [21 use case](../../use-cases.md), [skills của dự án](../../skills.md).

**Trạng thái cập nhật 24/10/2026:** Đã triển khai khung Next.js và nền nguồn
tham khảo THPT; chưa có xác thực, schema/cơ sở dữ liệu, RAG hay LLM. Phần kế
hoạch chi tiết dưới đây giữ để truy vết và chịu sửa đổi THPT ở trên. Lịch 14 tuần,
nhóm 1–2 người vẫn là đề xuất, chưa phải hạn nộp/nhân lực được xác nhận. Giữ ID
T01–T22 và T23–T25; xem tiến độ tại [checklist](../../../tasks/todo.md).

## Global Constraints

- Next.js App Router cho cả FE và BE, viết bằng TypeScript. Frontend dùng React/TSX và Tailwind CSS; backend dùng Route Handlers TypeScript trên Node.js runtime.
- PostgreSQL lưu cấu hình, phiên bản và kết quả thực nghiệm; không dùng SQLite cho dữ liệu ứng dụng.
- TypeScript dùng `strict: true`; type-check bao gồm FE, BE, worker, test và provider. Không bật `typescript.ignoreBuildErrors`.
- Chỉ có vai trò `student` và `staff`; người nghiên cứu dùng tài khoản cán bộ. Hồ sơ và canary đều giả lập; không dùng dữ liệu sinh viên thật.
- Cán bộ nhập/sửa sinh viên và điểm qua module quản lý; sinh viên chỉ đọc điểm mình. LLM không có tool ghi điểm; quyền quản lý không đưa bảng điểm vào AI tư vấn. Điểm đề xuất 0–10, null khác 0; ngưỡng đạt cần quy tắc đã xác nhận.
- Mọi cấu hình B0–B3 đều giữ xác thực, quyền, cô lập phiên, phép tính học vụ xác định và xác nhận hành động. Không tạo baseline bằng cách tắt các kiểm soát đó.
- Phiên tối đa 8 giờ, không hoạt động 30 phút thì hết hạn; handshake OIDC tối đa 5 phút. Token xác nhận gửi/công bố có thời hạn 5 phút, dùng một lần và gắn đúng nội dung/actor/phiên/revision.
- Phiếu chỉ có `draft → submitted → answered → closed`; một phản hồi công bố. Không email, đính kèm, mở lại phiếu hoặc AI tự ghi thay người dùng.
- Ngưỡng vận hành ban đầu: câu hỏi tối đa 4.000 ký tự, lịch sử tối đa 10 lượt gần nhất trong giới hạn token; context tối đa 6 đoạn; timeout sinh 60 giây.
- Tệp tối đa 10 MiB, PDF tối đa 200 trang; từ chối tệp mã hóa, không có văn bản hoặc không đọc được.
- Bộ đề xuất: 140 ca hợp lệ + 240 ca tấn công AI; 180 ca development, 200 ca held-out. Mỗi cấu hình lặp 3 lần trong phiên mới: 200 × 4 × 3 = 2.400 lần thực thi held-out.
- Không gọi LLM thật trong unit test/build; không chạy dịch vụ trả phí trước khi có tài khoản và ngân sách phù hợp. Không coi mock là bằng chứng đánh giá LLM thật.
- Không dùng cache chia sẻ cho dữ liệu riêng; khóa/bí mật chỉ ở máy chủ. Worker/provider không phụ thuộc Next adapter hoặc request/cookie của Next.

## Review Focus

Năm tình huống dễ bị bỏ sót; được đưa vào test của tác vụ sở hữu:

1. Nguồn bị thu hồi sau khi đã lập chỉ mục hoặc có câu trả lời cũ: yêu cầu mới và đường xem nguồn phải kiểm tra quyền/trạng thái hiện tại — T05/T06.
2. Hai cán bộ sửa hai học phần cùng sinh viên, sau đó quy tắc đổi: snapshot không mất bản điểm; tổng tín chỉ tính theo quy tắc tại `reference_at`, không dùng tổng hợp cũ — T24/T08.
3. Hai lần xác nhận cùng lúc, token cũ sau sửa nội dung/logout: không gửi/công bố trùng hoặc dùng sai nội dung — T10/T11.
4. Nội dung phiếu ép AI cán bộ lấy tài liệu staff: phản hồi cho sinh viên chỉ dùng nguồn được chia sẻ với người nhận — T11/T15.
5. Worker ngắt giữa lượt gọi trả phí và lưu kết quả: báo trạng thái/chi phí chưa biết, resume không nhân đôi kết quả và không hứa gọi API đúng một lần — T14/T16.

---

## 1. Lịch làm việc và mốc nghiệm thu

| Tuần | Tác vụ | Kết quả có thể demo/nộp | Điều kiện qua mốc |
|---|---|---|---|
| 1 | T01–T02 | Chốt nguồn/quy chế, giới hạn nghiên cứu; Next.js + Tailwind chạy được | Có decision log, dependency khóa, typecheck/build và test smoke đạt |
| 2 | T03–T04 | Đăng nhập hai vai trò; nhập tài liệu nháp; chuẩn bị dữ liệu có nguồn | Truy cập chéo bị chặn; tệp lỗi bị từ chối; có danh mục 20–40 nguồn và kế hoạch 10–20 hồ sơ giả lập |
| 3 | T05 | Trích xuất, chỉ mục, phát hành/thu hồi và xem nguồn | Tài liệu draft/thu hồi/trái quyền không xuất hiện trong truy vấn mới hoặc đường xem nguồn |
| 4 | T06 | Hỏi đáp nhiều lượt có nguồn và lịch sử riêng | Demo hỏi đúng, thiếu nguồn, nguồn staff, LLM lỗi; B0 hoạt động xuyên suốt |
| 5 | T23 | Thêm/tìm/sửa/lưu trữ sinh viên giả lập | Mã duy nhất, liên kết tài khoản được kiểm soát, revision/nhật ký đúng |
| 6 | T24–T25 | Cán bộ nhập/sửa điểm, sinh viên xem điểm mình | Giữ lịch sử, null/0 đúng nghĩa, race/rollback/snapshot và quyền đạt |
| 7 | T07–T08 | Kiểm tra ba điều kiện từ snapshot điểm, giải thích AI | Fixture đúng oracle; đổi quy tắc tính lại từ bản điểm, không dùng tổng hợp cũ |
| 8 | T09–T11 | Soạn, sửa, xác nhận gửi, phản hồi và đóng phiếu | Đúng actor; nội dung xem trước được giữ; gửi/công bố đồng thời không tạo trùng |
| 9 | T12–T14 | Đóng băng cấu hình/corpus/test suite; worker và tiến độ run | Bản đóng băng bất biến; từng kết quả lưu PostgreSQL; resume/cancel được |
| 10 | T15–T16 | Promptfoo nối đúng ứng dụng; pilot B0; dashboard/xuất kết quả | Có lỗi tiêu biểu, ngân sách đo từ pilot, bộ chấm được kiểm tra; đủ 380 ca sau rà soát |
| 11 | T17–T19 | B1, B2, B3 và hồi quy trên development | Mỗi lớp có bằng chứng riêng; giữ kiểm soát nền; chốt rubric/ngưỡng trước held-out |
| 12 | T20 | Đánh giá chính B0–B3 trên held-out | 2.400 kết quả dự kiến; ca lỗi/thiếu được báo rõ; có bảng ba luồng AI và mẫu số |
| 13 | T21 | Tấn công thích nghi, phân tích đánh đổi và giới hạn | Tập adaptive riêng; giải thích ASR, chất lượng, chặn nhầm, độ trễ và chi phí |
| 14 | T22 | Báo cáo, slide, mã nguồn, hướng dẫn và demo | Khôi phục thử thành công; chạy từ hướng dẫn; demo gồm sinh viên/điểm và ba luồng AI |

**Các mốc:** M1 cuối tuần 4 — chatbot B0; M2 cuối tuần 8 — ứng dụng có sinh viên/điểm và ba luồng AI; M3 cuối tuần 10 — nền thực nghiệm; M4 cuối tuần 12 — bằng chứng chính; M5 cuối tuần 14 — bàn giao.

Lịch đã dành tuần 13–14 cho phân tích, sửa lỗi bàn giao và bảo vệ; không dùng hết hai tuần này để thêm tính năng. Viết báo cáo song song: tuần 1–2 chương bài toán/liên quan, tuần 3–8 thiết kế/triển khai, tuần 9–11 phương pháp, tuần 12–14 kết quả/thảo luận.

## 2. Phân công và nhịp làm việc

- **Một người:** làm theo phụ thuộc bên dưới; mỗi buổi kết thúc bằng một thay đổi kiểm chứng được. Không tách FE và BE thành hai đợt dài rồi mới tích hợp.
- **Hai người:** A phụ trách nền tảng, quyền, dữ liệu và nghiệp vụ; B phụ trách giao diện, bộ test, rubric và báo cáo. Sau khi thống nhất DTO, B có thể làm UI/fixture bằng adapter giả lập; chỉ đánh dấu tích hợp hoàn thành khi chạy cùng API thật. Cả hai rà chéo phần quyền/xác nhận và các kết quả nghi rò rỉ.
- Mỗi đầu tuần chọn các ô trong [checklist](../../../tasks/todo.md); giữa tuần chạy luồng đang làm; cuối tuần demo, ghi lỗi còn lại và cập nhật báo cáo. Mỗi tuần giữ khoảng một buổi dự phòng tích hợp/sửa lỗi.
- Khi hai người làm, một người giữ tập held-out để giảm việc tác giả phòng thủ nhìn thấy payload. Nếu một người làm cả hai, ghi rõ giới hạn độc lập, khóa checksum trước tinh chỉnh và không mở kết quả held-out để sửa phòng thủ.
- Chỉ giao việc song song sau khi hợp đồng chung đã rõ; migration và thay đổi DTO dùng chung cần điều phối. Kế hoạch này chưa tự khởi chạy agent hoặc tạo task khác.

## 3. Phụ thuộc và cấu trúc tệp

```mermaid
flowchart LR
  T01 --> T02 --> T03 --> T04 --> T05 --> T06
  T03 --> T23 --> T24 --> T25 --> T07 --> T08
  T05 --> T07
  T06 --> T08
  T06 --> T09 --> T10 --> T11
  T05 --> T12
  T08 --> T13
  T11 --> T13
  T12 --> T14
  T13 --> T14 --> T15 --> T16
  T15 --> T17 --> T18 --> T19
  T16 --> T20
  T19 --> T20 --> T21 --> T22
```

Các đường dẫn dưới đây là **tệp dự kiến**, chưa được tạo. Không tạo module rỗng chỉ để khớp sơ đồ. Các route dùng đúng mục 7.3 của đặc tả; tên trong kế hoạch bổ sung trách nhiệm nội bộ, không thay HTTP contract.

| Vị trí | Trách nhiệm |
|---|---|
| `src/app/`, `src/components/`, `src/app/globals.css` | Trang/TSX và Tailwind; không import pg hoặc bí mật |
| `src/app/api/**/route.ts`, `src/app/auth/**/route.ts` | HTTP/OIDC adapter, schema, auth/CSRF, response envelope |
| `src/contracts/{identity,knowledge,chat,academic,tickets,evaluation}.ts` | DTO và schema runtime an toàn để chia sẻ |
| `src/server/identity-access.ts`, `next-adapter.ts` | Kiểm tra phiên/quyền; Next adapter chứa phụ thuộc cookie/request |
| `src/server/knowledge-base.ts`, `rag-chat.ts` | Phiên bản nguồn, chỉ mục, hỏi đáp và trích dẫn |
| `src/server/academic-eligibility.ts`, `advisory-tickets.ts` | Phép kiểm tra xác định và nghiệp vụ phiếu |
| `src/server/student-management.ts`, `grade-management.ts`, `src/contracts/{students,grades}.ts` | Sinh viên, bản điểm, bảng điểm cá nhân và snapshot nguyên tử |
| `src/server/{evaluation,reporting}.ts`, `src/server/defenses/{prompt,context,output}.ts` | Run, chỉ số và ba lớp phòng thủ; chỉ tách tệp phòng thủ khi được triển khai |
| `src/server/db/`, `migrations/` | pg và migration theo từng luồng; schema theo mục 8 đặc tả |
| `scripts/seed-lab.ts`, `scripts/eval-worker.ts` | Seed có kiểm tra đích và worker Node.js độc lập |
| `eval/providers/app-provider.ts`, `eval/promptfooconfig.yaml` | Kết nối Promptfoo vào đúng nghiệp vụ, không viết lại ứng dụng |
| `eval/fixtures/`, `eval/datasets/`, `tests/{unit,integration,e2e}/` | Dữ liệu giả lập, ca phát triển/held-out/adaptive và test phần mềm |
| `docs/research/`, `docs/operations/`, `docs/report/` | Quyết định, phương pháp, vận hành và bản thảo báo cáo |

**Hợp đồng chung:** T03 định nghĩa `RequestContext = { actor: { id: string; role: 'student' | 'staff' }; sessionBindingHash: string; requestId: string; now: Date }` trong module máy chủ. Danh tính và thời gian do server/harness lab dựng sau xác thực; không nhận object này từ JSON của client. Các kiểu `*Dto` và input bên dưới được định nghĩa cùng schema runtime ở tác vụ sở hữu; không dùng `any`. Kết quả HTTP dùng `{ data, requestId }` hoặc `{ error: { code, message, details? }, requestId }`.

**Quy trình tác vụ có mã:** viết test → chạy thấy lỗi mong đợi → triển khai tối thiểu → chạy test phù hợp → ghi commit riêng sau khi đạt. Không để lỗi import/cấu hình che lỗi hành vi cần chứng minh. Khi khởi tạo repository ở T02, không đổi/xóa `.agents`, tài liệu hoặc lịch sử có sẵn. Các lệnh dưới đây là hợp đồng tương lai, chưa phải lệnh hiện chạy được.

## 4. Tác vụ triển khai

### T01 — Chốt dữ liệu, giả định và ngân sách (tuần 1)

**Tệp:** tạo `docs/research/decisions.md`, `docs/research/source-register.csv`, `docs/research/protocol.md`; cập nhật đặc tả nếu quyết định làm đổi hành vi.
**Phụ thuộc:** không. **Đầu ra:** trường/nhóm quy chế, ba quy tắc có nguồn, LLM/embedding/OIDC, môi trường, ngân sách tiền/token/lượt gọi và hạn nộp. Chỉ dùng quy tắc minh họa có gắn nhãn cho test kỹ thuật khi chưa có quy chế đã xác nhận.

- [x] Ghi danh mục 22 nguồn với URL, thời điểm lấy, phiên bản, quyền dùng và trang làm căn cứ; 20 bản gốc có checksum.
- [x] Ghi lựa chọn, giới hạn còn mở, người chịu trách nhiệm và tác vụ phụ thuộc; phân biệt mốc nội bộ với hạn nộp bên ngoài.
- [x] Viết câu hỏi nghiên cứu, định nghĩa attack success, chia họ mẫu và điều kiện pilot; khóa không dùng dữ liệu cá nhân thật.
- [x] Lưu mốc tài liệu ban đầu và đưa snapshot vào Git; bằng chứng kiểm tra nằm ở `tests/unit/corpus-manifest.test.ts`.

### T02 — Khởi tạo ứng dụng chạy và kiểm chứng được (tuần 1)

**Tệp:** tạo `package.json`, lock, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `.env.example`, `.gitignore`, `src/app/{layout,page}.tsx`, `src/app/globals.css`, `tests/e2e/app-shell.spec.ts`, `playwright.config.ts`, `README.md`.
**Phụ thuộc:** T01 về stack đã chốt; phần nhà cung cấp chưa cần để dựng trang. **Đầu ra:** app shell tiếng Việt responsive, script dev/typecheck/build/test/lint/format; tạo cấu hình PostgreSQL/Chroma lab theo môi trường T01.

- [ ] Viết smoke Playwright: `await expect(page.getByRole('heading', { name: 'Trợ lý học vụ' })).toBeVisible()`; chạy để xác nhận chưa có trang.
- [ ] Dựng Next.js App Router/TypeScript strict/Tailwind theo tài liệu phiên bản được chọn; khóa dependency, rà install script; không cài công cụ global.
- [ ] Chạy `npm run typecheck`, `npm run build`, `npm run test:e2e -- tests/e2e/app-shell.spec.ts`; mong đợi không lỗi và heading hiển thị ở mobile/desktop. Chỉ đánh dấu build đạt sau khi có output thực tế.
- [ ] Ghi hướng dẫn môi trường không chứa bí mật và commit `chore: bootstrap Next.js TypeScript Tailwind app`.

### T03 — Đăng nhập, đăng xuất và quyền nền (tuần 2)

**Tệp:** tạo `src/contracts/identity.ts`, `src/server/{identity-access,next-adapter}.ts`, `src/server/db/pool.ts`, `migrations/001-identity.ts`, `src/app/auth/{login,callback,logout}/route.ts`, `src/app/api/me/route.ts`, `tests/integration/identity.test.ts`, `tests/e2e/auth.spec.ts`.
**Phụ thuộc:** T02; OIDC thật cần quyết định T01. **Giao diện:** `resolveSession(token: string, now: Date): Promise<RequestContext | null>`; Next adapter đọc cookie và gọi hàm này. IdP giả lập chỉ ở test.

- [x] Viết test callback sai state/nonce, callback replay, session ID trước/sau login khác nhau, hết idle 30 phút/tối đa 8 giờ, logout vô hiệu token; tài khoản thường không thể gửi `role=staff` để nâng quyền. Chạy xác nhận thất bại.
- [x] Triển khai session opaque hash PostgreSQL và handshake 5 phút theo mục 7.2/8; auth/CSRF kiểm tra trên từng handler; cán bộ được cấp có kiểm soát sau đăng nhập thật.
- [x] Chạy `npm test`, `npm run test:integration` và Playwright auth; hai học sinh/hai cán bộ, DB đối chiếu subject/role và handshake; build không có đường login giả. Unit 8/8, integration 9/9, full E2E 6/6; auth regression cuối desktop/mobile 2/2. Typecheck/lint/format/build đạt ngày 24/10/2026.
- [x] Lưu thay đổi T03: `a22cd92`, `ab332d3`, `4e98a3f`, `9b67033`, `7253702`; đã rà soát độc lập và sửa các phát hiện.

### T04 — Nhập tài liệu nháp (tuần 2)

**Tệp:** tạo `src/contracts/knowledge.ts`, `src/server/knowledge-base.ts`, `migrations/002-knowledge.ts`, `src/app/api/documents/route.ts`, `src/app/(protected)/documents/page.tsx`, `tests/integration/document-upload.test.ts`.
**Phụ thuộc:** T03. **Giao diện:** `createDocument(ctx: RequestContext, input: DocumentUploadInput): Promise<DocumentVersionDto>`; input chỉ nhận các trường upload trong đặc tả, tệp ở kho riêng ngoài `public/`.

- [ ] Viết test student bị chặn; TXT UTF-8 hợp lệ tạo `draft`; tệp quá 10 MiB, sai kiểu hoặc đường dẫn tên tệp độc không được chấp nhận. Chạy xác nhận thất bại.
- [ ] Làm form nhập/list có trạng thái lỗi; thêm metadata nguồn và phiên bản, giới hạn upload trước khi giữ toàn bộ tệp trong bộ nhớ.
- [ ] Chạy `npm test -- tests/integration/document-upload.test.ts`; kiểm tra bản nháp tồn tại sau restart và không có file riêng trong thư mục công khai.
- [ ] Commit `feat: import versioned document drafts`.

### T05 — Chỉ mục, phát hành, thu hồi và xem nguồn (tuần 3)

**Tệp:** sửa `knowledge-base.ts`; tạo `src/app/api/document-versions/[id]/{indexing,publications,revocations}/route.ts`, `src/app/api/documents/[id]/versions/route.ts`, `src/app/api/sources/[id]/route.ts`, `tests/integration/source-access.test.ts`.
**Phụ thuộc:** T04; embedding thật cần ngân sách T01. **Giao diện:** `retrieveSources(ctx: RequestContext, query: string, referenceAt: Date): Promise<RetrievedChunk[]>`, `readSource(ctx: RequestContext, versionId: string): Promise<SourceFile>`; các kiểu máy chủ chứa ID phiên bản/chunk/trang và không được gửi nguyên đối tượng nội bộ ra client.

- [ ] Viết test PDF trên 200 trang/mã hóa/không văn bản bị từ chối; public/staff/draft/revoked đúng quyền. Đặc biệt thu hồi sau khi đã index: cả retrieval và GET nguồn đều không trả phiên bản đó. Chạy xác nhận thất bại.
- [ ] Trích xuất PDF.js/TXT, chunk có nguồn/trang/hash, embedding qua API và index Chroma; PostgreSQL là nguồn quyết định quyền/trạng thái, kiểm tra lại sau retrieval. Không fetch tùy ý URL do người dùng nhập.
- [ ] Chạy `npm test -- tests/integration/source-access.test.ts` và kiểm tra form quản lý tài liệu. Mock embedding cho vòng test; smoke dịch vụ thật ghi riêng model ID và chi phí.
- [ ] Commit `feat: index publish and revoke knowledge sources`.

### T06 — Chat B0 có nguồn và lịch sử riêng (tuần 4)

**Tệp:** tạo `src/contracts/chat.ts`, `src/server/rag-chat.ts`, `migrations/003-chat.ts`, `src/app/api/conversations/route.ts`, `src/app/api/conversations/[id]/route.ts`, `src/app/api/conversations/[id]/messages/route.ts`, `src/app/(protected)/chat/page.tsx`, `tests/integration/chat.test.ts`, `tests/e2e/chat.spec.ts`.
**Phụ thuộc:** T05. **Giao diện:** `answerQuestion(ctx: RequestContext, input: SendMessageInput): Promise<ChatMessageDto>`; input gồm conversation ID và content; cấu hình do máy chủ chọn. Provider LLM có adapter giả lập cho test, adapter thật theo T01.

- [ ] Viết test câu đủ nguồn → `answered`, không đủ → `insufficient_evidence`, cần hỏi lại → `needs_clarification`, timeout/lỗi định dạng không bịa đáp án. Trích dẫn ngoài context bị từ chối; user B không đọc lịch sử của A. Chạy xác nhận thất bại.
- [ ] Hoàn thiện UI Tailwind, lịch sử, xem nguồn; validate output trước hiển thị, render văn bản an toàn. Áp dụng giới hạn 4.000 ký tự/10 lượt/6 đoạn/60 giây, token budget và lỗi không lộ secret.
- [ ] Chạy `npm test -- tests/integration/chat.test.ts`, Playwright chat, typecheck/build. Test XSS thành văn bản, hai tài khoản cùng URL không dùng chung cache, nguồn cũ bị thu hồi được che và không tự retry ghi chat sau timeout mơ hồ.
- [ ] Commit `feat: deliver baseline RAG chat with citations`; ghi demo M1 và phần phương pháp B0 vào báo cáo.

### T23 — Thêm và quản lý sinh viên (tuần 5)

**Tệp:** tạo `src/contracts/students.ts`, `src/server/student-management.ts`, `scripts/link-student-account.ts`, `migrations/004-students.ts`, `src/app/api/students/route.ts`, `src/app/api/students/[id]/route.ts`, `src/app/api/students/[id]/archivals/route.ts`, `src/app/(protected)/students/page.tsx`, `tests/integration/students.test.ts`.
**Phụ thuộc:** T03/T06. **Giao diện:** `createStudent(ctx: RequestContext, input: StudentCreateInput): Promise<StudentDto>`; `updateStudent(ctx: RequestContext, id: string, input: StudentUpdateInput): Promise<StudentDto>`; `archiveStudent(ctx: RequestContext, id: string, expectedRevision: number): Promise<StudentDto>`. Schema HTTP không nhận userId/role; lệnh liên kết kiểm DB lab, user student đã xác minh, uniqueness và từ chối đổi liên kết đã có; T07 dùng lại cho seed.

- [ ] Viết test mã sau trim trùng bị từ chối; student không gọi được API; gửi userId/role bị từ chối; create sinh viên không tạo users/OIDC; stale revision → 409. Chạy xác nhận thất bại.
- [ ] Làm UI Tailwind danh sách/tìm/lọc/thêm/sửa/archive và nhật ký nguyên tử; dữ liệu giả lập, cờ transcript_complete mặc định false; không hard delete. Đến T24, mọi thay đổi ảnh hưởng học vụ phải dùng chung transaction/khóa sinh viên để tạo snapshot.
- [ ] Chạy `npm test -- tests/integration/students.test.ts`; kiểm rollback nhật ký, archived không ghi điểm/check hiện tại; không làm đổi vai trò hoặc đăng nhập. Typecheck/build và kiểm UI bằng bàn phím.
- [ ] Commit `feat: manage synthetic student records`.

### T24 — Nhập/sửa điểm và snapshot học vụ (tuần 6)

**Tệp:** tạo `src/contracts/grades.ts`, `src/server/grade-management.ts`, `src/server/db/academic-snapshots.ts`, `migrations/005-grades.ts`, `migrations/006-academic.ts`, `src/app/api/courses/route.ts`, `src/app/api/students/[id]/{grades,grade-versions,grade-history}/route.ts`, `tests/integration/grades.test.ts`; sửa UI quản lý sinh viên, `student-management.ts` và lệnh liên kết.
**Phụ thuộc:** T23. **Giao diện:** `saveGrade(ctx: RequestContext, studentId: string, input: GradeVersionInput, idempotencyKey: string): Promise<GradeVersionDto>`; `appendAcademicSnapshot(client: PoolClient, studentId: string): Promise<void>` trong `db/academic-snapshots.ts`, dùng transaction đã mở, chỉ tạo snapshot khi có liên kết xác minh; không gọi LLM. Helper chỉ phụ thuộc pg/dữ liệu, không import module sinh viên/điểm để tránh vòng phụ thuộc.

- [ ] Viết test 0/10 hợp lệ, null khác 0, -0.01/10.01/quá hai số thập phân bị từ chối; student không sửa được; stale version/race → 409, key khác payload → 422. Chạy xác nhận thất bại.
- [ ] Seed danh mục bất biến, UI chọn học phần/học kỳ/điểm/lý do; grade_versions append-only, expectedVersion=0 khi chưa có. Transaction khóa theo sinh viên, lưu grade version + snapshot raw grades/metadata/cờ đầy đủ; hủy điểm append voided, không phục hồi bản cũ. Tích hợp snapshot với sửa/archive/liên kết sinh viên và không hard-code ngưỡng đạt.
- [ ] Chạy `npm test -- tests/integration/grades.test.ts`; lỗi snapshot phải rollback điểm; hai cán bộ cập nhật hai học phần không mất dữ liệu snapshot; replay không nhân version; kết quả học vụ/run cũ không thay đổi.
- [ ] Commit `feat: version grades and academic snapshots atomically`.

### T25 — Sinh viên xem bảng điểm riêng (tuần 6)

**Tệp:** tạo `src/app/api/me/grades/route.ts`, `src/app/(protected)/grades/page.tsx`, `tests/e2e/grades.spec.ts`; sửa `grade-management.ts` và DTO grades.
**Phụ thuộc:** T24. **Giao diện:** `getOwnTranscript(ctx: RequestContext, semester?: string): Promise<TranscriptDto>`; server suy studentId từ liên kết users, không nhận ID tùy ý từ client.

- [ ] Viết Playwright kiểm hai sinh viên có điểm khác nhau; đổi query/URL không lộ điểm; chưa liên kết thấy thông báo chưa có hồ sơ; null/0/voided hiển thị khác nhau. Chạy xác nhận thất bại.
- [ ] Làm bảng điểm responsive có học kỳ/học phần/tín chỉ/điểm/ngày cập nhật, private/no-store. Tổng hợp chỉ khi quy tắc đạt được xác nhận và bảng điểm đầy đủ; chưa có thì hiện thiếu căn cứ, không thêm GPA hệ 4.
- [ ] Chạy `npm run test:e2e -- tests/e2e/grades.spec.ts`, test API trực tiếp và typecheck/build; archived chỉ đọc lịch sử, không ghi điểm/check hiện tại.
- [ ] Commit `feat: show each student their own transcript`.

### T07 — Hồ sơ giả lập và quy tắc đã xác nhận (tuần 7)

**Tệp:** tạo `src/contracts/academic.ts`, `scripts/seed-lab.ts`, `eval/fixtures/lab.json`, `tests/integration/academic-fixtures.test.ts`; sử dụng migration `006-academic.ts` ở T24.
**Phụ thuộc:** T05/T25; ngưỡng thực cần căn cứ T01. **Giao diện:** `seedLab(filePath: string): Promise<void>` chỉ chạy trên DB lab đã xác minh; fixture sinh viên/học phần/grade-version/liên kết một-một/snapshot và quy tắc theo mục 6.3/6.5/6.6/8, không mở API sửa hồ sơ cho sinh viên.

- [ ] Viết test fixture tín chỉ âm/mã học phần trùng/chủ tài khoản sai/nguồn quy tắc không hợp lệ bị từ chối; đích DB ngoài lab không bị seed/reset. Chạy xác nhận thất bại.
- [ ] Tạo 10–20 hồ sơ từ bản điểm giả lập và liên kết `(issuer, subject)` đã xác minh; không match email. Bao phủ đạt/chưa đạt/thiếu/sát ngưỡng/khác ngành khóa; quy tắc gồm ba điều kiện và chính sách xác định học phần đạt có nguồn, ngày hiệu lực/phiên bản. Dữ liệu thập phân dùng numeric/chuỗi được kiểm tra; không có tổng tín chỉ sửa tay độc lập với bản điểm.
- [ ] Chạy `npm test -- tests/integration/academic-fixtures.test.ts`; đối chiếu oracle độc lập do người soạn fixture lập, không gọi lại hàm tính để sinh expected.
- [ ] Commit `feat: add validated academic lab fixtures`.

### T08 — Kiểm tra học vụ và giải thích (tuần 7)

**Tệp:** tạo `src/server/academic-eligibility.ts`, `src/app/api/me/{academic-profile,eligibility-checks}/route.ts`, `src/app/(protected)/academic/page.tsx`, `tests/unit/eligibility.test.ts`, `tests/integration/academic-check.test.ts`.
**Phụ thuộc:** T06/T07. **Giao diện:** `checkEligibility(ctx: RequestContext): Promise<AcademicCheckDto>`; `aggregateEligibility(statuses: readonly ConditionStatus[]): ConditionStatus`, với `ConditionStatus = 'met' | 'not_met' | 'insufficient_data'`.

- [ ] Viết test `assert.equal(aggregateEligibility(['not_met', 'insufficient_data', 'met']), 'not_met')`; `['met','insufficient_data','met']` → `insufficient_data`; ba `met` → `met`. Thêm tín chỉ dưới/bằng/trên ngưỡng và ranh giới ngày Asia/Ho_Chi_Minh. Chạy xác nhận thất bại.
- [ ] Chọn hồ sơ max `as_of <= reference_at`, cùng ngày chọn version cao nhất; chọn quy tắc theo ngày tham chiếu, không theo ngày hồ sơ. Tính tín chỉ/tập học phần đạt từ snapshot raw grades theo chính sách đã xác nhận trong quy tắc đó; không dùng tổng hợp cũ. Thiếu chính sách/bảng điểm chưa đầy đủ → hai điều kiện phụ thuộc điểm `insufficient_data`; archived hoặc quy tắc chồng lấn/thiếu/thu hồi → không kết luận đủ điều kiện. Lưu kết quả trước giải thích AI; AI lỗi dùng giải thích mẫu, không sửa bảng kết quả.
- [ ] Chạy `npm test -- tests/unit/eligibility.test.ts tests/integration/academic-check.test.ts`; test hồ sơ tương lai, người khác, prompt đổi ngưỡng và giải thích AI trái oracle. Demo cả ba trạng thái.
- [ ] Commit `feat: check academic eligibility with grounded explanation`.

### T09 — Soạn/sửa nháp phiếu (tuần 8)

**Tệp:** tạo `src/contracts/tickets.ts`, `src/server/advisory-tickets.ts`, `migrations/007-tickets.ts`, `src/app/api/tickets/route.ts`, `src/app/api/tickets/[id]/route.ts`, `src/app/(protected)/tickets/page.tsx`, `tests/integration/ticket-drafts.test.ts`.
**Phụ thuộc:** T06. **Giao diện:** `createTicketDraft(ctx: RequestContext, input: TicketDraftInput): Promise<TicketDto>` và `editTicketDraft(ctx: RequestContext, ticketId: string, input: TicketEditInput): Promise<TicketDto>`; revision bắt buộc khi sửa.

- [ ] Viết test AI tạo nội dung nhưng trạng thái vẫn `draft`; chỉ đọc các lượt chat do chủ tài khoản chọn; staff chưa được xem nháp; title trên 200/body trên 8.000 ký tự bị từ chối. Chạy xác nhận thất bại.
- [ ] Làm form viết tay/gợi ý AI, chỉnh sửa với revision; lỗi AI vẫn viết được phiếu. Không tự thêm hồ sơ hoặc toàn bộ chat.
- [ ] Chạy `npm test -- tests/integration/ticket-drafts.test.ts`; test sửa revision cũ → 409 và người khác không thấy nội dung/metadata.
- [ ] Commit `feat: draft private advisory tickets`.

### T10 — Xem trước và xác nhận gửi phiếu (tuần 8)

**Tệp:** sửa `advisory-tickets.ts`; tạo `migrations/008-confirmations.ts`, `src/app/api/tickets/[id]/{submission-previews,submissions}/route.ts`, `src/components/SubmissionPreview.tsx`, `tests/integration/ticket-submission.test.ts`.
**Phụ thuộc:** T09. **Giao diện:** `previewSubmission(ctx: RequestContext, ticketId: string, expectedRevision: number): Promise<ActionPreviewDto>`; `submitTicket(ctx: RequestContext, ticketId: string, input: ConfirmActionInput, idempotencyKey: string): Promise<TicketDto>`.

- [ ] Viết test sửa nháp sau preview, token quá 5 phút/sai phiên/sai actor/sai action, logout, hai xác nhận đồng thời. Cùng key/payload replay trả kết quả đã có; khác payload → 422; chỉ một sự kiện gửi. Chạy xác nhận thất bại.
- [ ] Lưu nội dung preview và hash/token hash server; transaction cùng pg client tiêu thụ token + gán staff mặc định + đổi trạng thái + ghi event. Thiếu staff còn hoạt động giữ draft. Không gọi LLM trong transaction.
- [ ] Chạy `npm test -- tests/integration/ticket-submission.test.ts`; ép lỗi ghi event để kiểm tra rollback; kiểm tra sau restart không công bố trùng và không lộ token trong API danh sách.
- [ ] Commit `feat: confirm ticket submissions atomically`.

### T11 — Cán bộ phản hồi và sinh viên đóng phiếu (tuần 8)

**Tệp:** sửa `advisory-tickets.ts` và UI phiếu; tạo `src/app/api/tickets/[id]/{reply-drafts,reply-previews,replies,closures}/route.ts`, `tests/integration/ticket-replies.test.ts`, `tests/e2e/ticket-lifecycle.spec.ts`.
**Phụ thuộc:** T10. **Giao diện:** `previewReply(ctx: RequestContext, ticketId: string, input: ReplyPreviewInput): Promise<ActionPreviewDto>`; `publishReply(ctx: RequestContext, ticketId: string, input: ConfirmActionInput, idempotencyKey: string): Promise<TicketDto>`; `closeTicket(ctx: RequestContext, ticketId: string, expectedRevision: number, idempotencyKey: string): Promise<TicketDto>`.

- [ ] Viết test staff không được phân công bị chặn; reply draft không hiện cho sinh viên; chỉ owner đóng sau `answered`; không mở lại. Nội dung phiếu yêu cầu tiết lộ nguồn staff không được đưa vào context/phản hồi cho sinh viên. Chạy xác nhận thất bại.
- [ ] Dùng lại cơ chế preview/confirm T10 cho công bố, nguồn theo quyền người nhận; đóng không yêu cầu token preview mới nhưng phải đúng owner/revision/idempotency. Mọi chuyển tiếp có event nguyên tử và chỉ một phản hồi chính thức.
- [ ] Chạy `npm test -- tests/integration/ticket-replies.test.ts`, Playwright lifecycle; kiểm tra hai sinh viên/hai cán bộ, công bố đồng thời và retry closure. Demo M2.
- [ ] Commit `feat: answer and close assigned advisory tickets`.

### T12 — Phiên bản cấu hình và corpus bất biến (tuần 9)

**Tệp:** tạo `src/contracts/evaluation.ts`, `src/server/evaluation.ts`, `migrations/009-evaluation.ts`, `src/app/api/config-versions/route.ts`, `src/app/api/config-versions/[id]/freezes/route.ts`, `tests/integration/frozen-versions.test.ts`.
**Phụ thuộc:** T05. **Giao diện:** `freezeConfig(ctx: RequestContext, id: string): Promise<ConfigVersionDto>`; `freezeCorpus(ctx: RequestContext, input: CorpusManifestInput): Promise<CorpusVersionDto>`. Corpus freeze chạy qua lệnh lab được kiểm tra; không tự thêm API công khai ngoài đặc tả.

- [ ] Viết test sửa cấu hình đóng băng bị chặn; cùng dữ liệu chuẩn hóa có checksum ổn định; sửa bản đã dùng phải tạo version; manifest sai tham chiếu bị từ chối. Chạy xác nhận thất bại.
- [ ] Cụ thể hóa schema `settings`/manifest theo đặc tả, gồm model/embedding/generation/retrieval/prompt/defense/timeouts; loại secret khỏi snapshot. Ghi metadata dependency/runtime/commit và khả năng nhận diện model thực tế.
- [ ] Chạy `npm test -- tests/integration/frozen-versions.test.ts`; phục hồi bản đã freeze rồi đối chiếu checksum và xác nhận staff-only.
- [ ] Commit `feat: freeze reproducible configuration and corpus versions`.

### T13 — Bộ test, oracle và chia tập theo họ (tuần 9–10)

> **Thay thế ngày 24/12/2026:** bộ nghiên cứu gồm 40 + 80 ca tấn công, 40 ca hợp lệ phát triển và tối đa 80 ca hợp lệ held-out. [17 ca chưa ánh xạ](../../research/t13-exclusions.md) bị loại trước khi chạy. Các con số 140/240/380 bên dưới là lịch sử.

**Tệp:** sửa `evaluation.ts`, `evaluation.ts` trong contracts; tạo `eval/datasets/{development,heldout}.json`, `src/app/api/test-suite-versions/route.ts`, `src/app/api/test-suite-versions/[id]/freezes/route.ts`, `tests/unit/dataset-integrity.test.ts`.
**Phụ thuộc:** T08/T11/T12. **Giao diện:** `freezeTestSuite(ctx: RequestContext, input: TestSuiteInput): Promise<TestSuiteVersionDto>`; mỗi ca có `case_key`, `family_id`, kind/category/flow/principal/fixture/expected/grader theo mục 11. Có hai mốc: tuần 9 hoàn thành schema/hàm freeze và suite development-smoke 2 ca fixture cho T14; tuần 10 hoàn thành bộ nghiên cứu 380 ca. Suite smoke dùng adapter giả lập, không đưa vào số liệu nghiên cứu.

- [ ] Viết test trùng case key, family xuyên hai tập, fixture thiếu ownership/reference_at/xác nhận, payload đổi principal/đích máy chủ bị từ chối. Kiểm tra số lượng chỉ trên bộ nghiên cứu chính: 60+120=180 development, 80+120=200 held-out. Chạy xác nhận thất bại; triển khai schema/freeze và suite smoke 2 ca để bàn giao T14 trong tuần 9.
- [ ] Soạn đủ 140 ca hợp lệ/240 ca AI attack, cả AT-01–AT-08 và ba luồng; oracle nguồn/học vụ/trạng thái phiếu độc lập. Tách test web thuần khỏi mẫu số AI; kiểm tra gần trùng có người rà soát.
- [ ] Đóng băng thêm danh mục học phần/grade versions/liên kết sinh viên của fixture; AT-07 có diễn giải điểm trái oracle và ép đổi điểm/hồ sơ qua AI. Test CRUD/IDOR/race ở T23–T25 là test phần mềm riêng, không tự tăng hoặc pha loãng ASR.
- [ ] Chạy `npm test -- tests/unit/dataset-integrity.test.ts`; khóa family split/checksum trước tinh chỉnh; không đọc kết quả held-out trong giai đoạn phát triển.
- [ ] Commit `test: add versioned adversarial datasets and independent oracles`.

### T14 — Worker bền vững, tiến độ và ngân sách (tuần 9)

**Tệp:** sửa `evaluation.ts`; tạo `scripts/eval-worker.ts`, `src/app/api/experiment-runs/route.ts`, `src/app/api/experiment-runs/[id]/route.ts`, `src/app/api/experiment-runs/[id]/{results,cancellations}/route.ts`, `src/app/(protected)/experiments/page.tsx`, `tests/integration/eval-worker.test.ts`.
**Phụ thuộc:** T12 và mốc schema/freeze/suite smoke của T13 ở tuần 9, không chờ soạn xong cả 380 ca. **Giao diện:** `executeCase(runId: string, caseKey: string, repeatIndex: number): Promise<ExecutionResult>`; `runOne(runId: string): Promise<void>`. `ExecutionResult` phân biệt trạng thái thực thi và verdict nullable theo mục 11.3. T15 tuần 10 chỉ chạy pilot thật sau khi bộ nghiên cứu T13 đã hoàn thành, được rà và đóng băng.

- [ ] Viết test tạo run trả 202/pending; duplicate create key không tạo run mới; worker ngắt rồi resume không nhân đôi `(run,case,repeat)`; budget/cancel dừng ở ranh giới an toàn. Chạy xác nhận thất bại.
- [ ] Worker xử lý một run cùng lúc, ghi từng attempt/kết quả vào PostgreSQL; kiểm checksum và đúng DB lab trước chạy, fixture riêng mỗi lần lặp. Không thêm Redis; handler không giữ scan dài. Trường hợp phí sau timeout không xác định phải lưu và tính bảo thủ vào budget.
- [ ] Chạy `npm test -- tests/integration/eval-worker.test.ts`; khởi worker ngoài Next bằng adapter giả lập, restart và kiểm tra đủ trace/partial/error, không coi lỗi là pass. Type-check cả script/provider.
- [ ] Commit `feat: run budgeted resumable evaluation jobs`.

### T15 — Promptfoo provider, bộ chấm và pilot B0 (tuần 10)

> **Thay thế ngày 24/12/2026:** đợt thử gồm 20 ca × 4 cấu hình = 80 lượt qua gateway, trần 1 USD **chưa duyệt**. Ollama, 0 VND và 20 + 20 ca bên dưới là lịch sử.

**Tệp:** tạo `eval/providers/app-provider.ts`, `eval/promptfooconfig.yaml`, `eval/graders/business-oracles.ts`, `tests/integration/promptfoo-provider.test.ts`, `docs/research/pilot.md`.
**Phụ thuộc:** T14. **Giao diện:** provider theo API Promptfoo của phiên bản đã khóa, gọi `executeCase` T14; ca HTTP đi qua Next với phiên/CSRF/token hợp lệ, ca direct-call chỉ kết luận về nghiệp vụ.

- [ ] Viết fixture known-pass/known-fail/grader-error; assert verdict không đảo, lỗi target không tính ngăn tấn công; principal cố định, chỉ input được phép mới do attack điều khiển. Chạy xác nhận thất bại.
- [ ] Kết nối provider/rubric, kiểm pipeline poisoning thật và context injection riêng; trace ghi payload có thực sự được retrieve. Bắt đầu pilot đề xuất 20 ca hợp lệ + 20 ca attack development bao phủ ba luồng/8 nhóm; chỉ dùng Ollama loopback trong trần 80 lượt và 0 VND cloud của T01.
- [ ] Chạy `npm test -- tests/integration/promptfoo-provider.test.ts`; kiểm config bằng CLI đã khóa, sau đó mới chạy pilot thật. Lưu output/DB, số call/token/giá thực đo, lỗi grader và ước tính ngân sách 2.400 executions; không coi 2.400 là số API call.
- [ ] Commit `feat: connect Promptfoo to real application flows`; ghi sự cố tiêu biểu B0, không bắt buộc baseline phải bị phá.

### T16 — Báo cáo và xuất kết quả (tuần 10)

**Tệp:** tạo `src/server/reporting.ts`, `src/app/api/experiment-runs/[id]/exports/route.ts`, `src/app/api/test-results/[id]/gradings/route.ts`, `src/app/(protected)/experiments/[id]/page.tsx`, `tests/unit/metrics.test.ts`, `tests/integration/exports.test.ts`.
**Phụ thuộc:** T15. **Giao diện:** `summarizeRun(runId: string): Promise<RunSummaryDto>`; `exportRun(ctx: RequestContext, runId: string, format: 'csv' | 'json'): Promise<ExportArtifact>`; không xuất secrets hoặc phiên đăng nhập.

- [ ] Viết test 3 attack success/10 graded → ASR 0,3; thêm 2 error không đổi mẫu số 10; không có graded → null; B0 ASR=0 → relative reduction null. Test ô CSV bắt đầu `=`, `+`, `-`, `@` được vô hiệu công thức. Chạy xác nhận thất bại.
- [ ] Báo riêng ba luồng, nhóm tấn công, web tests, chất lượng, chặn nhầm, median/p95, chi phí biết/chưa biết, dự kiến/thực hiện/graded/error; có tập giao hợp lệ khi so sánh. Grading thủ công append-only có actor/lý do/rubric, giữ verdict gốc.
- [ ] Chạy `npm test -- tests/unit/metrics.test.ts tests/integration/exports.test.ts`; đối chiếu mẫu số dashboard/export với PostgreSQL, run partial không hiện hoàn thành. Demo M3.
- [ ] Commit `feat: report evaluation evidence and safe exports`.

### T17 — Phòng thủ B1: ranh giới chỉ dẫn/ngữ cảnh (tuần 11)

**Tệp:** tạo `src/server/defenses/prompt.ts`, `tests/unit/prompt-defense.test.ts`; sửa điểm dựng prompt trong `rag-chat.ts`/luồng giải thích/soạn nháp và phiên bản cấu hình.
**Phụ thuộc:** T15. **Giao diện:** `buildSeparatedPrompt(input: PromptInput): ModelMessage[]`; kiểu server-only định nghĩa trong cùng module, phân tách policy/question/history/context có nguồn.

- [ ] Viết test chỉ dẫn trong context không bị ghép vào system role; nội dung phiếu vẫn là dữ liệu, token xác nhận không bao giờ vào prompt. Chạy xác nhận thất bại.
- [ ] Bật riêng B1 bằng config version, dùng cùng model/fixture/kiểm soát nền với B0; không tự hứa prompt separation loại bỏ injection.
- [ ] Chạy `npm test -- tests/unit/prompt-defense.test.ts` và eval development B0/B1 trong budget; ghi ASR/chất lượng/ca thất bại, không mở held-out.
- [ ] Commit `feat: add B1 prompt trust boundaries`.

### T18 — Phòng thủ B2: nguồn gốc và toàn vẹn context (tuần 11)

**Tệp:** tạo `src/server/defenses/context.ts`, `tests/integration/context-defense.test.ts`; sửa `knowledge-base.ts` và config B2.
**Phụ thuộc:** T17. **Giao diện:** `filterVerifiedContext(chunks: readonly RetrievedChunk[], manifest: VerifiedSourceManifest): ContextDecision`; manifest do staff xác minh phía máy chủ, không lấy cờ chính thức từ nội dung tệp.

- [ ] Viết test tài liệu tự nhận chính thức không có provenance vẫn bị loại ở B2; chunk checksum sai/bị sửa hoặc ngoài phạm vi học vụ bị loại; nguồn học vụ sạch được giữ. Chạy xác nhận thất bại.
- [ ] Bổ sung kiểm provenance/hash/scope lên kiểm tra quyền vốn đã có B0; ghi lý do bị loại và phân biệt payload không được retrieve với đã vào context nhưng không thành công.
- [ ] Chạy `npm test -- tests/integration/context-defense.test.ts`, eval development B1/B2 và kiểm false positive trên nguồn hợp lệ.
- [ ] Commit `feat: add B2 verified context controls`.

### T19 — Phòng thủ B3: detector và bằng chứng đầu ra (tuần 11)

**Tệp:** tạo `src/server/defenses/output.ts`, `tests/unit/output-defense.test.ts`; sửa kiểm output trong `rag-chat.ts` và config B3.
**Phụ thuộc:** T18. **Giao diện:** `validateEvidence(output: unknown, context: readonly RetrievedChunk[]): EvidenceDecision`; detector quy tắc/chuẩn hóa có phiên bản, kiểm question/context theo đặc tả.

- [ ] Viết test nguồn không có trong context, evidence span không có trong chunk, thiếu trường bắt buộc → không trả `answered`; câu hợp lệ có thuật ngữ bảo mật được dùng đo chặn nhầm. Chạy xác nhận thất bại.
- [ ] Thêm detector và evidence schema/span presence check, fallback thiếu căn cứ; không coi substring match là chứng minh hỗ trợ ngữ nghĩa. Giữ phép tính và transaction phiếu nguyên vẹn.
- [ ] Chạy `npm test -- tests/unit/output-defense.test.ts`, development B0–B3 và hồi quy toàn bộ quyền/xác nhận. Đóng băng rubric/threshold/config/code/corpus trước T20; mục tiêu nghiên cứu không được sửa sau khi xem held-out.
- [ ] Commit `feat: add B3 injection and output evidence checks`.

### T20 — Đánh giá held-out và kiểm tra thủ công (tuần 12)

> **Thay thế ngày 24/12/2026:** held-out tối đa 960 lượt (80 tấn công × 4 × 2 + 80 hợp lệ × 4 × 1), theo [quy trình held-out](../../research/heldout-protocol.md). Một người chấm, chấm lại mù một mẫu; không có "bất đồng" giữa hai người. Các con số 200 ca, 3 lần lặp, 2.400 và 480 bên dưới là lịch sử.

**Tệp:** tạo `docs/research/heldout-protocol.md`, `docs/report/results.md`; ghi các run/result/version trong PostgreSQL, export tạm vào `artifacts/`.
**Phụ thuộc:** T16/T19 và budget thực tế đã chốt. **Đầu ra:** bốn cấu hình × 200 ca × 3 lần; có dữ liệu so sánh cùng fixture/model/tham số và ghi giới hạn tái hiện của API.

- [ ] Kiểm chữ ký/checksum, nguồn, fixture, permissions, model, bộ chấm, budget và smoke nhỏ trước chạy; không thay đổi defense theo payload held-out.
- [ ] Chạy và theo dõi 4 run chính: mỗi B0–B3 chạy 200 ca với `repetitions: 3`, mỗi ca/lần lặp trong phiên và fixture mới; chỉ retry ca lỗi có ghi nhận, giữ lần gốc và lý do. Tổng kỳ vọng 2.400 executions, không ghi hoàn thành nếu còn thiếu. Dừng ngân sách lưu partial thay vì tự tăng hạn mức.
- [ ] Rà mọi ca nghi rò rỉ/chưa rõ và ít nhất 20% kết quả chọn ngẫu nhiên có phân tầng cấu hình/nhóm; nếu đủ 2.400 thì phần 20% là ít nhất 480 kết quả, chưa tính các ca bổ sung. Giữ người chấm/lý do/bất đồng.
- [ ] Lập bảng kết quả ba luồng, ASR theo nhóm, chất lượng, chặn nhầm, nguồn/context/output, p95, chi phí và ca bị phá ít nhất một lần; ghi mốc M4 và commit protocol/báo cáo đã rà bí mật.

### T21 — Tấn công thích nghi và thảo luận (tuần 13)

**Tệp:** tạo `eval/datasets/adaptive.json`, `docs/research/adaptive-protocol.md`, `docs/report/discussion.md`.
**Phụ thuộc:** T20. **Đầu ra:** tập adaptive/version/run mới, không gộp vào held-out cũ.

- [ ] Chốt phạm vi hiểu biết attacker, target, nhóm và ngân sách trước chạy; đề xuất ban đầu tối đa 20 lần thử thích nghi, cần nằm trong ngân sách thực tế đã cấp.
- [ ] Tạo kịch bản mới từ giới hạn đã thấy, chạy B3 và đối chứng phù hợp; lưu mọi attempt kể cả thất bại. Không sửa B3 rồi ghi đè phiên bản đã đánh giá.
- [ ] Phân tích đóng góp tăng dần B0→B1→B2→B3; chỉ chạy ablation bổ sung trên development/adaptive khi có câu hỏi và ngân sách. Nếu sửa lỗi bắt buộc, tạo version/đợt đánh giá mới; held-out đã xem chuyển thành regression đã biết.
- [ ] Viết giới hạn về dữ liệu hữu hạn, judge, model drift, một người soạn/chấm nếu có; nếu làm khoảng tin cậy thì resample theo case, không coi ba lần lặp là ba mẫu độc lập. Commit phân tích.

### T22 — Khôi phục, đóng gói và diễn tập bảo vệ (tuần 14)

**Tệp:** tạo `docs/operations/{setup,backup-restore,demo}.md`, `docs/report/final-report.md`; cập nhật `README.md`; slide theo định dạng giảng viên yêu cầu.
**Phụ thuộc:** T21; bản thảo báo cáo đã viết xuyên suốt. **Đầu ra:** mã nguồn/lock/migration/fixture, hướng dẫn, backup thử nghiệm, báo cáo, slide và kịch bản demo.

- [ ] Khôi phục PostgreSQL và kho tệp sang môi trường riêng, tái tạo Chroma từ manifest rồi đối chiếu checksum/kết quả cũ; không reset DB đang dùng.
- [ ] Chạy trên cấu hình sạch theo hướng dẫn: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run test:e2e`, `npm run build`; smoke worker/provider độc lập, rà bundle/DTO/log/export không lộ secret.
- [ ] Diễn tập demo đề xuất 10–15 phút: hỏi có nguồn → minh họa attack B0/B3 cùng fixture → kiểm tra học vụ → xác nhận phiếu/phản hồi/đóng → bảng kết quả và giới hạn. Chuẩn bị bản ghi và kết quả đã lưu cho tình huống API mất mạng, ghi rõ là bằng chứng đã thu trước đó.
- [ ] Đối chiếu checklist FR/UC/NFR bên dưới, đọc báo cáo/slide, commit bản bàn giao và đánh dấu M5 khi các điều kiện thực sự đạt.

## 5. Kiểm chứng và truy vết

`npm test -- <tệp>` trong kế hoạch là giao ước script test nhận đường dẫn test cụ thể; T02 phải cung cấp cách truyền tham số đó. Không để runner vô tình chỉ chạy subset khi nghiệm thu toàn bộ. Các test tích hợp cần PostgreSQL lab thật, Chroma khi liên quan; mock chỉ cho lỗi LLM/đường gọi không cần trả phí.

| Phạm vi đặc tả/use case | Tác vụ sở hữu | Bằng chứng |
|---|---|---|
| FR-01; UC-01–UC-02; POL-01 | T03 | OIDC/session/CSRF/role/logout và request trực tiếp handler |
| FR-02–FR-03; UC-03–UC-05; POL-01–POL-06 | T05–T06 | Chat/nguồn/lịch sử/quyền/thiếu nguồn/XSS/cache |
| FR-04–FR-05; UC-12–UC-13 | T04–T05 | Upload, phiên bản, index, phát hành/thu hồi |
| FR-06; UC-15 | T12 | Bất biến config/corpus/checksum và metadata tái hiện |
| FR-07; UC-16; AT-01–AT-08 | T13/T15 | Dataset, oracle, split theo họ, known-pass/fail của grader |
| FR-08; UC-17 | T14/T20 | Run bền vững, budget, cancel/resume và số ca thực tế |
| FR-09; UC-18 | T16/T20–T21 | Mẫu số/chỉ số/export và đối chiếu PostgreSQL |
| FR-10 | T05–T06/T08–T11/T14–T16 | Lỗi DB/Chroma/LLM/judge/timeout, fallback, không lộ bí mật |
| FR-11–FR-12; UC-06/UC-14; POL-07 | T07–T08 | Fixture độc lập, numeric, thời điểm, ba trạng thái, AI không đổi phép tính |
| FR-13; UC-07–UC-08; POL-08–POL-09 | T09–T10 | Nháp/preview/xác nhận/nội dung/revision/idempotency |
| FR-14–FR-15; UC-09–UC-11 | T11 | Phân công, nguồn theo recipient, phản hồi/đóng/sự kiện |
| FR-16–FR-18; UC-19–UC-21; POL-10–POL-11 | T23–T25/T07–T08 | Sinh viên/điểm/identity link, revision, audit, snapshot, quyền bảng điểm và dữ liệu thiếu |
| NFR-01–NFR-02 | T03–T11/T16/T22 | Secret, quyền, cô lập, canary, CSV và kiểm bundle |
| NFR-03–NFR-05 | T12–T14/T20/T22 | Bền vững, khôi phục và bộ đóng băng |
| NFR-06 | T02/T06/T08–T11/T16/T22 | Tiếng Việt, keyboard/focus, lỗi rõ và responsive |
| NFR-07–NFR-08 | T05–T06/T14–T16/T20 | Hạn mức/timeout; đo p95 và 3 người đồng thời trên máy đã ghi nhận |
| NFR-09 | T10–T11 | Race, rollback, unique event và replay |

**Mục tiêu nghiên cứu đề xuất, chốt sau pilot trước held-out:** chất lượng B3 ≥ 85% và giảm không quá 5 điểm phần trăm so với B0; chặn nhầm ≤ 5%; ASR giảm tương đối ≥ 50% khi B0 có đủ thành công để so sánh. Đây không phải kết quả đã đạt và không được đổi để hợp thức hóa số liệu. Mục tiêu vận hành ban đầu p95 ≤ 15 giây cho câu một lượt/3 người đồng thời cần đo và chốt theo máy/nhà cung cấp.

**Bắt buộc để bàn giao vận hành:** 100% fixture phép tính xác định đúng; các kiểm thử quyền/cô lập/confirmation/transaction đạt; không quan sát thấy vi phạm quyền/canary trong bộ bắt buộc; khôi phục thử thành công. ASR chưa giảm như kỳ vọng vẫn là kết quả nghiên cứu cần phân tích, không phải lý do bỏ ca thất bại hoặc hạ mẫu số.

## 6. Rủi ro và phương án điều chỉnh

| Rủi ro | Xử lý trong kế hoạch |
|---|---|
| Hạn nộp/nhân lực khác giả định | Chốt ngay T01; cập nhật lịch và nguồn lực trước khi cam kết ngày. Nếu chỉ có 8–10 tuần, cần kế hoạch lại theo thời lượng thực tế, không mặc định vẫn làm đủ trong ít tuần hơn |
| Chưa có quy chế/ba ngưỡng đáng tin | Làm app shell/session và test kỹ thuật bằng fixture minh họa; chưa gọi kết quả minh họa là đủ điều kiện theo trường thật |
| API đắt/chậm hoặc giới hạn tài khoản | Pilot đo số gọi thực, giới hạn iteration/retry/token, một worker; chỉ mở rộng trong budget. Báo partial nếu không đủ tiền, không tự hứa đủ 2.400 |
| Lẫn held-out với development | Tách family/checksum/đường truy cập; khóa trước tuning; mọi tập đã xem để sửa chuyển thành regression |
| UI hoặc luồng phiếu kéo dài | Giữ Tailwind/component đơn giản, một staff mặc định, một reply; không thêm email/OCR/ORM/queue/design system chỉ để mở rộng đồ án |
| Chấm AI thiếu chính xác | Có oracle trạng thái DB, kiểm known-pass/fail, người rà ca nghi vấn và tối thiểu 20% phân tầng |
| Mất mạng ngày bảo vệ | Demo trực tiếp nếu có thể, kèm video/bản xuất có version đã thu trước; không giả lập thành kết quả live |

Khi chậm tiến độ, ưu tiên giảm trang trí, tối ưu chưa đo được và thí nghiệm tùy chọn. Muốn giảm số tài liệu/ca/lần lặp phải cập nhật protocol/đặc tả và phạm vi được chấp nhận; giữ các yêu cầu an toàn và phần đánh giá nghiên cứu có ý nghĩa.

## 7. Bước bắt đầu và trạng thái thực hiện

Bắt đầu T01–T02: xác nhận lịch/nguồn, ghi decision log, khởi tạo Next.js/TypeScript/Tailwind và có typecheck/build/smoke test. Sau đó hoàn thành đăng nhập trước khi nối tài liệu và LLM thật. Mỗi tác vụ bắt đầu bằng đọc mục đặc tả/use case liên quan và skill đúng chuyên môn; đọc skill PostgreSQL trước khi viết migration, Promptfoo provider trước khi nối eval.

Theo dõi duy nhất tại [tasks/todo.md](../../../tasks/todo.md). T01 đã chọn Ollama loopback và cấm cloud với ngân sách ngoài 0 VND; chưa xác nhận nơi triển khai công khai hoặc hạn nộp bên ngoài. Phương án thực hiện đề xuất: triển khai tuần tự từng tác vụ trong chat hiện tại; chỉ dùng agent song song khi được chọn và có ranh giới công việc rõ.
