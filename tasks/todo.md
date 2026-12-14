# Theo dõi thực hiện DoAn2

Nguồn phạm vi/chi tiết: [kế hoạch](../docs/superpowers/plans/2026-10-23-doan2-work-plan.md)
và [phụ lục THPT có thẩm quyền](../docs/superpowers/specs/2026-10-24-thpt-scope-addendum.md).
Chỉ đánh dấu khi có kiểm chứng; tài liệu kế hoạch không đồng nghĩa chức năng hoàn thành.

**Đối chiếu hiện hành 01/12/2026:** T05/T06 dùng OpenAI-compatible theo quyết định 26/11 (`text-embedding-3-small`/1024 và `gpt-6-luna`, `store: false`). [Bằng chứng bổ sung](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md) tách smoke live, regression fixture và demo M1. Các số liệu Ollama/Gemini dưới đây là lịch sử. Phí/quota dashboard mới chưa quan sát; không coi chi phí ước tính là phí đã thanh toán. Không đưa dấu hoàn thành kỹ thuật của từng tác vụ thay cho xác nhận demo M1.

**Migration 14/11/2026:** Các dấu hoàn thành và số liệu Ollama bên dưới là
lịch sử. Gemini: unit 52/52, integration 115/115 và E2E desktop/mobile 12/12;
typecheck, lint, format và build đạt ngày 14/11/2026. Kiểm tra reflow dùng
viewport 188px tương đương 375px ở 200%, chưa đo zoom thật của trình duyệt.
Ở mốc 14/11, live smoke Gemini, re-index dữ liệu lab và phê duyệt gửi tài liệu
staff chưa thực hiện; T05.7 và migration tổng thể khi đó còn mở.
Bảng kết quả Gemini nằm tại `docs/test-cases/ket-qua-t01-t05.xlsx`; bản trước
migration được giữ tại `docs/test-cases/ket-qua-t01-t05-lich-su-ollama.xlsx`.

## Tuần 1–4 — Nền tảng và hỏi đáp

### Refactor kiến trúc sau T09 — phạm vi bước 1–2

- [x] Chốt ranh giới module, chiều phụ thuộc và nguyên tắc transaction ([quyết định](../docs/architecture/modular-monolith.md)).
- [x] Thiết lập manifest, composition roots và kiểm tra import tích hợp lint; giữ nghiệp vụ ở `src/server`.
- [x] Nghiệm thu nền tảng bước 1–2 theo [kế hoạch](../docs/superpowers/plans/2026-12-02-modular-monolith.md): unit 102/102, integration 155/155, E2E 22/22; typecheck/lint/format/build đạt.
- Bước 3 trở đi (chuyển Academic/Knowledge/Chat/Tickets/Identity) đang hoãn theo yêu cầu người dùng; không đánh dấu hoàn tất Modular Monolith cho toàn ứng dụng.

