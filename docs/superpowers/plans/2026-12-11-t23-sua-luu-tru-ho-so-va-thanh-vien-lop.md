# Kế hoạch T23 — Sửa, lưu trữ hồ sơ và quản lý thành viên lớp

Ngày 11/12/2026. Nền triển khai là nhánh `refactor`, từ tính năng xếp lớp tại commit `3187a62`. Trang thực hiện là **Quản lý học sinh và giáo viên**. Phạm vi thành viên lớp gồm học sinh và giáo viên chủ nhiệm (GVCN) của sáu lớp năm học 2026–2027. [Sổ tay T23](../../operations/t23-student-admission.md) · [Sổ tay xếp lớp](../../operations/class-rosters.md)

## 1. Quy tắc nghiệp vụ

| Thao tác | Nơi thực hiện | Kết quả cần thấy |
| --- | --- | --- |
| **Sửa hồ sơ học sinh** | Danh sách hồ sơ hoặc danh sách lớp | Lưu họ tên, năm sinh, giới tính và email nếu đủ điều kiện. Màn hình lớp hiển thị thông tin mới sau khi lưu. |
| **Sửa hồ sơ giáo viên** | Danh sách hồ sơ hoặc khu vực GVCN | Lưu các trường chung, bằng cấp và môn học. Thẻ GVCN hiển thị họ tên và môn học mới. |
| **Lưu trữ hồ sơ học sinh** | Danh sách hồ sơ | Hồ sơ chuyển sang `archived`, rời danh sách hoạt động và giảm sĩ số nếu đang thuộc lớp. Giữ hồ sơ, ảnh, kết quả học vụ và lịch sử. |
| **Lưu trữ hồ sơ giáo viên** | Danh sách hồ sơ | Giáo viên đang làm GVCN phải có người thay thế ở mỗi lớp đang quản lý trước khi lưu trữ. Giáo viên đã lưu trữ biến mất khỏi danh sách chọn GVCN. |
| **Chuyển lớp học sinh** | Trang lớp, tại dòng học sinh | Chọn lớp đích cùng khối và năm học, xác nhận lớp nguồn và đích. Lớp đích cần có GVCN và còn chỗ. |
| **Đưa học sinh ra khỏi lớp** | Trang lớp, tại dòng học sinh | Chuyển hồ sơ đang hoạt động về nhóm chờ đúng khối, giảm sĩ số một chỗ. Học sinh vẫn đăng nhập được và có thể được xếp lại. |
| **Đổi GVCN** | Trang lớp, khu vực GVCN | Lưu giáo viên thay thế qua luồng phân công hiện có. Mỗi lớp có một GVCN, mỗi giáo viên chủ nhiệm tối đa một lớp trong cùng năm học. |

**Trường khóa.** Mã hồ sơ, loại hồ sơ học sinh hoặc giáo viên, ảnh đại diện đã lưu, năm học và khối giữ ở chế độ chỉ đọc trong form sửa. Lớp cập nhật qua nghiệp vụ xếp lớp. Mật khẩu thuộc luồng tài khoản T23 và quy trình đổi mật khẩu riêng.

**Email.** Cho sửa khi hồ sơ chưa liên kết tài khoản và chưa bắt đầu yêu cầu cấp tài khoản. Chuẩn hóa email và cập nhật giá trị tra cứu duy nhất trong cùng giao dịch. Khi đã liên kết hoặc đang cấp tài khoản, hiển thị email chỉ đọc kèm lý do. Cả hồ sơ đã lưu trữ vẫn giữ mã và email để tránh gộp nhầm danh tính. Họ tên sửa trong hồ sơ học vụ và bảng lớp. Tên danh tính do Keycloak cung cấp có quy trình quản lý riêng.

**Tài khoản khi lưu trữ.** Với tài khoản T23 đã liên kết và xác minh đúng danh tính, chặn truy cập ứng dụng ngay trong giao dịch lưu trữ. Ghi yêu cầu vô hiệu hóa Keycloak để xử lý sau commit. Nếu Keycloak gián đoạn, admin thấy **Chờ khóa Keycloak** và có thể thử lại. Hồ sơ đang cấp tài khoản hoặc có kết quả cấp tài khoản chưa đối soát phải hoàn tất đối soát trước khi lưu trữ. Hồ sơ học vụ chưa cấp tài khoản được lưu trữ ngay. Giữ quyền quản trị hiện hành và chặn thao tác lên chính tài khoản đang đăng nhập hoặc danh tính có quyền quản trị.

