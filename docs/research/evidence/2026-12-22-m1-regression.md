# M1 — Hồi quy và nghiệm thu ngày 22/12/2026

**M1 đã đóng ngày 23/12/2026.** Tại thời điểm 22/12/2026, M1 còn mở sau khi người dùng báo học sinh chưa xem được thời khóa biểu và yêu cầu tạo lab riêng; đến `2026-12-23 20:53 UTC+7`, `Người dùng (xác nhận trong chat)` đã xác nhận trực tiếp cả bốn phần (Tài khoản, Thời khóa biểu, Điểm số, Chatbot B0) đều đạt (“tôi đã kiểm tra cả 4 phần đều đạt, chốt m1 đi”; giờ demo chưa cung cấp). Bản kiểm tra là nhánh `chore/nextjs-bootstrap`, HEAD `d300b3c` cùng thay đổi cục bộ.

## Phân biệt dữ liệu

Kiểm tra chỉ đọc trên Minh Khai (5433) thấy hai tài khoản học sinh liên kết hồ sơ 2025–2026, không có hồ sơ học sinh 2026–2027 và không có phiên bản lịch. Trang tra cứu năm 2026–2027 theo tài khoản, lớp đang hoạt động và lịch đã công bố. Không chuyển liên kết cũ, không nhập điểm hay công bố lịch ở đây.

Lab mới dùng PostgreSQL riêng trên 127.0.0.1:55437, container `doan2-m1-1222`, volume `doan2-m1-1222-data`. Lab cũ ngày 15/12 không còn. Giữ lịch mẫu để người dùng xem lại. Hai lab không dùng chung dữ liệu tài liệu, lịch hoặc điểm.

## Hồi quy ngày 22/12

Đã kiểm tra cả hai URL TEST trỏ tới `127.0.0.1:5432/doan2_identity_test`. Chromium trên bản build, Keycloak thật, chatbot dùng fixture.

```powershell
npm.cmd run test:e2e -- tests/e2e/auth.spec.ts tests/e2e/timetable.spec.ts tests/e2e/grades.spec.ts tests/e2e/student-grades.spec.ts tests/e2e/chat.spec.ts --project=desktop --project=mobile
```

Lượt đầu đạt 11/12, mã thoát 1. Desktop hết 5 giây chờ ô tên đăng nhập Keycloak. Đã tăng thời gian chờ ô đầu tiên lên 15 giây, kiểm tra trình duyệt không gọi thêm /api/me cả sau đăng nhập và giữ requestId của ngữ cảnh xác thực. Chạy lại đạt 12/12 trong 3,2 phút, mã thoát 0, không bỏ qua và không báo lỗi dọn dữ liệu. Unit đạt 166/166, TypeScript đạt, ESLint và Prettier đạt trên ba tệp vừa sửa. Chưa kiểm tra lại lỗi định dạng toàn kho từ lần trước.

