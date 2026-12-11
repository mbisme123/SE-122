# Kế hoạch triển khai T23 — Thêm học sinh

Ngày 10/12/2026. Phạm vi bản đầu gồm thêm lẻ, nhập ZIP chứa CSV và ảnh, khóa ảnh sau khi lưu, cấp tài khoản Keycloak và bắt buộc đổi mật khẩu ở lần đăng nhập đầu tiên.

> Khi triển khai, dùng `superpowers:executing-plans` để theo dõi từng bước và lưu kết quả kiểm thử trước khi đánh dấu hoàn thành.

**Mục tiêu.** Admin có thể tạo một học sinh hoặc nhập cả lớp, kiểm tra ảnh khớp người trước khi lưu và cấp tài khoản theo từng học sinh hoặc theo lô.

**Kiến trúc.** PostgreSQL giữ hồ sơ và liên kết danh tính, Keycloak giữ thông tin xác thực, kho tệp riêng lưu ảnh. Dùng bảng `thpt_students` hiện có và thêm migration tiến sau migration cuối cùng. Tách tạo hồ sơ khỏi thao tác cấp tài khoản để phù hợp FR-16 và cho phép thử lại riêng khi Keycloak lỗi.

**Nền tảng.** Next.js Route Handlers, TypeScript, PostgreSQL, Keycloak 26.8.1 theo `compose.yaml`, `node:test` và Playwright. [Kế hoạch tổng T23](2026-10-23-doan2-work-plan.md) · [Đặc tả FR-16 và POL-10](../specs/2026-10-22-adversarial-rag-design.md) · [Migration THPT hiện có](../../../migrations/004-academic-thpt.ts)

## Phạm vi và hợp đồng dữ liệu

| Trường | Quy tắc bản đầu |
| --- | --- |
| Mã học sinh | Bắt buộc, duy nhất, 1–32 ký tự sau khi bỏ khoảng trắng đầu/cuối. Giữ số 0 đầu. So trùng nhất quán trong một ZIP và trong cơ sở dữ liệu. |
| Email | Bắt buộc, chuẩn hóa khi so trùng, dùng đăng nhập. Xung đột email đã tồn tại phải được báo cho admin. Liên kết hồ sơ dựa trên `issuer` và `subject` đã xác minh. |
| Họ và tên | Bắt buộc, tối đa 200 ký tự, giữ nguyên dấu tiếng Việt. |
| Năm sinh | Bắt buộc, số nguyên bốn chữ số, từ 1900 đến năm hiện tại theo múi giờ dự án. |
| Giới tính | `nam`, `nu`, `khac` hoặc `khong_cung_cap`. CSV để trống được chuẩn hóa thành `khong_cung_cap`. |
| Lớp hiện tại và năm học | Bắt buộc. Chọn cặp lớp/năm học từ danh mục đang sử dụng. Máy chủ suy khối 10–12 từ danh mục và lưu theo schema T23. |
| Ảnh đại diện | Bắt buộc khi tạo hồ sơ mới. Bản đầu hỗ trợ JPEG/PNG tối đa 2 MiB, giải mã và lưu lại bằng định dạng cho phép. Admin xem trước, xác nhận và ảnh bị khóa ngay khi hồ sơ được ghi thành công. |
| Trạng thái | Hồ sơ có trạng thái riêng với việc cấp tài khoản. Admin xem được chưa cấp, đang xử lý, đã cấp hoặc cần thử lại. Mật khẩu không xuất hiện trong hồ sơ, CSV, phản hồi hay nhật ký. |

Mốc 2 MiB, định dạng ảnh và giới hạn nhập ở mục 3 là mặc định đề xuất để lập kế hoạch. Bản đầu dùng dữ liệu học sinh giả lập theo phạm vi đồ án. Cấp tài khoản mặc định `123456` dùng trong realm lab. [Đặc tả phạm vi dữ liệu](../specs/2026-10-22-adversarial-rag-design.md)

## 1. Chứng minh luồng mật khẩu trên Keycloak

