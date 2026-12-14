# Kế hoạch refactor Modular Monolith T01–T11

> **Cho người thực hiện** — Dùng skill superpowers:executing-plans hoặc superpowers:subagent-driven-development để triển khai từng đợt khi phạm vi triển khai được giao. Mỗi đợt có điểm kiểm thử và commit riêng.

**Mục tiêu** — Tổ chức T01–T11 theo Modular Monolith, áp dụng Ports & Adapters ở các ranh giới có I/O và giữ hành vi đã được nghiệm thu.

**Căn cứ** — [Quyết định kiến trúc](../../architecture/modular-monolith.md), [nền tảng bước 1–2](2026-12-02-modular-monolith.md), [T10](../../operations/t10-ticket-submission.md) và [T11](../../operations/t11-ticket-replies.md).

**Công nghệ** — Next.js App Router, TypeScript, PostgreSQL/pg, Keycloak/OIDC, Chroma, gateway OpenAI-compatible, Node test và Playwright.

## Ranh giới đích

Ứng dụng Next.js vẫn triển khai chung. Manifest hiện có là nguồn khai báo quan hệ giữa năm module. Ticket drafts, xác nhận gửi, phản hồi và đóng phiếu cùng thuộc **Tickets**.

| Module    | Sở hữu                                                                          | Giao diện cho module khác                                                                                                           |
| --------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Identity  | Phiên, tài khoản, vai trò và handshake                                          | Xác thực phiên và đọc actor. Adapter DB cung cấp thao tác khóa/đọc phiên và actor trong cùng transaction khi Tickets yêu cầu.       |
| Knowledge | Tài liệu, phiên bản, chunks, index và quyền đọc nguồn                           | Truy xuất có chính sách công khai và deadline. Adapter DB cung cấp đọc/khóa metadata, chunk và trạng thái nguồn trên cùng snapshot. |
| Chat      | Hội thoại, lượt hỏi và citation                                                 | Tra cứu các tin nhắn được chọn theo chủ sở hữu và tín hiệu provenance cho Tickets.                                                  |
| Academic  | Hồ sơ học vụ, chọn snapshot/quy tắc, kết quả và giải thích                      | API kiểm tra học vụ và đọc hồ sơ riêng.                                                                                             |
| Tickets   | Phiếu, nguồn đính kèm, provenance, confirmation, sự kiện và dọn bản ghi hết hạn | API tạo/sửa/đọc phiếu, xem trước/gửi, soạn/xem trước/công bố phản hồi và đóng.                                                      |

Mỗi module công khai ca sử dụng qua `public.ts`. Application điều phối qua port có kiểu. Domain thực hiện quy tắc thuần. Infrastructure triển khai PostgreSQL, OIDC, AI, tệp hoặc Chroma. Composition tại `src/server/composition` tạo triển khai thật và truyền vào application. Giữ DTO dùng ở trình duyệt trong `src/contracts`. HTTP handler, trang server, component và CLI là các điểm vào.

### Hợp đồng xuyên suốt