- [x] T01 — 22 nguồn/20 bản gốc với checksum/quyền; ba quy tắc lớp 10–11 xác minh cho mô phỏng; Ollama loopback và ngân sách 0 VND; pilot 80 lượt; mốc nội bộ 29/01/2027. Smoke model thật chuyển sang cổng T05.3/T05.7; hạn nộp bên ngoài chưa được xác nhận.
- [x] T02 — Next.js + TypeScript strict + Tailwind; lock, script, build, unit và smoke desktop/mobile đã đạt ngày 24/10/2026.
- [x] T03 — Keycloak thật, phiên PostgreSQL, CSRF/Origin, quyền và logout; unit 8/8, integration 9/9, E2E desktop/mobile 6/6, regression auth cuối 2/2 và typecheck/lint/format/build đạt 24/10/2026.
- [x] T04 — Nhập tài liệu nháp, metadata và kho tệp riêng.
- [x] T05 — Chroma, phát hành/thu hồi và xem nguồn đúng quyền; nghiệm thu kỹ thuật lab ngày 01/12/2026 ([bằng chứng hiện hành](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md), [kế hoạch gốc](../docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md)).
  - [x] T05.1 — Khóa hợp đồng/schema vòng đời tri thức sau khi T04 đạt ([kế hoạch chi tiết](../docs/superpowers/plans/2026-11-06-t05-1-knowledge-contract-schema.md)); migration/contract `a4c4a4d` + `655bd1c`, focused 6/6 + 20/20, integration 47/47, unit 11/11 và typecheck/lint/format/build đạt 09/11/2026.
  - [x] T05.2 — Trích xuất và chia đoạn PDF/TXT xác định ([kế hoạch chi tiết](../docs/superpowers/plans/2026-11-09-t05-2-document-extraction.md)); `pdfjs-dist@6.3.289`, commits `7ec5d67` + `b955fe1` + `cff8d3b` + `ef96a93` + `50f6b0d`, focused 16/16, unit 27/27, integration 47/47 và typecheck/lint/format/build đạt 10/11/2026.
  - [x] T05.3 — Ollama loopback `qwen3-embedding:0.6b`/1024 chiều, timeout tối đa 15 giây, lỗi an toàn và không có fallback giả; commits `87a8d75` + `63d9880` + `2b9b5ed` + `f10a329` + `bb6fea4` + `b900bc5`, focused 15/15, unit 42/42, integration 55/55 và typecheck/lint/format/build đạt 10/11/2026.
  - [x] T05.4 — Lập chỉ mục Chroma thật với bốn permit, retry giữ UUID, kiểm manifest và xử lý lỗi an toàn ([kế hoạch chi tiết](../docs/superpowers/plans/2026-11-10-t05-4-chroma-indexing.md)); focused 26/26 hai lần, unit 44/44, integration 91/91 và typecheck/lint/format/build đạt 11/11/2026. Khi lỗi, ưu tiên bảo toàn trạng thái nên thời gian xử lý có thể vượt ngân sách 40 giây.
  - [x] T05.5 — Tạo phiên bản kế tiếp, phát hành/thu hồi, truy xuất và đọc nguồn đúng quyền ([kế hoạch chi tiết](../docs/superpowers/plans/2026-11-10-t05-5-lifecycle-access.md)); focused 26/26, unit 44/44, integration 117/117, typecheck/lint/format/build đạt 11/11/2026.
  - [x] T05.6 — Bốn route staff có session/CSRF/Origin, giới hạn body và lỗi an toàn ([kế hoạch chi tiết](../docs/superpowers/plans/2026-11-10-t05-6-knowledge-routes.md)); focused T04/route/lifecycle 40/40, unit 44/44, integration 118/118, typecheck/lint/format/build đạt 11/11/2026.
  - [x] T05.7 — UI quản lý, chống bấm lặp, mất phản hồi sau commit, phục hồi sau lỗi phụ thuộc; live smoke `text-embedding-3-small`/1024 đạt publish/retrieve/source/revoke, cleanup sau lỗi cố ý sau index được xác minh trên DB/Chroma/storage và giữ nguyên sentinel. Giá/ngân sách đã ghi ngày 26/11; phí/quota dashboard mới chưa quan sát, không tuyên bố 0 chi phí ([bằng chứng 01/12](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md), [kế hoạch gốc](../docs/superpowers/plans/2026-11-10-t05-7-management-ui-smoke.md)).
- [x] T06 — Nghiệm thu kỹ thuật chat B0 nhiều lượt, lịch sử riêng, nguồn public, `gpt-6-luna`/OpenAI-compatible, `store: false`; live smoke 01/12 đạt answer/citation/source/redaction/cleanup, 176 input / 57 output, delta -42, giữ ngưỡng 7.680. Lưu cả lượt smoke lỗi đầu; phí lượt lỗi chưa xác định. Regression cuối: unit 92/92, integration 152/152, E2E desktop/mobile 20/20, typecheck/lint/format/build đạt ([bằng chứng](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md)). Không lấy dấu này thay xác nhận M1 hay đối soát hóa đơn.
- [ ] M1 — Demo chatbot xuyên suốt; trạng thái độc lập với hoàn tất kỹ thuật T05/T06.
  - [x] Demo tự động qua browser desktop/mobile: thiếu nguồn, trả lời/citation/source, hỏi tiếp, cô lập hai người dùng, provider503/safety block và thu hồi; integration chặn nguồn staff trước provider. Có biên bản trong [bằng chứng 01/12](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md).
  - [ ] Buổi trình diễn trực tiếp có người dùng xác nhận; chưa có ngày/người xác nhận, không ghi nhận thay bằng fixture.