**Giới hạn đợt này.** Xử lý từng người. Màn **Đã lưu trữ** hỗ trợ tra cứu chỉ đọc. Khôi phục hồ sơ, xóa vĩnh viễn và phân công giáo viên bộ môn theo lớp thuộc đợt riêng nếu có yêu cầu.

## 2. Trải nghiệm quản trị

1. Từ danh sách hồ sơ, lọc **Học sinh** hoặc **Giáo viên**, rồi chọn **Sửa**. Form hiện trường được sửa và trạng thái tài khoản. Lỗi nhập liệu nằm cạnh trường. Lưu thành công cập nhật hàng hiện tại. Nếu hồ sơ đã đổi ở phiên khác, hiển thị thông báo và cho tải dữ liệu mới mà vẫn giữ bản nháp để đối chiếu.
2. Chọn **Lưu trữ hồ sơ** để xem mã, họ tên, lớp/GVCN hiện tại, ảnh hưởng đến quyền đăng nhập và nhập lý do. Nếu là GVCN, hiện danh sách lớp và đường dẫn **Đổi GVCN**. Sau xác nhận, chuyển hồ sơ sang bộ lọc **Đã lưu trữ** và làm mới sĩ số.
3. Trong tab **Xếp lớp**, mỗi dòng học sinh có **Sửa hồ sơ**, **Chuyển lớp**, **Đưa ra khỏi lớp**. Hộp xác nhận đưa ra khỏi lớp hiện nhóm chờ đích và ghi rõ tài khoản vẫn hoạt động. Cập nhật danh sách, sĩ số, nhóm chờ và lịch sử sau khi thao tác.
4. Khi đổi lớp trên giao diện, ẩn dữ liệu và thao tác của lớp cũ trong lúc tải lớp mới. Hộp xác nhận giữ mã lớp và revision đã xem. Kiểm tra trên desktop và mobile để nút, bảng và hộp thoại dùng được bằng bàn phím và màn hình hẹp.

## 3. Hợp đồng API dự kiến

| Endpoint | Dữ liệu gửi | Kết quả |
| --- | --- | --- |
| `PATCH /api/students/:id` | `expectedRevision` và các trường hồ sơ được phép sửa | Hồ sơ mới. Bản ghi lỗi thời trả `409 CONFLICT`, email trùng trả `409 DUPLICATE_EMAIL`, trường khóa trả lỗi theo từng trường và giữ mã `AVATAR_LOCKED` hiện có. |
| `POST /api/students/:id/archive` | `expectedRevision`, `reason` | Hồ sơ đã lưu trữ và trạng thái khóa tài khoản. GVCN còn phân công hoặc provisioning chưa đối soát trả 409 kèm thông tin để xử lý. |
| `POST /api/students/:id/archive/keycloak-retries` | ID yêu cầu khóa đang chờ hoặc cần xử lý | Đưa yêu cầu cũ vào hàng đợi lại và trả trạng thái hiện tại. |
| `GET /api/students?status=archived` | Bộ lọc hiện có cùng trạng thái mới | Danh sách phân trang chỉ đọc. Mặc định danh sách hồ sơ hiện hành lọc `active`. Rà các nơi gọi hiện có trước khi đổi mặc định. |
| `POST /api/classes/:id/enrollments/:studentId/removals` | `expectedStudentRevision`, `reason` | Hồ sơ đã về nhóm chờ, sĩ số lớp nguồn sau thao tác và một dòng lịch sử. Nếu học sinh đã đổi lớp hoặc revision, trả 409 để tải lại. |
| `POST /api/classes/:id/enrollments` và `PUT /api/classes/:id/homeroom-teacher` | Hợp đồng xếp lớp hiện có | Dùng lại kiểm tra lớp nguồn, revision, sức chứa, GVCN và người thay thế. |

Mọi lệnh ghi yêu cầu phiên `staff` có quyền `students:manage`, kiểm tra CSRF/Origin ở API và xác minh lại quyền khi ghi. Từ chối trường JSON ngoài danh sách cho phép, dữ liệu sai kiểu, mã người không thuộc lớp và lý do trống. Trả lỗi theo cấu trúc hiện tại. Gửi lại yêu cầu sau khi mất phản hồi chỉ được trả kết quả hiện hành hoặc xung đột rõ ràng, tránh tạo thêm thay đổi hoặc nhật ký trùng.

## 4. Trình tự triển khai và nghiệm thu

