# Bổ sung kiểm thử T01–T06 — 18/11/2026

## Phạm vi và căn cứ

Đối chiếu `AGENTS.md`, `tasks/plan.md`, `tasks/todo.md`, kế hoạch 14 tuần,
phụ lục THPT, kế hoạch bootstrap/T03/T04/T05, migration Gemini–Tailwind,
thiết kế vòng đời tri thức và thiết kế/kế hoạch T06 cùng kế hoạch đóng ghi chú.
Quyết định Gemini hiện hành ưu tiên hơn mô tả Ollama lịch sử.

Chỉ thêm testcase và ghi chú này; không sửa mã ứng dụng, migration, dependency,
hay đánh dấu lại tiến độ. Giữ nguyên thay đổi có sẵn ở `tasks/plan.md`,
`tasks/todo.md` và kế hoạch đóng ghi chú T06 chưa được Git theo dõi.
Không tạo commit. Không chạy live smoke, không gọi Gemini thật; provider được
mock hoặc chuyển tới fixture loopback. Các thao tác PostgreSQL dùng database
`doan2_identity_test`, tài khoản/nguồn giả lập có ID riêng và cleanup theo ID.

## Các testcase bổ sung

| Tác vụ | Ca mới | Tệp |
| --- | --- | --- |
| T01 | Danh mục công khai và corpus khớp ID, tiêu đề, ngày hiệu lực, URL bản gốc khi được cung cấp; nguồn tương lai chưa hiệu lực tại ngày tham chiếu. Ngày chứng cứ phải tồn tại trên lịch, không sau ngày thu thập; khoảng hiệu lực có thứ tự đúng. | `tests/unit/corpus-manifest.test.ts` — 2 test |
| T02 | Dùng bàn phím đi tới skip link, bỏ qua điều hướng, mở/đóng chi tiết nguồn và nhìn thấy liên kết PDF; chạy trên desktop và mobile. | `tests/e2e/app-shell.spec.ts` — 1 test × 2 project |
| T03 | CSRF bị sửa, sai độ dài/ký tự và secret đã xoay đều bị từ chối; HTTPS tạo callback đúng và từ chối query URL, client ID sai, secret ngắn, cờ HTTP loopback dùng trên host ngoài. | `tests/unit/oidc.test.ts` — 2 test |
| T04 | Kho tệp từ chối root tương đối/trong public; hai upload cùng bytes có object riêng, đọc lại qua instance mới, sửa buffer đầu vào/đầu ra không sửa bytes đã lưu; xóa idempotent không ảnh hưởng object khác; key độc không thể đọc/xóa object hợp lệ. | `tests/integration/private-document-storage.test.ts` — 3 test |
| T05 | Candidate trùng/case UUID chỉ sinh một nguồn với điểm tốt nhất; loại NaN/Infinity và chặn điểm trong [0,1]; không mở rộng quá 60 candidate; nguồn đổi public → staff trong lúc vector search bị PostgreSQL loại trước khi trả kết quả, cả với policy public-only của cán bộ. | `tests/integration/knowledge-retrieval.test.ts` — 4 subtest |
| T06 | Composition generation yêu cầu key/model stable đã duyệt trước I/O, bỏ qua endpoint override, giữ key trong header, request stateless và che lỗi upstream ở cả count/generate. | `tests/integration/generation-provider.test.ts` — 3 test |
| T06 | Retrieval lỗi lưu đúng một lượt lỗi an toàn, không gọi generation và lượt kế tiếp phục hồi; lưu clarification không bịa citation; đúng ngưỡng 7.680 token chỉ generate một lần và chọn 6 nguồn điểm cao nhất; 4.000 emoji được chấp nhận ở domain sau chuẩn hóa nhưng 4.001/chuỗi trắng/NUL bị chặn trước tạo lượt; nguồn chuyển staff trong lúc generation làm đáp án trả về bị che ngay. | `tests/integration/chat-answer.test.ts` — 5 subtest |
| T06 | Nguồn chưa hiệu lực bị che và không vào prompt history; đúng biên bắt đầu thì đọc được; lượt error/blocked mới không đẩy các cặp lịch sử hợp lệ ra khỏi cửa sổ 10 lượt. | `tests/integration/chat-history.test.ts` — 2 subtest |
| T06 | Thiếu phiên/Origin/CSRF hoặc dùng CSRF phiên khác bị chặn trước parse JSON; body không được truyền role/model/history hay khóa trùng viết bằng Unicode escape; input bị từ chối không tạo turn hay gọi provider; cursor rỗng/trùng/sai bị từ chối với no-store. | `tests/integration/chat-route.test.ts` — 3 subtest |

