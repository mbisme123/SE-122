# Bàn giao M1 — Tài khoản, thời khóa biểu, điểm và chatbot

**Cập nhật 23/12/2026 (Đã chốt M1)** — Xem [kết quả hồi quy và nghiệm thu M1](../docs/research/evidence/2026-12-22-m1-regression.md). Hồi quy Playwright desktop/mobile sau sửa `/api/me` đã đạt **12/12 ngày 22/12/2026** (Chromium bản build, Keycloak thật, `doan2_identity_test` cổng 5432, chatbot dùng fixture, mã thoát 0). Ca **L03** đã đạt kiểm tra kỹ thuật ngày 22/12/2026 trên lab riêng `doan2-m1-1222` cổng `55437`. Ca **D06 cũ (Ngữ văn)** ngày 15/12 là bằng chứng lịch sử; với **D06 mới (Vật lý khối 12 HKII 2025–2026)**, ngày 23/12 đã lập chỉ mục và phát hành `THPT-NTMK-15.pdf` (`21` chunk) trên lab cô lập `55437` + Chroma `doan2_m1_1222`. Sau lượt 1 lỗi `GENERATION_FAILED` (19:26) và lượt 2 `insufficient_evidence` (19:42) giúp phát hiện lỗi `examTableMatch`/`rankRetrievedChunks`, bản sửa xếp hạng (đã qua review 4 cạnh biên) chạy xác nhận lượt 3 lúc `20:26` (luồng nghiệp vụ + adapter thật, không chạy Next HTTP ở lượt đó, ngân sách duyệt ≤ `0,01 USD`) đã **đạt kỹ thuật** (`status: "answered"`, *"Bài kiểm tra Vật lý khối 12 gồm trắc nghiệm Phần I, II và III, kéo dài 45 phút."*, mở trích dẫn `THPT-NTMK-15` trang 5 `chunkIndex 11` qua `readSource` khớp SHA-256; diễn giải từng phần Phần I 4 lựa chọn / II đúng-sai / III trả lời ngắn nằm ở PDF trang 5; `persistedLatencyMs: 34.999 ms`, chi phí `0,000785 USD` theo bảng giá 26/11/2026, `diagnostics: []`). **M1 đã đóng:** lúc `2026-12-23 20:53 UTC+7` (thời điểm xác nhận trong chat; giờ demo chưa cung cấp), `Người dùng (xác nhận trong chat)` xác nhận đủ cả 4 phần (Tài khoản, Thời khóa biểu, Điểm số, Chatbot B0) đều đạt (“tôi đã kiểm tra cả 4 phần đều đạt, chốt m1 đi”; không suy diễn quan sát chi tiết ngoài xác nhận và không khẳng định người dùng chạy lại AI). Các mục bên dưới lưu chi tiết mốc ngày 15/12 làm lịch sử; cổng `55437` dành cho lab có dữ liệu lưu riêng, không tạo lại hay xóa lab này khi tiếp tục.

**Mốc gần nhất** — Log trình diễn kết thúc lúc 17 giờ 12 ngày 15/12/2026. Nhánh `chore/nextjs-bootstrap`, HEAD `d300b3c`. Các thay đổi còn ở máy, chưa commit hay push. Thư mục làm việc có nhiều thay đổi từ trước, cần xem từng diff khi tiếp tục.

**Trạng thái (lịch sử 15/12, đã chốt M1 ngày 23/12/2026)** — Ngày 15/12 đã chạy phần trình diễn bốn tài khoản qua Chromium và Keycloak trên lab riêng và giữ M1 mở chờ hồi quy `/api/me` và xác nhận trực tiếp. Đến ngày 23/12/2026 lúc `20:53 UTC+7`, M1 đã được chốt sau khi đủ bằng chứng kỹ thuật 22–23/12 và xác nhận trực tiếp trong chat của `Người dùng (xác nhận trong chat)` cho cả bốn phần. Không cần nhập lại điểm trên Minh Khai.

## Những gì đã kiểm tra

| Ca | Kết quả quan sát |
| --- | --- |
| A01–A03 | Cán bộ xem phân công GV001 dạy Toán 10A1 và GV002 dạy 10A2. Học sinh bị từ chối khi mở trực tiếp /grades và /students. B đăng xuất rồi đăng nhập lại, các phiên khác còn hoạt động. |
| L01–L02 | Lịch thử có 180 tiết, đủ 5 tiết cho từng cặp trong 36 cặp lớp–môn, không trùng giáo viên, tối đa 2 tiết cùng môn mỗi lớp mỗi ngày. Sinh lại giữ tiết Toán khóa sáng thứ hai. Không tắt được ngày có ô khóa. Thiếu tiết thì không công bố được. Học sinh không thấy nháp. |
| L03 | Hai lớp 10A1 và 10A2 mỗi lớp 30 tiết. GV001 có 15 tiết tại 10A1, 11A1, 12A1. Cả 5 vị trí Toán của 10A1 khớp lịch giáo viên. Học kỳ 2 chưa công bố. |
| G01–G02 | Chuẩn bị 5 môn còn lại bằng API trên lab, mỗi môn 8,00. GV001 lưu miệng 8 và 15 phút 0, nhập CSV giữa kỳ 9 và cuối kỳ 8. Học sinh thấy tổng Toán 7,50 và học kỳ 7,92. |
| G03–G04 | Sửa 0 thành 5 cho cả hai tổng 8,00. Hủy điểm trả về 5/6 môn hoàn tất, học sinh không thấy lý do nội bộ. Kỳ 2 và B không thấy điểm của A. Hai lần học sinh thử ghi đều nhận 403. Cuối lần chạy còn 0 phiên xác thực. |
| D01–D06, F01–F03 | Xem [biên bản chatbot](../docs/research/evidence/2026-12-15-m1-chatbot-b0.md) và [biên bản 22–23/12](../docs/research/evidence/2026-12-22-m1-regression.md). D01, D02 và D06 cũ (Ngữ văn, lịch sử 15/12) đã đạt khi chạy lại API thật. D06 mới (Vật lý khối 12 HKII 2025–2026) đã đạt kỹ thuật lúc `20:26` ngày 23/12/2026 qua luồng nghiệp vụ + adapter thật trên lab `55437` (không chạy Next HTTP ở lượt đó; mở nguồn `THPT-NTMK-15` trang 5; diễn giải từng phần nằm ở PDF), và đã được `Người dùng (xác nhận trong chat)` chốt đạt cùng 4 phần M1 lúc `2026-12-23 20:53 UTC+7` (không khẳng định người dùng chạy lại AI). Các ca lỗi dùng môi trường thử. |