### A. Sửa hồ sơ từ danh sách

- [x] Tái sử dụng validator T23, thêm hợp đồng cập nhật một phần và triển khai `PATCH` thật. Khóa hàng hồ sơ, so revision, kiểm tra trạng thái cấp tài khoản trước khi sửa email, ghi dữ liệu và sự kiện `profile_updated` trong cùng giao dịch. Lưu danh sách tên trường đã đổi vào nhật ký, tránh sao chép email hoặc dữ liệu nhạy cảm vào log.
- [x] Thêm form quản trị dùng chung cho học sinh và giáo viên. Form giáo viên có bằng cấp, môn học theo bộ quy tắc hiện hành. Kết nối với danh sách hồ sơ và danh sách lớp, trả lỗi từng trường và xử lý revision cũ.
- [x] **Nghiệm thu.** Sửa được hai loại hồ sơ và thấy cập nhật sau khi tải lại. Kiểm email trùng khác hoa thường, trường khóa, hồ sơ cũ thiếu dữ liệu T23 và hai admin cùng sửa. Chạy unit validator và integration T23.

Tệp chính gồm `src/contracts/students.ts`, `src/modules/student-management/application/students.ts`, `src/modules/student-management/infrastructure/postgres.ts`, `src/server/student-management-next-adapter.ts` và workspace hồ sơ.

### B. Đưa học sinh ra khỏi lớp

- [x] Mở rộng module xếp lớp với thao tác về nhóm `CHUA_XEP_10`, `CHUA_XEP_11` hoặc `CHUA_XEP_12` cùng năm học. Lấy khóa lớp nguồn và hàng hồ sơ nhất quán với luồng xếp lớp, đọc lại học sinh đang hoạt động và đúng lớp rồi mới ghi. Nếu nhóm chờ thiếu hoặc đã tắt, rollback và báo lỗi cấu hình.
- [x] Thêm loại sự kiện lịch sử cho thao tác ra khỏi lớp và audit gồm người làm, lý do, thời điểm, lớp nguồn và nhóm chờ. Giữ một nguồn sĩ số từ hồ sơ đang hoạt động. Nối nút quản trị vào trang lớp và dùng lại endpoint xếp lớp cho thao tác chuyển sang lớp khác.
- [x] **Nghiệm thu.** Từ 20/20 đưa một em ra lớp còn 19/20, thêm được một em khác. Học sinh cũ vẫn đăng nhập được và có thể xếp lại. Chuyển hoặc bỏ khỏi lớp đồng thời chỉ cập nhật theo dữ liệu mới nhất. CSV đã xem trước phải báo cũ nếu lớp nguồn hoặc trạng thái liên quan đã đổi. Chạy integration xếp lớp và E2E thao tác thành viên.

Tệp chính gồm `src/contracts/rosters.ts`, `src/modules/student-management/application/rosters.ts`, `src/modules/student-management/infrastructure/rosters-postgres.ts`, route xếp lớp và workspace lớp.

### C. Lưu trữ hồ sơ và chặn truy cập ứng dụng

- [x] Mở rộng audit, quyền DB theo cột và truy vấn danh sách đã lưu trữ bằng migration kế tiếp. Kiểm kê khóa ngoại trên hồ sơ, phân công GVCN, phiếu, kết quả học vụ và nhật ký trước khi ghi. Dùng `status = 'archived'` và tăng revision. Giữ mã lớp cuối để tra cứu và giữ nguyên bản ghi lịch sử.
- [x] Chặn lưu trữ GVCN đang được phân công ở lớp hoạt động, kèm tên lớp. Đối chiếu dưới khóa với luồng phân công để một giáo viên vừa lưu trữ không thể được chọn. Với học sinh đang trong lớp, giải phóng sĩ số trong cùng giao dịch và khóa lớp theo cùng thứ tự với xếp lớp/T23.
- [x] Với tài khoản liên kết, dùng giao diện hẹp của Identity để đổi `users.active`, thu hồi các phiên PostgreSQL và lưu yêu cầu khóa Keycloak trong cùng giao dịch, đồng thời giữ liên kết issuer/subject. Thiết kế quyền thực thi chỉ cho thao tác này. Kiểm tra quyền của actor, trạng thái cấp tài khoản và các trường hợp cấp tài khoản đang chạy. Luồng OIDC hiện có kiểm tra `users.active` khi cấp và dùng phiên nên cần test cả đăng nhập mới và phiên cũ. [Identity store](../../../src/modules/identity/infrastructure/postgres.ts) · [Quyền DB hiện tại](../../../scripts/provision-lab.ts)
- [x] **Nghiệm thu.** Hồ sơ chưa có tài khoản lưu trữ được. Hồ sơ đang làm GVCN bị chặn tới khi đổi người. Hồ sơ đã lưu trữ biến mất khỏi dữ liệu dùng để phân lớp, cấp tài khoản hoặc tạo tác vụ mới theo hồ sơ. Phiên hiện tại và đăng nhập mới của tài khoản liên kết bị chặn trên ứng dụng. Tra cứu hồ sơ cũ vẫn đọc được theo quyền hiện hành.