Tổng cộng thêm 25 định nghĩa test/subtest: 4 unit, 20 integration, 1 E2E.
E2E chạy hai project nên tăng 26 lượt thực thi so với bộ trước đó.
Các vòng lặp dữ liệu trong một testcase không được tính thành test riêng.

Các bộ test sẵn có tiếp tục kiểm chứng OIDC/Keycloak thật cục bộ, idle/absolute
expiry, role, upload/API, PDF/TXT, embedding, Chroma thật, index retry/concurrency,
publish/revoke, đọc nguồn, ownership, XSS và chat E2E. Không viết lại các ca này.

## Kiểm chứng thực tế

Trước bổ sung: unit 61/61, integration 119/119. Lần chạy đầu trong môi trường
bị chặn mạng thất bại ở fixture loopback (probe riêng trả `EACCES`); chạy với
quyền kết nối dịch vụ cục bộ đã đạt các số baseline trên.

Trong lần kiểm tra mới đầu tiên, fixture history thiếu `error_code` bắt buộc
theo schema; sửa fixture rồi nhóm history/composition đạt 6/6. Typecheck phát
hiện hai tham số mock fetch chưa khai báo kiểu; đã bổ sung kiểu. Không sửa schema
hoặc giảm assertion để làm test đạt.

| Lệnh | Kết quả cuối |
| --- | --- |
| `npm test` | PASS 65/65; không skip/cancel |
| `npm run test:integration` | PASS 139/139; không skip/cancel; 74,5 giây |
| `npm run test:e2e` | PASS 16/16 desktop/mobile, 2,2 phút |
| `npm run typecheck` | PASS |
| `npm run lint` | PASS |
| `npm run format:check` | PASS |
| `npm run build` | PASS Next.js 16.4.5/Webpack; 9 trang tĩnh được tạo |
| `git diff --check` | PASS; cảnh báo LF/CRLF của Git không phải lỗi whitespace |

Lần build đầu bị `EPERM` khi tạo thư mục `.next/static/chunks/next/dist/client`.
Chạy lại với quyền ghi phù hợp đạt; không xóa thư mục hoặc sửa mã ứng dụng để
vượt lỗi này. Cảnh báo `NO_COLOR`/`FORCE_COLOR` trong E2E không làm test thất bại.

## Giới hạn và việc ngoài phạm vi

- Manifest corpus và test `selected inference endpoints cannot leave the local
  machine` vẫn khóa snapshot Ollama lịch sử. Test đó không chứng minh cấu hình
  Gemini hiện hành; cấu hình hiện hành được kiểm ở các test composition embedding
  và generation. Không tự sửa snapshot nghiên cứu trong nhiệm vụ thêm test.
- Không kiểm quota, giá, hóa đơn, chất lượng retrieval/model thật, token overhead
  thực tế hoặc live smoke vì yêu cầu lần này cấm gọi Gemini thật. Kết quả fixture
  không thay thế bằng chứng vận hành và không đủ để đóng M1/T05.7.
- B0 chỉ kiểm citation thuộc context; độ đúng ngữ nghĩa của câu trả lời thuộc
  T15/B3. Các ca mới không tuyên bố đã đánh giá chất lượng học vụ hay chính sách
  dữ liệu của nhà cung cấp.
- Test 4.000 emoji thuộc tầng domain, nơi chưa áp dụng body HTTP 8 KiB. Route vẫn
  có thể từ chối trước 4.000 code point khi JSON UTF-8 vượt 8 KiB; ca 413 sẵn có
  tiếp tục kiểm chứng ranh giới độc lập này.
- Kiểm tra responsive sẵn có dùng viewport 188px thay cho phép zoom trình duyệt
  thật 200%; ca bàn phím mới không thay thế phép đo zoom thật hoặc audit WCAG.
- Chưa đo p95 trên máy lab hoặc thử phục hồi sau khi process bị kill; không gọi
  việc ném exception trong mock là bằng chứng cho hai yêu cầu này.