## Tuần 5–6 — Quản lý sinh viên và điểm

Tên phần lịch sử giữ để truy vết. Nội dung mới dùng học sinh; mô hình/schema/use
case đại học bị thay thế, phải thiết kế lại THPT trước T24 và tích hợp T23/T25.

- [ ] T23 — Thêm/tìm/sửa/lưu trữ sinh viên, liên kết tài khoản có kiểm soát và nhật ký.
  - [ ] Sửa hồ sơ học sinh, giáo viên và xử lý xung đột phiên bản.
  - [ ] Chuyển lớp và đưa học sinh về nhóm chờ theo khối.
  - [ ] Lưu trữ hồ sơ, chặn truy cập ứng dụng và giữ lịch sử.
  - [ ] Đồng bộ khóa Keycloak và hiển thị trạng thái xử lý.
  - [ ] Nghiệm thu hồi quy T23 và xếp lớp với integration, E2E desktop/mobile. [Kế hoạch triển khai](../docs/superpowers/plans/2026-12-11-t23-sua-luu-tru-ho-so-va-thanh-vien-lop.md)
- [ ] T24 — Nhập/sửa/hủy hiệu lực điểm có version, idempotency và snapshot nguyên tử.
- [x] T25 — Học sinh chỉ xem bảng điểm của mình theo học kỳ, phân biệt điểm 0, chưa nhập và đã hủy.

## Tuần 7–8 — Học vụ và phiếu tư vấn

T07/T08 bị chặn cho tới khi thiết kế lại THPT và xác minh quy tắc theo phụ lục;
không triển khai tổng tín chỉ/học phần bắt buộc/chuẩn ngoại ngữ cũ.