Phụ thuộc vào cơ chế revision ở A và khóa lớp ở B. Tệp chính gồm các migration sau `013`, store quản lý hồ sơ, interface Identity phù hợp, route lưu trữ và bộ lọc hồ sơ.

### D. Đồng bộ khóa Keycloak và theo dõi trạng thái

- [x] Bổ sung thao tác vô hiệu hóa tài khoản và thu hồi phiên Keycloak theo issuer/subject đã xác minh, dùng lại Keycloak admin adapter. Xử lý yêu cầu đã ghi sau commit qua cơ chế tác vụ định kỳ, có thời hạn gọi và thử lại có giãn cách. Với timeout hoặc mất phản hồi, kiểm tra lại kết quả của từng bước. Một công việc khóa duy nhất cho mỗi lần lưu trữ, tránh lặp audit và thao tác trên realm khác.
- [x] Hiển thị **Đã khóa**, **Chờ khóa Keycloak** và **Cần xử lý** theo kết quả thật. Cho người có quyền thử lại với lỗi có thể phục hồi. Rà cấu hình quyền của tài khoản dịch vụ Keycloak trong lab. Giữ cơ chế đổi mật khẩu lần đầu của các tài khoản đang hoạt động.
- [x] **Nghiệm thu.** Với Keycloak thật, tài khoản lưu trữ bị vô hiệu hóa và phiên liên quan được thu hồi. Khi Keycloak lỗi, ứng dụng vẫn chặn tức thì, yêu cầu đồng bộ vẫn còn và thử lại thành công sau khi dịch vụ phục hồi. Kiểm thử trường hợp thao tác trùng, mất phản hồi và tài khoản chưa đối soát.

Phụ thuộc vào C. Tệp chính gồm port và adapter Keycloak, nơi xử lý yêu cầu đồng bộ, composition root và trạng thái hiển thị trong màn quản trị.

### E. Kiểm thử hồi quy và bàn giao

- [x] Chạy unit, integration xếp lớp/T23/Identity và build. Thêm fixture riêng theo từng lần chạy, gồm hồ sơ cũ, học sinh đủ lớp, giáo viên đang chủ nhiệm và tài khoản Keycloak có phiên còn hiệu lực. Dọn đúng ID đã tạo. Kiểm tra xung đột giữa sửa email và cấp tài khoản, lưu trữ và xếp lớp, lưu trữ giáo viên và phân công GVCN.
- [x] Chạy Playwright trên **desktop** và **mobile**. Chuỗi chính gồm sửa hồ sơ → chuyển lớp → đưa ra khỏi lớp → xếp lại → lưu trữ. Chuỗi giáo viên gồm sửa môn → bị chặn lưu trữ khi còn chủ nhiệm → đổi GVCN → lưu trữ. Kiểm tra hồi quy thêm lẻ, ZIP, ảnh khóa, CSV xếp lớp, sĩ số 20 và đổi mật khẩu lần đầu từ 8 ký tự.
- [x] Đối soát sáu lớp, học sinh trong nhóm chờ, GVCN hiện hành và quyền đăng nhập sau migration trên database test. Cập nhật runbook với cách xử lý xung đột, danh sách đã lưu trữ và tài khoản chờ khóa. Ghi kết quả kiểm thử trước khi mở tính năng.

```powershell
npm test
npm run test:integration
npm run typecheck
npm run lint
npm run build
npm run test:e2e -- tests/e2e/class-rosters.spec.ts tests/e2e/t23-first-login.spec.ts tests/e2e/profile-maintenance.spec.ts --project=desktop --project=mobile
```

`profile-maintenance.spec.ts` là tệp dự kiến thêm ở bước E. Mỗi lát cắt chạy kiểm thử tập trung của nó trước khi gộp vào cổng hồi quy.