- Dùng một connection cho từng transaction. Port giao dịch cung cấp callback nhận các thao tác có tên nghiệp vụ, trả kết quả có kiểu. Adapter thực hiện acquire, begin, commit, rollback và release. Application quyết định phạm vi transaction. Adapter khác nhận executor chỉ qua API hạ tầng của module sở hữu. Domain/ports không nhận `PoolClient`, SQL hoặc mã lỗi PostgreSQL.
- Với Tickets, giữ thứ tự khóa áp dụng cho từng ca hiện hành: phiên → phiếu → confirmation theo ID → actor theo ID → nguồn theo ID. Giữ `NOWAIT`, trần `lock_timeout` 3 giây, cách quy đổi lỗi bận, các mức isolation và deadline hiện có. Tiêu thụ confirmation, thay đổi phiếu, event và provenance đi cùng commit. Preview là transaction riêng. Giải phóng connection trước khi gọi AI từ xa và tái kiểm tra trước sinh hoặc trước ghi ở các điểm hiện có.
- Bảo toàn URL, mã HTTP/lỗi, DTO, phiên bản snapshot/hash, thứ tự nguồn hiển thị, quy tắc replay và che nội dung. Với preview phản hồi, `replyDraftId: null` là bản thủ công mới, UUID gắn provenance của nháp tương ứng, còn bỏ trường duy trì tương thích. Giữ các trigger và migrations đã áp dụng.
- Giữ corpus, checksum, dữ liệu thử, 18 oracle T07, kết quả benchmark và cấu hình B0 làm mốc so sánh. Các phương án B1–B3 nằm ở giai đoạn thực nghiệm sau.
- Bridge tạm thời chỉ chuyển tiếp tới một triển khai. Ghi rõ bước gỡ từng bridge. Mỗi đợt để app chạy được và tránh trộn thay đổi nghiệp vụ hoặc migration vào commit chuyển cấu trúc.

## Pattern và SOLID cần kiểm chứng

| Nguyên lý hoặc pattern             | Áp dụng                                                                                                                          | Dấu hiệu đạt                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **SRP · Service Layer**            | Mỗi ca sử dụng điều phối đúng nghiệp vụ. Tách quy tắc, SQL, giao thức nhà cung cấp và trạng thái giao diện.                      | Có thể sửa truy vấn mà không sửa quy tắc chuyển trạng thái hoặc hợp đồng HTTP.                 |
| **OCP · Adapter**                  | Thay adapter AI/embedding/lưu trữ bằng cách nối phụ thuộc khác. Dùng Strategy khi xuất hiện các phương án RAG thực sự khác nhau. | Test dùng triển khai giả qua cùng port. B0 chạy qua API dùng chung, giữ cấu hình hiện tại.     |
| **LSP · Kiểm thử hợp đồng**        | Định nghĩa rõ ý nghĩa kết quả trống, lỗi, timeout và abort. Kiểm thử adapter thật và giả theo hành vi mà application dựa vào.    | Đổi adapter không làm thay đổi kết quả nghiệp vụ đã cam kết.                                   |
| **ISP · Port theo ca sử dụng**     | Tách nhu cầu đọc nguồn, phiên, AI và thao tác ghi có transaction.                                                                | Use case đọc phiếu không cần phụ thuộc AI. Port không có CRUD tổng quát hay `query(sql)`.      |
| **DIP · Dependency Injection**     | Application sở hữu port. Composition nối adapter và cấu hình.                                                                    | Domain và application kiểm thử được với fake, không khởi tạo DB hay gọi AI.                    |
| **Repository · Transaction scope** | Adapter truy cập dữ liệu bằng thao tác nghiệp vụ, dùng chung phiên giao dịch.                                                    | Rollback nguyên tử khi ghi event thất bại, khóa và quyền được kiểm chứng trên PostgreSQL thật. |
| **Máy trạng thái**                 | Quy tắc thuần cho phiếu `draft → submitted → answered → closed` và vòng đời tài liệu.                                            | Kiểm thử actor, revision, guard và chuyển trạng thái. Trigger tiếp tục bảo vệ bất biến tại DB. |

## Các đợt triển khai

### 0. Chốt baseline và ranh giới T01–T02

- [ ] Dùng manifest, composition và checker đã có. Ghi baseline trên một checkout sạch, gồm đầy đủ lệnh nghiệm thu cuối kế hoạch. Ghi nhận bản dữ liệu/lab và tách lỗi sẵn có khỏi hồi quy. Kiểm lại case T10 desktop khôi phục nội dung rồi mở preview.
- [ ] Mở rộng checker theo mỗi module được chuyển. Thêm kiểm tra điểm vào `src/app` dùng API module hoặc composition đã nối, chặn deep import. Kiểm thử các rule trên import tương đối, alias và type import. Cho phép thay thế từng caller legacy qua danh sách ngoại lệ có nơi gỡ cụ thể.
- [ ] Giữ nguyên các bản ghi nguồn, quyền sử dụng, corpus, tài liệu quy tắc và oracle T01. Chạy `npm run architecture:check`, unit và E2E app shell làm mốc.

