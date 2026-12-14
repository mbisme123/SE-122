# Modular Monolith và Ports & Adapters — T01–T09

## Phạm vi đã được chấp thuận

Phạm vi thực hiện hiện tại chỉ gồm bước 1–2 theo điều chỉnh của người dùng: chốt ranh giới/chiều phụ thuộc/transaction và thiết lập cấu trúc/composition root/kiểm tra import. Thứ tự chuyển nghiệp vụ về sau là Academic → Knowledge → Chat → Tickets → Identity; chưa thực hiện trong đợt này. Giữ nguyên hành vi, URL/DTO, schema/migrations, corpus, oracle, quyền, ngân sách AI và cấu hình thực nghiệm B0. Không triển khai T10–T11 hoặc B1–B3. Thực hiện trong checkout hiện có; không đưa `debug.log` hoặc thay đổi tự sinh `next-env.d.ts` vào đợt refactor.

## Lựa chọn

Giữ một ứng dụng Next.js, một PostgreSQL và các dịch vụ hiện hành. Chia mã máy chủ thành `academic`, `knowledge`, `chat`, `tickets`, `identity`. Mỗi module có application service, các port có tên nghiệp vụ và adapter hạ tầng. Domain thuần được tách khi có quy tắc thật (engine học vụ, kiểm tra nguồn và trạng thái); không tạo class/rỗng cho đủ tầng. Microservices làm tăng vận hành và giao dịch phân tán mà phạm vi lab không cần. Chỉ chuyển thư mục sẽ không giải quyết việc nghiệp vụ phụ thuộc SQL/provider nên chưa đủ.

## Ranh giới

- `src/app` và HTTP adapters tiếp nhận request, xác thực, kiểm tra Origin/CSRF, ánh xạ lỗi; gọi API công khai của module.
- `src/contracts` giữ DTO/validation chia sẻ an toàn với trình duyệt.
- `src/modules/*/application` điều phối nghiệp vụ bằng các port; không import `pg`, Next.js, adapter cụ thể, không tự đọc biến môi trường hoặc tạo pool/provider.
- `src/modules/*/domain` chứa tính toán/quy tắc không I/O, không phụ thuộc application/hạ tầng.
- `src/modules/*/ports` định nghĩa thao tác dữ liệu/phụ thuộc theo nghiệp vụ và kết quả có kiểu. Không cung cấp `query(sql)` cho application.
- `src/modules/*/infrastructure` thực thi SQL/provider. PostgreSQL adapter có thể phối hợp đọc dữ liệu liên quan khi cần snapshot/khóa cùng transaction; các truy vấn cross-module phải đi qua giao diện đọc được module sở hữu cung cấp, truyền executor chỉ bên hạ tầng.
- `src/server/composition` giữ các factory nối phụ thuộc mặc định cho Academic, Knowledge, Chat và Tickets hiện hành. Các factory chỉ import kiểu từ service để tránh vòng phụ thuộc runtime. Identity sẽ có composition riêng khi được chuyển ở bước sau, không tạo factory chưa có người dùng.
- `src/server` tiếp tục chứa nghiệp vụ và SQL hiện hành trong giai đoạn nền tảng. Các quy tắc tầng bên trên được áp dụng cho mã chuyển vào `src/modules`; chưa tuyên bố mã legacy tuân thủ đầy đủ Ports & Adapters. `src/modules/manifest.ts` là danh mục và đồ thị phụ thuộc được checker sử dụng, không phải các module nghiệp vụ đã chuyển xong.
- Cấu hình deployment được đọc ở composition root, truyền vào service. Test có thể nối port giả mà không khởi tạo phụ thuộc thật.

## Giao dịch và tính nguyên tử

Các port lưu trữ có phiên làm việc gắn một kết nối; application điều phối begin/commit/rollback/release qua thao tác có kiểu. Adapter giữ nguyên isolation, thứ tự truy vấn, khóa hàng/advisory lock, timeout, release/destroy khi rollback/unlock lỗi. Mọi ghi phiếu–nguồn–sự kiện cùng một phiên; repository không tự commit. Không gọi AI khi đang giữ kết nối nếu luồng hiện hành đã giải phóng nó. Giữ nguyên tái kiểm tra nguồn sau AI và dấu vết nguồn bị ẩn.

## Pattern có mục đích

Service Layer cho ca sử dụng; Repository/adapter cho SQL thực; Adapter cho OpenAI, Chroma, file, OIDC; dependency injection bằng object/hàm, không thêm framework. Giữ máy trạng thái hiện hành và trigger DB; không thêm State class cho từng trạng thái. B0 tiếp tục là triển khai hiện tại; điểm thay thế provider/retrieval phục vụ mở rộng Strategy sau này.

## Tiêu chí nghiệm thu bước 1–2

Kiểm tra tĩnh chặn import ngược tầng, deep import module khác, SQL/`pg`/cấu hình môi trường trong application/domain/ports và SQL trong composition root. Test chứng minh boundary checker bắt vi phạm, composition giữ dependency injection và lazy storage/AI. Unit, integration, E2E, typecheck, lint, format và build đều đạt. Các test về quyền, race/rollback, nguồn thu hồi và 18 oracle vẫn kiểm chứng hành vi thật. Tài liệu phân biệt rõ cấu trúc nền tảng đang có với cấu trúc module đích; lịch sử T01–T09 được giữ nguyên. Chuyển nghiệp vụ và tách repository thuộc bước 3 trở đi.
