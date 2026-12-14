# Vận hành danh tính lab T03

Chỉ dùng tài khoản giả lập. Keycloak `start-dev` chỉ dành cho máy cục bộ,
không dùng cấu hình này để triển khai công khai. Các cổng PostgreSQL 5432,
Keycloak 8080, ứng dụng 3000 đều gắn `127.0.0.1`; Chroma 8000 chưa dùng.
Keycloak 26.8.1 được ghim digest
`sha256:a78d6b79572168cb25886b80a8b5b8d4ed4390743e3eecb810538683e209dd6b`.

## Thiết lập và kiểm tra

Làm theo thứ tự trong README: tạo `.env` từ mẫu chỉ nếu chưa có, thay thông tin
PostgreSQL, chạy `npm run lab:keycloak -- --env-only` trước Compose. Bước này
chỉ bổ sung cấu hình và bí mật ngẫu nhiên còn thiếu. Sau khi PostgreSQL sẵn sàng,
chạy hai lệnh `db:provision` cho lab/test rồi `npm run lab:keycloak` để tạo
database/user riêng `doan2_keycloak`. Không đổi mật khẩu hiện hữu, không reset
volume/database/realm. `docker compose up -d keycloak` nhập realm lần đầu;
realm đã tồn tại được bỏ qua. Thay JSON không tự cập nhật realm cũ.

`DATABASE_URL` chỉ dùng `doan2_app` bị giới hạn quyền, không dùng thông tin admin
trong runtime. User Keycloak không có quyền kết nối database ứng dụng/test;
user ứng dụng không có quyền kết nối database Keycloak. Không in `.env`,
`docker compose config` đầy đủ, cookie, token hoặc log trình duyệt chứa mật khẩu.

Realm `doan2-lab` có `student1`, `student2`, `staff1`, `staff2`; mật khẩu nằm riêng
trong các biến `LAB_STUDENT1_PASSWORD`, `LAB_STUDENT2_PASSWORD`,
`LAB_STAFF1_PASSWORD`, `LAB_STAFF2_PASSWORD` của `.env`. Không đưa chúng vào ảnh
chụp/báo cáo. Admin cục bộ `lab-admin` dùng `KEYCLOAK_ADMIN_PASSWORD`.
Realm không cho tự đăng ký, direct password grant hoặc wildcard redirect;
client public `doan2-web` dùng S256, callback chính xác
`http://127.0.0.1:3000/auth/callback`. Không yêu cầu bổ sung email cho người dùng
giả lập (tắt hành động `VERIFY_PROFILE`). Không ánh xạ role của IdP vào ứng dụng.

Mọi identity mới có role `student`, kể cả tên đăng nhập `staff1`/`staff2`.
Đăng nhập một lần trước khi cấp cán bộ bằng CLI theo đúng issuer và subject:

```powershell
npm run db:provision -- --staff "http://127.0.0.1:8080/realms/doan2-lab" "58e56aef-bf9e-464f-bf19-f85880452703"
npm run db:provision -- --staff "http://127.0.0.1:8080/realms/doan2-lab" "58e56aef-bf9e-464f-bf19-f85880452704"
```

Hai subject trên là ID cố định trong realm lab. Lệnh từ chối người chưa đăng nhập
hoặc bị vô hiệu; không ghép email/tên. Nếu realm từng được sửa, đối chiếu subject
thực trước khi cấp. E2E tự đăng nhập và cấp đúng hai identity này bằng CLI.

```powershell
npm test
npm run test:integration
npm run test:e2e -- --workers=1
npm run typecheck
npm run lint
npm run format:check
npm run build
```

E2E cần lab Keycloak thật đang chạy; không có endpoint đăng nhập giả trong app.
Test IdP ký RSA chỉ chạy bên trong tiến trình kiểm thử. Trace auth bị tắt để
tránh ghi mật khẩu/cookie; ảnh chụp tài khoản chỉ có tên giả lập/vai trò.
E2E kiểm tra hai học sinh/hai cán bộ, đối chiếu DB, rotation, replay, CSRF/Origin,
đăng xuất và cookie cũ trả 401. Integration PostgreSQL kiểm expiry/race/role isolation.

## Phiên và lỗi

Nâng cấp từ bản T03 đầu: chạy `npm run db:provision` để áp dụng migration tiến
`001b-identity-claims` và quyền cột runtime mới; không xóa/reset dữ liệu hoặc sửa
migration001 đã áp dụng. `npm run test:integration` dùng điều kiện server React
chính thức để kiểm adapter server-only trong Node và chạy các tệp nối tiếp vì
các kiểm tra dùng chung database lab riêng cùng tác vụ dọn phiên hết hạn.
Handshake được đánh dấu đã nhận một lần và giữ hàng có thể thu hồi trong lúc
trao đổi mã; hoàn tất khóa/chuyển chính hàng đó, đổi token cookie và xóa state/
nonce/verifier. Hash handshake ban đầu còn liên kết để logout hủy được cả phiên
vừa tạo khi callback hoàn tất đồng thời. Không giữ transaction qua cuộc gọi IdP.
Outage HTTP5xx/429 hoặc lỗi mạng của IdP trả503; state/nonce/chữ ký sai vẫn từ chối400.

