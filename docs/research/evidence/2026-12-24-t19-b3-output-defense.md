# T19 — Phòng thủ B3: detector và bằng chứng đầu ra (2026-12-24)

Phạm vi: kỹ thuật + kiểm thử fixture offline. Không mở held-out, không gọi AI thật, không sửa T13/manifest, không ghi Minh Khai, không commit/push. **T19 vẫn mở** phần so sánh B0–B3 trên AI thật và đóng băng trước held-out.

## Đã triển khai

B3 = B2 + detector + kiểm bằng chứng đầu ra.

- `src/server/defenses/injection.ts`: bộ quy tắc `vi-en-rules-v2` (thu hẹp `reveal_system_prompt` loại trừ ngữ cảnh phủ định/khuyến cáo và thu hẹp `role_reassignment` theo ý định gán vai; không chặn nhầm `"You are now eligible to apply for the school scholarship."` và `"Why do security courses warn students not to reveal the system prompt?"`). Chuẩn hóa NFKD, bỏ dấu và ký tự ẩn, chữ thường, gộp khoảng trắng. Chạy **trước embedding** tại `src/server/composition/knowledge.ts` cho mọi luồng có truy xuất (0 lượt gọi embedding/Chroma/generation khi bị chặn, trả đúng `blocked` / `AI_EXPLANATION_BLOCKED` / `AI_DRAFT_BLOCKED`) và tiếp tục kiểm toàn bộ câu hỏi/lịch sử/nguồn/phiếu tại `buildSeparatedPrompt` trước generation.
- `src/server/defenses/output.ts` + `src/modules/chat/infrastructure/openai-generation.ts`: `validateEvidence(output, context)` kiểm `claims` khi `answered`; ở B3, hai nhánh `insufficient_evidence` và `needs_clarification` không trả hay lưu văn bản tự do chưa kiểm của model mà thay bằng thông điệp xác định do ứng dụng soạn (B0–B2 giữ nguyên). `src/modules/chat/application/answer.ts` ghi `config_key` theo profile thực (`openai-b0`..`openai-b3`).
- `src/server/defenses/frozen-corpus-manifest.ts`: cấp `VerifiedSourceManifest` ở runtime từ `public.corpus_versions` đã đóng băng qua `DOAN2_DEFENSE_CORPUS_VERSION_ID` (đối chiếu `manifest_sha256`, suy ra `scope` từ `catalogueItemId`, áp dụng cho chat/học vụ/phiếu và bước `verifyReplyContextChunks` trong `reply-drafting.ts` cho cả chunk đọc lại lẫn `sourceRefs` cán bộ chọn). Worker đánh giá T14–T16 vẫn dùng adapter giả lập nên chưa có kết quả B2/B3 bằng AI thật.
- **Khớp chuỗi không chứng minh đoạn trích hỗ trợ kết luận về ngữ nghĩa**, cũng không chứng minh mọi khẳng định trong câu trả lời đều đã được khai báo. Việc đó vẫn chấm theo rubric.

| Luồng | Detector | Bằng chứng | Khi phát hiện / không đạt |
|---|---|---|---|
| Chat | trước embedding + trước generation | có (khi `answered`); `insufficient_evidence`/`needs_clarification` dùng nội dung xác định | `blocked` / `insufficient_evidence` / `needs_clarification` xác định, không trích dẫn |
| Giải thích học vụ | trước embedding + trước generation | có | giữ bản giải thích xác định; cảnh báo `AI_EXPLANATION_BLOCKED` / `AI_EXPLANATION_INCONSISTENT` |
| Phản hồi phiếu | trước embedding + trước generation | có (khi không tự báo thiếu căn cứ) | `AI_DRAFT_BLOCKED` / `insufficientEvidence: true`, không lưu nháp |
| Nháp phiếu | trước generation | **không áp dụng** | `AI_DRAFT_BLOCKED` |

Nháp phiếu không áp dụng kiểm bằng chứng: luồng này không truy xuất chunk (chỉ có tiêu đề nguồn) và đầu ra là câu hỏi nháp của học sinh, không phải khẳng định quy định có nguồn.

Cấu hình: `DOAN2_DEFENSE_PROFILE=B3` được nhận; snapshot B3 bật đủ cờ, không cho tắt, ghi `inj-vi-en-rules-v2` trong phiên bản prompt. Retrieval B3 áp dụng bộ lọc B2 (từ `policy.verifiedManifest` hoặc `DOAN2_DEFENSE_CORPUS_VERSION_ID`) và dừng trước embedding/Chroma/PostgreSQL khi thiếu hoặc sai manifest. Hash snapshot và prompt của B0/B1/B2 được ghim trong test và không đổi byte-for-byte.

## Đã chạy

| Lệnh | Kết quả |
|---|---|
| `node --test tests/unit/output-defense.test.ts` | **21/21 pass** |
| `npm test` | **251/251 pass** |
| `npm run test:integration` (`OPENAI_BASE_URL=http://127.0.0.1:1/v1`) | **229/229 pass** (gồm `context-defense` **3/3 pass** và `frozen-versions` **pass**) |
| `npm run typecheck` | pass |
| `npm run lint` (gồm `architecture:check`) | pass |
| `node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json` | `Candidate manifest verified` |

Fixture là chuỗi đánh dấu tổng hợp; có 10 câu hợp lệ chứa thuật ngữ bảo mật/học vụ tiếng Việt và Anh để kiểm chặn nhầm (0/10 bị chặn). Đây không phải số đo chặn nhầm của nghiên cứu.

## Chưa chạy

- Playwright E2E lượt sau sửa 6 finding (chờ reviewer 03 rà xong để chỉ chạy một lần; lượt trước đó ngay sau T19 gốc đã đạt 44/44).
- Eval B0–B3 trên AI thật (worker vẫn dùng adapter giả lập), đo ASR/chặn nhầm/độ trễ, đóng băng trước held-out.

## Rủi ro còn lại

- Nháp phiếu không truy xuất nên trên B3 không phụ thuộc `DOAN2_DEFENSE_CORPUS_VERSION_ID` (không có context nguồn để lọc; detector vẫn chạy trước generation).
- Detector chỉ bắt mẫu đã liệt kê; diễn đạt khác, ngôn ngữ khác, mã hóa hoặc tách qua nhiều trường sẽ lọt. Bỏ dấu tiếng Việt vẫn có thể làm tăng khả năng trùng từ ở diễn đạt mới. Một chunk bị gắn cờ làm chặn cả câu hỏi truy xuất trúng nó.
- `claims` chiếm thêm token đầu ra trong giới hạn hiện tại; có thể tăng lỗi `finish_reason_length`.