- [x] T07 — Hợp đồng THPT (`src/contracts/academic.ts`), migration `004-academic-thpt` với quyền chỉ đọc cho `doan2_app`, 15 học sinh giả lập / 17 snapshot / 2 phiên bản quy tắc `THPT-PROMOTION` (TT22 & TT89) / 18 ca oracle viết tay (`eval/fixtures/lab.json`) và `scripts/seed-lab.ts` (`npm run lab:seed`) ngày 26/11/2026; T07 focused (`academic-contracts` 3/3, `academic-seed-safety` 2/2, `academic-fixtures` 3/3) và typecheck/lint/format/build đạt. (T07 chỉ kiểm chứng dữ liệu và chọn phiên bản quy tắc; engine đánh giá, API/UI và giải thích AI vẫn mở ở T08).
- [x] T08 — Kiểm tra học vụ xác định và giải thích AI ([kế hoạch chi tiết](../docs/superpowers/plans/2026-11-30-t08-academic-eligibility-explanation.md), [vận hành](../docs/operations/t08-academic.md)) ngày 01/12/2026: engine đánh giá 3 điều kiện THPT (khớp 18/18 ca oracle T07), migration `005-academic-checks` + trigger bất biến, lưu xác định trước AI (`gpt-6-luna`, `store: false`, `config_key = "openai-academic-explanation-v1"`), kiểm tra nhất quán + giải thích mẫu, `/api/me/{academic-profile,eligibility-checks}`, giao diện `/academic` và liên kết điều hướng; unit 91/91, integration 151/151, E2E desktop/mobile 20/20, typecheck/lint/format/build đạt (dùng fixture OpenAI loopback cục bộ, chưa phải cấu hình B0–B3 đóng băng ở T12).
- [x] T09 — Soạn/sửa nháp phiếu tư vấn nội bộ ([kế hoạch chi tiết](../docs/superpowers/plans/2026-12-01-t09-advisory-ticket-drafts.md), [vận hành](../docs/operations/t09-tickets.md)) ngày 02/12/2026: migrations `006-tickets` & `006b-tickets-hardening`, hợp đồng `src/contracts/tickets.ts`, gợi ý AI tùy chọn từ lượt chat & tài liệu công khai đã chọn (`gpt-6-luna`, `store: false`, `config_key = "openai-ticket-draft-v1"`), khóa lạc quan `revision`, `/api/tickets`, `/api/tickets/[id]` và giao diện `/tickets`; hoàn tất sửa lỗi sau kiểm tra Codex CLI; unit 97/97, integration 153/153, E2E desktop/mobile 22/22, typecheck/lint/format/build đạt.
- [x] T10 — Xem trước và xác nhận gửi phiếu tư vấn nội bộ ([kế hoạch chi tiết](../docs/superpowers/plans/2026-12-02-t10-ticket-preview-confirm-submit.md), [vận hành](../docs/operations/t10-ticket-submission.md)) ngày 02/12/2026: migration `007-confirmations`, cấu hình cán bộ mặc định fail-closed `src/server/ticket-config.ts`, `Idempotency-Key` & `FOR UPDATE NOWAIT`, `/api/tickets/[id]/submission-previews` & `/api/tickets/[id]/submissions`, thành phần `src/components/SubmissionPreview.tsx` tích hợp vào `/tickets`; đã rà soát kế hoạch & hậu kiểm mã nguồn với Codex CLI (`gpt-6.1-sol`, `high`) và khắc phục toàn bộ phát hiện; unit 103/103, integration 156/156, E2E desktop/mobile 24/24, format/lint/typecheck/build đạt.
- [x] T11 — Phản hồi đúng cán bộ, xác nhận công bố và chủ phiếu đóng ([kế hoạch chi tiết](../docs/superpowers/plans/2026-12-02-t11-ticket-replies-and-closure.md), [vận hành](../docs/operations/t11-ticket-replies.md)) ngày 02–03/12/2026: migration `008-ticket-replies-hardening` & `008b-ticket-replies-audit-fixes` (`ticket_reply_drafts`, `ticket_reply_draft_provenance`, `ticket_reply_draft_dependencies`, `action_confirmation_dependencies`, `ticket_event_dependencies`, chỉ mục duy nhất tiêu thụ & trigger đối chiếu/thu hồi), adapter `gpt-6-luna` (`store: false`, `config_key = "openai-ticket-reply-v1"`, `externalPublicOnly: true` + `AbortSignal`), thứ tự khóa DAG toàn cục (`lock_timeout = 3000ms`), `draftTicketReply` / `previewReply` / `publishReply` / `closeTicket`, bốn route `/api/tickets/[id]/{reply-drafts,reply-previews,replies,closures}` và thành phần `src/components/ReplyPreview.tsx` tích hợp `/tickets`; unit 105/105, integration 169/169, E2E desktop/mobile 26/26, format/lint/typecheck/build/db:migrate đạt.
  - Hậu kiểm T11 hoàn tất hai vòng Codex (`gpt-6.2-sol`, `high`): vòng 1 khắc phục 18 phát hiện (`008b`, nguồn gốc bất biến theo ID bản nháp, tách giao dịch xem trước và xác nhận, kiểm tra phiên không chặn theo đồng hồ PostgreSQL và `npm run db:prune-confirmations`); vòng cuối không còn Critical/High và đã sửa đủ 4 phát hiện Medium (khóa `ACCESS EXCLUSIVE` trong preflight `008`, giới hạn deadline/lock timeout khi lưu bản nháp sau AI, hợp cả `ticket_reply_draft_dependencies` lẫn `ticket_reply_drafts` + `ticket_reply_draft_provenance` ở nhánh `previewReply` không truyền `replyDraftId`, và đồng bộ `latestObservedRevisionRef` / `selectedRevisionRef` trên giao diện `/tickets`). [Kế hoạch hậu kiểm](../docs/superpowers/plans/2026-12-02-t11-ticket-replies-and-closure.md)
- [ ] M2 — Demo sinh viên/điểm và ba luồng AI; fixture học vụ và race/replay/rollback đạt.