Mở `/account`, chọn Đăng nhập để đến trang Keycloak chuẩn. Đăng xuất chỉ xóa phiên
ứng dụng này; phiên SSO Keycloak có thể còn. Mỗi yêu cầu đăng nhập gửi
`prompt=login` để hiện lại biểu mẫu xác thực. Nếu Keycloak giữ tên tài khoản cũ,
chọn **Restart login** để nhập tài khoản khác trong cùng cửa sổ.
Không hứa đăng xuất toàn bộ SSO. Cookie HttpOnly/SameSite=Lax; Secure
khi APP_URL là HTTPS. Phiên có giới hạn 8 giờ/idle 30 phút; handshake 5 phút,
dùng một lần. CSRF HMAC gắn hash phiên; đổi AUTH_CSRF_SECRET làm CSRF cũ hết hiệu lực.

Origin/callback lấy từ APP_URL cố định, không tin Host/X-Forwarded. HTTP chỉ cho
loopback khi bật rõ AUTH_ALLOW_LOOPBACK_HTTP=true và cả APP_URL/OIDC_ISSUER đều
loopback; metadata và mọi request HTTP của thư viện cũng phải qua kiểm tra này.
Ngoài lab dùng HTTPS, tắt ngoại lệ và đăng ký callback chính xác. Không có API
hoặc IdP calls khi build trang công khai. `/account` và phản hồi danh tính không cache.
Mất DB/IdP trả lỗi chung an toàn; không in lỗi gốc có thông tin nhạy cảm.

## Ghi chú khôi phục Docker ngày 24/10/2026

Docker Desktop từng không khởi động vì socket Windows AF_UNIX cũ không truy cập
được. Chỉ thư mục runtime đã được đổi tên có thể khôi phục, không xóa đĩa dữ liệu,
volume, settings hoặc WSL. Engine Linux đã được xác minh ở phiên bản 29.4.1.
Các thư mục giữ lại nguyên trạng:

- `C:\Users\solok\AppData\Local\Docker\run.stale-20261024-152817`
- `C:\Users\solok\AppData\Local\Docker\run.stale-20261024-152946`
- `C:\Users\solok\AppData\Local\docker-secrets-engine.stale-20261024-152946`

Không tự xóa các đường dẫn này. Bình thường không cần rollback runtime tạm; nếu
được yêu cầu, dừng Docker, giữ riêng thư mục runtime mới dưới tên duy nhất rồi
đổi tên bản giữ lại về đúng tên cũ. Không ghi đè/merge runtime đang hoạt động.
Lỗi socket có thể tái diễn sau stop/crash; không suy ra cần factory reset hoặc
xóa dữ liệu. Chứng cứ upstream: [Docker Desktop issue 460](https://github.com/docker/desktop-feedback/issues/460).
Chi tiết lịch sử nằm trong `.superpowers/sdd/2026-10-24-t03-oidc-sessions/infra-report.md`.

## Tài liệu thư viện

[openid-client discovery](https://github.com/panva/openid-client/blob/main/docs/functions/discovery.md),
[kiểm chữ ký ID token](https://github.com/panva/openid-client/blob/main/docs/functions/enableNonRepudiationChecks.md),
[AuthorizationCodeGrantChecks](https://github.com/panva/openid-client/blob/main/docs/interfaces/AuthorizationCodeGrantChecks.md),
[Keycloak realm import](https://www.keycloak.org/server/importExport),
[Keycloak containers](https://www.keycloak.org/server/containers).
Khóa chính xác openid-client 6.8.8, bật enableNonRepudiationChecks, bắt buộc
state/nonce/S256 và ID token; không lưu access/refresh token.

## Xác nhận hoàn thành ngày 24/10/2026

T03 đã qua rà soát độc lập từng phần và toàn bộ, không còn phát hiện bắt buộc sửa.
Commit cuối của mã ứng dụng: `7253702`.

- Unit: 8/8; PostgreSQL/HTTP: 20/20 sau sửa cạnh tranh callback/logout.
- Adapter sau chỉnh phản hồi cuối: 10/10, gồm tài khoản vô hiệu bị từ chối400, lỗi nhà cung cấp503 và chuyển hướng thành công302.
- Keycloak thật: bốn tài khoản giả lập, đối chiếu role/subject trong DB, CSRF/Origin, replay, đổi cookie và đăng xuất; desktop smoke1/1 sau sửa cuối.
- Trước các chỉnh backend cuối, toàn bộ public/auth desktop/mobile đạt6/6; phần auth desktop/mobile đạt2/2. Giao diện công khai và mobile không đổi sau đó.
- Typecheck, lint, định dạng và production build đều đạt; không gọi DB/IdP khi build. Trang nguồn vẫn static, account/API/auth dynamic.

Các quyết định điều phối: tiếp tục checkout/nhánh hiện tại để giữ nguyên thư mục người dùng (nếu cần cách ly thêm sẽ phải tạo worktree sau); chia T03 thành hai phần nối tiếp để rà soát trước khi tích hợp (thêm một lượt review); chỉ dùng Keycloak cục bộ như người dùng xác nhận (SSO trường/triển khai công khai còn là việc sau); dùng PowerShell cho hồ sơ điều phối vì Git Bash bị môi trường chặn (khác lệnh trợ giúp, cùng nội dung bàn giao); sửa hợp đồng hoàn tất đăng nhập để bắt buộc pending proof và thêm migration001b nhằm thu hồi được callback đồng thời (cần cập nhật callers/test, giữ dữ liệu hiện hữu).

T01 vẫn còn phần nguồn/bản gốc/quyền sử dụng/LLM/ngân sách. T04 và các module sau chưa triển khai. Đăng xuất chỉ kết thúc phiên ứng dụng này; phiên SSO Keycloak có thể còn. Cấu hình lab không thay thế cấu hình triển khai công khai.
