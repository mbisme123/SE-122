# Runbook vận hành T23 — Thêm học sinh, khóa ảnh và cấp tài khoản Keycloak

## Thêm tài khoản giáo viên

- Chạy migration `011-teacher-admission` trên DB của ứng dụng và đồng bộ realm bằng `npm run lab:keycloak:sync`.
- Từ **Quản lý học sinh và giáo viên**, chọn **Thêm hồ sơ → Giáo viên**. Lớp và năm học dùng danh mục hiện có. Hai trường **Bằng cấp** và **Môn học** bắt buộc.
- Khi nhập hàng loạt, chọn **Tải ZIP mẫu giáo viên**. ZIP chứa `students.csv` và ảnh trong `avatars/`. Tiêu đề CSV là `teacher_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file,qualification,subject`.
- Admin xem trước, lưu hồ sơ và xác nhận cấp tài khoản. Ảnh khóa sau khi lưu. Keycloak dùng vai trò `teacher` và mật khẩu tạm `123456`, bắt buộc đổi sang mật khẩu ít nhất 8 ký tự ở lần đăng nhập đầu. Tài khoản giáo viên dùng hỏi đáp với nguồn công khai. Quyền quản lý hồ sơ và truy cập hồ sơ học vụ của học sinh được kiểm tra riêng.

Tài liệu hướng dẫn cấu hình Keycloak, cấp quyền quản trị viên học vụ, nhập hồ sơ học sinh (lẻ / ZIP) và đối soát cấp tài khoản trong môi trường lab `DoAn2`.

## 1. Cấu hình Keycloak 26.8.1 cho luồng mật khẩu tạm `123456`

### Thiết lập realm tái lập được (`doan2-lab`)

- Ảnh Keycloak ghim trong `compose.yaml`: `quay.io/keycloak/keycloak:26.8.1`.
- Nguồn cấu hình realm: `lab/keycloak/doan2-lab-realm.json` và script đồng bộ `scripts/sync-keycloak-realm.ts`:
  - `loginWithEmailAllowed: true`, `duplicateEmailsAllowed: false`.
  - `passwordPolicy: "length(8)"` (bắt buộc mật khẩu tối thiểu 8 ký tự khi người dùng đặt/đổi mật khẩu).
  - Required action `VERIFY_PROFILE` tắt (`enabled: false`), `UPDATE_PASSWORD` bật (`enabled: true`).
  - Realm role `student` được khai báo sẵn và gán cho mọi tài khoản học sinh tạo bởi T23.
  - User Profile định nghĩa hai thuộc tính chỉ quản trị viên đọc/ghi (`view: ["admin"]`, `edit: ["admin"]`): `doan2_t23_student_id` và `doan2_t23_operation_id` để đối soát idempotent khi mất phản hồi.
  - Client dịch vụ tối thiểu quyền: `doan2-student-provisioner` (`publicClient: false`, `serviceAccountsEnabled: true`, `standardFlowEnabled: false`), tài khoản dịch vụ chỉ giữ duy nhất client role `manage-users` của `realm-management`.

Lệnh đồng bộ env và realm đang chạy:

```bash
npm run lab:keycloak -- --env-only
npm run lab:keycloak:sync
```

### Kết quả kiểm chứng thực tế trên Keycloak 26.8.1 với `123456` + `length(8)`

1. **Thử nghiệm A — Cấp mật khẩu tạm `123456` dạng plaintext qua Admin REST API**:
   - `PUT /admin/realms/doan2-lab/users/{id}/reset-password` với `{"type":"password","value":"123456","temporary":true}` và `POST /users` kèm credential plaintext `"123456"` đều bị Keycloak 26.8.1 từ chối với **HTTP 400**:
     `{"error":"invalidPasswordMinLengthMessage","error_description":"Invalid password: minimum length 8."}`
   - Lý do: Keycloak áp dụng `PasswordPolicyManagerProvider` cho mọi mật khẩu plaintext gửi qua Admin API ngay cả khi `temporary: true`.
