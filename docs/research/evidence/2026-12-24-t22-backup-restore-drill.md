# Bằng chứng diễn tập sao lưu và khôi phục phần mềm T22 (2026-12-24)

Biên bản ghi nhận lượt diễn tập sao lưu và khôi phục độc lập cho hạng mục **khôi phục phần mềm của T22**, thực hiện trên checkout cô lập dựa trên `origin/refactor` (`ef69a55`, nhánh cục bộ `chore/t22-backup-restore`) theo quy trình tại [t22-backup-restore.md](../../operations/t22-backup-restore.md).

## 1. Phạm vi và ranh giới cô lập

- **Không tác động môi trường đang chạy:** Toàn bộ diễn tập dùng 2 container PostgreSQL `17.11-trixie` tạm thời với volume riêng (`doan2-t22-src-pg` cổng `127.0.0.1:55438` + volume `doan2_t22_src_pgdata`; `doan2-t22-restore-pg` cổng `127.0.0.1:55439` + volume `doan2_t22_restore_pgdata`), kho tệp nguồn tạm trong `%TEMP%\doan2-t22-drill\`, collection Chroma tạm `doan2-t22-drill-temp` trên `127.0.0.1:8000` và máy chủ Next.js trên cổng cô lập `127.0.0.1:3109`.
- **Giữ nguyên các hệ thống ngoài phạm vi:** Không ghi hay khởi động cơ sở dữ liệu Minh Khai (`doan2-ntmk-postgres`, cổng `5433`, giữ trạng thái `Exited (0)`), không chạm lab M1 (`doan2-m1-1222`, cổng `55437`), không ghi đè lab chính `doan2-lab-postgres-1` (`5432`) hay `doan2_identity_test`.
- **Chi phí AI và dữ liệu:** `0 USD` (`OPENAI_BASE_URL=http://127.0.0.1:1/v1`, embedding giả lập xác định); chỉ dùng dữ liệu giả lập, không có dữ liệu cá nhân thật và không ghi bí mật/mật khẩu vào biên bản.

## 2. Dữ liệu giả lập nguồn trước khi sao lưu

Trên đích nguồn `doan2-t22-src-pg` (`127.0.0.1:55438/doan2_lab`), đã chạy `npm run db:provision` (đủ `26/26` migration), `npm run lab:seed:teaching -- --with-roster` và tạo dữ liệu nghiệp vụ mẫu qua composition thật:

- **Quản trị giảng dạy & lớp học:** `12` giáo viên giả lập (`GV001–GV012`), `36` phân công giảng dạy (`teaching_assignments = 36`, `teaching_assignment_logs = 36`), `6` phân công chủ nhiệm (`class_homeroom_assignments = 6`), `12` học sinh mẫu (`thpt_students = 24` gồm giáo viên + học sinh theo bảng hợp nhất, `thpt_classes = 39`, `thpt_subjects = 6`, `student_management_audit_logs = 18`).
- **Danh tính & phiên:** `3` bản ghi `users` (1 tài khoản seed vô hiệu hóa + 1 cán bộ giả lập `Cán bộ diễn tập T22` + 1 học sinh giả lập `Học sinh diễn tập T22`) và `2` phiên `auth_sessions`.
- **Tri thức & đánh giá đóng băng:** `1` tài liệu đã phát hành (`TT22 Điều 12 — Diễn tập T22`, `documentVersionId = cb57d5d9-5980-4397-a201-7a7e6811ead8`, `chunks = 1`, tệp nguồn `cba0d508-8420-444c-8f14-33dafcab2a57.bin`), `1` cấu hình đóng băng (`t22-drill-b0`, `configVersionId = efec52d1-2f6b-4eb9-955c-205347f89846`), `1` corpus đóng băng (`t22-drill-corpus`, `corpusVersionId = 68d90153-2d03-45af-826b-e57f3d9551ea`, `corpus_version_chunks = 1`) và `1` vector trong Chroma collection `doan2-t22-drill-temp` (`cosine`).
- **Hội thoại & phiếu tư vấn:** `1` hội thoại (`conversationId = 2a941b6c-bac9-49ce-96a9-d3f900817ea0`) và `1` phiếu nháp (`ticketId = f59bb7b5-63b9-463d-86d8-442416319f0b`, `ticket_events = 1`).