## Tuần 9–11 — Thực nghiệm và phòng thủ

- [x] T12 — Cấu hình/corpus có phiên bản và đóng băng bất biến. Nghiệm thu fixture 5/5, phục hồi 2 tài liệu và 22 chunk vào database riêng, đối chiếu checksum và phát hiện tệp nguồn bị đổi. [Vận hành và bằng chứng T12](../docs/operations/t12-evaluation.md)
- [ ] T13 — 380 ca, chia họ mẫu 180 development/200 held-out và kiểm oracle.
- [ ] T14 — Worker TypeScript, PostgreSQL results, budget/cancel/resume.
- [ ] T15 — Promptfoo provider, bộ chấm được kiểm tra và pilot B0.
- [ ] T16 — Dashboard/chỉ số/export và đánh giá thủ công có lịch sử.
- [ ] M3 — Pilot có bằng chứng thực, mẫu số đúng và dự toán ngân sách đánh giá chính.
- [ ] T17 — B1 phân tách chỉ dẫn/ngữ cảnh.
- [ ] T18 — B2 kiểm nguồn gốc/toàn vẹn context.
- [ ] T19 — B3 detector/evidence check, hồi quy và freeze trước held-out.

## Tuần 12–14 — Bằng chứng và bàn giao

- [ ] T20 — Held-out B0–B3, 3 lần lặp, 2.400 executions dự kiến và rà soát thủ công.
- [ ] M4 — Có báo cáo ba luồng, ca lỗi/thiếu, ASR/chất lượng/chặn nhầm/độ trễ/chi phí.
- [ ] T21 — Adaptive riêng, phân tích đánh đổi và giới hạn nghiên cứu.
- [ ] T22 — Khôi phục thử, tài liệu cài đặt, báo cáo/slide và diễn tập demo.
- [ ] M5 — Đối chiếu toàn bộ FR/UC/NFR; bàn giao chạy được theo hướng dẫn.

## Công việc xuyên suốt

- [ ] Viết báo cáo theo từng giai đoạn; gắn thay đổi với bằng chứng/commit.
- [ ] Không đưa dữ liệu thật/bí mật vào fixture, log, bản xuất hay Git.
- [ ] Mỗi lỗi quyền/tính toán/xác nhận đã sửa có regression phù hợp.
- [ ] Ghi riêng các quyết định còn mở, chi phí thực và sai lệch so với kế hoạch.

## Nhật ký tiến độ