2. **Giải pháp được kiểm chứng — Cấp credential pre-hashed PBKDF2-SHA256 kèm `requiredActions: ["UPDATE_PASSWORD"]` (không hạ `passwordPolicy`)**:
   - Server tạo credential bằng `crypto.pbkdf2Sync("123456", randomBytes(16), 210000, 32, "sha256")`, gửi `credentialData` + `secretData` cùng `requiredActions: ["UPDATE_PASSWORD"]` qua `POST /admin/realms/doan2-lab/users`.
   - Thao tác tạo user trả **HTTP 201** trong khi realm vẫn giữ nguyên `passwordPolicy: "length(8)"`.
   - Kiểm chứng 4 ca chấp nhận qua OIDC trên trình duyệt thật:
     1. Đăng nhập bằng email + `123456` dừng ở màn hình `UPDATE_PASSWORD` của Keycloak; trước khi đổi xong, `/api/me` trả `401` (chưa có phiên ứng dụng).
     2. Nhập mật khẩu mới 7 ký tự (`abcdefg`) bị Keycloak từ chối: `Invalid password: minimum length 8.`.
     3. Nhập mật khẩu mới 8 chữ thường (`abcdefgh`) được chấp nhận và chuyển về `/auth/callback` → `/account` (`200`, vai trò `student`).
     4. Sau khi đăng xuất, mật khẩu tạm `123456` bị từ chối (`Invalid username or password.`) và mật khẩu mới `abcdefgh` đăng nhập thành công.

## 2. Cấp quyền `students:manage` cho cán bộ quản lý

1. Cán bộ đăng nhập OIDC ít nhất một lần và được nâng vai trò `staff`:
   ```bash
   npm run db:provision -- --staff <exact-issuer> <exact-subject>
   ```
2. Cấp quyền quản lý học sinh trong PostgreSQL (`public.user_permissions`):
   ```bash
   npm run db:provision -- --student-admin <exact-issuer> <exact-subject>
   ```
3. Quyền `students:manage` được kiểm tra lại trực tiếp trong giao dịch ghi PostgreSQL (`assertActiveStudentAdminInTx`).

## 3. Giới hạn tệp, định dạng CSV/ZIP và khóa ảnh

- **Ảnh đại diện (thêm lẻ & trong ZIP)**:
  - Định dạng cho phép: JPEG hoặc PNG hợp lệ (kiểm tra magic bytes + giải mã bằng `sharp` với `limitInputPixels: 25_000_000`, tối đa `4096x4096`).
  - Kích thước tối đa: `2 MiB` (`2,097,152` bytes).
  - Ảnh được giải mã và mã hóa lại để loại bỏ toàn bộ metadata EXIF/XMP trước khi lưu vào kho tệp riêng ngoài `public/` theo khóa UUIDv4.
  - Sau khi bản ghi `thpt_students` được lưu thành công (`avatar_locked_at IS NOT NULL`), cả API (`PUT/PATCH/DELETE /api/students/:id/avatar`, `PATCH /api/students/:id` kèm trường ảnh trả `409 AVATAR_LOCKED`), quyền cột của `doan2_app` và trigger PostgreSQL `thpt_students_lock_avatar_trg` đều chặn thay đổi hoặc xóa tham chiếu ảnh.
- **Nhập hàng loạt bằng ZIP**:
  - Tệp ZIP tối đa `25 MiB`, tổng dung lượng giải nén thực tế tối đa `50 MiB`, tối đa `250` entry và `100` dòng dữ liệu.
  - Cấu trúc bắt buộc: `students.csv` ở gốc và ảnh nằm trực tiếp trong `avatars/` (từ chối `..`, đường dẫn tuyệt đối, thư mục con lồng, tệp `.zip` lồng, tệp mã hóa mật khẩu, trùng tên entry).
  - Cột `students.csv` (UTF-8 có hoặc không BOM):
    `student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file`
  - Giới tính hợp lệ: `nam`, `nu`, `khac`, `khong_cung_cap` (CSV để trống tự chuẩn hóa thành `khong_cung_cap`).
  - Tệp tạm xem trước gắn với ID admin tạo phiên và hết hạn sau `30 phút`. Tiến trình Next.js quét mỗi phút khi ứng dụng chạy để dọn ảnh tạm của lô hoàn tất hoặc đã hết hạn. Tệp dọn lỗi được thử lại ở lần quét tiếp theo.
  - Màn hình nhập có nút **Tải ZIP mẫu** với CSV và ảnh giả lập. Bộ fixture tương ứng nằm tại `tests/fixtures/t23/`.
  - Khi lỗi tạm thời làm gián đoạn xác nhận, thử lại trên cùng phiên nhập để xử lý các dòng còn chờ. Khi mất phản hồi lưu ảnh, đọc lại hồ sơ hoặc xác nhận lại bản nhập để đối chiếu kết quả. Ảnh được giữ lại nếu chưa xác định được trạng thái commit.

## 4. Quy trình xử lý lỗi và đối soát cấp tài khoản