## 3. Các lệnh sao lưu & khôi phục đã thực thi và thời lượng đo được

| Giai đoạn | Lệnh / thao tác chính | Thời lượng | Tạo phẩm & SHA-256 |
| --- | --- | ---: | --- |
| **Sao lưu (Backup)** | `pg_dump --format=custom --no-owner --no-privileges -U doan2_lab -d doan2_lab`, sao chép `*.bin`, xuất snapshot Chroma `doan2-t22-drill-temp` | **451 ms** | Dump `385,084 bytes`, SHA-256 `3796da931a21d9a4f579e63bb4b6f5026f8cdc369dbf0149fa908fbc923bb1bb`; `.bin` SHA-256 `1551316d449b20a2ba406e3986e434835695d399fe57324955386eafc5c7edfe`; Chroma JSON SHA-256 `bd7d0c43c447c28aa362b8721390cfe104fb0884d23b7d4e1f2bc82541a156f9` |
| **Khôi phục (Restore)** | `pg_restore --no-owner --no-privileges --exit-on-error` vào `doan2-t22-restore-pg` (`55439`, volume riêng) -> `provisionLab` (`doan2_app` + quyền tối thiểu) -> khôi phục `*.bin` -> xóa & tạo lại collection Chroma `cosine` + `upsert` | **1,432 ms** | Đích `127.0.0.1:55439/doan2_lab` + `restore-storage` + Chroma `doan2-t22-drill-temp` (`1` chunk) |

## 4. Kết quả xác minh dữ liệu, toàn vẹn và quyền tối thiểu sau khôi phục

1. **Đối chiếu số dòng toàn schema `public`:** **62/62 bảng khớp 100%** giữa `preCounts` (nguồn `55438`) và `postCounts` (đích `55439`), bao gồm:
   - `schema_migrations`: `26 -> 26`
   - `users`: `3 -> 3`, `auth_sessions`: `2 -> 2`
   - `thpt_students`: `24 -> 24`, `thpt_classes`: `39 -> 39`, `thpt_subjects`: `6 -> 6`
   - `class_homeroom_assignments`: `6 -> 6`, `teaching_assignments`: `36 -> 36`, `teaching_assignment_logs`: `36 -> 36`, `student_management_audit_logs`: `18 -> 18`
   - `documents`: `1 -> 1`, `document_versions`: `1 -> 1`, `chunks`: `1 -> 1`
   - `config_versions`: `1 -> 1`, `corpus_versions`: `1 -> 1`, `corpus_version_chunks`: `1 -> 1`
   - `chat_conversations`: `1 -> 1`, `advisory_tickets`: `1 -> 1`, `ticket_events`: `1 -> 1`
   - 44 bảng rỗng còn lại đều `0 -> 0`.
2. **Xác minh toàn vẹn tệp nguồn `.bin`:** SHA-256 của `cba0d508-8420-444c-8f14-33dafcab2a57.bin` khớp tuyệt đối `1551316d449b20a2ba406e3986e434835695d399fe57324955386eafc5c7edfe`.
3. **Xác minh cấu hình & corpus đóng băng trên đích khôi phục:**
   - `computeConfigSnapshotSha256` khớp `config_versions.sha256`: `bbcc12abfa94ad5ddd4437d05b272eba383fbb13aaa309887b4adc326d4db020`.
   - `verifyFrozenCorpus(staffCtx, corpusVersionId, ..., { checkSourceFiles: true })` trả `ok: true`, `runnable: true`:
     - `manifestSha256`: `a79514a623e57e033f62bc36ced15f967f01f163b36da368efedf9a2cb12ca81` (khớp bản gốc).
     - `indexVersion`: `chroma:v1:doan2-t22-drill-temp:e6be1af6b84e42d378092e19614a7e971841789124375a1a875e65023a15d6f2` (khớp bản gốc).