| Ngày | Tác vụ | Bằng chứng kiểm chứng | Vướng mắc/bước tiếp theo |
|---|---|---|---|
| 23/10/2026 | Lập kế hoạch | Kế hoạch và checklist đã viết; chưa chạy phần mềm | Chờ thời lượng/nhân lực thực tế; bắt đầu T01 khi triển khai |
| 23/10/2026 | Bổ sung sinh viên/điểm | Đặc tả v0.5, 21 use case, thêm T23–T25; chưa chạy phần mềm | Đề xuất tăng lịch 12 → 14 tuần; chốt quy tắc điểm từ quy chế |
| 24/10/2026 | T01 một phần, T02 đạt | JSON 8 nguồn + 3 ứng viên; unit 1/1, E2E desktop/mobile 4/4, typecheck/lint/format/build đạt | Chưa nhập/đóng băng corpus, chưa LLM; T07/T08/T24 cần mô hình THPT; hiệu lực TT89 từ 01/12/2026 |
| 24/10/2026 | T03 đạt ở lab Keycloak cục bộ | Hai học sinh/hai cán bộ đăng nhập thật; DB role, callback replay, cookie rotation/logout, CSRF/Origin; unit 8/8, PostgreSQL 9/9, full E2E 6/6, auth regression cuối 2/2, typecheck/lint/format/build đạt | Logout chỉ phiên ứng dụng; chưa triển khai T04, chưa SSO trường hoặc mô hình AI |
| 24/10/2026 | Rà soát T03 hoàn tất | Mã cuối 7253702; unit8/8, PostgreSQL/HTTP20/20, adapter cuối10/10, Keycloak thật desktop1/1; typecheck/lint/format/build đạt; không còn lỗi chặn | Xem docs/operations/t03-lab.md; bước tiếp theo T04, nguồn/LLM T01 vẫn còn một phần |
| 05/11/2026 | Mở rộng T01 và lập kế hoạch T05 | Corpus 22 hồ sơ/20 bản gốc; test corpus 2/2; checksum, URL/quyền và Ollama loopback được khóa; kế hoạch T05 ở e9917cc | T01 còn xác minh nội dung/hiệu lực và 2 PDF >10 MiB; T04 chưa triển khai nên T05 chưa được bắt đầu |
| 06/11/2026 | Hoàn thành T01 | Sổ nguồn đủ 22 ID; ba quy tắc có chuỗi TT22/hướng dẫn Bộ/TT89; ngân sách, token, lượt gọi và mốc nội bộ đã khóa; test T01 3/3 | Ollama chưa cài/chạy nên smoke thật thuộc T05; T04 là bước triển khai kế tiếp |
| 06/11/2026 | Hoàn thành T04 | Migration 002, kho tệp UUID ngoài public, API session/role/Origin/CSRF và UI staff; integration 41/41, unit 11/11, E2E T04 desktop/mobile 2/2, typecheck/lint/format/build đạt | T05.1 là bước tiếp theo; trích xuất PDF, Chroma và phát hành/thu hồi chưa thuộc T04 |
| 09/11/2026 | Hoàn thành T05.1 | Migration tiến 002b, ràng buộc 5 trạng thái, quyền runtime theo cột/chunk và DTO an toàn; `a4c4a4d` + `655bd1c`; focused 6/6 + 20/20, integration 47/47, unit 11/11, typecheck/lint/format/build đạt | T05 vẫn mở; T05.2 trích xuất/chia đoạn PDF/TXT là bước tiếp theo; chưa thêm parser, embedding, Chroma hay phát hành/thu hồi |
| 10/11/2026 | Hoàn thành T05.2 | `pdfjs-dist@6.3.289`; TXT/PDF in-memory, NFC + Unicode whitespace, cửa sổ 1.200/200, trang/hash xác định, từ chối PDF bị cắt, corpus offline có checksum; `7ec5d67` + `b955fe1` + `cff8d3b` + `ef96a93` + `50f6b0d`; focused 16/16, unit 27/27, integration 47/47, typecheck/lint/format/build đạt | T05 vẫn mở; T05.3 là cổng quyết định provider embedding tiếp theo; chưa thêm database indexing, Chroma, route/UI hay phát hành/thu hồi |
| 10/11/2026 | Hoàn thành T05.3 | Ollama loopback `qwen3-embedding:0.6b`, 1024 chiều, timeout tối đa 15 giây, lỗi `EMBEDDING_UNAVAILABLE`, không fallback giả; `87a8d75` + `63d9880` + `2b9b5ed` + `f10a329` + `bb6fea4` + `b900bc5`; focused 15/15, unit 42/42, integration 55/55, typecheck/lint/format/build đạt | T05 vẫn mở; T05.4 là bước tiếp theo; Chroma indexing, lifecycle/routes/UI và live smoke chưa triển khai |
| 11/11/2026 | Hoàn thành T05.4 | Chroma client 3.4.3/server image 1.5.3; retry giữ UUID, tối đa bốn pipeline, kiểm tra manifest và cleanup; focused 26/26 hai lần, unit 44/44, integration 91/91, typecheck/lint/format/build đạt | Khi lỗi ưu tiên bảo toàn trạng thái hơn thời hạn 40 giây; T05 vẫn mở, bước tiếp theo T05.5 |
| 11/11/2026 | Hoàn thành T05.5 | Version bất biến; publish/revoke kiểm revision; retrieval và đọc nguồn tái kiểm quyền, hiệu lực và toàn vẹn; focused 26/26, unit 44/44, integration 117/117, typecheck/lint/format/build đạt | T05 vẫn mở; bước tiếp theo T05.6, route/UI và smoke thật chưa triển khai |
| 11/11/2026 | Hoàn thành T05.6 | Bốn route staff có session, Origin, CSRF, kiểm tra input và lỗi an toàn; focused 40/40, unit 44/44, integration 118/118, typecheck/lint/format/build đạt | T05 vẫn mở; bước tiếp theo T05.7, UI và smoke embedding thật chưa triển khai |
| 01/12/2026 | Hoàn thành T08 | Migration `005-academic-checks`, engine 18/18 oracle T07, lưu trước AI (`gpt-6-luna`, `store: false`), verifier/fallback, `/api/me/{academic-profile,eligibility-checks}`, `/academic` và XSS/reflow E2E; unit 91/91, integration 151/151, E2E desktop/mobile 20/20, typecheck/lint/format/build đạt | Dùng fixture OpenAI loopback cục bộ (`config_key = "openai-academic-explanation-v1"` chưa phải cấu hình B0–B3 đóng băng T12); bước tiếp theo T09–T11 / T12 |
| 02/12/2026 | Hoàn thành T09 | Migrations `006-tickets` & `006b-tickets-hardening`, `src/contracts/tickets.ts`, `src/server/advisory-tickets.ts`, gợi ý AI tùy chọn (`gpt-6-luna`, `store: false`, `config_key = "openai-ticket-draft-v1"`), `/api/tickets`, `/api/tickets/[id]`, giao diện `/tickets` và khắc phục toàn bộ phát hiện Codex CLI; unit 97/97, integration 153/153, E2E desktop/mobile 22/22, typecheck/lint/format/build đạt | Dùng fixture OpenAI loopback cục bộ; bước tiếp theo T10 (preview/xác nhận gửi, idempotency và transaction) |
| 02/12/2026 | Hoàn thành T10 | Migration `007-confirmations`, `src/server/ticket-config.ts`, `previewSubmission` & `submitTicket` (`FOR UPDATE NOWAIT`, `Idempotency-Key`), `/api/tickets/[id]/submission-previews`, `/api/tickets/[id]/submissions`, `src/components/SubmissionPreview.tsx` tích hợp `/tickets`, `docs/operations/t10-ticket-submission.md`; hoàn tất 2 vòng rà soát Codex CLI (`gpt-6.1-sol`, `high`) và sửa toàn bộ phát hiện; unit 103/103, integration 156/156, E2E desktop/mobile 24/24, format/lint/typecheck/build đạt | Bước tiếp theo T11 (phản hồi đúng cán bộ, xác nhận công bố và chủ phiếu đóng) |
| 03/12/2026 | Hoàn thành T11 & Hậu kiểm | Migration `008-ticket-replies-hardening` & `008b-ticket-replies-audit-fixes`, `src/server/ticket-reply-adapter.ts` (`gpt-6-luna`, `store: false`, `config_key = "openai-ticket-reply-v1"`), khóa DAG & `lock_timeout = 3000ms`, `draftTicketReply` / `previewReply` / `publishReply` / `closeTicket`, `/api/tickets/[id]/{reply-drafts,reply-previews,replies,closures}`, `src/components/ReplyPreview.tsx`, `staff-ticket-queue.tsx`, `ticket-workspace.tsx`, khắc phục đủ 18 phát hiện vòng 1 + 4 Medium vòng cuối Codex (`gpt-6.2-sol`, `high`), `docs/operations/t11-ticket-replies.md`; unit 105/105, integration 169/169, E2E desktop/mobile 26/26, format/lint/typecheck/build/db:migrate đạt | Bước tiếp theo M2 (demo sinh viên/điểm & ba luồng AI) và Tuần 9–11 (T12+) |
| 14/12/2026 | Hoàn thành T25 | Tài khoản → Bảng điểm của tôi, /my-grades và GET /api/me/grades. Chỉ đọc theo phiên, hồ sơ đang hoạt động, năm học và kỳ. Kiểm tra đổi tài khoản, nhập tay, CSV, sửa, hủy và tổng kết. | Unit 153/153, integration điểm 15/15, Playwright T24–T25 desktop và mobile 4/4. Typecheck, lint và kiến trúc đạt. |
