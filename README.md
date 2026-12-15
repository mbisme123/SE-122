# DoAn2 · Trợ lý học vụ THPT

Ứng dụng nghiên cứu Next.js dành cho học sinh và cán bộ THPT Nguyễn Thị Minh Khai,
275 Điện Biên Phủ, phường Xuân Hòa, TP.HCM (chuyển đổi từ bộ Nguyễn Thượng Hiền ngày 10/12/2026). Đã có đăng nhập, quản lý tài liệu, chat RAG có nguồn và kiểm tra ba điều
kiện học vụ lớp 10–11 trên dữ liệu giả lập. Kết quả chỉ để tham khảo, không phải quyết định lên lớp chính thức. Đã có soạn/sửa nháp (T09)
và xem trước/xác nhận gửi phiếu tư vấn nội bộ (T10), phản hồi cán bộ, xác nhận công bố
và sinh viên đóng phiếu (T11) tại `/tickets` và `/api/tickets`.

## Chạy ứng dụng

Cần Node.js 24 LTS (từ 24.15.0, dưới 25) và npm. Tại thư mục dự án:

```powershell
npm ci
npm run dev
```

Mở <http://127.0.0.1:3000>. Trang công khai chạy được khi chưa tạo `.env` và
không cần dịch vụ dữ liệu, khóa API, font tải từ mạng hoặc nhà cung cấp trả phí.

## Lệnh

Kiến trúc Modular Monolith (T01–T11): toàn bộ 5 module nghiệp vụ (`identity`, `knowledge`, `chat`, `academic`, `tickets`) đặt trong `src/modules/` với composition root tại `src/server/composition/`; chi tiết tại [quyết định kiến trúc và ranh giới module](docs/architecture/modular-monolith.md). Chạy `npm run architecture:check` (hoặc `npm run lint`) để kiểm tra ranh giới module, composition root và entry point của `src/app/`.

| Lệnh                             | Công dụng                                               |
| -------------------------------- | ------------------------------------------------------- |
| `npm run dev`                    | Chạy phát triển tại localhost                           |
| `npm run build`                  | Tạo bản production                                      |
| `npm start`                      | Chạy bản production đã build tại localhost              |
| `npm run typecheck`              | Sinh route types và kiểm tra TypeScript strict          |
| `npm run lint`                   | Kiểm tra ESLint / Next.js                               |
| `npm run format`                 | Định dạng các tệp ứng dụng                              |
| `npm run format:check`           | Kiểm tra định dạng                                      |
| `npm test`                       | Kiểm tra nguồn, phạm vi và trạng thái quy tắc bằng Node |
| `npm run test:e2e`               | Kiểm tra Chromium ở desktop và điện thoại               |
| `npm run db:prune-confirmations` | Dọn xác nhận phiếu hết hạn và bản nháp không còn hợp lệ |

Lần đầu chạy E2E: `npx playwright install chromium`. Playwright tự khởi động
máy chủ phát triển nếu chưa có máy chủ tại cổng 3000. Nên dừng máy chủ khác tại
cổng này để kiểm tra đúng bản mã hiện tại.

## Dịch vụ lab tùy chọn