- [x] Dùng realm thử nghiệm trên đúng ảnh Keycloak ghim trong `compose.yaml`. Tạo học sinh, cấu hình đăng nhập bằng email, đặt mật khẩu tạm `123456` và buộc thực hiện `UPDATE_PASSWORD`. Xác minh bằng luồng trình duyệt qua OIDC của ứng dụng, gồm kiểm tra chưa có phiên ứng dụng dùng được trước khi hoàn tất đổi mật khẩu.
- [x] Chạy bốn ca chấp nhận. Keycloak cấp được mật khẩu tạm 6 ký tự. Học sinh nhập 7 ký tự mới bị từ chối. Mật khẩu mới 8 chữ thường hợp lệ. Sau khi đăng xuất, mật khẩu tạm bị từ chối và mật khẩu mới đăng nhập được.
- [x] Thử chính sách độ dài tối thiểu 8 của realm với thao tác cấp mật khẩu tạm qua Admin API. Nếu Keycloak áp chính sách này cả lúc cấp mật khẩu tạm, ghi lại kết quả và kiểm chứng cách dành ngoại lệ đúng cho bước cấp credential tạm trong realm lab, đồng thời giữ kiểm tra tối thiểu 8 ở bước đổi. Nếu cần mở rộng Keycloak, giới hạn ngoại lệ cho đường cấp tài khoản T23 và kiểm thử riêng trước khi dựa vào phương án đó. Lỗi chính sách ở bước này chặn việc bàn giao luồng cấp tài khoản.
- [x] Lưu ca kiểm vào `tests/e2e/t23-first-login.spec.ts` và hướng dẫn cấu hình vào `docs/operations/t23-student-admission.md`. Dùng cấu hình realm tái lập được, giữ việc xác minh độ dài tại Keycloak và kiểm tra lại các lượt đăng nhập T03 hiện có.