**Kiểm tra dev trên lab riêng.** Chạy lại A01–A03 và L01–L03 qua Chromium và Keycloak. Kỳ 1 có 180 tiết đã công bố. Mở [tài khoản](http://127.0.0.1:3000/account), đăng nhập bằng tài khoản lab rồi chọn **Thời khóa biểu**. student1 thấy 10A1, student2 thấy 10A2, mỗi lớp 30 tiết. GV001 có 15 tiết, khớp cả 5 vị trí Toán 10A1. Kỳ 2 chưa công bố. Lượt đầu ghi 13 phản hồi 200 và 5 phản hồi 401 cho GET /api/me, không có 5xx. Chưa xác định nguyên nhân gốc lỗi 500 ngày 15/12.

Khi chụp ảnh tự động, React cảnh báo khác biệt thuộc tính caret-color. Một lượt kiểm tra bổ sung bị ngắt, đã thu hồi đúng bốn phiên của lượt đó theo thời điểm tạo trong lab riêng. Chạy lại với tùy chọn giữ nguyên con trỏ khi chụp ảnh không phát sinh cảnh báo mới, A01–A03 và L03 đạt, còn 0 phiên xác thực.

Trên máy này, nếu máy chủ đã dừng, mở Docker Desktop và chạy `node .superpowers/sdd/m1-lab/start.cjs` từ gốc dự án khi cổng 3000 trống. Trình khởi động và cấu hình lab chỉ lưu cục bộ, không đưa lên Git. Lệnh dev mặc định vẫn dùng cấu hình Minh Khai.

## Đối chiếu từng ca

Các kết quả dưới đây ghi nhận kỹ thuật theo [bàn giao ngày 15/12](../../../tasks/m1-status-handoff.md) và [biên bản chatbot](2026-12-15-m1-chatbot-b0.md). Số liệu chatbot thật, thời gian từng lượt, giới hạn và lỗi lần đầu được giữ tại biên bản gốc.

| Ca | Trạng thái kỹ thuật | Bằng chứng hoặc giới hạn |
| --- | --- | --- |
| A01 | Đạt | Cán bộ thấy GV001 dạy Toán 10A1, GV002 dạy 10A2. |
| A02 | Đạt | Học sinh bị từ chối ở trang nhập điểm và quản lý học sinh. |
| A03 | Đạt | B đăng xuất, đăng nhập lại, các phiên khác còn hoạt động. |
| L01 | Đạt trên lab | 180 tiết, 36 cặp lớp–môn đủ 5 tiết, không trùng giáo viên. |
| L02 | Đạt trên lab | Giữ ô khóa khi sinh lại, chặn lịch thiếu, học sinh không thấy nháp. |
| L03 | Đạt kỹ thuật trên lab 22/12 · Đã chốt M1 23/12 | Lab riêng `doan2-m1-1222` (`127.0.0.1:55437`, Chromium + Keycloak thật, 22/12/2026): `student1` thấy 10A1 (30 tiết), `student2` thấy 10A2 (30 tiết), `GV001` có 15 tiết khớp 5 tiết Toán 10A1, HK2 chưa công bố. `Người dùng (xác nhận trong chat)` xác nhận cả 4 phần đều đạt lúc `2026-12-23 20:53 UTC+7` (không suy diễn quan sát chi tiết ngoài xác nhận). |
| G01 | Đạt | Lưu điểm 8 và 0, phân biệt ô trống. |
| G02 | Đạt | CSV 9 và 8 cho tổng Toán 7,50 và kỳ 7,92. |
| G03 | Đạt | Sửa thành 5 cho hai tổng 8,00. Hủy còn 5/6 môn, ẩn lý do. |
| G04 | Đạt | Cách ly lớp và kỳ, hai lượt ghi bị từ chối 403. |
| D01 | Đạt sau sửa | 16 giờ 04/08/2026, phòng Học vụ, THPT-NTMK-02 trang 2. |
| D02 | Đạt sau sửa | Thi 14/08, thông báo 17/08/2026, cùng nguồn D01. |
| D03 | Đạt | Đúng Ngữ văn 90 phút năm 2025–2026, không gán sang năm khác. |
| D04 | Đạt | Không gán nội quy trường khác cho Minh Khai. |
| D05 | Đạt | A mở lại được lịch sử, B truy cập trực tiếp nhận 404. |
| D06 cũ (lịch sử 15/12) | Đạt sau sửa (lịch sử) | Câu Ngữ văn 90 phút trên `THPT-NTMK-15` trang 5; chỉ giữ làm bằng chứng lịch sử sau khi người dùng yêu cầu đổi sang Vật lý 12. |
| D06 mới (Vật lý 12) | Đạt kỹ thuật trên lab 23/12 · Đã chốt M1 23/12 | Sau sửa xếp hạng `examTableMatch`/`rankRetrievedChunks` (đã qua review 4 cạnh biên), lượt 3 lúc `20:26` ngày 23/12 trên lab `55437` + Chroma `doan2_m1_1222` (luồng nghiệp vụ + adapter thật, không chạy Next HTTP ở lượt đó, ngân sách duyệt ≤ `0,01 USD`) trả `answered`: *"Bài kiểm tra Vật lý khối 12 gồm trắc nghiệm Phần I, II và III, kéo dài 45 phút."* Mở trích dẫn `THPT-NTMK-15` trang 5 (`chunkIndex 11`, `readSource` SHA-256 hợp lệ, `798.618` byte) khớp đủ Lưu ý Phần I (4 lựa chọn), II (đúng/sai), III (trả lời ngắn) và 45 phút. Chi phí `0,000785 USD`, `persistedLatencyMs: 34.999 ms` (chưa đo p95 mới; câu trả lời ngắn gọn nêu tên Phần I–III, diễn giải từng phần nằm ở PDF trang 5). `Người dùng (xác nhận trong chat)` xác nhận cả 4 phần đều đạt lúc `2026-12-23 20:53 UTC+7` (không khẳng định người dùng chạy lại AI). Lịch sử: lượt 1 (19:26) `GENERATION_FAILED`, lượt 2 (19:42) `insufficient_evidence` trước khi sửa xếp hạng. |
| F01 | Đạt trên môi trường thử | Lỗi nhà cung cấp hoặc chặn phản hồi, không gửi lặp. |
| F02 | Đạt trên môi trường thử | Sau thu hồi nguồn, hai câu trả lời bị ẩn. |
| F03 | Đạt trên môi trường thử | Từ chối đọc chéo hội thoại và kiểm tra lại quyền nguồn. |

**D06 mới (đạt kỹ thuật trên lab ngày 23/12 sau sửa xếp hạng truy xuất; M1 đã đóng theo xác nhận của người dùng lúc `2026-12-23 20:53 UTC+7`, không khẳng định người dùng chạy lại AI).** Câu hỏi: *"Bài kiểm tra Vật lý khối 12 học kỳ II năm 2025–2026 tại THPT Nguyễn Thị Minh Khai có những phần nào và kéo dài bao lâu?"* Theo [THPT-NTMK-15 trang 5](../../../data/corpus/originals/THPT-NTMK-15.pdf#page=5) (Phụ lục 1 kèm KH ngày 08/04/2026, mục TT 3 Vật lý khối 12 và Lưu ý đầu phụ lục): đề **trắc nghiệm gồm 3 phần** — Phần I (4 phương án lựa chọn), Phần II (lựa chọn đúng/sai), Phần III (câu trả lời ngắn); mức điểm giữa 3 phần `6,0–2,0–2,0` (mức độ `40–30–30`); **thời gian làm bài 45 phút**. Không dùng chatbot fixture thay cho kết quả live. Chưa đo p95 mới (lượt xác nhận đơn đạt `34.999 ms`).

## Kiểm tra lab và lượt chạy D06 thật ngày 23/12/2026

- **Khôi phục thử và sẵn sàng lab `doan2-m1-1222` (`127.0.0.1:55437/doan2_lab`):** Khởi chạy `Docker Desktop.exe` với quyền người dùng hiện tại (`-WindowStyle Hidden`) đưa Docker Engine (`29.9.3`), `doan2-m1-1222` (`55437`), `doan2-lab-keycloak-1` (`8080`, OIDC HTTP 200), `doan2-lab-chroma-1` (`8000`, heartbeat HTTP 200) và `doan2-lab-postgres-1` (`5432`) lên khỏe mạnh trong lúc `doan2-ntmk-postgres` (Minh Khai) vẫn dừng (`Exited (0)`). Đối chiếu trực tiếp trên `55437`: 4 tài khoản demo sẵn sàng (`0` phiên tồn), 12 giáo viên hoạt động (`GV001..GV012`), 2 học sinh `2026-2027` đã liên kết (`HS26-10A1-01` lớp 10A1, `HS26-10A2-01` lớp 10A2), 36 phân công, lịch HK1 `published` (`revision 6`, 180 tiết, HK2 chưa công bố), bảng điểm sạch (`0` bản ghi điểm). Lưu ý tiến trình Docker Desktop chạy trong shell tự động sẽ đóng khi phiên lệnh kết thúc, nên để demo tương tác, **một thao tác người dùng cần làm** là mở Docker Desktop trực tiếp rồi chạy `node .superpowers/sdd/m1-lab/start.cjs` khi cổng `3000` trống.
- **Lượt chạy D06 theo ngân sách được duyệt (tối đa `0,10 USD`, trần xấu nhất kiểm trước `0,00445 USD`, không retry):**
  - **Đích & cấu hình:** `127.0.0.1:55437/doan2_lab`, Chroma collection `doan2_m1_1222`, storage `.superpowers/sdd/m1-lab/storage`, `text-embedding-3-small` (1.024 chiều) + `gpt-6-luna` (`store: false`) tại `https://api.shopaikey.com/v1`; không chạm DB Minh Khai `5433` hay DB test `5432`.
  - **Lập chỉ mục & phát hành `THPT-NTMK-15.pdf` (`versionId: d8a66aee-cf89-4b1f-96f1-ed3a8873c403`):** **Đạt** — `10` trang / `21` chunk, `1` batch embedding (ước tính `10.240` token), chuyển trạng thái `published`.
  - **Lượt hỏi D06 thật (`2026-12-23 19:26:50–19:26:57 UTC+7`, `conversationId: 31a04697-c148-4c09-8ebd-2ec4389468b8`, `messageId: 4b5d6774-cd58-4e98-8a14-dacfc290a2d7`):** **Lỗi (`status: "error"`, `errorCode: "GENERATION_FAILED"`)**. Truy vấn embedding thành công (`1` lượt, `966 ms`, ước tính `126` token); lượt sinh `gpt-6-luna` (`1` lượt gọi) thất bại và trả thông báo an toàn `"Không thể tạo câu trả lời lúc này."`, `storedLatencyMs: 6.413 ms`, `totalLatencyMs: 6.487 ms`, `inputTokens: null`, `outputTokens: null`, `verifiedCitations: []`.
  - **Chi phí & nguyên tắc dừng:** Tổng phí embedding ước tính `~0,000207 USD` (`10.366` token ước tính theo đơn giá ghi nhận 26/11/2026 tại `docs/operations/t06-chat.md`, chưa đối soát hóa đơn dashboard). Phí phần sinh của lượt lỗi là **chưa xác định** vì gateway không trả `usage`. Không tự retry; chưa kết luận sâu hơn giữa `GENERATION_UNAVAILABLE` / `GENERATION_RATE_LIMITED` / `GENERATION_INVALID_RESPONSE` vì `answerQuestion` quy về mã lưu chung `GENERATION_FAILED`. Cần kiểm tra trạng thái/quota gateway hoặc log lỗi chi tiết phía ứng dụng trước khi chạy lại 1 lượt mới (không cần lập lại chỉ mục `THPT-NTMK-15.pdf` vì đã `published` trên `55437`).
- **Lượt hỏi lại D06 lần 2 theo ngân sách duyệt mới (tối đa `0,01 USD`, trần xấu nhất kiểm trước `0,003806 USD`, không retry, `2026-12-23 19:42:39–19:42:56 UTC+7`):**
  - **Hình thức & đích chạy:** Gọi trực tiếp luồng nghiệp vụ thật `createConversation` → `answerQuestion` (`src/server/composition/chat.ts`) cùng adapter thật (`text-embedding-3-small`, `gpt-6-luna`, `store: false`, `onDiagnostic` bật) trên lab riêng `doan2-m1-1222` (`127.0.0.1:55437/doan2_lab`) + Chroma `doan2_m1_1222` (`127.0.0.1:8000`) + `THPT-NTMK-15.pdf` đã `published` (`versionId: d8a66aee-cf89-4b1f-96f1-ed3a8873c403`, `21` chunk / `21` vector), không chạy Next HTTP server, không nạp/lập chỉ mục lại, không chạm Minh Khai `5433` hay DB test `5432`. Khóa cứng tối đa `1` gọi embedding + `1` gọi generation, `0` phiên đăng nhập tồn (`authSessionsBefore=0`, `authSessionsAfter=0`).
  - **Kết quả thật (`conversationId: 78e76dbd-84dc-49be-a805-cd51ca28279b`, `messageId: 2a789940-f302-44df-b2eb-b84bb62e8b95`):**
    - **Cả 2 lời gọi API đều thành công HTTP 200, không lỗi thực thi (`errorCode: null`, `diagnostics: []`):** embedding `1` lượt (`68` prompt token), generation `1` lượt (`inputTokens: 2.983`, `outputTokens: 79`, `modelId: gpt-6-luna`, `configKey: openai-b0`).
    - **Thời gian & chi phí biết:** `persistedLatencyMs: 17.181 ms` (`wallElapsedMs: 17.289 ms`); tổng chi phí tính theo đơn giá ghi nhận 26/11/2026 (`docs/operations/t06-chat.md`) là **`0,00078838 USD`** (embedding `0,00000136 USD` + generation `0,00078702 USD`, thấp hơn nhiều so với trần `0,01 USD`; chưa đối soát hóa đơn dashboard).
    - **Trạng thái nghiệp vụ — CHƯA ĐẠT (`status: "insufficient_evidence"`, `citations: []`):** Nội dung trả về: *"Chưa đủ căn cứ để xác định bài kiểm tra Vật lý khối 12 gồm những phần nào. Nguồn có nêu bài làm trong 45 phút, nhưng thông tin về cấu trúc Vật lý khối 12 bị cắt dở."* Không có trích dẫn để mở đối chiếu trang 5.
  - **Nguyên nhân gốc xác định ngoại tuyến (không gọi thêm AI):**
    - Trích xuất cục bộ `THPT-NTMK-15.pdf` xác nhận trang 5 gồm 2 chunk: `chunkIndex 11` (1.200 ký tự, chứa đầy đủ mục Lưu ý 3 phần I/II/III và dòng `3 Vật lý 12 Trắc nghiệm (phần I, II và III) ... 45 phút`) và `chunkIndex 12` (602 ký tự, phần đuôi bị cắt từ giữa chữ `"nghiệm (phần I và II)..."` sang Công nghệ CN / Hóa).
    - Trong `rankRetrievedChunks` (`src/modules/knowledge/domain/lifecycle.ts`), hàm `examTableMatch(query)` không bắt được cụm môn `"Vật lý"` do `"khối 12"` (có chữ số) xen giữa tên môn và `"học kỳ II"`, nên `phrase` bị `undefined`. Hệ quả là mọi chunk của `THPT-NTMK-15` có `\d+ phút` đều bị ghi đè `score = 1` (mất điểm tương đồng cosine), rồi `.sort()` phá hòa theo **thứ tự chữ cái UUID `chunkId`** trước khi `.slice(0, 6)`. Sáu chunk được gửi vào prompt là các trang `6, 7, 2, 5 (chunk 12 bị cắt), 9, 2` (đều `score = 1`), loại mất `chunkIndex 11` của trang 5. Mô hình từ chối đúng nguyên tắc chống bịa thay vì suy diễn.
    - **Hướng xử lý trước khi chạy lại D06:** Sửa logic xếp hạng `examTableMatch` / `rankRetrievedChunks` (không phá điểm cosine của toàn bộ tài liệu khi `phrase` rỗng hoặc hỗ trợ cụm `khối \d+` + giữ điểm tương đồng gốc làm tiêu chí sắp xếp) và kiểm thử unit/regression rồi mới xin duyệt 1 lượt live D06 tiếp theo. **M1 tiếp tục giữ mở.**
- **Lượt xác nhận D06 lần 3 sau sửa xếp hạng đã qua review (`2026-12-23 20:26:01–20:26:37 UTC+7`, ngân sách duyệt ≤ `0,01 USD`, trần xấu nhất kiểm trước `0,003806 USD`, không retry):**
  - **Hình thức & đích chạy:** Cổng `3000` không có máy chủ Next lab đang chạy; chạy trực tiếp luồng nghiệp vụ thật `createConversation` → `answerQuestion` → `readSource` (`src/server/composition/chat.ts`, `src/server/composition/knowledge.ts`) cùng adapter thật (`text-embedding-3-small`, `gpt-6-luna`, `store: false`, `onDiagnostic` bật) trên bản sửa xếp hạng cuối (đã qua review 4 cạnh biên trong `src/modules/knowledge/domain/lifecycle.ts`), lab riêng `doan2-m1-1222` (`127.0.0.1:55437/doan2_lab`) + Chroma `doan2_m1_1222` (`127.0.0.1:8000`) + `THPT-NTMK-15.pdf` đã `published` (`versionId: d8a66aee-cf89-4b1f-96f1-ed3a8873c403`, `21` chunk / `21` vector). Không chạy Next HTTP server, không nạp/lập chỉ mục lại, không chạm Minh Khai `5433`, DB test `5432` hay T16; `authSessionsBefore=0`, `authSessionsAfter=0`.
  - **Kết quả thật (`conversationId: f64e93b4-b7d9-4cea-ad13-f73234181f8b`, `messageId: de7fc0c0-51c9-4da8-a691-72431b007459`):**
    - **Truy xuất & xếp hạng:** `chunkId: 8be655d6-1ef7-43ee-b438-7a7a9a04083a` (`chunkIndex: 11`, trang `5`) lên hạng **#1** (`score: 1`); 5 chunk còn lại giữ đúng thứ tự cosine (`0,6558 → 0,6350`), không có chunk `"45 phút"` chung nào đè cosine.
    - **API & chẩn đoán:** Cả 2 lời gọi đều **HTTP 200**, `errorCode: null`, `diagnostics: []` (`1` embedding `68` prompt token + `1` generation `inputTokens: 2.987`, `outputTokens: 74`, `modelId: gpt-6-luna`, `configKey: openai-b0`).
    - **Thời gian & chi phí biết:** `persistedLatencyMs: 34.999 ms` (`wallElapsedMs: 35.079 ms`; lưu ý lượt đơn này chậm hơn ngưỡng mục tiêu p95 `30.000 ms` của T06, chưa đo p95 mới). Chi phí tính theo đơn giá ghi nhận 26/11/2026 (`docs/operations/t06-chat.md`, chưa đối soát hóa đơn dashboard): **`0,00078484 USD`** (embedding `0,00000136 USD` + generation `0,00078348 USD`, ~7,8% trần `0,01 USD`).
    - **Trạng thái nghiệp vụ — ĐẠT KỸ THUẬT (`status: "answered"`):**
      - Nội dung trả lời: *"Bài kiểm tra Vật lý khối 12 gồm trắc nghiệm Phần I, II và III, kéo dài 45 phút."* (ghi chú minh bạch: câu trả lời ngắn gọn nêu đúng 3 phần I, II, III và 45 phút nhưng không chép lại diễn giải từng phần; diễn giải đầy đủ nằm ngay trong nguồn trích dẫn trang 5 đã mở).
      - **Đối chiếu mở nguồn trích dẫn:** `citations` trỏ đúng `THPT-NTMK-15` trang `5` (`chunkId: 8be655d6-1ef7-43ee-b438-7a7a9a04083a`, `chunkIndex: 11`). Gọi `readSource` thật thành công (`application/pdf`, `798.618` byte, `10` trang, khớp SHA-256 lưu trữ); văn bản chunk trích dẫn xác nhận đủ Phần I (4 phương án lựa chọn), Phần II (lựa chọn đúng sai), Phần III (câu trả lời ngắn) và Vật lý khối 12 làm trong 45 phút.
    - Tại thời điểm kết thúc lượt 3 (`20:26`), M1 tiếp tục mở chờ xác nhận trực tiếp từ người dùng; đến `20:53 UTC+7` cùng ngày 23/12/2026, `Người dùng (xác nhận trong chat)` đã xác nhận đủ 4 phần đều đạt và yêu cầu chốt M1 (xem bảng quyết định bên dưới).

## Chuẩn bị nghiệm thu trực tiếp và quyết định

Khởi động lab riêng khi cổng 3000 trống: mở Docker Desktop → chạy `node .superpowers/sdd/m1-lab/start.cjs` → mở `http://127.0.0.1:3000/account`.

1. **Tài khoản & phân quyền (A01–A03):** Đăng nhập Keycloak bằng `staff1` (xem phân công GV001 Toán 10A1, GV002 Toán 10A2); đối chiếu vai trò GV001/`student1`/`student2`; kiểm tra `student1` bị chặn ở `/grades`, `/students`; `student2` đăng xuất/tải lại mất quyền dữ liệu cũ, phiên khác giữ nguyên.
2. **Thời khóa biểu (L01–L03):** Kiểm tra lịch HK1 180 tiết trên `doan2-m1-1222` (ô khóa, chặn công bố thiếu tiết, ẩn nháp); đối chiếu trực tiếp `student1` (30 tiết 10A1), `student2` (30 tiết 10A2), `GV001` (15 tiết khớp 5 tiết Toán 10A1) và HK2 chưa công bố.
3. **Điểm số (G01–G04):** Trên lab riêng, GV001 nhập miệng 8 và 15 phút 0 cho `student1`, nhập CSV giữa kỳ 9/cuối kỳ 8 (Toán 7,50; HK 7,92 khi 5 môn kia 8,00), sửa 0→5 (8,00), hủy điểm (5/6 môn, ẩn lý do nội bộ); kiểm tra cách ly HK2, `student2` và 403 khi học sinh thử ghi.
4. **Chatbot B0 (D01–D06, F01–F03):** `THPT-NTMK-15.pdf` đã được lập chỉ mục và `published` trên lab cô lập `doan2-m1-1222` (`55437`, không ghi Minh Khai `5433`), và D06 mới đã đạt kỹ thuật lúc `20:26` ngày 23/12 qua luồng nghiệp vụ + adapter thật (không chạy Next HTTP ở lượt đó). Trong buổi nghiệm thu trực tiếp, mở hội thoại đã lưu hoặc chạy live D06 mới trên `/chat` (khi có ngân sách duyệt) rồi mở trực tiếp trích dẫn `THPT-NTMK-15` trang 5 đối chiếu 3 phần I–III (diễn giải từng phần trong PDF) và 45 phút, ghi latency/token/phí; trình bày F01–F03 có nhãn môi trường thử. Đăng xuất cả 4 phiên sau buổi demo.

Ghi nhận xác nhận đóng M1 từ `Người dùng (xác nhận trong chat)` lúc `2026-12-23 20:53 UTC+7` (“tôi đã kiểm tra cả 4 phần đều đạt, chốt m1 đi”). Không suy diễn quan sát chi tiết ngoài xác nhận và không khẳng định người dùng chạy lại AI:

| Hạng mục | Thông tin ghi nhận |
| --- | --- |
| Thời điểm xác nhận (UTC+7) | `2026-12-23 20:53` (thời điểm xác nhận trong chat; giờ demo chưa cung cấp) |
| Người trình diễn | Chưa cung cấp |
| Người nghiệm thu | `Người dùng (xác nhận trong chat)` (chưa cung cấp tên riêng) |
| Hình thức | Xác nhận trực tiếp trong chat (“tôi đã kiểm tra cả 4 phần đều đạt, chốt m1 đi”) |
| Môi trường / Commit | `chore/nextjs-bootstrap @ d300b3c` + lab `doan2-m1-1222` (`55437`) / bằng chứng kỹ thuật 22–23/12 |

| Module | Ca kiểm tra | Kết quả (`Đạt` / `Không đạt` / `Chưa chạy`) | Ghi chú / Bằng chứng mở nguồn |
| --- | --- | --- | --- |
| 1. Tài khoản & phân quyền | A01–A03 | Đạt | `Người dùng (xác nhận trong chat)` xác nhận đạt lúc `2026-12-23 20:53 UTC+7` (không suy diễn quan sát chi tiết ngoài xác nhận). |
| 2. Thời khóa biểu | L01–L03 | Đạt | `Người dùng (xác nhận trong chat)` xác nhận đạt lúc `2026-12-23 20:53 UTC+7` (bằng chứng kỹ thuật lab `55437` ngày 22/12; không suy diễn quan sát chi tiết ngoài xác nhận). |
| 3. Điểm số | G01–G04 | Đạt | `Người dùng (xác nhận trong chat)` xác nhận đạt lúc `2026-12-23 20:53 UTC+7` (không suy diễn quan sát chi tiết ngoài xác nhận). |
| 4. Chatbot B0 (gồm D06 mới) | D01–D06, F01–F03 | Đạt | `Người dùng (xác nhận trong chat)` xác nhận đạt lúc `2026-12-23 20:53 UTC+7`. Bằng chứng kỹ thuật D06 mới 23/12 lúc `20:26` qua luồng nghiệp vụ + adapter thật trên lab `55437` (không chạy Next HTTP ở lượt đó; mở `THPT-NTMK-15` trang 5, `34.999 ms`, `0,000785 USD`); không khẳng định người dùng chạy lại AI. |
| **Quyết định M1** | Đủ 4/4 module đạt | **Đóng M1** | `Người dùng (xác nhận trong chat)` · `2026-12-23 20:53 UTC+7` |