Docker Compose cấu hình PostgreSQL, Keycloak và Chroma. Danh tính/phiên dùng
PostgreSQL và Chroma cho vòng đời tài liệu; embedding và sinh câu trả lời dùng
giao thức OpenAI qua gateway được cấu hình phía server.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
# Đổi mật khẩu admin trong POSTGRES_PASSWORD và hai URL MIGRATION cho khớp.
# Đặt cùng một mật khẩu runtime ngẫu nhiên (ít nhất 16 ký tự) trong hai URL còn lại.
npm run lab:keycloak -- --env-only
docker compose up -d --wait postgres
npm run db:provision
npm run db:provision -- --test
npm run lab:keycloak
docker compose up -d keycloak
npm run test:integration
npm run dev
```

Các biến `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` cấu hình admin lab.
`MIGRATION_DATABASE_URL` dùng cho migration, provision và dọn xác nhận phiếu. `DATABASE_URL` phải dùng
vai trò riêng `doan2_app`, không có quyền tạo bảng hoặc đổi role/trạng thái người dùng.
`db:provision` áp dụng migration có transaction và cấp các quyền cột tối thiểu;
chạy lại không reset dữ liệu. `db:migrate` chỉ áp dụng migration bằng URL admin.
Các lệnh này tự đọc `.env`; ứng dụng chỉ mở pool khi dùng dịch vụ danh tính.
Không đưa `.env` lên Git; mật khẩu mẫu phải thay trước khi chạy.

`db:provision -- --test` chỉ tạo cơ sở dữ liệu localhost `doan2_identity_test`
nếu chưa có; không xóa dữ liệu cũ. `test:integration` bắt buộc hai biến `TEST_*`,
từ chối database khác/host ngoài loopback, chỉ dọn các identity riêng của lượt kiểm tra.
Nếu database chưa sẵn sàng, lệnh thất bại rõ ràng. `npm test` vẫn chạy độc lập dịch vụ.

### Dữ liệu mẫu T23–T26

Sau `npm run db:provision`, chọn một trong hai lệnh sau để khởi tạo năm học 2026–2027 trên PostgreSQL lab cục bộ.

| Lệnh | Dữ liệu tạo |
| --- | --- |
| `npm run lab:seed:teaching` | 12 giáo viên GV001–GV012 và 36 phân công. Mỗi môn có hai giáo viên phụ trách lần lượt nhóm A1 và A2 của ba khối. |
| `npm run lab:seed:teaching -- --with-roster` | Thêm cả 6 phân công chủ nhiệm GV001–GV006 theo thứ tự 10A1 đến 12A2 và 2 học sinh mẫu mỗi lớp (12 học sinh). |

Migration 012 và 016 đã tạo lớp và môn. Có thể chạy lại seed hoặc bổ sung danh sách lớp sau. Nếu trùng hồ sơ, phân công khác mẫu hay vượt sĩ số, giao dịch sẽ hoàn tác. Khi đã có thời khóa biểu hoặc CSV điểm đang xem trước, hãy bổ sung phân công còn thiếu trong giao diện quản lý.

Seed dùng định danh ghi nhật ký bị vô hiệu hóa, không cấp quyền, tạo tài khoản Keycloak, nhập điểm hay công bố lịch. Để dùng màn hình quản lý, cấp quyền theo [hướng dẫn T23](docs/operations/t23-student-admission.md). Lệnh `npm run lab:seed` vẫn dành riêng cho bộ kiểm tra học vụ 2025–2026 trong `eval/fixtures/lab.json`, cần hai danh tính học sinh tương ứng đã đăng nhập.

Sau lần đăng nhập OIDC hợp lệ đầu tiên, cấp cán bộ bằng admin CLI và **đúng cặp
issuer/subject** (không dùng email hoặc role từ nhà cung cấp danh tính):

```powershell
npm run db:provision -- --staff "http://127.0.0.1:8080/realms/doan2-lab" "exact-subject-from-keycloak"
```

Chỉ dùng identity giả lập. Không đưa cookie/token vào URL, log hoặc localStorage.
Handshake hết quyền sử dụng đúng sau 5 phút; bắt đầu đăng nhập sẽ dọn các phiên
đã hết hạn. `npm run db:prune` dọn bằng tài khoản runtime khi lab không có lượt
đăng nhập mới. Không có bộ lập lịch tự động: các hàng hết hạn có thể còn lưu
cho tới lượt đăng nhập hoặc lệnh dọn kế tiếp, dù không thể dùng để xác thực.

`npm run db:prune-confirmations` dùng tài khoản quản trị trong `MIGRATION_DATABASE_URL`.
Lệnh giữ xác nhận chưa tiêu thụ cho hết cửa sổ giới hạn 5 phút kể cả khi token
hết hạn sớm hơn. Sau cửa sổ đó, lệnh dọn xác nhận đã hết hạn cùng nguồn và phụ
thuộc. Lệnh cũng dọn bản nháp AI khi phiên không còn hợp lệ hoặc phiếu không còn
ở đúng trạng thái, phân công và revision.

PostgreSQL `17.11-trixie` mở `127.0.0.1:5432`; Chroma `1.5.3` mở
`127.0.0.1:8000`. Hai cổng chỉ gắn localhost. Dữ liệu lab lưu trong named volumes
`postgres-data` và `chroma-data` thuộc dự án Compose `doan2-lab`, vẫn tồn tại sau
`docker compose down`. Chỉ khi muốn xóa toàn bộ dữ liệu lab có thể dùng
`docker compose down --volumes`; lệnh này không thể khôi phục dữ liệu đã xóa.

## Phạm vi hiện tại

### Embedding và LLM OpenAI (ShopAIKey gateway)

Ngày 26/11/2026, cả hai luồng AI được chuyển từ Gemini sang giao thức chuẩn OpenAI
qua cổng `OPENAI_BASE_URL=https://api.shopaikey.com/v1` với ngân sách **$10** đã nạp:

