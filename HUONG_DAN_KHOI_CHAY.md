# Hướng dẫn khởi chạy đồ án DoAn2

Hướng dẫn chạy môi trường nghiên cứu cục bộ trên **Windows + PowerShell**.
Thực hiện các lệnh tại thư mục gốc dự án, nơi có `package.json` và `compose.yaml`.

## 1. Phần mềm cần có

| Phần mềm       | Yêu cầu                                    |
| -------------- | ------------------------------------------ |
| Node.js        | Từ **24.15.0**, dưới **25**, kèm npm       |
| Docker Desktop | Đang chạy, sử dụng Linux containers        |
| Git            | Cần nếu tải/cập nhật dự án qua Git         |
| pgAdmin 4      | Không bắt buộc; dùng khi muốn xem database |

Kiểm tra trong PowerShell:

```powershell
node --version
npm --version
docker --version
docker compose version
docker info
```

Các dịch vụ dùng địa chỉ cục bộ:

| Dịch vụ         | Địa chỉ               | Chức năng                               |
| --------------- | --------------------- | --------------------------------------- |
| Website Next.js | http://127.0.0.1:3000 | Giao diện ứng dụng                      |
| PostgreSQL      | 127.0.0.1:5432        | Tài khoản, phiên, tài liệu và hội thoại |
| Keycloak        | http://127.0.0.1:8080 | Đăng nhập                               |
| Chroma          | http://127.0.0.1:8000 | Lưu và tìm kiếm vector tài liệu         |

Dùng **127.0.0.1** khi mở website, thống nhất với cấu hình callback Keycloak.

## 2. Cài đặt lần đầu

### Bước 1 — Mở dự án và cài thư viện

Mở terminal trong thư mục dự án, hoặc chuyển vào thư mục bằng đường dẫn thực tế:

```powershell
Set-Location 'C:\duong-dan\DoAn2'
npm ci
```

### Bước 2 — Tạo và chỉnh file `.env`

Chỉ sao chép khi chưa có `.env`, tránh ghi đè cấu hình đang dùng:

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Sửa các dòng dưới đây. Các giá trị `YOUR_...` là chỗ điền thông tin, cần thay
trước khi chạy:

```dotenv
POSTGRES_DB=doan2_lab
POSTGRES_USER=doan2_lab
POSTGRES_PASSWORD=YOUR_POSTGRES_PASSWORD
POSTGRES_HOST_PORT=5432

MIGRATION_DATABASE_URL=postgresql://doan2_lab:YOUR_POSTGRES_PASSWORD@127.0.0.1:5432/doan2_lab
DATABASE_URL=postgresql://doan2_app:YOUR_RUNTIME_PASSWORD_16_PLUS@127.0.0.1:5432/doan2_lab

TEST_MIGRATION_DATABASE_URL=postgresql://doan2_lab:YOUR_POSTGRES_PASSWORD@127.0.0.1:5432/doan2_identity_test
TEST_DATABASE_URL=postgresql://doan2_app:YOUR_RUNTIME_PASSWORD_16_PLUS@127.0.0.1:5432/doan2_identity_test

CHROMA_URL=http://127.0.0.1:8000
CHROMA_COLLECTION=doan2-knowledge

OPENAI_BASE_URL=https://api.shopaikey.com/v1
OPENAI_API_KEY=YOUR_API_KEY
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
OPENAI_GENERATION_MODEL=gpt-6-luna

DOCUMENT_STORAGE_ROOT="C:/duong-dan/DoAn2/.data/private-documents"
```

Các điểm cần khớp:

- Mật khẩu `POSTGRES_PASSWORD` phải giống mật khẩu trong **hai URL migration**.
- Mật khẩu của `doan2_app` phải giống nhau trong **hai URL runtime**, tối thiểu
  16 ký tự và khác mật khẩu admin. Có thể sinh chuỗi hex ngẫu nhiên bằng lệnh
  dưới đây; chạy riêng một lần cho mỗi mật khẩu cần tạo:

  ```powershell
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  ```