## Lỗi 500 ở /api/me

- Log cũ có hai lỗi `Unexpected end of JSON input` trong lúc Next.js dev biên dịch. Chưa tái hiện được nguyên nhân bên trong Next.js. Khi mô phỏng 500, trang tài khoản cũ gọi API hai lần trên dev.
- Đã sửa `src/app/account/page.tsx`, `src/app/account/account.tsx` và `src/server/next-adapter.ts`. Trang đọc phiên ở máy chủ qua `readAccount` dùng chung với API. Khi mô phỏng lại, trang không gọi thêm /api/me. Đây là cách loại bỏ đường lỗi khi mở trang tài khoản. Chưa chứng minh đã loại bỏ mọi nguyên nhân gây 500 ở endpoint.
- Toàn bộ `labdev.log` có 74 phản hồi 200 và 59 phản hồi 401 cho GET /api/me, không thấy 500. Log gồm cả lượt thử trước và sau chỉnh sửa. Đã chạy 166/166 unit, TypeScript và lint đạt. Ca hồi quy trong `tests/e2e/auth.spec.ts` cùng toàn bộ bộ Playwright chuẩn (desktop & mobile) đã chạy lại và đạt **12/12 ngày 22/12/2026** (mã thoát 0, không gọi thêm `/api/me`, chatbot dùng fixture; xem [biên bản 22/12](../docs/research/evidence/2026-12-22-m1-regression.md)).

## Tiếp tục từ đây

1. Khởi động lại Docker Desktop nếu cần. Lúc ghi bàn giao không kết nối được Docker Engine và không thấy dịch vụ nghe cổng 3000. Kiểm tra PostgreSQL test, Keycloak và Chroma bằng `docker compose ps`. Xác nhận hai biến TEST trỏ đến `doan2_identity_test` cổng 5432 trước E2E.
2. Chạy lệnh bên dưới từ gốc dự án. Playwright tự build và khởi động máy chủ. Kiểm tra đăng nhập, đăng xuất, các phản hồi 200/401 và các lỗi 5xx. Nếu tái hiện lỗi 500, giữ log đã che thông tin nhạy cảm và so sánh dev với bản build.

   ```powershell
   npm.cmd run test:e2e -- tests/e2e/auth.spec.ts tests/e2e/timetable.spec.ts tests/e2e/grades.spec.ts tests/e2e/student-grades.spec.ts tests/e2e/chat.spec.ts --project=desktop --project=mobile
   ```

3. Đối chiếu [kế hoạch M1](../docs/superpowers/plans/2026-12-15-m1-demo-chatbot-b0.md): đã hoàn tất và đóng M1 lúc `2026-12-23 20:53 UTC+7` theo xác nhận trực tiếp của `Người dùng (xác nhận trong chat)` (“tôi đã kiểm tra cả 4 phần đều đạt, chốt m1 đi”; giờ demo chưa cung cấp).

## Dữ liệu và bằng chứng cục bộ

Lab dùng PostgreSQL tạm `doan2-m1-demo-1215` cổng 55437 với tùy chọn tự xóa khi dừng. Không giả định container còn tồn tại. Dùng `staff1` làm cán bộ, `staff2` làm giáo viên GV001 trong lab, `student1` và `student2` lần lượt liên kết HS26-10A1-01 và HS26-10A2-01. Nếu cần diễn lại từ đầu, tạo lab mới, kiểm tra đích trước khi provision và seed với `--with-roster`. Không dùng database Minh Khai cổng 5433 cho các thao tác ghi thử.

Thư mục `.superpowers/sdd/2026-12-15-m1-demo-chatbot-b0/` bị Git bỏ qua. Máy hiện có `roster.log`, `labdev.log`, `m1unit.log`, `m1lint.log`, các ảnh A01–A02, L02–L03, G01–G04 và kịch bản tạm `roster.cjs`, `steps.cjs`, `schedule.cjs`, `scores.cjs`. Log roster cuối chỉ ghi lần chạy tiếp trên lịch đã công bố. L01–L02 có bằng chứng ở lượt trước và log máy chủ. Không đưa bí mật, phiên đăng nhập hoặc toàn bộ thư mục tạm lên Git.