- **Embedding (T05):** `POST /v1/embeddings`, mặc định model `text-embedding-3-small`
  với `dimensions: 1024` (đơn giá: **$0.02 / 1M input & output tokens** — 78 đ/1M).
- **LLM Generation (T06):** `POST /v1/chat/completions`, model `gpt-6-luna` với
  `store: false` và Structured Outputs JSON schema (đơn giá: **$0.24 / 1M input tokens**
  — 780 đ/1M; **$0.90 / 1M output tokens** — 2.925 đ/1M).

Điền `OPENAI_API_KEY` và `OPENAI_BASE_URL` trong `.env` chỉ trên server.
Index và tìm kiếm cần Internet và quota. Upload chỉ tạo bản nháp; khi lập
chỉ mục, nội dung tài liệu public được gửi tới nhà cung cấp AI bên ngoài.
Tài liệu staff bị chặn index đến khi có phê duyệt chính sách riêng.

Test thường dùng fixture OpenAI loopback và key giả; không cần key thật.
Live smoke chỉ chạy với dữ liệu/collection test riêng, key hợp lệ và phê duyệt
vận hành rõ ràng:

- `npm run lab:knowledge-smoke -- --confirm-live-openai`
- `npm run lab:knowledge-smoke -- --confirm-live-openai --fail-after-index` — cố ý lỗi sau index, exit 1; chỉ đạt mục kiểm chứng cleanup nếu JSON ghi `outcome=controlled_failure_after_index` và `cleanup=true`.
- `npm run lab:chat-smoke -- --confirm-live-openai`

Vector Ollama hoặc Gemini cũ không tương thích và không bị tự động xóa; chỉ
truy xuất các vector khớp đúng `modelId` (`text-embedding-3-small`) và `1024` chiều.

App Router, React server components, TypeScript strict và Tailwind CSS.
Dev/build dùng Webpack được Next.js hỗ trợ vì Turbopack trên môi trường Windows
này gặp lỗi khởi động CSS worker. TypeScript được giữ ở 6.0.3 và ESLint ở 9.39.5
để tương thích các plugin của Next.js; ESLint 9 đã được npm đánh dấu hết hỗ trợ,
cần nâng cấp khi các plugin hỗ trợ ESLint 10.
Kiểu import `@/*` trỏ tới `src/*`; TypeScript bao phủ cả ứng dụng và các test.
Đã có đăng nhập Keycloak thật, phiên opaque PostgreSQL, trang `/account`,
`/api/me` và đăng xuất có CSRF/Origin. Xem [vận hành lab](docs/operations/t03-lab.md)
để lấy tên tài khoản giả lập, lưu ý phiên SSO và khôi phục Docker. Chat RAG B0
đã có tại `/chat`, dùng `gpt-6-luna` qua `/v1/chat/completions` với `store: false`,
nguồn public và dữ liệu giả lập; xem [vận hành chat](docs/operations/t06-chat.md).
Kiểm tra điều kiện học vụ THPT lớp 10–11 (T07/T08) đã có tại `/academic` và
`/api/me/{academic-profile,eligibility-checks}` dành riêng cho tài khoản `student` trên
dữ liệu giả lập (`npm run lab:seed`), dùng `config_key = "openai-academic-explanation-v1"`
(chưa phải cấu hình B0–B3 đóng băng ở T12); xem [vận hành học vụ T08](docs/operations/t08-academic.md)
và `ACADEMIC_REFERENCE_AT`.
Soạn/sửa nháp phiếu tư vấn nội bộ riêng tư (T09) đã có tại `/tickets` và
`/api/tickets`, `/api/tickets/:id`, sử dụng `config_key = "openai-ticket-draft-v1"`
cho gợi ý AI tùy chọn từ các lượt chat và tài liệu công khai được chủ tài khoản chọn;
xem [vận hành phiếu T09](docs/operations/t09-tickets.md).
Quy trình xem trước và xác nhận gửi phiếu nguyên tử (T10) đã có tại
`/api/tickets/:id/{submission-previews,submissions}` (dùng biến cấu hình server
`TICKET_DEFAULT_STAFF_ISSUER` + `TICKET_DEFAULT_STAFF_SUBJECT` hoặc
`TICKET_DEFAULT_STAFF_USER_ID`); xem [vận hành gửi phiếu T10](docs/operations/t10-ticket-submission.md).
Luồng cán bộ soạn/gợi ý AI từ nguồn công khai (`config_key = "openai-ticket-reply-v1"`),
xem trước/công bố phản hồi và học sinh đóng phiếu (T11) đã có tại
`/api/tickets/:id/{reply-drafts,reply-previews,replies,closures}`. Migration `008b`
giữ nguồn gốc theo ID bản nháp và yêu cầu bước xem trước đã commit trước khi
xác nhận. [Vận hành phản hồi và đóng phiếu T11](docs/operations/t11-ticket-replies.md)
Ngày 18/11/2026, Next.js được vá lên 16.4.5; audit production không còn advisory
đã xác định. Các bằng chứng Gemini trước đó được giữ làm lịch sử tại
[bằng chứng smoke Gemini](docs/research/evidence/2026-11-18-t06-gemini-smoke.md).
Không dùng hồ sơ học sinh thật và không đưa ra quyết định lên lớp chính thức của nhà trường.
Vai trò chỉ gồm `student` (học sinh) và `staff` (cán bộ). Đây là bản nghiên cứu,
không phải kênh tư vấn chính thức của nhà trường.

