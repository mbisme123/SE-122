# T25 — Học sinh xem bảng điểm cá nhân

**Mục tiêu.** Học sinh mở Bảng điểm của tôi từ Tài khoản và xem điểm đã lưu của chính mình. Điểm nhập tay hoặc xác nhận CSV xuất hiện ngay lần đọc sau khi giao dịch T24 thành công. Giáo viên vẫn dùng trang nhập điểm hiện tại.

**Kiến trúc.** Dùng module grades, phiên Identity, hồ sơ T23 và snapshot T24 trong PostgreSQL. Mỗi lần xem lấy phiên bản mới nhất của đúng học sinh, năm và kỳ. Giữ một nguồn tính điểm tại T24. Dùng Next.js App Router, TypeScript và Playwright theo AGENTS.md.

## Phạm vi và quyết định

- Năm học theo GRADEBOOK_SCHOOL_YEAR (2026–2027). Mặc định học kỳ 1, chọn được kỳ 2. Chuyển lớp cùng năm giữ điểm theo hồ sơ. Dùng liên kết tài khoản hiện tại, độc lập với giáo viên đang phụ trách môn.
- Sáu dòng Toán, Lý, Hóa, Văn, Anh, Sinh. Bốn cột Miệng, 15 phút, Giữa kỳ, Cuối kỳ và Tổng kết môn. Hiện số 0, “Chưa nhập”, “Đã hủy” riêng biệt. Hiện điểm từng phần ngay cả khi thiếu tổng kết. Đủ bốn cột mới có tổng kết theo hệ số 1–1–3–5, đủ sáu môn mới có điểm kỳ. Dùng số và cách làm tròn của T24.
- Mở trang, đổi kỳ hoặc bấm Tải lại sẽ đọc kết quả mới. Xóa kết quả cũ khi phiên hết hạn hoặc đổi kỳ thất bại. Bỏ phản hồi cũ nếu hai lần tải về sai thứ tự.
- Chỉ xuất các trường dùng để hiển thị. Giữ kín thông tin của bạn học, ID nội bộ, nhật ký, lý do hủy, thông tin tài khoản và nội dung CSV.

## 1. Truy vấn và hợp đồng

Snapshot T24 chỉ chứa tổng kết theo môn và kỳ. Đọc bốn ô từ thpt_subject_grades, cùng một truy vấn SQL hoặc cùng snapshot giao dịch với tổng kết để tránh trộn phiên bản.

- [x] Thêm ca vào tests/integration/grades.test.ts hoặc tests/integration/student-grades.test.ts cho hai học sinh có điểm khác nhau, hồ sơ thiếu liên kết và kỳ chưa có điểm. Đã chạy kiểm thử tích hợp sau khi triển khai.
- [x] Định nghĩa StudentTranscriptDto tại src/contracts/grades.ts với năm, kỳ, trạng thái liên kết, sáu môn cùng trạng thái từng ô, tổng kết môn, số môn hoàn tất và điểm kỳ. Dùng lại SUBJECT_CODES, GradeCellDto và định dạng điểm.
- [x] Tạo getOwnTranscript(ctx, term) trong src/modules/grades/application/grades.ts. Kiểm vai trò student, kiểm kỳ và lấy hồ sơ đang hoạt động theo ctx.actor.id. Thêm phương thức store trong ports/store.ts và infrastructure/postgres.ts. Kiểm phiên tại DB, truy vấn snapshot mới nhất theo revision giảm dần, giới hạn một bản. Tái sử dụng mã T24 và giữ tương thích getLatestTermGradeSnapshot. Tách trường hợp chưa liên kết, đã liên kết nhưng chưa có điểm, lỗi truy vấn.
- [x] Xuất qua src/modules/grades/public.ts và src/server/composition/grades.ts. Kiểm kết quả khi nhập 0, nhập dở, sửa, hủy, xác nhận CSV, chuyển lớp, hoàn thành môn thứ sáu và đổi kỳ.

## 2. API chỉ đọc và phân quyền

- [x] Viết kiểm thử route cho người chưa đăng nhập (401), giáo viên/cán bộ (403), phiên thu hồi, kỳ sai hoặc lặp, tham số studentId/userId (400), GET hợp lệ (200). Kiểm tra không thể sửa điểm bằng tài khoản học sinh qua các API ghi T24.
- [x] Thêm GET /api/me/grades?term=1 trong src/app/api/me/grades/route.ts và src/server/grades-next-adapter.ts. Chỉ nhận một term bằng 1 hoặc 2, bỏ trống tham số thì dùng kỳ 1. Từ chối tham số ngoài danh sách. Dùng private, no-store và định dạng lỗi của ứng dụng. Chỉ đọc, không khai báo phương thức ghi.
- [x] Xác minh điểm sau thao tác lưu và sau khi hủy. Dữ liệu riêng tư không xuất hiện trong phản hồi từ chối hoặc phản hồi của tài khoản khác.

## 3. Giao diện

- [x] Thêm liên kết “Bảng điểm của tôi” cho học sinh trong src/app/account/account.tsx. Dùng trang riêng src/app/(protected)/my-grades/page.tsx và component hiển thị trong thư mục này. Giữ /grades dành cho giáo viên.
- [x] Hiện năm học, chọn kỳ, tải lại, bảng điểm chỉ đọc và tổng kết. Dùng nhãn rõ ràng, điều hướng bàn phím, bố cục phù hợp di động. Khi chưa liên kết, hướng dẫn liên hệ cán bộ. Khi chưa có điểm, vẫn cho đổi kỳ. Lỗi tải có nút thử lại.
- [x] Kiểm tra tải lại sau khi đổi tài khoản, đổi kỳ nhanh, mở trang khi hết phiên. Học sinh không có điều khiển sửa, lưu, hủy hay nhập CSV.

## 4. Nghiệm thu

- [x] Thêm Playwright trong tests/e2e/grades.spec.ts hoặc tests/e2e/student-grades.spec.ts. Dùng fixture cô lập, giáo viên lưu điểm → học sinh xem đúng điểm → đổi kỳ → tải lại khi giáo viên sửa hoặc hủy. Kiểm tra trang chỉ đọc trên desktop và mobile. Dọn đúng dữ liệu test.
- [x] Chạy npm test, npm run typecheck, npm run lint. Chạy lần lượt nhóm integration grades và E2E grades trên DB test riêng theo cấu hình dự án, cổng 3000. Playwright tự build. Báo rõ lỗi, bước bị chặn và số ca đạt. Không đổi cấu hình lab hoặc dữ liệu thật.
- [x] Rà diff theo từng lớp, kiểm tra quyền đọc và quyền ghi độc lập, kết quả 0/thiếu/hủy và tính nhất quán của phiên bản điểm. Ghi kết quả đã kiểm chứng vào tasks/todo.md.

## Kết quả nghiệm thu ngày 14/12/2026

Antigravity CLI triển khai trang, API và bộ kiểm thử. Khi rà soát, đã sửa cách giả lập đăng xuất bằng cách xóa phiên, giới hạn hồ sơ theo năm học, kiểm tra vai trò ngay tại lớp đọc dữ liệu và bổ sung ca đổi tài khoản trên cùng trình duyệt. Trang đang mở nhận điểm mới khi bấm Tải lại hoặc chọn lại kỳ.

- Unit đạt 153/153. TypeScript, ESLint và kiểm tra kiến trúc đều đạt.
- PostgreSQL đạt 15/15 trong grade-assignments, grades, grade-imports và student-grades.
- Playwright đạt 4/4 trong grades.spec.ts và student-grades.spec.ts trên desktop và mobile. Lần chạy lại kết thúc với mã 0.