### 1. Academic T07–T08

- [ ] Chuyển `academic-eligibility-engine.ts` vào `src/modules/academic/domain/eligibility.ts`. Chuyển ánh xạ hàng DB sang adapter khi cần. Giữ thuật toán chọn theo ngày tham chiếu, checksum, các nguyên nhân thiếu dữ liệu và toàn bộ 18 oracle.
- [ ] Tách `getOwnAcademicProfile` và `checkEligibility` của `academic-eligibility.ts` vào `academic/application/`. Khai báo port đọc hồ sơ/quy tắc và ghi check, port giải thích AI và truy xuất căn cứ. Đọc và lưu kết quả xác định trước AI. Bổ sung bridge Knowledge hiện hành qua composition, thay bridge ở đợt 2.
- [ ] Nối facade, giữ hai route học vụ. Chạy `eligibility.test.ts`, `academic-fixtures.test.ts`, `academic-check.test.ts` và `academic.spec.ts`. Xác minh lưu trước AI, fallback, nguồn hết hiệu lực, hai phiên bản quy tắc và truy cập chéo tài khoản.

### 2. Knowledge T04–T05

- [ ] Tách lần lượt nhập/phiên bản tài liệu, publish/revoke, index và đọc/truy xuất từ `knowledge-base.ts` sang các application service. Đặt SQL và ánh xạ hàng vào PostgreSQL adapter. Tái sử dụng adapter file, PDF/TXT, embedding và Chroma qua port hẹp.
- [ ] Công khai `retrieveSources` theo chính sách truy xuất, tín hiệu abort và deadline hiện có. Cung cấp các thao tác hạ tầng theo tên như đọc phiên bản/chunk và khóa phiên bản theo thứ tự ID để Tickets dùng sau. Dùng API này để thay bridge Academic.
- [ ] Chạy `document-upload.test.ts`, `knowledge-indexing.test.ts`, `knowledge-lifecycle.test.ts`, `knowledge-retrieval.test.ts`, `knowledge-smoke-cleanup.test.ts` và E2E tài liệu. Kiểm tra timestamp/quyền nguồn, retry, cleanup sau lỗi, manifest, xử lý lỗi sau commit và khóa trên phiên index.

### 3. Chat T06

- [ ] Tách đọc/lưu hội thoại, begin/finalize turn và điều phối RAG từ `rag-chat.ts`. Dùng Knowledge API và port sinh câu trả lời. Giữ chính sách chọn history, citation đã che, giới hạn prompt, fallback và quyền chủ hội thoại.
- [ ] Cung cấp thao tác đọc cặp tin nhắn/citation được chọn theo owner cho Tickets. Với kiểm tra cần cùng transaction, công khai hàm ở `chat/infrastructure/public.ts` nhận executor nội bộ và giữ bộ lọc quyền, trạng thái nguồn.
- [ ] Chạy `chat-answer.test.ts`, `chat-history.test.ts`, `chat-route.test.ts`, `chat-schema.test.ts` và `chat.spec.ts`. So sánh kết quả B0 trên fixture, bao gồm thu hồi nguồn lúc sinh và độ nhất quán khi gửi lặp.

### 4. Tickets T09–T11