4. **Kiểm tra âm tính (tamper 1 byte):** Đổi 1 byte trên bản sao tệp `.bin` -> `verifyFrozenCorpus` trả `ok: false`, phát hiện đúng mã `SOURCE_FILE_HASH_MISMATCH`.
5. **Kiểm tra quyền tối thiểu (`doan2_app`) sau `provisionLab`:**
   - `DELETE FROM public.config_versions`: **bị chặn** (`true`).
   - `DELETE FROM public.corpus_versions`: **bị chặn** (`true`).
   - `DROP TABLE public.users`: **bị chặn** (`true`).

## 5. Kết quả xác minh ứng dụng Next.js chạy trên đích khôi phục (`127.0.0.1:3109`)

Ứng dụng được build (`npm run build`, exit `0`) và khởi chạy (`npm run start -- --port 3109`) trỏ hoàn toàn vào `doan2_app@127.0.0.1:55439/doan2_lab`, thư mục `restore-storage`, `CHROMA_COLLECTION=doan2-t22-drill-temp` và `OPENAI_BASE_URL=http://127.0.0.1:1/v1`:

| Vai trò / Phạm vi | Endpoint | HTTP | Kết quả xác minh |
| --- | --- | ---: | --- |
| Công khai | `GET /` | `200` | Trang chính render bình thường |
| Công khai | `GET /account` | `200` | Trang tài khoản render bình thường |
| Cán bộ (`doan2_session`) | `GET /api/me` | `200` | Trả đúng `displayName: "Cán bộ diễn tập T22"`, `role: "staff"` |
| Cán bộ (`doan2_session`) | `GET /api/documents` | `200` | Trả đúng tài liệu khôi phục `TT22 Điều 12 — Diễn tập T22` (`versionId = cb57d5d9-...`) |
| Cán bộ (`doan2_session`) | `GET /api/config-versions?page=1&pageSize=20` | `200` | Trả đúng cấu hình đóng băng `t22-drill-b0` (`status: "frozen"`) |
| Cán bộ (không có quyền `student_management`) | `GET /api/students?page=1&pageSize=20` | `403` | RBAC fail-closed giữ nguyên (`FORBIDDEN`) sau khôi phục |
| Học sinh (`doan2_session`) | `GET /api/me` | `200` | Trả đúng `displayName: "Học sinh diễn tập T22"`, `role: "student"` |
| Học sinh (`doan2_session`) | `GET /api/conversations` | `200` | Trả đúng hội thoại khôi phục `Hội thoại diễn tập khôi phục T22` |
| Học sinh (`doan2_session`) | `GET /api/tickets` | `200` | Trả đúng phiếu khôi phục `Phiếu tư vấn diễn tập T22` (`status: "draft"`, `revision: 1`) |

## 6. Hậu kiểm dọn dẹp & giới hạn phạm vi T22

- Đã dừng máy chủ cổng `3109` (`PORT_3109=RELEASED`), xóa 2 container tạm (`doan2-t22-src-pg`, `doan2-t22-restore-pg`), xóa 2 volume tạm (`doan2_t22_src_pgdata`, `doan2_t22_restore_pgdata`), xóa collection Chroma tạm `doan2-t22-drill-temp` và xóa thư mục tạm `%TEMP%\doan2-t22-drill`.
- `doan2-lab-postgres-1` (`5432`), `doan2-lab-keycloak-1` (`8080`), `doan2-lab-chroma-1` (`8000`) và `doan2-m1-1222` (`55437`) vẫn chạy ổn định; `doan2-ntmk-postgres` (`5433`) giữ nguyên `Exited (0)`.
- **Phạm vi hoàn tất:** Hoàn tất phần **tài liệu & diễn tập khôi phục phần mềm** của T22. Các hạng mục còn lại của T22 (báo cáo/slide tổng kết và diễn tập trình diễn trực tiếp) vẫn giữ mở theo kế hoạch.