- `DOCUMENT_STORAGE_ROOT` phải là đường dẫn tuyệt đối thực tế, nằm ngoài
  `public`. Có thể đặt trong `.data/private-documents` của dự án; `.data` đã
  được Git bỏ qua. Giữ dấu ngoặc kép nếu đường dẫn có khoảng trắng.
- API key cần hợp lệ và còn quota/số dư để lập chỉ mục và sinh câu trả lời.
  Có thể để key trống khi chỉ kiểm tra trang công khai, đăng nhập và quản lý
  bản nháp. Không dùng nguyên chuỗi `YOUR_API_KEY` làm khóa thật.
- Không đưa `.env` vào Git hoặc chia sẻ khóa/mật khẩu trong báo cáo.

### Bước 3 — Sinh cấu hình đăng nhập lab

```powershell
npm run lab:keycloak -- --env-only
```

Lệnh bổ sung cấu hình đăng nhập và sinh bí mật còn thiếu vào `.env`, gồm mật
khẩu tài khoản lab. Không thêm sẵn các biến bí mật với giá trị rỗng: script
giữ nguyên các biến đã tồn tại.

### Bước 4 — Khởi động PostgreSQL và chuẩn bị database

Mở Docker Desktop trước, sau đó chạy:

```powershell
docker compose up -d --wait postgres
npm run db:provision
```

`db:provision` áp dụng migration và cấp quyền cho `doan2_app`; không chỉ dành
cho bảng đăng nhập. Cần hoàn tất bước này để có các bảng hội thoại/tài liệu.
Nếu lệnh báo lỗi, xử lý lỗi trước khi chuyển bước tiếp theo.

### Bước 5 — Khởi động Keycloak và Chroma

```powershell
npm run lab:keycloak
docker compose up -d keycloak chroma
docker compose ps
```

Chờ Keycloak khởi động xong. Có thể kiểm tra metadata tại:

<http://127.0.0.1:8080/realms/doan2-lab/.well-known/openid-configuration>

Trang trả JSON nghĩa là realm đã sẵn sàng. Nếu chưa sẵn sàng, xem:

```powershell
docker compose logs --tail 80 keycloak
```

### Bước 6 — Chạy website

```powershell
npm run dev
```

Giữ terminal này mở. Truy cập:

- Trang chủ: <http://127.0.0.1:3000>
- Tài khoản: <http://127.0.0.1:3000/account>
- Hỏi đáp: <http://127.0.0.1:3000/chat>
- Quản lý tài liệu: <http://127.0.0.1:3000/documents> — cần quyền cán bộ.

## 3. Tài khoản đăng nhập và cấp quyền cán bộ

Mở file `.env` để lấy mật khẩu của máy đang chạy:

| Tên đăng nhập | Biến chứa mật khẩu        | Mục đích                     |
| ------------- | ------------------------- | ---------------------------- |
| `student1`    | `LAB_STUDENT1_PASSWORD`   | Học sinh giả lập 1           |
| `student2`    | `LAB_STUDENT2_PASSWORD`   | Học sinh giả lập 2           |
| `staff1`      | `LAB_STAFF1_PASSWORD`     | Tài khoản dự kiến cấp cán bộ |
| `staff2`      | `LAB_STAFF2_PASSWORD`     | Tài khoản dự kiến cấp cán bộ |
| `lab-admin`   | `KEYCLOAK_ADMIN_PASSWORD` | Quản trị Keycloak            |

Admin Keycloak đăng nhập tại <http://127.0.0.1:8080/admin/>. Đây là tài khoản
quản trị dịch vụ đăng nhập, khác tài khoản cán bộ của website.

**Cấp quyền cán bộ cho website:**

1. Đăng nhập website bằng `staff1` ít nhất một lần để tạo identity trong database.
2. Mở terminal thứ hai tại thư mục dự án, chạy:

   ```powershell
   npm run db:provision -- --staff "http://127.0.0.1:8080/realms/doan2-lab" "58e56aef-bf9e-464f-bf19-f85880452703"
   ```

3. Tải lại trang Tài khoản; vai trò phải hiển thị **Cán bộ**.