- [ ] **T09, nền tảng Tickets.** Từ `advisory-tickets.ts`, chuyển tạo/sửa nháp và list/detail vào `tickets/application/{drafts,queries}.ts`. Chuyển quy tắc và canonical snapshot vào domain, kiểu provider vào ports và SQL vào adapter. Dùng API đọc của Chat/Knowledge, giữ nguồn bị ẩn khi chỉ sửa chữ. Thêm port giao dịch như `TicketStore.withWriteTransaction(work)` và `withReadSnapshot(work)` với các phiên có kiểu. Chạy `ticket-drafts.test.ts` và `tickets.spec.ts`.
- [ ] **T10, gửi phiếu.** Chuyển `previewSubmission` và `submitTicket` vào `tickets/application/submission.ts`, giữ xác nhận gắn actor/phiên/revision, cấu hình cán bộ fail-closed và replay. Tách kho confirmation và event theo thao tác nghiệp vụ. Dùng bridge Identity cho các phép đọc/khóa cùng transaction cho đến đợt 5. Chạy `ticket-submission.test.ts` và `ticket-submission.spec.ts`, gồm mất phản hồi sau commit, trùng key, sai hash/phiên và rollback.
- [ ] **T11, soạn/công bố/đóng.** Chuyển `draftTicketReply` vào `reply-drafting.ts`, `previewReply`/`publishReply` vào `reply-publication.ts` và `closeTicket` vào `closure.ts`. Đặt HTTP OpenAI ở adapter. Dùng lại lifecycle và transaction từ T09, confirmation từ T10. Tách prune thành ca bảo trì có adapter quyền admin riêng, nối qua CLI. Kiểm tra nháp thủ công mới, nguồn AI kế thừa, thời hạn, redaction khi replay sau đóng và ghi sự kiện nguyên tử. Chạy `ticket-replies.test.ts` và `ticket-lifecycle.spec.ts`.
- [ ] **Biên UI/HTTP.** Giữ route mỏng, kết nối page/handler tới API công khai đã cấu hình. Tách trạng thái submission, reply và closure khỏi phần render, dùng reducer cho luồng preview và kết quả chưa xác định khi phù hợp. Giữ khóa idempotency, chống response cũ và nội dung gõ dở khi đổi phiếu. Chạy ba E2E Tickets trên desktop/mobile và gỡ triển khai legacy sau khi tất cả caller/CLI đã chuyển.

### 5. Identity T03 và nghiệm thu

- [ ] Chuyển `identity-access.ts` vào application dựa trên port phiên/tài khoản. Đưa SQL và triển khai `oidc.ts` vào adapter. Giữ HTTP cookie, Origin/CSRF và ánh xạ lỗi tại biên Next.js. Thay bridge Tickets bằng API hạ tầng Identity chính thức với cùng executor, thứ tự khóa và thời điểm đọc phiên.
- [ ] Chạy `identity.test.ts`, `auth-adapter.test.ts` và `auth.spec.ts` để kiểm chứng claim/logout đồng thời, phiên hết hạn, đổi quyền và thu hồi confirmation/nháp khi đăng xuất. Xóa bridge và ngoại lệ checker đã hết người gọi.
- [ ] Cập nhật tài liệu và sơ đồ theo đường dẫn cuối. Chạy `npm test`, `npm run test:integration`, `npm run test:e2e`, `npm run typecheck`, `npm run lint`, `npm run format:check` và `npm run build`. Đối chiếu với baseline. Với regression mới, sửa trong đợt tương ứng trước khi chuyển module tiếp theo.

## Điểm chặn khi review

1. Một adapter dùng connection riêng khiến validation và ghi đọc khác snapshot.
2. Đổi thứ tự khóa hoặc giữ connection trong lúc chờ mạng làm tăng tranh chấp và thay đổi lỗi bận.
3. Canonical hash, thứ tự nguồn hoặc provenance thay đổi khiến confirmation đã phát không còn tương thích.
4. Replay trả nội dung cũ dù nguồn đã bị thu hồi, hoặc mất khả năng thử lại với cùng khóa khi phản hồi trước bị gián đoạn.
5. Composition khởi tạo AI/storage ngoài nhu cầu của ca sử dụng, hoặc checker vẫn bỏ sót code nghiệp vụ sau khi đã chuyển.