Keycloak có thao tác đổi mật khẩu bắt buộc và hỗ trợ mật khẩu tạm. Tổ hợp mật khẩu tạm 6 ký tự với chính sách đổi tối thiểu 8 phải được kiểm trên cấu hình của đồ án. [Keycloak Server Administration Guide 26.8.1](https://www.keycloak.org/docs/26.8.1/server_admin/) · [Keycloak Admin REST API](https://www.keycloak.org/docs-api/latest/rest-api/index.html)

## 2. Thêm từng học sinh và khóa ảnh

- [x] Tạo hợp đồng `src/contracts/students.ts` và module `src/modules/student-management/`. Đọc hướng dẫn Route Handlers trong bản Next.js đã cài trước khi viết route. Dùng `POST /api/students` nhận multipart gồm hồ sơ và một tệp ảnh, trả 201 kèm ID hồ sơ và trạng thái chưa cấp tài khoản. Thêm trang quản lý có hai thao tác **Thêm học sinh** và **Nhập từ ZIP**.
- [x] Thêm migration cho email, năm sinh, giới tính, metadata ảnh và nhật ký tạo. Giữ cho dữ liệu fixture cũ đọc được khi trường mới còn thiếu. Các hồ sơ đi qua luồng T23 mới phải có đủ trường bắt buộc. Thêm quyền quản lý học sinh được cấp rõ ràng cho admin qua Identity và kiểm quyền, phiên, Origin và CSRF ở biên server. Thử lại quyền hiện tại khi ghi dữ liệu.
- [x] Giải mã ảnh để xác nhận nội dung thực, bỏ metadata không cần thiết và lưu bằng khóa nội bộ trong kho riêng. Kiểm định dạng, byte và kích thước ảnh trước khi lưu bản cuối. Nếu giao dịch thất bại, dọn file do chính lượt đó tạo khi xác nhận bản ghi chưa commit.
- [x] Cố định khóa ảnh sau giao dịch tạo thành công. Chặn thay đổi và xóa tham chiếu ảnh ở server và bằng ràng buộc PostgreSQL, kể cả thao tác sửa hồ sơ sau này. Chỉ người có quyền quản lý và chủ hồ sơ đã xác minh đọc được ảnh qua route có kiểm quyền. Dùng ảnh mẫu riêng cho giao diện xem trước trước khi lưu.
- [x] Kiểm integration với tạo thành công, mã hoặc email trùng, lớp sai, ảnh lỗi, học sinh gọi API quản lý bị từ chối và thao tác ghi đè ảnh không làm thay đổi nội dung đã lưu. Kiểm dữ liệu fixture cũ vẫn đọc được.

## 3. Nhập ZIP chứa CSV và ảnh

Mẫu cấu trúc. `students.csv` nằm ở gốc và tên ảnh trong cột `avatar_file` tương ứng một đường dẫn trong `avatars/`.

```text
lop-10a1.zip
  students.csv
  avatars/HS001.jpg
  avatars/HS002.png
```

```csv
student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file
HS001,hs001@example.com,Nguyễn Minh An,2010,nam,10A1,2026-2027,avatars/HS001.jpg
```

- [x] Tạo parser cho ZIP và CSV, dùng cùng bộ kiểm tra hồ sơ và ảnh ở mục 2. Hỗ trợ UTF-8 có hoặc không BOM, ô được bao bằng dấu nháy và dấu phẩy trong họ tên. Bản đầu giới hạn 100 dòng, ZIP tối đa 25 MiB, dữ liệu giải nén tối đa 50 MiB. Từ chối đường dẫn ngoài `avatars/`, tên trùng trong ZIP, tệp lồng và cột ngoài mẫu. Khống chế số entry và số byte thực đọc khi giải nén.
- [x] Thêm `POST /api/student-imports` để tải ZIP và xem trước. Mỗi dòng có số dòng, tên, lớp, ảnh xem trước và lỗi theo trường. Tệp tạm gắn với admin, có hạn dùng 30 phút và được dọn sau khi hoàn tất hoặc hết hạn. Admin khác và phiên thiếu quyền không thể mở ảnh hoặc xác nhận bản nhập.
- [x] Thêm `POST /api/student-imports/:id/confirmations`. Chỉ ghi dòng hợp lệ sau khi admin xác nhận. Kiểm lại trùng, lớp, quyền và ảnh trước khi ghi vì trạng thái có thể đổi sau xem trước. Dùng giao dịch từng dòng để ghi hồ sơ và audit. Kết quả trả số dòng thành công, đã tồn tại và thất bại. Retry sau timeout dùng cùng ID lần nhập, không tạo thêm bản ghi hoặc ghi đè ảnh.
- [x] Kiểm ca ZIP hợp lệ có tên tiếng Việt, hai dòng trùng mã/email, thiếu ảnh, ảnh hỏng, ZIP vượt giới hạn, hết hạn, gửi lại cùng tệp và hai admin xác nhận đồng thời cùng mã học sinh. Ca hỗn hợp phải tạo đúng các dòng hợp lệ và chỉ rõ các dòng bị bỏ qua.

## 4. Cấp tài khoản lẻ và theo lô

- [x] Thêm `POST /api/students/:id/account-provisioning` và thao tác **Cấp tài khoản cho lô** từ kết quả nhập. Lô chỉ nhận ID của các hồ sơ được phép quản lý và dùng cùng nghiệp vụ cấp lẻ. Cấp tài khoản là hành động riêng được admin xác nhận sau khi học sinh và ảnh đã lưu.
- [x] Tạo adapter Keycloak phía server với quyền tối thiểu cần thiết trong realm lab. Dùng email làm tên đăng nhập theo cấu hình Realm. Cấp credential mặc định `123456` dạng tạm theo luồng đã chứng minh ở mục 1. Liên kết định danh Keycloak với `thpt_students.user_id` qua Identity. Tài khoản được gán quyền `student`.
- [x] Ghi trạng thái cấp tài khoản và mã thao tác trước khi gọi Keycloak. Lưu định danh bên Keycloak khi nhận được để tiếp tục hoặc đối soát khi mất phản hồi. Nếu Keycloak thành công nhưng lưu PostgreSQL lỗi, retry chỉ tiếp tục tài khoản đã được xác minh thuộc thao tác T23 đó. Email đã tồn tại từ ngoài thao tác được báo xung đột để admin xử lý. Retry tài khoản đã cấp không đặt lại mật khẩu của học sinh.
- [x] Kiểm ca thành công, lỗi Keycloak, mất phản hồi, ghi PostgreSQL lỗi sau khi tạo Keycloak, xung đột email, cấp đồng thời và cấp lại sau khi học sinh đã đổi mật khẩu. Kiểm nhật ký chỉ có actor, ID, trạng thái và mã lỗi đã lọc.

## 5. Nghiệm thu và bàn giao

| Luồng | Kết quả bắt buộc |
| --- | --- |
| Thêm lẻ | Admin xem trước ảnh, lưu hồ sơ, mở đúng ảnh và cấp được tài khoản. Sau khi lưu, yêu cầu sửa ảnh bị từ chối. |
| Nhập cả lớp | ZIP có dòng tốt và dòng lỗi hiển thị đúng ảnh trước khi xác nhận. Chỉ dòng hợp lệ được lưu. Nhập lại không sinh hồ sơ trùng. |
| Đăng nhập lần đầu | Hai học sinh được tạo qua hai đường vào khác nhau đều dùng được `123456` để bắt đầu kích hoạt. Mỗi người phải đổi mật khẩu, ca 7 ký tự bị từ chối, ca 8 ký tự được chấp nhận và mật khẩu tạm hết hiệu lực. |
| Quyền và dữ liệu cũ | Học sinh chỉ đọc được ảnh của mình, không gọi được API quản lý. Các fixture THPT, liên kết phiên và 18 ca học vụ hiện có tiếp tục qua kiểm thử. |
| Khôi phục sau lỗi | Lỗi một dòng hoặc lỗi cấp tài khoản không buộc nhập cả lô lần nữa. Ảnh và tài khoản đã hoàn tất vẫn giữ nguyên sau retry. |

- [x] Chạy `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check` và `npm run build`. Chạy E2E cho thêm lẻ, xem trước ZIP và đổi mật khẩu lần đầu với Keycloak lab thật.
- [x] Đưa CSV/ZIP mẫu bằng dữ liệu giả lập và ảnh mẫu vào bộ fixture. Ghi quy trình nhập, đối soát cấp tài khoản, cấu hình Keycloak và giới hạn tệp vào runbook. Chỉ đánh dấu hoàn thành phần thêm học sinh T23 khi cả hai luồng và ca khóa ảnh, đổi mật khẩu đều đạt.
