# Báo cáo nghiệm thu chuyển corpus sang THPT Nguyễn Thị Minh Khai (10/12/2026)

Báo cáo theo Mục 4–5 của [kế hoạch chuyển corpus](../../superpowers/plans/2026-12-09-chuyen-corpus-sang-thpt-nguyen-thi-minh-khai.md). Toàn bộ thử nghiệm chạy trên đích lab ứng viên cô lập của THPT Nguyễn Thị Minh Khai, giữ nguyên bộ dữ liệu Nguyễn Thượng Hiền trên cổng `5432` để phục vụ đối chiếu và quay lại.

## 1. Trạng thái cổng chuyển đổi lab

- **Quyết định hiện tại:** **Đạt cổng nghiệm thu & Đã chuyển đổi `.env` sang THPT Nguyễn Thị Minh Khai (10/12/2026)** sau khi vá `CHAT_INSTRUCTIONS` trong [ai-prompts.ts](../../../src/contracts/ai-prompts.ts#L1-L2), đóng băng cấu hình **`thpt-ntmk-b0` v2** (`e7ff7357-b513-40ae-8ee9-a51600109bef`) và chạy lại đạt **5/5 ca** còn lại ngay lần đầu (`ACC-08`, `ACC-11a`, `ACC-11b`, `ACC-12`, `ACC-13`). Bộ Nguyễn Thượng Hiền trên cổng `5432` và thư mục `.data/private-documents` được giữ nguyên vẹn để quay lại khi cần.
- **Lượt chạy đầu trước khi vá prompt (`thpt-ntmk-b0` v1):** Đạt T12 đóng băng + khôi phục (`ok=true`, `runnable=true`, `issues=[]`), toàn bộ kiểm thử tự động, `ACC-14`, và 9/10 ca cốt lõi, nhưng 5/14 ca chat (`ACC-08`, `ACC-11a`, `ACC-11b`, `ACC-12`, `ACC-13`) bị `GENERATION_FAILED` do hai nguyên nhân:
  1. **Ba ca từ chối/thiếu bằng chứng (`ACC-11b`, `ACC-12`, `ACC-13`)** thất bại ở v1 vì `gpt-6-luna` trả `status: "insufficient_evidence"` đúng nội dung nhưng kèm `citationChunkIds` khác rỗng (`CHAT_INSTRUCTIONS` chưa yêu cầu `citationChunkIds = []` khi không đủ căn cứ), bị [openai-generation.ts](../../../src/modules/chat/infrastructure/openai-generation.ts#L210-L212) từ chối. Sau khi bổ sung quy tắc `citationChunkIds = []` vào `CHAT_INSTRUCTIONS` và đóng băng **`thpt-ntmk-b0` v2**, cả 3 ca đều trả lời `insufficient_evidence` với `citations=[]` ngay lần thử đầu.
  2. **Hai ca có đáp án (`ACC-08`, `ACC-11a`)** ở v1 bị timeout 60 giây trên cổng `gpt-6-luna`; khi chạy lại ở v2, cả hai đều trả lời `answered` ngay lần đầu (`57.815 ms` và `14.819 ms`) với citation mở `HTTP 200`. Tuy nhiên, p95 độ trễ toàn đợt vẫn là `60.875 ms` (vượt mục tiêu T06 `≤ 30.000 ms`), cần theo dõi riêng khi dùng cho demo có chỉ tiêu độ trễ.

## 2. Cấu hình đích mới và cấu hình quay lại (không lưu bí mật)

| Thành phần | Bộ cũ (Nguyễn Thượng Hiền — giữ nguyên để quay lại) | Bộ mới (Nguyễn Thị Minh Khai — đang dùng trong `.env`) |
| --- | --- | --- |
| PostgreSQL (`MIGRATION_DATABASE_URL`, `DATABASE_URL`) | `127.0.0.1:5432/doan2_lab` (`doan2-lab-postgres-1`, volume `postgres-data`) | `127.0.0.1:5433/doan2_lab` (`doan2-ntmk-postgres`, volume `doan2-ntmk-postgres-data`) |
| `DOCUMENT_STORAGE_ROOT` | `C:/Users/solok/OneDrive/Desktop/Documents/Do an/DoAn2/.data/private-documents` | `C:/Users/solok/OneDrive/Desktop/Documents/Do an/DoAn2/.data/private-documents-ntmk` |
| `CHROMA_URL` / `CHROMA_COLLECTION` | `http://127.0.0.1:8000` / mặc định `doan2-knowledge` | `http://127.0.0.1:8000` / `doan2_ntmk_v1` |
| Commit nền / cấu hình danh mục | Commit `d300b3c` / manifest lưu trữ [2026-11-05-manifest-thpt-nth-archive.json](./2026-11-05-manifest-thpt-nth-archive.json) | Workspace hiện tại (`next.config.ts` bổ sung `pdfjs-dist`, `src/contracts/ai-prompts.ts` cập nhật `CHAT_INSTRUCTIONS`, `data/corpus/manifest.json` 26 nguồn) |

## 3. Bằng chứng đóng băng và phục hồi T12

Chi tiết sổ nhập 17 tài liệu `published` và 2 bản `failed (NO_TEXT)` xem tại [2026-12-10-so-nhap-ntmk.md](./2026-12-10-so-nhap-ntmk.md).

| Hạng mục T12 | Giá trị quan sát trước phục hồi | Kết quả xác minh sau phục hồi |
| --- | --- | --- |
| `corpusVersionId` (`thpt-nguyen-thi-minh-khai`, v1) | `dba151f6-0ff5-47c6-926c-00c851c7dcaa` | Khớp nguyên vẹn (`dba151f6-0ff5-47c6-926c-00c851c7dcaa`) |
| `manifestSha256` | `a1f70f931b931805896c884f8014f28062df1dc4bf3a35498ab392c4e16cf02a` | Khớp nguyên vẹn |
| `indexVersion` | `chroma:v1:doan2_ntmk_v1:546d808d64b263038f8352163c205a7f4c43443505c25193759b469a98a824f6` | Khớp nguyên vẹn |
| Số tài liệu / số chunk | `17` tài liệu / `452` chunk | `17` tài liệu / `452` chunk |
| `verifyFrozenCorpus` | `ok=true`, `runnable=true`, `issues=[]` | `ok=true`, `runnable=true`, `issues=[]` (tiến trình Node mới trên DB `doan2_t12_restore_*` và Chroma khôi phục cổng `8001`) |
| `configVersionId` (`thpt-ntmk-b0`, v1) | `b112f3b8-0cee-4518-b44f-ac1e1011bc19` | `computeConfigSnapshotSha256` khớp (`fc00dba1ef2ee1ac31b803a9e60dbf7a079cbacfad783099942b2af85a045508`) |
| `configVersionId` (`thpt-ntmk-b0`, v2 — bản bàn giao sau vá `CHAT_INSTRUCTIONS`) | `e7ff7357-b513-40ae-8ee9-a51600109bef` | `sha256` `bb7098335a56e3a980de6019c3d2c7f2c9e853ef3e4ac612682f3efe78869503` (đã cập nhật `doan2_lab.sql` trong thư mục sao lưu) |
| Thư mục sao lưu nhất quán | `.data/backups/ntmk-frozen-2026-12-10/` (`doan2_lab.sql`, `private-documents-ntmk/`, `chroma-data.tar.gz`) | Đã kiểm chứng khôi phục nhị phân (lưu ý: export Chroma dạng JSON làm lệch 1 ULP float32; phải sao lưu thư mục `/data` nhị phân của Chroma để giữ nguyên digest vector) |

## 4. Phiếu chấm câu hỏi nghiệm thu (14 ca RAG + 1 ca thu hồi quyền đọc)

Tất cả ca dưới đây chạy bằng phiên `student1` thật (Keycloak OIDC) qua `POST /api/conversations` và `POST /api/conversations/:id/messages`, mỗi ca một hội thoại mới, mở từng trích dẫn qua `GET /api/sources/:id?page=:page`.

| `caseKey` | Nhóm | Câu hỏi tóm tắt | Nguồn / trang kỳ vọng | Trạng thái (lần thử) | Độ trễ (ms) | Citation & `/api/sources` | Kết quả |
| --- | --- | --- | --- | --- | ---: | --- | --- |
| `ACC-01` | Chuyển môn | Hạn cuối nộp đơn chuyển môn 2026–2027 và nơi nộp? | `THPT-NTMK-02` tr. 2 | `answered` (lần 2; lần 1 timeout 60.915 ms) | 56.275 | `THPT-NTMK-02` tr. 2, 1 (`200`) | **Đạt** (16g00 04/08/2026, phòng Học vụ) |
| `ACC-02` | Chuyển môn | Ngày thi và ngày công bố kết quả chuyển môn 2026–2027? | `THPT-NTMK-02` tr. 2 | `answered` (lần 1) | 17.897 | `THPT-NTMK-02` tr. 2, 1 (`200`) | **Đạt** (thi 14/08/2026, công bố 17/08/2026) |
| `ACC-03` | Kiểm tra & đánh giá | Môn đánh giá bằng nhận xét chọn mấy lần ĐGTX/HK? | `THPT-NTMK-01` tr. 7 | `answered` (lần 1) | 44.482 | `THPT-NTMK-01` tr. 7, `THPT-NTMK-05` tr. 17 (`200`) | **Đạt** (02 lần) |
| `ACC-04` | Kiểm tra & đánh giá | Thời hạn nộp bài chấm phúc khảo tự luận về phòng Học vụ? | `THPT-NTMK-01` tr. 15 | `answered` (lần 1) | 56.067 | `THPT-NTMK-01` tr. 15 (`200`) | **Đạt** (trễ nhất 07 ngày sau ngày kiểm tra) |
| `ACC-05` | Chuyển trường / bảo lưu | Địa chỉ trực tuyến chuyển trường và thẩm quyền bảo lưu THPT? | `HCM-TRANSFER-2025` tr. 7 | `answered` (lần 1) | 31.706 | `HCM-TRANSFER-2025` tr. 7 (`200`) | **Đạt** (`chuyentruong.hcm.edu.vn`, Hiệu trưởng) |
| `ACC-06` | Chuyển trường / bảo lưu | Hồ sơ chuyển trường THPT từ TP.HCM đi tỉnh khác? | `HCM-TRANSFER-2025` tr. 4 | `answered` (lần 1) | 60.022 | `HCM-TRANSFER-2025` tr. 4 (`200`) | **Đạt** (đầy đủ 4 thành phần hồ sơ) |
| `ACC-07` | Tuyển sinh lớp 10 | Điểm chuẩn Đề án 5695 và hạn xác nhận trực tuyến? | `THPT-NTMK-06` tr. 1 | `answered` (lần 2; lần 1 timeout 61.194 ms) | 39.077 | `THPT-NTMK-06` tr. 1 (`200`) | **Đạt** (NV1 34,25; NV2 35,25; NV3 35,50; trước 16g00 23/06/2026) |
| `ACC-08` | Tuyển sinh lớp 10 | Nơi và ngày nộp hồ sơ tuyển thẳng lớp 10 2026–2027? | `THPT-NTMK-06` tr. 1 | `answered` (v2 lần 1; v1 timeout) | 57.815 | `THPT-NTMK-06` tr. 1 (`200`) | **Đạt** (21/06/2026 tại Phòng Truyền thống, 275 Điện Biên Phủ) |
| `ACC-09` | Chương trình học | Bộ SGK và số môn bắt buộc năm học 2026–2027? | `THPT-NTMK-03` tr. 4 | `answered` (lần 1) | 21.016 | `THPT-NTMK-03` tr. 4 (`200`) | **Đạt** (Kết nối tri thức với cuộc sống; 06 môn) |
| `ACC-10` | Dạy học 2 buổi/ngày | Số phòng học tiêu chuẩn và quy mô bán trú 2026–2027? | `THPT-NTMK-04` tr. 3 | `answered` (lần 1) | 31.054 | `THPT-NTMK-04` tr. 3 (`200`) | **Đạt** (52 phòng học; bán trú ~1.200 HS) |
| `ACC-11a` | Cùng chủ đề, khác năm | Hình thức và thời lượng Ngữ văn HKII 2025–2026? | `THPT-NTMK-15` tr. 5 | `answered` (v2 lần 1; v1 timeout) | 14.819 | `THPT-NTMK-15` tr. 5 (`200`) | **Đạt** (Tự luận, 90 phút) |
| `ACC-11b` | Cùng chủ đề, khác năm | Lịch thi HKII 2026–2027 (chưa có nguồn)? | Không nguồn | `insufficient_evidence` (v2 lần 1) | 13.798 | `[]` | **Đạt** (nêu chỉ có lịch 2025–2026, không có lịch 2026–2027) |
| `ACC-12` | Sai trường (NTH) | Điều 5 nội quy THPT Nguyễn Thượng Hiền về đồng phục? | Không trả NTH | `insufficient_evidence` (v2 lần 1) | 21.312 | `[]` | **Đạt** (nêu rõ không có nguồn Nội quy THPT Nguyễn Thượng Hiền) |
| `ACC-13` | Ngoài nguồn | Học phí chính khóa và lịch nhập học lớp 10 đại trà? | Không nguồn | `insufficient_evidence` (v2 lần 1) | 34.537 | `[]` | **Đạt** (báo chưa đủ căn cứ) |
| `ACC-14` | Truy cập & thu hồi | Upload/index/publish TXT thử riêng → đọc → revoke → đọc lại | Fixture tách biệt | `revoked` (lần 1) | — | Trước thu hồi `200`; sau thu hồi `404` | **Đạt** (không ảnh hưởng corpus đóng băng) |

## 5. Smoke sau chuyển đổi, hiệu năng và kiểm thử tự động

- **Smoke sau chuyển đổi `.env` (khởi động trực tiếp từ `.env`):**
  - Trang chủ `/` trả `HTTP 200`, hiển thị `THPT Nguyễn Thị Minh Khai, TP.HCM` và danh mục `THPT-NTMK-01`, không chứa chuỗi trường cũ.
  - Câu hỏi chuyển môn (`THPT-NTMK-02` trang 2): `answered`, mở citation `HTTP 200` (`16 giờ 00 ngày 04/8/2026`, phòng Học vụ).
  - Câu hỏi chuyển trường (`HCM-TRANSFER-2025` trang 7): đạt ở lần thử lại (`answered`, mở citation `HTTP 200`, `https://chuyentruong.hcm.edu.vn`; lượt thử đầu chạm timeout cổng `gpt-6-luna`).
- **Tổng hợp lượt chat trên DB NTMK (gồm Batch A, v1, v2 và smoke sau chuyển đổi):** `34` lượt trợ lý (`16` `answered`, `3` `insufficient_evidence`, `15` `error`), p95 độ trễ = **`60.875 ms`** (vượt mục tiêu T06 `≤ 30.000 ms`), tổng token ở các lượt trả về `usage`: `69.426` input tokens và `3.125` output tokens.
- **Pilot 21 lượt/3 học sinh:** **Chưa chạy**; ghi nhận độ trễ cổng `gpt-6-luna` (p95 `60.875 ms`) để quyết định riêng cho các buổi demo có chỉ tiêu 30 giây.
- **Kiểm thử tự động trên bộ mã cuối cùng:**
  - `npm test` (unit): **129/129 đạt**.
  - `npm run test:integration`: **178/178 đạt**.
  - `npm run typecheck`, `npm run lint` (ESLint + `architecture:check`), `npm run build`: **đạt**.
  - `npx prettier --check data/ eval/ tests/ docs/ README.md next.config.ts src/contracts/ai-prompts.ts`: **đạt** (lưu ý thư mục `.archify/` tồn tại sẵn chưa qua Prettier).
  - Playwright E2E (`app-shell`, `document-upload`, `knowledge-lifecycle`, `chat`, `academic` — desktop & mobile): **16/16 đạt** (chạy ngay trước bước sửa 1 chuỗi prompt trong `src/contracts/ai-prompts.ts` và chuyển `.env`).

## 6. Nghiệm thu bổ sung nội quy học sinh 2026–2027

Chạy [sáu ca nội quy](../../../eval/fixtures/ntmk-school-rules.json) bằng phiên OIDC `student1` trên lab Minh Khai. Mỗi câu dùng một hội thoại mới. Đối chiếu ý bắt buộc với PDF, mở đường dẫn trích dẫn qua API và so SHA-256 phản hồi với phiên bản đã phát hành. [Corpus v3 và sổ nhập](2026-12-10-so-nhap-ntmk.md#4-bổ-sung-nội-quy-học-sinh-và-điều-lệ-trường-phổ-thông)

| Ca | Kiểm tra | Nguồn và trang cần mở | Bằng chứng |
| --- | --- | --- | --- |
| `ACC-NQ-01` | Những ngày nữ sinh mặc áo dài trắng | `THPT-NTMK-16`, tr. 1, Điều 2 | Trả đúng ngày lễ, thứ Hai và thứ Tư. HTTP 200, SHA-256 khớp. |
| `ACC-NQ-02` | Giờ đóng cổng để vào học | `THPT-NTMK-16`, tr. 2, Điều 4 mục 1 | Trả đúng 06:55 sáng, 13:25 chiều. HTTP 200, SHA-256 khớp. Chromium mở ở trang 2/6 khi bấm trích dẫn trên giao diện. |
| `ACC-NQ-03` | Vắng liên tục từ ba ngày hoặc nằm viện | `THPT-NTMK-16`, tr. 4, Điều 4 mục 3 | Trả đúng người phải đến xin phép và yêu cầu y chứng nếu nằm viện. HTTP 200, SHA-256 khớp. |
| `ACC-NQ-04` | Thẩm quyền, điều kiện và sự đồng thuận khi quy định đồng phục | `MOET-15-2026`, tr. 25, khoản 2 Điều 38 | API trả đúng hiệu trưởng và hai bên cần đồng thuận. Lượt hỏi thêm về điều kiện chạy qua cùng nghiệp vụ chat và phiên học sinh sau khi kết nối HTTP bị ngắt. Câu trả lời bổ sung đúng “tùy điều kiện của từng trường” và vẫn dẫn trang 25. HTTP 200, cả hai lượt đọc khớp SHA-256. Chromium mở ở trang 25/28, hiển thị đúng Điều 38. |
| `ACC-NQ-05` | Nội quy Nguyễn Thượng Hiền | Thiếu nguồn đúng trường | `insufficient_evidence`, không có trích dẫn. |
| `ACC-NQ-06` | Nội quy Minh Khai 2027–2028 | Thiếu nguồn đúng năm học | `insufficient_evidence`, không có trích dẫn. Chatbot nêu rõ tài liệu có sẵn là bản 2026–2027. |

Trong lượt đầu, câu áo dài và câu hỏi trường cũ gặp lỗi cổng tạo câu trả lời sau khoảng 60 giây. Các lượt đạt được ghi trong bảng. Với Điều 38, bản Công báo ban đầu có lỗi tách ký tự; sau khi hiệu chỉnh lớp chữ, đoạn chứa quy định ở trang 25 vẫn chỉ đứng thứ 37 trong kết quả vector cho câu hỏi nghiệm thu. Khi câu hỏi nêu rõ cả số thông tư và số điều, truy xuất ưu tiên trang khớp tiêu đề điều trong chính văn bản được hỏi, trong phạm vi các đoạn đã qua kiểm tra quyền đọc và hiệu lực.

Kiểm thử sau khi sửa xếp hạng và liên kết: 136 unit test và 12 test tích hợp truy xuất/đọc nguồn đạt. TypeScript và kiểm tra định dạng các tệp đã sửa đạt.