- Bảng `public.student_account_provisionings` lưu `operation_id` trước khi gọi Keycloak và `keycloak_subject` ngay khi nhận được phản hồi tạo tài khoản.
- **Mất phản hồi mạng khi tạo trên Keycloak**: Lần nhấn **Thử lại** giữ nguyên `operation_id`, tra cứu user theo email/username và đối chiếu thuộc tính `doan2_t23_student_id` + `doan2_t23_operation_id`; nếu khớp sẽ nhận lại `keycloak_subject` mà không tạo trùng hay đặt lại mật khẩu.
- **Keycloak đã tạo nhưng ghi PostgreSQL lỗi**: Trạng thái về `retry_required` kèm `keycloak_subject` đã lưu; lần thử lại tiếp tục hoàn tất liên kết `users` + `thpt_students.user_id` mà không đặt lại mật khẩu.
- **Xung đột email từ ngoài thao tác T23 (`409 EMAIL_CONFLICT`)**: Khi hồ sơ chưa liên kết tài khoản và lần cấp bị xung đột chưa ghi nhận định danh Keycloak, cán bộ có thể mở **Sửa**, nhập email đúng và cấp lại. Lần cấp với email mới sử dụng mã thao tác mới. Cán bộ cũng có thể lưu trữ hồ sơ đó nếu không cần cấp tài khoản nữa.
- **Tài khoản đã cấp (`provisioned`)**: Mọi yêu cầu cấp lại đều trả về kết quả idempotent (`alreadyProvisioned: true`) và không gọi Keycloak để đặt lại mật khẩu của học sinh.

## 5. Sửa, lưu trữ hồ sơ và xử lý tài khoản chờ khóa Keycloak

- **Sửa hồ sơ (`PATCH /api/students/:id`)**:
  - Cần gửi kèm `expectedRevision`; nếu phiên khác vừa cập nhật sẽ trả `409 CONFLICT` để tải lại revision mới nhất mà không làm mất bản nháp trên UI.
  - `Email` chỉ sửa được khi chưa liên kết tài khoản và chưa bắt đầu cấp, hoặc khi có xung đột email đã xác định như trên. Các trạng thái còn lại trả `409 EMAIL_LOCKED`.
  - Mã hồ sơ, loại hồ sơ, lớp/khối/năm học và ảnh đại diện luôn bị khóa (`AVATAR_LOCKED` / lỗi trường khóa).
- **Lưu trữ hồ sơ (`POST /api/students/:id/archive`)**:
  - Hàm PostgreSQL `archive_thpt_profile_with_account` chuyển đúng hồ sơ sang `archived`. Danh sách hoạt động bỏ hồ sơ này và bộ lọc `status=archived` cho phép tra cứu chỉ đọc. Nếu học sinh đang ở một trong sáu lớp chuẩn năm học `2026-2027`, lớp có thêm một chỗ trống. Lịch sử học vụ vẫn tra cứu được.
  - Giáo viên đang chủ nhiệm lớp hoạt động sẽ bị chặn (`409 TEACHER_HAS_HOMEROOM`) và cần đổi GVCN sang người khác trước khi lưu trữ.
  - Nếu hồ sơ đã liên kết tài khoản đăng nhập (`user_id`), hệ thống đặt `users.active = false` và xóa toàn bộ `auth_sessions` ngay trong giao dịch lưu trữ, đồng thời ghi yêu cầu vào `public.student_account_deactivations` để vô hiệu hóa (`enabled = false`) và thu hồi phiên trên Keycloak.
  - Chặn tự lưu trữ tài khoản đang thao tác hoặc tài khoản `staff` / có quyền quản trị (`403 CANNOT_ARCHIVE_PRIVILEGED_ACCOUNT`), và chặn lưu trữ khi quá trình cấp tài khoản chưa đối soát (`409 ARCHIVE_BLOCKED_PROVISIONING`).
- **Đồng bộ & thử lại khóa Keycloak (`POST /api/students/:id/archive/keycloak-retries`, `npm run lab:sync-deactivations`)**:
  - Các trạng thái hiển thị gồm **Đã khóa**, **Chờ khóa Keycloak**, **Cần xử lý** và **Chưa cấp tài khoản**. Khi Keycloak gián đoạn, ứng dụng vẫn chặn đăng nhập tức thì. Máy chủ Next.js có cấu hình Keycloak quét công việc mỗi 30 giây và thử lại theo khoảng chờ tăng dần. Công việc đang xử lý được nhận lại sau 2 phút nếu tiến trình trước dừng giữa chừng.
  - Admin có thể bấm **Thử khóa lại Keycloak** hoặc chạy một lượt quét bằng `npm run lab:sync-deactivations`. Lệnh thử lại giữ nguyên lượt đang chạy. Nếu Keycloak đã vô hiệu hóa tài khoản nhưng lần thu hồi phiên bị lỗi, lượt tiếp theo tiếp tục thu hồi phiên.
  - Sau khi áp dụng migration `015-archive-profile-account-scope`, chạy `npm run db:provision` để cấp quyền cho hàm lưu trữ gắn với đúng hồ sơ.