Nếu cần cấp quyền cho `staff2`, đăng nhập tài khoản đó một lần rồi chạy:

```powershell
npm run db:provision -- --staff "http://127.0.0.1:8080/realms/doan2-lab" "58e56aef-bf9e-464f-bf19-f85880452704"
```

Các subject trên thuộc realm mẫu đi kèm dự án. Nếu đã tạo lại/sửa người dùng
trong Keycloak, phải đối chiếu ID thực tế trước khi cấp quyền. Tên đăng nhập
`staff1` tự nó không cấp quyền; mọi identity mới mặc định là học sinh.

Để đổi người dùng: **Đăng xuất → Đăng nhập**. Nếu Keycloak vẫn hiện tên cũ,
chọn **Restart login** rồi nhập tài khoản khác.

## 4. Chuẩn bị tài liệu để sử dụng RAG

Danh mục nguồn ở trang chủ không tự động trở thành tài liệu trong Chroma.
Cần nhập và phát hành tài liệu:

1. Đăng nhập bằng tài khoản có quyền **Cán bộ**.
2. Mở trang **Quản lý tài liệu**.
3. Điền metadata và chọn tệp PDF có lớp văn bản hoặc TXT, tối đa **10 MiB**.
4. Với tài liệu được phép dùng cho RAG, chọn quyền **Mọi người đã đăng nhập**.
5. Chọn **Tạo bản nháp → Lập chỉ mục → Phát hành**.
6. Mở **Hỏi đáp → Hội thoại mới**, sau đó đặt câu hỏi liên quan tài liệu.

Lập chỉ mục cần PostgreSQL, Chroma, kho tệp và cấu hình embedding hoạt động.
Sinh câu trả lời cần thêm cấu hình generation hợp lệ. Tài liệu chỉ dành cho
cán bộ hiện bị chặn lập chỉ mục tới dịch vụ AI bên ngoài. Chỉ dùng dữ liệu
giả lập và tài liệu công khai được phép sử dụng.

## 5. Khởi chạy những lần sau

Nếu máy đã được cài đặt, giữ nguyên `.env` và dữ liệu Docker:

```powershell
docker compose up -d --wait postgres
docker compose up -d keycloak chroma
npm run dev
```

Sau khi cập nhật mã có migration/quyền database mới, dừng website rồi chạy
`npm run db:provision` trước khi mở lại. Chạy `npm ci` khi cần đồng bộ thư viện
theo `package-lock.json`. Không cần sinh lại mật khẩu mỗi lần khởi động.

## 6. Dữ liệu học vụ và kiểm thử — tùy chọn

### Nạp hồ sơ học sinh giả lập

Đăng nhập website bằng **student1 và student2 ít nhất một lần** trước khi chạy:

```powershell
npm run lab:seed
```

Lệnh nạp fixture học vụ, không nhập tài liệu RAG. Chạy lại dữ liệu giống nhau
không tạo thêm bản sao; nếu có xung đột, script dừng để tránh ghi đè.

### Chuẩn bị database kiểm thử và chạy kiểm tra

```powershell
npm run db:provision -- --test
npm test
npm run test:integration
npm run typecheck
npm run lint
```

Integration dùng database riêng `doan2_identity_test`. Không đổi các biến
`TEST_*` sang database lab đang sử dụng.

Kiểm thử trình duyệt:

```powershell
npx playwright install chromium
npm run test:e2e
```

Dừng `npm run dev` và tiến trình khác đang chiếm cổng **3000/11435** trước khi
chạy E2E: cấu hình hiện tại tự khởi động server mới và không tái sử dụng server
cũ. PostgreSQL, Keycloak và Chroma vẫn cần chạy. Provider AI trong E2E dùng
fixture; không cần chạy live smoke để kiểm tra giao diện thông thường.

## 7. Xem database bằng pgAdmin 4

Chọn **Servers → Register → Server**. Đặt tên tùy ý, rồi nhập tab **Connection**:

