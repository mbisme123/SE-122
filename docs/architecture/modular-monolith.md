# Modular Monolith — quyết định và nền tảng bước 1–2

Ngày: 02/12/2026. Phạm vi: T01–T09, chỉ thiết lập nền tảng theo yêu cầu hiện tại. Tài liệu này cập nhật cách tổ chức mã trong mục 14.2 của thiết kế ban đầu; các quy định nghiệp vụ, dữ liệu, riêng tư và ngân sách AI vẫn giữ nguyên.

## Ranh giới và quyền sở hữu

| Module đích | Sở hữu nghiệp vụ/dữ liệu | Phụ thuộc application được phép |
|---|---|---|
| Identity | Người dùng, phiên, quyền, handshake | Không module khác |
| Knowledge | Tài liệu, phiên bản, chunks, index, nguồn | Identity |
| Chat | Hội thoại, lượt hỏi, tin nhắn, citation | Identity, Knowledge |
| Academic | Chọn hồ sơ/quy tắc, kiểm tra học vụ, giải thích | Identity, Knowledge |
| Tickets | Phiếu, nguồn đính kèm/phụ thuộc, sự kiện | Identity, Knowledge, Chat |

DTO/validation an toàn cho trình duyệt tiếp tục ở `src/contracts`. Pool DB, JSON reader và các công cụ thực sự dùng chung tiếp tục ở `src/server`; không tạo một module `shared` để chứa tùy ý nghiệp vụ. Evaluation/worker được bổ sung khi triển khai tác vụ thực nghiệm, chưa có module rỗng.

```mermaid
flowchart LR
  HTTP[Next.js HTTP / Server pages] --> APP[Application service]
  APP --> DOMAIN[Domain rules]
  APP --> PORT[Ports]
  INFRA[PostgreSQL / AI / Chroma / File adapters] -. triển khai .-> PORT
  ROOT[Composition roots] --> APP
  ROOT --> INFRA
```

Đây là hướng phụ thuộc mã nguồn đích, không phải sơ đồ mô tả rằng toàn bộ mã hiện tại đã chuyển xong. Composition root được quyền biết triển khai cụ thể; application/domain/ports của module không biết root hoặc adapter.

## Đã có trong bước nền tảng

- `src/modules/manifest.ts`: đồ thị phụ thuộc có kiểm chứng, chưa chứa nghiệp vụ chuyển đổi.
- `src/server/composition/{academic,knowledge,chat,tickets}.ts`: nơi nối pool/provider/retrieval/permit/clock mặc định cho các service đang có.
- Factory Knowledge giữ storage/embedding/vector lazy; xem metadata không buộc phải có storage hoặc khóa AI. Factory Tickets và Academic giữ provider lazy, shared permit và shared in-flight set như cũ. Chat giữ thời điểm khởi tạo provider như luồng hiện hành.
- Service cũ vẫn là entry point, nhận tham số dependency injection như trước. Composition chỉ import kiểu service khi cần; không import ngược runtime service do chính nó cấu hình.
- `npm run architecture:check`, tự chạy trong `npm run lint`, kiểm tra mọi file `.ts/.tsx` trong module và composition root. Unit test thử cả mã hợp lệ và vi phạm, đồng thời quét mã đang có.

## Phạm vi refactor T01–T06

- T01–T02 giữ nguyên dữ liệu và chức năng nền. Checker mở rộng kiểm tra điểm vào Next.js, alias, import tương đối và import kiểu.
- T03 chuyển xác thực và phiên vào `src/modules/identity`, nối PostgreSQL và OIDC qua `src/server/composition/identity.ts`. Next.js tiếp tục xử lý cookie, Origin và CSRF ở biên HTTP.
- T04–T05 chuyển tài liệu, lập chỉ mục và truy xuất vào module Knowledge. T06 chuyển hội thoại, truy xuất theo quyền và sinh câu trả lời vào module Chat.
- Checker giữ ngoại lệ cho điểm vào dùng service hiện hành của Academic và Tickets.


## Transaction và tương tác giữa module

Application service chịu trách nhiệm ranh giới nghiệp vụ. Port lưu trữ của module khi được thiết kế phải hỗ trợ phiên làm việc; PostgreSQL adapter giữ một `PoolClient` trong suốt phiên đó. Repository không tự mở connection/commit cho mỗi thao tác. `BEGIN`, ghi nhiều bảng, event và `COMMIT` vẫn cùng connection; rollback lỗi hoặc unlock lỗi phải giữ cách destroy client hiện hành.

Ví dụ Tickets: khóa phiếu → kiểm revision → cập nhật phiếu/nguồn → ghi event → commit. Academic: đọc snapshot/quy tắc và lưu kết quả xác định → commit → giải thích AI; không di chuyển AI vào transaction. Knowledge/Chat giữ advisory lock, isolation, thứ tự khóa, timeout, manifest và cleanup đang được kiểm thử.

Module khác dùng API công khai, không tự truy vấn bảng do module sở hữu. Trường hợp cần tái kiểm chứng tin nhắn/citation/nguồn trên cùng snapshot/connection, adapter phối hợp qua API đọc hạ tầng công khai; executor cụ thể chỉ đi giữa các adapter. Không đưa `PoolClient` vào domain hoặc tạo HTTP nội bộ. Không thay những kiểm tra quyền/hiệu lực bắt buộc bằng cache hoặc sự kiện bất đồng bộ.

Các quy tắc transaction ở trên là hợp đồng cho bước chuyển module tiếp theo; bước 1–2 không sửa SQL hoặc migration.

## Giữ kiến trúc khi phát triển

Trong module, dùng API công khai của module được cho phép trong manifest. Domain/ports không import module khác; kiểu DTO cần dùng chung đặt ở `contracts`. Cross-module deep import bị chặn, kể cả alias `@/`, re-export và dynamic import có tên cố định. SQL hoặc cấu hình môi trường trong tầng trong bị chặn; SQL trong composition cũng bị chặn. Checker là cổng kiểm tra tĩnh, không thay cho review hành vi, transaction và quyền.

Xác minh bằng unit, integration PostgreSQL, E2E desktop/mobile, typecheck, lint, format và production build. Giữ nguyên 18 oracle học vụ độc lập và các kiểm thử race/rollback/redaction. Không chỉnh sửa lịch sử hoàn thành T01–T09 để biểu thị việc refactor đã hoàn tất.

Các module kế tiếp là Academic T07–T08 và Tickets T09–T11.

## Bằng chứng nghiệm thu nền tảng — 02/12/2026

- Unit: 102/102, gồm 5 ca kiểm tra kiến trúc. Các ca mới đã bắt được vi phạm trước khi bổ sung checker và đạt sau khi sửa.
- Integration: 155/155, gồm 2 ca composition/lazy dependencies và các kiểm chứng PostgreSQL hiện hành.
- E2E: 22/22 trên desktop/mobile, dùng dịch vụ AI fixture cục bộ; đăng nhập kiểm tra với Keycloak lab.
- Typecheck, lint (bao gồm architecture checker), format check và production build đều đạt.
- Đối chiếu AST trước/sau: biểu thức truy vấn và thứ tự giữ nguyên trong Academic (18), Knowledge (43), Chat (23), Tickets (39), bao gồm lời gọi vector query của Knowledge.
- Review riêng xác nhận factory không tạo vòng phụ thuộc runtime, giữ timing/lazy dependencies; các lỗi SQL template và public-barrel của checker đã được bổ sung kiểm thử và sửa.

Đây là bằng chứng của bước 1–2, không phải nghiệm thu việc chuyển toàn bộ nghiệp vụ sang module hoặc các chức năng T10 trở đi.