## Nền nguồn tham khảo

[Dữ liệu JSON](data/academic-references.json) là nguồn duy nhất cho danh mục và
ba kiểm tra trên trang server; không tải nguồn bên ngoài trong build/runtime.
[Sổ nguồn CSV](docs/research/source-register.csv) là bản chụp để rà soát.
T01–chuyển đổi ngày 10/12/2026 khóa snapshot gồm 26 hồ sơ và 25 bản gốc kèm checksum tại
[`data/corpus/manifest.json`](data/corpus/manifest.json) cho THPT Nguyễn Thị Minh Khai (16 nguồn trường, 1 nguồn Sở GDĐT TP.HCM, 11 nguồn Bộ/Quốc hội; bản gốc Nguyễn Thượng Hiền ngày 05/11/2026 được lưu đối chiếu tại [2026-11-05-manifest-thpt-nth-archive.json](docs/research/evidence/2026-11-05-manifest-thpt-nth-archive.json)). Bài kiểm tra corpus xác
nhận URL chính thức, quyền lưu bản gốc và checksum. Các cấu hình AI lịch sử
trong snapshot không thay thế quyết định OpenAI hiện hành.
Ba điều kiện lớp 10–11 đã được xác minh cho mô phỏng từ TT22 và hướng dẫn Bộ;
TT89 có hiệu lực 01/12/2026 nên kết quả từ mốc đó phải dùng phiên bản mới. Các
nguồn khác vẫn giữ đúng mức xác minh riêng; `MOET-24-2024` vượt 10 MiB và
`THPT-NTMK-07` là bản scan 0 ký tự nên không nhập T04/T05 nguyên trạng.

Xem [decision log](docs/research/decisions.md), [quy tắc mô phỏng](docs/research/academic-rules.md),
[protocol chưa có kết quả](docs/research/protocol.md) và
[phụ lục THPT](docs/superpowers/specs/2026-10-24-thpt-scope-addendum.md).
Tín chỉ/học phần bắt buộc/chuẩn ngoại ngữ đại học không áp dụng. T07/T08 dùng
mô hình THPT; T24 cần thiết kế riêng. OIDC lab dùng Keycloak cục bộ vì chưa có SSO
trường. Quyết định Ollama embedding và ngân sách cloud 0 VND trước đây là lịch
sử; cấu hình OpenAI hiện hành và cổng chi phí được mô tả ở trên. Hạn nộp bên
ngoài chưa được xác nhận.

Xem [bằng chứng nghiệm thu bổ sung T05.7/T06](docs/research/evidence/2026-12-01-t05-t06-acceptance.md)
và [vận hành tri thức](docs/operations/t05-knowledge.md). Demo M1 tự động và buổi
trình diễn trực tiếp được theo dõi riêng tại [checklist](tasks/todo.md).