| Trường               | Giá trị                                            |
| -------------------- | -------------------------------------------------- |
| Host name/address    | `127.0.0.1`                                        |
| Port                 | `POSTGRES_HOST_PORT` trong `.env`, mặc định `5432` |
| Maintenance database | `doan2_lab`                                        |
| Username             | Giá trị `POSTGRES_USER`                            |
| Password             | Giá trị `POSTGRES_PASSWORD`                        |

Sau khi lưu, mở **Databases → doan2_lab → Schemas → public → Tables**.
Nhấp phải bảng → **View/Edit Data → All Rows** để xem dữ liệu. Các bảng thường
dùng: `users`, `documents`, `document_versions`, `chunks`, `chat_conversations`
và `chat_messages`.

## 8. Lỗi thường gặp

| Hiện tượng                                             | Cách kiểm tra/xử lý                                                                                                                                      |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Không kết nối được Docker                              | Mở Docker Desktop, chờ engine sẵn sàng rồi chạy lại `docker info`.                                                                                       |
| PostgreSQL không khởi động vì trùng cổng               | Đổi `POSTGRES_HOST_PORT` và cổng trong cả bốn URL database cho khớp.                                                                                     |
| Website tự chuyển sang cổng 3001                       | Cổng 3000 đang bị chiếm. Dừng server cũ và chạy lại ở 3000 vì callback đã đăng ký đúng cổng này.                                                         |
| Đăng nhập báo không kết nối được                       | Kiểm tra Keycloak đã sẵn sàng, realm `doan2-lab` tồn tại và đang mở website bằng `127.0.0.1:3000`.                                                       |
| `staff1` vẫn có vai trò Học sinh                       | Đăng nhập một lần, chạy lệnh cấp quyền theo đúng issuer/subject ở mục 3 rồi tải lại trang.                                                               |
| Chưa thể tải hội thoại                                 | Kiểm tra PostgreSQL; chạy `npm run db:provision` để đồng bộ schema và quyền chat trên database lab.                                                      |
| Chưa thể tải tài liệu                                  | Kiểm tra database, quyền cán bộ và migration; xem thêm `docs/operations/ui-data-loading.md`.                                                             |
| Tạo bản nháp thất bại                                  | Kiểm tra đường dẫn `DOCUMENT_STORAGE_ROOT` thực tế, quyền ghi thư mục, metadata và giới hạn tệp.                                                         |
| Không lập chỉ mục được                                 | Kiểm tra Chroma, API key/quota, model embedding và quyền tài liệu. Tài liệu `staff` chưa được phép lập chỉ mục.                                          |
| Chat báo thiếu căn cứ                                  | Kiểm tra đã nhập, lập chỉ mục và phát hành tài liệu public có nội dung liên quan; bản nháp chưa được truy xuất.                                          |
| Đổi mật khẩu trong `.env` nhưng đăng nhập vẫn thất bại | Database/realm đã tạo không tự đổi mật khẩu theo `.env`. Dùng đúng mật khẩu hiện hữu hoặc cập nhật dịch vụ có chủ đích. Không xóa volume để thử sửa lỗi. |
| Sửa cấu hình/giao diện nhưng chưa thấy thay đổi        | Khởi động lại server sau khi sửa `.env`; dùng `Ctrl + F5` để tải lại trình duyệt.                                                                        |

## 9. Dừng ứng dụng

Tại terminal chạy website, bấm **Ctrl + C**. Dừng các container bằng:

```powershell
docker compose stop
```

PostgreSQL và Chroma giữ dữ liệu trong Docker volumes; tệp gốc nằm ở
`DOCUMENT_STORAGE_ROOT`. Giữ nguyên cả kho tệp và volumes để lần sau tiếp tục
sử dụng. Không dùng `docker compose down --volumes` khi cần giữ dữ liệu.

Nếu cần chạy bản production cục bộ, dừng server phát triển rồi chạy:

```powershell
npm run build
npm start
```

Các dịch vụ và `.env` vẫn phải sẵn sàng. Cấu hình Keycloak `start-dev` trong
Compose chỉ phục vụ lab cục bộ, chưa phải cấu hình triển khai công khai.
