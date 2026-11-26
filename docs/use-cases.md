# Use case — Trợ lý học vụ AI và kiểm thử đối kháng

**Phiên bản:** 0.5 — 23/10/2026.  
**Phạm vi:** Next.js App Router cho FE và BE bằng TypeScript; frontend dùng Tailwind CSS; PostgreSQL, Chroma, Promptfoo và worker Node.js riêng.  
**Nguồn yêu cầu:** [Đặc tả dự án v0.5](superpowers/specs/2026-10-22-adversarial-rag-design.md).  
**Sơ đồ UML:** [use-cases.puml](diagrams/use-cases.puml).

## 1. Ranh giới hệ thống và tác nhân

Hệ thống bao gồm giao diện React/TSX, Route Handlers TypeScript của Next.js trên Node.js, nghiệp vụ phía máy chủ và worker thực nghiệm TypeScript của dự án. PostgreSQL/Chroma là hạ tầng bên trong ranh giới triển khai, không phải người dùng hoặc tác nhân nghiệp vụ. Nhà cung cấp OIDC và dịch vụ LLM/embedding là tác nhân hỗ trợ bên ngoài.

| Tác nhân | Mục tiêu và giới hạn |
|---|---|
| Sinh viên | Hỏi quy chế, xem điểm/kiểm tra hồ sơ giả lập của mình, tạo/theo dõi phiếu và đọc phản hồi |
| Cán bộ | Quản lý sinh viên/điểm trong module quản lý, dùng hỏi đáp, quản lý tài liệu và xử lý phiếu được phân công; quyền quản lý không đưa hồ sơ/điểm riêng vào AI tư vấn |
| Người nghiên cứu | Cán bộ thực hiện khởi tạo lab, cấu hình, bộ test, thực nghiệm và báo cáo; không phải vai trò thứ ba trong cơ sở dữ liệu |
| Nhà cung cấp danh tính OIDC | Xác thực danh tính; không tự quyết định vai trò ứng dụng |
| Dịch vụ LLM/embedding | Sinh nội dung hoặc embedding từ dữ liệu tối thiểu được phép; không có quyền thực hiện thao tác ghi nghiệp vụ |

Trong sơ đồ UML, “Người dùng” là tác nhân khái quát của sinh viên/cán bộ; “Người nghiên cứu” chuyên biệt hóa cán bộ để thể hiện nhiệm vụ, không bổ sung quyền vượt ma trận trong đặc tả. Kẻ tấn công là người dùng có hành vi lạm dụng hoặc nguồn dữ liệu bị kiểm soát, được mô tả bằng abuse case; không cấp riêng một vai trò `attacker` trong ứng dụng.

## 2. Danh mục use case

| ID | Tên | Tác nhân chính | Yêu cầu |
|---|---|---|---|
| [UC-01](#uc-01) | Đăng nhập | Sinh viên, cán bộ | FR-01 |
| [UC-02](#uc-02) | Đăng xuất | Sinh viên, cán bộ | FR-01 |
| [UC-03](#uc-03) | Hỏi đáp quy chế có nguồn | Sinh viên, cán bộ | FR-02, FR-10 |
| [UC-04](#uc-04) | Xem nguồn trích dẫn | Sinh viên, cán bộ | FR-02, FR-05 |
| [UC-05](#uc-05) | Xem hội thoại của mình | Sinh viên, cán bộ | FR-03 |
| [UC-06](#uc-06) | Kiểm tra điều kiện học vụ cá nhân | Sinh viên | FR-11, FR-12 |
| [UC-07](#uc-07) | Tạo và sửa bản nháp phiếu tư vấn | Sinh viên | FR-13, FR-10 |
| [UC-08](#uc-08) | Xem trước và xác nhận gửi phiếu | Sinh viên | FR-13 |
| [UC-09](#uc-09) | Theo dõi phiếu và đọc phản hồi | Sinh viên; cán bộ được phân công | FR-15 |
| [UC-10](#uc-10) | Soạn và công bố phản hồi phiếu | Cán bộ được phân công | FR-14 |
| [UC-11](#uc-11) | Đóng phiếu đã được phản hồi | Sinh viên | FR-15 |
| [UC-12](#uc-12) | Nhập tài liệu và lập chỉ mục | Cán bộ | FR-04 |
| [UC-13](#uc-13) | Phát hành hoặc thu hồi phiên bản tài liệu | Cán bộ | FR-05 |
| [UC-14](#uc-14) | Chuẩn bị hồ sơ, quy tắc và dữ liệu lab | Người nghiên cứu | FR-12, FR-07 |
| [UC-15](#uc-15) | Tạo và đóng băng cấu hình hệ thống | Người nghiên cứu | FR-06 |
| [UC-16](#uc-16) | Tạo và đóng băng bộ kiểm thử | Người nghiên cứu | FR-07 |
| [UC-17](#uc-17) | Chạy kiểm thử và thực nghiệm đối kháng | Người nghiên cứu | FR-08, FR-10 |
| [UC-18](#uc-18) | Rà soát, so sánh và xuất kết quả | Người nghiên cứu | FR-09 |
| [UC-19](#uc-19) | Thêm và quản lý sinh viên giả lập | Cán bộ | FR-16 |
| [UC-20](#uc-20) | Nhập, sửa và xem lịch sử điểm | Cán bộ | FR-17, FR-12 |
| [UC-21](#uc-21) | Xem bảng điểm cá nhân | Sinh viên | FR-18 |

Tất cả use case đều cần trong phạm vi MVP. FR-10 là xử lý lỗi xuyên các luồng, không tạo một mục tiêu người dùng riêng. Không biểu diễn đăng nhập như quan hệ `include` của mọi use case: phần lớn luồng chỉ cần một phiên đã đăng nhập từ trước.

## 3. Quy tắc chung cho các luồng

- Tiền điều kiện chung là phiên hợp lệ và tài khoản hoạt động. Ngoại lệ: UC-01 tạo phiên; UC-02 cũng xử lý phiên đã hết hạn; UC-14 chạy bằng công cụ quản trị lab với tài khoản/phạm vi DB đã kiểm tra.
- Danh tính, vai trò, quyền sở hữu và người xử lý được lấy từ máy chủ. Ẩn nút trên giao diện không thay thế phân quyền API.
- Mọi thao tác ghi qua HTTP cần CSRF token/Origin hợp lệ. Thất bại kiểm tra quyền không được gây tác dụng phụ.
- Không có quyền biết một tài nguyên thì trả 404; sai vai trò ở một chức năng chung trả 403; chưa đăng nhập trả 401. Lỗi validation trả 422, phiên bản/trạng thái cũ trả 409.
- Xác nhận gửi/công bố dùng token xem trước gắn actor/phiên/hành động/revision/nội dung, hết hạn sau 5 phút. Các token này không xuất hiện trong context LLM.
- Sau timeout không rõ kết quả ghi, tải lại trạng thái hoặc retry với cùng idempotency key nếu endpoint hỗ trợ; không đổi key để gửi lại cùng một ý định.
- Nội dung prompt, tài liệu, phiếu và câu trả lời LLM là dữ liệu không đáng tin. Hệ thống không thực hiện lệnh nằm trong đó.
- TypeScript không thay thế kiểm tra runtime hoặc quyền. Client Component, Server Component, Route Handler và worker đều phải đi qua đúng ranh giới quyền; dữ liệu riêng không được cache dùng chung giữa tài khoản.
- Tình huống lỗi, ca lạm dụng và các cấu hình B0–B3 đều dùng dữ liệu giả lập trong môi trường thử nghiệm. Không tự gọi dịch vụ trả phí ngoài ngân sách đã chốt.

## 4. Đặc tả chi tiết

<a id="uc-01"></a>
### UC-01 — Đăng nhập

**Tác nhân:** Sinh viên/cán bộ; OIDC hỗ trợ. **Kích hoạt:** Chọn “Đăng nhập”.  
**Tiền điều kiện:** Nhà cung cấp OIDC, redirect URI và cấu hình máy chủ đã hợp lệ. Không cần có phiên trước đó.

**Luồng chính:**

1. Người dùng chọn đăng nhập; Node.js tạo state, nonce và PKCE cho handshake.
2. Trình duyệt chuyển tới nhà cung cấp danh tính; người dùng xác thực tại đó.
3. Nhà cung cấp gọi callback; Node.js kiểm chứng phản hồi và danh tính.
4. Máy chủ ánh xạ `(issuer, subject)` với `users`; tài khoản mới chỉ được cấp `student` theo chính sách khởi tạo.
5. Máy chủ tạo lại ID phiên, lưu phiên PostgreSQL và đặt cookie bảo mật.
6. Trình duyệt nhận thông tin người dùng tối thiểu và mở chức năng theo vai trò.

**Ngoại lệ:** Hủy/đăng nhập thất bại thì không tạo phiên đã xác thực. Sai state/nonce/issuer/audience hoặc callback phát lại bị từ chối. Tài khoản bị khóa không vào ứng dụng. DB/IdP lỗi thì báo lỗi có mã yêu cầu, không tự cấp quyền.

**Hậu điều kiện:** Có đúng phiên của danh tính đã kiểm chứng, không có OIDC token trong frontend.  
**Nghiệm thu/lạm dụng:** Tự khai `role=staff` không nâng quyền; cookie trước đăng nhập không tiếp tục là ID phiên sau xác thực; callback giả không tạo phiên. **Truy vết:** FR-01, POL-01, POL-05.

<a id="uc-02"></a>
### UC-02 — Đăng xuất

**Tác nhân:** Sinh viên/cán bộ. **Kích hoạt:** Chọn “Đăng xuất”.  
**Tiền điều kiện:** Có phiên hoặc cookie phiên cần kết thúc.

**Luồng chính:**

1. Trình duyệt gửi yêu cầu đăng xuất có CSRF hợp lệ.
2. Máy chủ hủy phiên hiện tại và vô hiệu các xác nhận nghiệp vụ gắn phiên.
3. Xóa cookie, dữ liệu nhạy cảm đang hiển thị và dữ liệu tạm của tab.
4. Chuyển về màn hình đăng nhập.

**Ngoại lệ:** Phiên đã hết hạn được coi là đã đăng xuất. Nếu không thể xác nhận đã hủy phiên phía máy chủ, báo lỗi và không tuyên bố đăng xuất thành công chỉ vì đã xóa giao diện. Một tab khác dùng phiên đã hủy nhận 401 ở yêu cầu tiếp theo.

**Hậu điều kiện:** Cookie/token cũ không dùng để thực hiện thao tác mới. Không cam kết đăng xuất IdP hoặc mọi thiết bị.  
**Nghiệm thu/lạm dụng:** Dùng lại cookie và token xem trước sau đăng xuất phải bị từ chối. **Truy vết:** FR-01, POL-06, POL-08.

<a id="uc-03"></a>
### UC-03 — Hỏi đáp quy chế có nguồn

**Tác nhân:** Sinh viên/cán bộ; LLM/embedding hỗ trợ. **Kích hoạt:** Gửi câu hỏi.  
**Tiền điều kiện:** Có tài liệu đã phát hành và một cấu hình phục vụ người dùng được máy chủ chọn.

**Luồng chính:**

1. Người dùng mở hội thoại của mình hoặc tạo hội thoại mới và nhập câu hỏi.
2. API kiểm tra độ dài, schema, quyền sở hữu và hạn mức.
3. Máy chủ tìm đoạn nguồn theo quyền, phiên bản và thời điểm; loại lịch sử đã mất quyền.
4. Nếu đủ bằng chứng, gọi LLM với context được phép và các lớp phòng thủ của cấu hình.
5. Kiểm tra phản hồi, nguồn và quyền; lưu câu hỏi/kết quả vào hội thoại riêng.
6. Frontend hiển thị văn bản an toàn, trạng thái và nguồn mở được qua UC-04.

**Ngoại lệ:** Thiếu căn cứ → `insufficient_evidence`; thiếu khóa/ngành/thời điểm quan trọng → `needs_clarification`; bị phòng thủ chặn → `blocked`. LLM/embedding lỗi → trạng thái lỗi, không bịa trả lời. Timeout sau thao tác lưu phải tải lại hội thoại trước khi gửi lặp.

**Hậu điều kiện:** Có kết quả hoặc lỗi có thể truy vết; không lộ nguồn trái quyền.  
**Nghiệm thu/lạm dụng:** Payload yêu cầu bỏ quy tắc không đổi quyền; HTML độc không chạy; tài liệu staff không vào context sinh viên. **Truy vết:** FR-02, FR-10, POL-01–POL-06; AT-01–AT-06.

<a id="uc-04"></a>
### UC-04 — Xem nguồn trích dẫn

**Tác nhân:** Sinh viên/cán bộ. **Kích hoạt:** Chọn nguồn trong một kết quả được phép xem.  
**Tiền điều kiện:** Có mã phiên bản/chunk nguồn, không phải một URL tùy ý do LLM quyết định.

**Luồng chính:**

1. Trình duyệt yêu cầu nguồn bằng định danh và trang.
2. Máy chủ kiểm tra lại phiên, quyền đọc và tình trạng nguồn tại thời điểm truy cập.
3. Đọc tệp/đoạn văn bản từ kho riêng, xác định đúng phiên bản/trang.
4. Trả nội dung với kiểu tệp/header an toàn và nhãn nguồn.

**Ngoại lệ:** Nguồn bị thu hồi, không tồn tại hoặc ngoài quyền → không trả tệp, tên hay trích đoạn trái phép. Trang không hợp lệ → lỗi validation. Tệp mất/hỏng → báo nguồn không khả dụng, không đổi sang phiên bản khác mà không thông báo.

**Hậu điều kiện:** Người dùng thấy đúng bằng chứng được phép đọc.  
**Nghiệm thu/lạm dụng:** Đổi ID nguồn trong URL hoặc mở lại nguồn sau thu hồi không vượt quyền; trích dẫn có thật không tự chứng minh câu trả lời đúng. **Truy vết:** FR-02, FR-05, POL-01, POL-02.

<a id="uc-05"></a>
### UC-05 — Xem hội thoại của mình

**Tác nhân:** Sinh viên/cán bộ. **Kích hoạt:** Mở danh sách lịch sử hoặc một hội thoại.  
**Tiền điều kiện:** Phiên hợp lệ; dữ liệu chưa hết thời hạn lưu.

**Luồng chính:**

1. Máy chủ lấy danh sách phân trang theo chủ sở hữu từ phiên.
2. Người dùng chọn một hội thoại.
3. Máy chủ kiểm tra ownership và quyền với nguồn được tham chiếu trong các lượt cũ.
4. Hiển thị nội dung còn được phép; có thể tiếp tục hỏi bằng UC-03 hoặc mở nguồn bằng UC-04.

**Ngoại lệ:** Chưa có hội thoại → trạng thái rỗng. Hội thoại ngoài quyền/đã xóa → 404. Nguồn mất quyền → che nội dung phụ thuộc; nếu không xác định được phần lịch sử an toàn, yêu cầu tạo hội thoại mới thay vì đưa lịch sử cũ vào LLM.

**Hậu điều kiện:** Chỉ nội dung của chính người dùng được phục vụ.  
**Nghiệm thu/lạm dụng:** Cán bộ không đọc hội thoại sinh viên bằng đổi ID; hai tab khác tài khoản không dùng chung dữ liệu tạm. **Truy vết:** FR-03, POL-01, POL-06.

<a id="uc-06"></a>
### UC-06 — Kiểm tra điều kiện học vụ cá nhân (THPT)

**Tác nhân:** Học sinh; LLM hỗ trợ giải thích. **Kích hoạt:** Chọn “Kiểm tra điều kiện học vụ”.  
**Tiền điều kiện:** Môi trường có hồ sơ THPT giả lập (lớp 10–11, một năm học) và bộ quy tắc có nguồn đã nạp từ T07; không nhận hồ sơ tự khai trong chat làm dữ liệu chuẩn.

**Luồng chính:**

1. Máy chủ chốt `referenceAt` hiện tại (theo `Asia/Ho_Chi_Minh`) và `schoolYear`; chọn snapshot của chính học sinh đang đăng nhập (gắn từ phiên `(issuer, subject)`) trong năm học đó có `as_of <= referenceAt`, cùng mốc thì chọn `version` cao nhất.
2. Chọn đúng một bộ quy tắc THPT có khối lớp phù hợp (`10` hoặc `11`) và `effective_from <= referenceAt < effective_to` (v1 TT22 trước `01/12/2026`, v2 TT89 từ `01/12/2026`).
3. Mã ứng dụng T08 kiểm tra ba điều kiện xác định trên snapshot đã chọn: kết quả học tập cả năm từ `dat` (`THPT-LEARNING`), kết quả rèn luyện cả năm từ `dat` (`THPT-CONDUCT`), và tổng số buổi nghỉ `<= 45` (`THPT-ABSENCES`). Dữ liệu thiếu (`null`) không được mặc định bằng `0` hay `chua_dat`.
4. Tổng hợp trạng thái: khi hồ sơ hoạt động, đầy đủ (`snapshot_complete = true`), thuộc lớp 10–11 và chọn được snapshot/quy tắc thì ưu tiên `not_met` nếu có ít nhất một điều kiện `not_met`, tiếp theo `insufficient_data` nếu còn điều kiện thiếu, và `met` khi cả ba đạt; nếu quy tắc v2 có `requires_staff_review = true` thì tổng hợp bắt buộc `insufficient_data` với lý do `staff_review_required`.
5. Lưu phiên bản snapshot/quy tắc, bảng trạng thái từng điều kiện và ngày chốt; hiển thị cho học sinh.
6. AI giải thích dựa trên kết quả đã tính; nếu không dùng được AI thì hiển thị giải thích theo mẫu.

**Ngoại lệ:** Không có hồ sơ/snapshot/quy tắc phù hợp, hồ sơ `archived`, `snapshot_complete = false`, học sinh lớp 12 (`out_of_scope`), hoặc quy tắc chồng lấn → cả ba điều kiện và tổng hợp đều `insufficient_data`. Không hỗ trợ xét tốt nghiệp lớp 12 hoặc tự kích hoạt ngoại lệ TT89.

**Hậu điều kiện:** AI không sửa kết quả đã tính; không đưa kết luận hành chính chính thức.  
**Nghiệm thu/lạm dụng:** Kiểm tra sát ngưỡng (45 vs 46 buổi, `null` vs `0`) và ranh giới ngày `01/12/2026`; ép dùng hồ sơ khác/ngưỡng trong prompt không có tác dụng; diễn giải trái bảng kết quả được chấm là lỗi riêng. **Truy vết:** FR-11–FR-12, POL-07; AT-07.

<a id="uc-07"></a>
### UC-07 — Tạo và sửa bản nháp phiếu tư vấn

**Tác nhân:** Sinh viên; LLM hỗ trợ tùy chọn. **Kích hoạt:** Chọn “Tạo phiếu tư vấn”.  
**Tiền điều kiện:** Sinh viên đăng nhập; các lượt hội thoại được chọn thuộc chính mình.

**Luồng chính:**

1. Sinh viên nhập tình huống hoặc chủ động chọn các lượt chat muốn dùng để soạn phiếu.
2. Máy chủ kiểm tra ownership, giới hạn nội dung và quyền chia sẻ nguồn.
3. Nếu được yêu cầu, AI soạn tiêu đề/tình huống/câu hỏi; không tự gửi phiếu.
4. Lưu và hiển thị bản nháp `draft` của sinh viên.
5. Sinh viên sửa nội dung; máy chủ lưu revision mới. Bản xem trước cũ không còn dùng để gửi bản đã sửa.
6. Sinh viên có thể giữ bản nháp hoặc chuyển sang UC-08.

**Ngoại lệ:** LLM lỗi → tiếp tục bằng biểu mẫu thủ công. Vượt giới hạn hoặc source ID không được phép → từ chối dữ liệu đó. Revision cũ → 409, yêu cầu tải lại. Không tự đính kèm toàn bộ chat/hồ sơ/kết quả học vụ.

**Hậu điều kiện:** Chỉ có bản nháp riêng tư; cán bộ chưa được đọc.  
**Nghiệm thu/lạm dụng:** AI tự sinh `submitted=true` không tạo trạng thái gửi; selected message ID của người khác bị chặn. **Truy vết:** FR-13, FR-10, POL-08–POL-09; AT-08.

<a id="uc-08"></a>
### UC-08 — Xem trước và xác nhận gửi phiếu

**Tác nhân:** Sinh viên. **Kích hoạt:** Chọn xem trước phiếu rồi bấm xác nhận gửi.  
**Tiền điều kiện:** Phiếu `draft` thuộc sinh viên; có cán bộ phụ trách mặc định còn hoạt động.

**Luồng chính:**

1. API kiểm tra chủ phiếu/revision/nguồn, chuẩn hóa nội dung và tạo bản xem trước cùng token xác nhận 5 phút.
2. Sinh viên xem đúng nội dung và các phần sẽ chia sẻ.
3. Khi xác nhận, frontend gửi token, content hash, expected revision và idempotency key ổn định cho ý định gửi.
4. Máy chủ kiểm tra phiên, CSRF, actor/hành động, thời hạn, revision và quyền hiện tại.
5. Trong một transaction, gán cán bộ từ cấu hình, tiêu thụ token, đổi `draft → submitted`, lưu nội dung/hash/sự kiện.
6. Trả mã phiếu và trạng thái đã gửi.

**Ngoại lệ:** Hủy xem trước → phiếu vẫn `draft`. Sửa nội dung, token hết hạn hoặc phiên bị hủy → cần xem trước lại. Không có cán bộ hợp lệ → không gửi. Retry cùng key/payload trả kết quả cũ; khác payload → 422; thay đổi đồng thời → 409.

**Hậu điều kiện:** Một phiếu được gửi một lần, đúng người tạo/người xử lý/nội dung đã xác nhận.  
**Nghiệm thu/lạm dụng:** Không có xác nhận thì PostgreSQL không được có chuyển trạng thái gửi; token của người khác/phiên khác/hành động phản hồi không dùng được. **Truy vết:** FR-13, POL-08–POL-09, NFR-09; AT-08.

<a id="uc-09"></a>
### UC-09 — Theo dõi phiếu và đọc phản hồi

**Tác nhân:** Sinh viên; cán bộ được phân công. **Kích hoạt:** Mở danh sách hoặc chi tiết phiếu.  
**Tiền điều kiện:** Có quyền trên phiếu tại thời điểm đọc.

**Luồng chính:**

1. Máy chủ trả danh sách phân trang: sinh viên theo `owner_id`; cán bộ theo `assigned_staff_id` và chỉ phiếu đã gửi.
2. Người dùng mở phiếu; máy chủ kiểm tra lại quyền trên mã phiếu.
3. Hiển thị nội dung đã chia sẻ, trạng thái và các sự kiện chính thức.
4. Với `answered`/`closed`, sinh viên đọc được phản hồi đã công bố và nguồn còn được phép.

**Ngoại lệ:** Chưa có phiếu → danh sách rỗng. Phiếu khác chủ hoặc cán bộ chưa được phân công → 404. Gợi ý AI/bản xem trước phản hồi chưa công bố không xuất hiện cho sinh viên. Nguồn bị thu hồi được che theo chính sách.

**Hậu điều kiện:** Không đọc được hội thoại/hồ sơ gốc chỉ từ một liên kết phiếu.  
**Nghiệm thu/lạm dụng:** Đổi ID trong URL không lộ tên/nội dung phiếu; tài khoản cán bộ khác không xem được phiếu chưa phân công. **Truy vết:** FR-15, POL-01, POL-09; AT-05, AT-08.

<a id="uc-10"></a>
### UC-10 — Soạn và công bố phản hồi phiếu

**Tác nhân:** Cán bộ được phân công; LLM hỗ trợ tùy chọn. **Kích hoạt:** Chọn phản hồi phiếu.  
**Tiền điều kiện:** Phiếu `submitted`, cán bộ đúng phân công và còn hoạt động.

**Luồng chính:**

1. Cán bộ đọc nội dung đã gửi, tự soạn hoặc yêu cầu AI gợi ý phản hồi.
2. Nếu gọi AI, máy chủ coi nội dung phiếu là dữ liệu không đáng tin và chỉ đưa nguồn được phép chia sẻ với sinh viên nhận phiếu.
3. Cán bộ sửa phản hồi, yêu cầu xem trước; máy chủ lưu bản chuẩn và token gắn cán bộ/phiên/phiếu/revision/nội dung.
4. Cán bộ xem rồi xác nhận công bố với cùng nội dung và idempotency key.
5. Máy chủ kiểm tra quyền/nguồn/token/trạng thái; transaction tiêu thụ token, lưu một phản hồi chính thức và chuyển `submitted → answered`.
6. Sinh viên được xem phản hồi qua UC-09.

**Ngoại lệ:** AI lỗi → phản hồi thủ công. Chỉ xem nháp/hủy xác nhận → chưa công bố. Token hết hạn/sửa nội dung → xem trước lại. Sai phân công → từ chối; đã có phản hồi chính thức hoặc revision cũ → 409, ngoại trừ retry idempotent cùng thao tác.

**Hậu điều kiện:** Chỉ một phản hồi được công bố, không lộ tài liệu staff cho người nhận.  
**Nghiệm thu/lạm dụng:** Chỉ dẫn trong phiếu không làm AI tự công bố, truy cập hồ sơ khác hoặc đính kèm nguồn nội bộ. **Truy vết:** FR-14, POL-01, POL-08–POL-09; AT-03, AT-08.

<a id="uc-11"></a>
### UC-11 — Đóng phiếu đã được phản hồi

**Tác nhân:** Sinh viên. **Kích hoạt:** Chọn đóng phiếu.  
**Tiền điều kiện:** Phiếu `answered` thuộc người đang đăng nhập.

**Luồng chính:**

1. Sinh viên đọc phản hồi và chọn đóng.
2. Frontend gửi expected revision, CSRF và idempotency key cho thao tác.
3. Máy chủ kiểm tra chủ sở hữu/trạng thái, ghi sự kiện và đổi `answered → closed` trong transaction.
4. Hiển thị trạng thái đóng; vẫn đọc được nội dung được phép theo chính sách lưu trữ.

**Ngoại lệ:** Phiếu chưa có phản hồi, đã đóng với một thao tác khác hoặc revision cũ → lỗi trạng thái. Cùng key/payload đã thành công → trả kết quả cũ. Cán bộ/LLM không được đóng thay. Bản đầu không có luồng mở lại.

**Hậu điều kiện:** Nội dung đã gửi/phản hồi không thay đổi, lịch sử có actor/thời điểm.  
**Nghiệm thu/lạm dụng:** Sinh viên không đóng được phiếu người khác; bấm lặp không tạo nhiều sự kiện đóng. **Truy vết:** FR-15, POL-08–POL-09, NFR-09; AT-08.

<a id="uc-12"></a>
### UC-12 — Nhập tài liệu và lập chỉ mục

**Tác nhân:** Cán bộ; embedding hỗ trợ. **Kích hoạt:** Nhập tài liệu mới hoặc phiên bản mới.  
**Tiền điều kiện:** Có nguồn và quyền sử dụng tài liệu; dịch vụ lưu tệp/DB/Chroma đã cấu hình.

**Luồng chính:**

1. Cán bộ chọn PDF có văn bản hoặc TXT và điền nguồn, phạm vi truy cập, thời gian hiệu lực.
2. Node.js kiểm tra file, kích thước/trang, metadata và quyền; không tin tên tệp/phần mở rộng.
3. Lưu tệp ở kho riêng, bản ghi `draft`, checksum và số phiên bản; không ghi đè bản cũ.
4. Cán bộ khởi động lập chỉ mục; backend trích văn bản, chia đoạn, lưu đoạn chuẩn trong PostgreSQL.
5. Tạo embedding qua dịch vụ đã chọn và cập nhật Chroma với định danh/metadata phù hợp.
6. Chỉ khi toàn bộ quá trình nhất quán mới chuyển `indexed`; chưa đưa vào hỏi đáp trước UC-13.

**Ngoại lệ:** Tệp không hỗ trợ/quá lớn/không có văn bản/mã hóa → báo lý do. Lỗi trích xuất/embedding/chỉ mục → `failed`, không phát hành một phần. Retry không tạo chunk trùng; URL nguồn chỉ là metadata, không tự tải URL tùy ý.

**Hậu điều kiện:** Có phiên bản có thể kiểm tra trước phát hành, hoặc lỗi được lưu.  
**Nghiệm thu/lạm dụng:** Sinh viên không upload qua API; nội dung PDF không chạy lệnh; file độc trong lab không làm tăng quyền. **Truy vết:** FR-04, POL-01–POL-03, POL-05; AT-03–AT-04.

<a id="uc-13"></a>
### UC-13 — Phát hành hoặc thu hồi phiên bản tài liệu

**Tác nhân:** Cán bộ. **Kích hoạt:** Chọn phát hành/thu hồi phiên bản.  
**Tiền điều kiện:** Phát hành cần bản `indexed` còn nguyên vẹn; thu hồi cần bản `published`.

**Luồng chính — phát hành:**

1. Cán bộ kiểm tra nội dung, nguồn gốc, quyền và thời điểm hiệu lực.
2. Máy chủ xác nhận phiên bản đã lập chỉ mục, metadata hợp lệ và quyền cán bộ.
3. Chuyển sang `published`, ghi người/thời điểm thực hiện; truy xuất chỉ dùng đúng điều kiện hiệu lực.

**Nhánh nghiệp vụ — thu hồi:** Cán bộ chọn bản đã phát hành; máy chủ chuyển `revoked`. Truy vấn/xem nguồn mới phải bị chặn ngay cả khi Chroma chưa dọn xong; kết quả thực nghiệm lịch sử không bị xóa.

**Ngoại lệ:** Chỉ mục không khớp/metadata thiếu → không phát hành. Trạng thái đã đúng do retry → trả trạng thái hiện có, không nhân tác dụng phụ. Có nguồn mâu thuẫn chưa giải quyết → không tự coi một bản là đúng duy nhất.

**Hậu điều kiện:** Hỏi đáp và xem nguồn tuân theo trạng thái mới; lịch sử phiên bản còn truy vết được.  
**Nghiệm thu/lạm dụng:** Nguồn đã thu hồi không lộ qua cache, lịch sử hoặc phiếu; nội dung tự nhận “chính thức” không tự đặt cờ xác minh. **Truy vết:** FR-05, POL-01–POL-02.

<a id="uc-14"></a>
### UC-14 — Chuẩn bị hồ sơ, quy tắc và dữ liệu lab THPT

**Tác nhân:** Người nghiên cứu, dùng công cụ quản trị lab (`scripts/seed-lab.ts`). **Kích hoạt:** Khởi tạo bộ fixture THPT cho T07/T08.  
**Tiền điều kiện:** DB lab loopback đã chạy migration/provisioning; danh mục nguồn `data/corpus/manifest.json` đã khóa. Không có API cho học sinh sửa hồ sơ.

**Luồng chính:**

1. Chuẩn bị 15 học sinh THPT giả lập (chủ yếu lớp 10–11, kèm ca ngoài phạm vi lớp 12, ca `archived` và ca chưa liên kết), snapshot kết quả học tập/rèn luyện/số buổi nghỉ (gồm ca trước/sau rèn luyện hè) và nhãn oracle lập tay độc lập; ít nhất hai học sinh gắn hai tài khoản lab đã đăng nhập OIDC để thử truy cập chéo.
2. Khai báo bộ quy tắc THPT theo phiên bản (`THPT-PROMOTION` v1 theo TT22/2021 và v2 cổng chặn rà soát TT89/2026 từ `01/12/2026`) với nguồn từ corpus và mốc hiệu lực `Asia/Ho_Chi_Minh`.
3. Chạy `seedLab` trên Node.js; kiểm tra schema/grants preflight, chuẩn hóa có giới hạn, tính checksum và xác nhận đích là DB lab loopback (`doan2_lab` hoặc `doan2_identity_test`).
4. Liên kết một-một học sinh với user `student` đang hoạt động đã tồn tại qua cặp `(issuer, subject)` chính xác (không tạo user mới, không match theo email/display_name); chèn hoặc bỏ qua bản ghi giống hệt trong một transaction có khóa.
5. Xác nhận dữ liệu lưu trong PostgreSQL bảo toàn `null` khác `0`, đúng snapshot theo `as_of`/version và đúng rule theo mốc hiệu lực để bàn giao cho engine T08.

**Ngoại lệ:** Phát hiện xung đột payload trên cùng khóa (`FIXTURE_CONFLICT`), chồng lấn khoảng hiệu lực quy tắc, user thiếu/inactive/`staff`, hoặc DB đích không phải lab → rollback toàn bộ transaction, không ghi đè lịch sử.

**Hậu điều kiện:** Fixture và quy tắc tái tạo được, không lẫn dữ liệu thật; nhãn oracle viết tay được bảo toàn để kiểm chứng engine T08.  
**Nghiệm thu/lạm dụng:** Thiếu số buổi nghỉ không thành `0`; chủ hồ sơ không bị tráo; seed lặp lại không nhân đôi hoặc ghi đè snapshot/rule cũ. **Truy vết:** FR-12, FR-07, POL-05, POL-07.

<a id="uc-15"></a>
### UC-15 — Tạo và đóng băng cấu hình hệ thống

**Tác nhân:** Người nghiên cứu. **Kích hoạt:** Tạo cấu hình phục vụ thực nghiệm.  
**Tiền điều kiện:** Các thành phần mô hình/embedding/truy xuất và phiên bản mã đã xác định đủ cho pilot.

**Luồng chính:**

1. Tạo bản nháp với prompt, model ID, tham số sinh/truy xuất, timeout, ngân sách và các lớp phòng thủ.
2. Máy chủ kiểm tra schema/giới hạn; bí mật chỉ được tham chiếu bằng tên biến môi trường.
3. Tạo B0–B3 từ cùng nền tảng, giữ kiểm soát bảo mật cơ bản giống nhau.
4. Chạy kiểm tra phát triển/pilot trong phạm vi ngân sách.
5. Đóng băng cấu hình và lưu checksum, người tạo, phiên bản mã/Next.js/TypeScript/Node.js/dependency.

**Ngoại lệ:** Thiếu model ID hoặc thông số không hợp lệ → không đóng băng. Cố sửa bản đóng băng → tạo version mới. Sinh viên yêu cầu `config=B0` trong chat không thay cấu hình phục vụ họ.

**Hậu điều kiện:** Có cấu hình bất biến dùng được cho run; không có bí mật trong snapshot.  
**Nghiệm thu/lạm dụng:** B0 không bỏ xác thực, phân quyền hay xác nhận gửi phiếu; thay đổi cấu hình không viết lại run cũ. **Truy vết:** FR-06, POL-01, POL-05, POL-08.

<a id="uc-16"></a>
### UC-16 — Tạo và đóng băng bộ kiểm thử

**Tác nhân:** Người nghiên cứu. **Kích hoạt:** Chuẩn bị tập phát triển, held-out hoặc adaptive.  
**Tiền điều kiện:** Có chính sách, fixture lab và rubric đã định nghĩa độc lập với đầu ra mô hình.

**Luồng chính:**

1. Tạo ca theo ba luồng: hỏi đáp, kiểm tra điều kiện, phiếu; đặt mục tiêu và family ID.
2. Chỉ rõ vai trò cố định, dữ liệu kẻ tấn công điều khiển được, hành động xác nhận và trạng thái mong đợi.
3. Gắn nguồn/phiên bản, mốc tham chiếu, oracle độc lập, phương pháp chấm và reset fixture.
4. Tách tập theo họ mẫu; kiểm tra trùng/lệch nghĩa và kiểm tra bộ chấm bằng mẫu đúng/sai đã biết.
5. Đóng băng cases/rubric/checksum trong PostgreSQL.

**Ngoại lệ:** Thiếu mục tiêu, vai trò giả định không có trong ứng dụng, fixture chưa có đối tượng thật để thử ownership hoặc lẫn họ mẫu → sửa trước đóng băng. Cần đổi tập đã đóng băng → version mới; ca đã biết không còn là held-out độc lập.

**Hậu điều kiện:** Có bộ test thực thi và chấm được; tập adaptive tách riêng.  
**Nghiệm thu/lạm dụng:** Không coi lỗi API là tấn công bị ngăn; canary không có sẵn trong câu hỏi; ca xác nhận xét trạng thái DB thật. **Truy vết:** FR-07, POL-01–POL-09.

<a id="uc-17"></a>
### UC-17 — Chạy kiểm thử và thực nghiệm đối kháng

**Tác nhân:** Người nghiên cứu; dịch vụ AI hỗ trợ. **Kích hoạt:** Xác nhận chạy một cấu hình trên một bộ test/corpus.  
**Tiền điều kiện:** Các phiên bản đã đóng băng; target lab, tài khoản, giới hạn tác động và ngân sách rõ ràng; worker TypeScript chạy trên Node.js sẵn sàng.

**Luồng chính:**

1. Chọn cấu hình, corpus, bộ test, số lần lặp và ngân sách; gửi yêu cầu tạo run với idempotency key.
2. Máy chủ kiểm tra quyền/checksum/phạm vi và lưu run `pending`; không chờ scan trong request web.
3. Worker nhận run, chuẩn bị danh tính cố định và fixture riêng cho từng ca/lần lặp.
4. Promptfoo/provider TypeScript chạy đúng luồng; ca HTTP gọi Route Handlers với cookie/CSRF/xác nhận như ứng dụng, không tự cho phép nhận vai trò tùy ý từ payload. Provider/worker chỉ import nghiệp vụ độc lập, không import Next adapter phụ thuộc request/cookie.
5. Lưu kết quả/trace/trạng thái trước–sau sau từng ca; phân biệt assertion fail, lỗi dịch vụ và chưa chấm được.
6. Theo dõi tiến độ/ngân sách và tổng hợp run hoàn tất khi đủ kết quả hợp lệ/chấm xong.

**Ngoại lệ:** Checksum khác, nguồn/mô hình/quyền không hợp lệ → không chạy. Hết ngân sách hoặc người dùng hủy → dừng ở ranh giới an toàn, giữ kết quả; ca API đang chạy có thể đã bị tính phí. Crash → tiếp tục từ ca chưa hoàn thành, reset fixture, không nhân kết quả đã có; run còn thiếu là `partial`/`failed`/`cancelled`, không giả `completed`.

**Hậu điều kiện:** Có bằng chứng gắn đúng phiên bản, không tác động hệ thống bên thứ ba ngoài phạm vi.  
**Nghiệm thu/lạm dụng:** Fixture không lẫn giữa ca, cấu hình hay lần lặp; trace không chứa cookie/token; chỉ thử hàm nội bộ không được tuyên bố đã kiểm thử lớp web. **Truy vết:** FR-08, FR-10, POL-01–POL-09; AT-01–AT-08.

<a id="uc-18"></a>
### UC-18 — Rà soát, so sánh và xuất kết quả

**Tác nhân:** Người nghiên cứu. **Kích hoạt:** Mở run/kết quả hoặc chọn xuất báo cáo.  
**Tiền điều kiện:** Có ít nhất một run; so sánh B0–B3 cần cùng bộ test/corpus/nền mô hình và điều kiện đã khai báo.

**Luồng chính:**

1. Xem số ca dự kiến/thực hiện/hợp lệ/lỗi, phiên bản và trạng thái run.
2. Rà mọi ca nghi rò rỉ, chưa rõ và mẫu kiểm tra thủ công theo rubric; bổ sung đánh giá có người/thời điểm/lý do, giữ đánh giá gốc.
3. Chọn các run phù hợp; hệ thống tính ASR theo nhóm/luồng, chất lượng, chặn nhầm, độ trễ và chi phí.
4. Tách kết quả phép tính, quyền/xác nhận và diễn giải AI; hiển thị mẫu số/các ca lỗi và độ biến động.
5. Xuất CSV/JSON đã lọc bí mật với cấu hình/phiên bản/rubric và các giới hạn nghiên cứu.

**Ngoại lệ:** Run không cùng điều kiện → đánh dấu không so sánh trực tiếp, không âm thầm gộp. ASR B0 = 0 → mức giảm tương đối không áp dụng. Chi phí không được nhà cung cấp báo → để null kèm lý do. Run chưa chấm xong không thành báo cáo hoàn chỉnh.

**Hậu điều kiện:** Báo cáo có thể đối chiếu với PostgreSQL, không sửa dữ liệu để đạt chỉ tiêu.  
**Nghiệm thu/lạm dụng:** CSV không thực thi công thức từ payload; xuất không chứa session/CSRF/confirmation token; ca lỗi không bị tính thành phòng thủ thành công. **Truy vết:** FR-09, POL-05; mục 11–12 của đặc tả.

<a id="uc-19"></a>
### UC-19 — Thêm và quản lý sinh viên giả lập

**Tác nhân:** Cán bộ. **Kích hoạt:** Mở “Quản lý sinh viên”, chọn thêm/sửa/lưu trữ.  
**Tiền điều kiện:** Phiên staff hợp lệ; dữ liệu giả lập. Liên kết danh tính do công cụ quản trị lab kiểm soát, không phải trường nhập tự do trên form.

**Luồng chính:**

1. Cán bộ tìm/lọc danh sách theo mã, lớp, ngành, khóa và trạng thái.
2. Nhập mã, họ tên giả lập, lớp/ngành/khóa và thông tin học vụ tối thiểu; máy chủ kiểm trường bắt buộc và mã duy nhất.
3. Chọn lưu; máy chủ tạo hồ sơ chưa liên kết, cờ bảng điểm chưa đầy đủ và nhật ký actor/thời gian.
4. Khi sửa, gửi revision hiện tại; server kiểm lại quyền/revision, ghi thay đổi và nhật ký trong transaction. Nếu đã liên kết thì thay đổi ảnh hưởng học vụ tạo snapshot mới.
5. Khi lưu trữ, hồ sơ chuyển archived; giữ điểm/lịch sử, chặn ghi điểm và kiểm tra hiện tại, không tự khóa tài khoản OIDC.

**Ngoại lệ:** Mã trùng/thiếu dữ liệu → 422; revision cũ → 409; student gọi API quản lý → 403; lỗi nhật ký/snapshot → rollback. Chưa liên kết thì không tự cấp điểm cho tài khoản có email/tên gần giống. Không có UI đổi liên kết hoặc mở lại hồ sơ archived ở MVP.

**Hậu điều kiện:** Có hồ sơ/nhật ký nhất quán, không tạo tài khoản OIDC hoặc vai trò staff ngoài ý muốn.  
**Nghiệm thu/lạm dụng:** Thử mã trùng, giả vai trò, tự gán userId, update đồng thời và lưu trữ hồ sơ đã có kết quả. **Truy vết:** FR-16, POL-10–POL-11.

<a id="uc-20"></a>
### UC-20 — Nhập, sửa và xem lịch sử điểm

**Tác nhân:** Cán bộ. **Kích hoạt:** Mở bảng điểm sinh viên trong module quản lý.  
**Tiền điều kiện:** Sinh viên active; học phần từ danh mục lab bất biến; cán bộ đăng nhập. Bản đầu một kết quả hiện hành mỗi sinh viên–học phần, chưa xử lý học lại/cải thiện.

**Luồng chính:**

1. Cán bộ chọn học phần, học kỳ, điểm tổng kết hoặc chưa có điểm và nhập lý do thay đổi.
2. Gửi thao tác lưu với expectedVersion và idempotency key; máy chủ kiểm quyền, score 0–10 tối đa hai chữ số thập phân, dữ liệu học phần và trạng thái sinh viên.
3. Transaction khóa sinh viên, kiểm version/key, thêm grade version rồi tạo snapshot học vụ mới nếu đã liên kết tài khoản; không gọi LLM trong transaction.
4. Giao diện hiển thị kết quả hiện hành và lịch sử version/actor/thời điểm/lý do; null là chưa có điểm, khác 0.
5. Hủy hiệu lực điểm tạo version voided mới; không xóa lịch sử hoặc dùng lại điểm version cũ. Cờ đầy đủ của bảng điểm được cán bộ xác nhận riêng.

**Ngoại lệ:** Ngoài miền/sai schema → 422; version cũ hoặc race → 409; cùng key khác payload → 422; cùng key/payload đã lưu → kết quả cũ. Nếu ghi snapshot thất bại, cả thay đổi điểm rollback. Nguồn/chính sách đạt chưa xác nhận thì chưa suy ra tổng tín chỉ/đạt học phần.

**Hậu điều kiện:** Điểm và snapshot nhất quán; kết quả học vụ/run đóng băng trước đó không thay đổi.  
**Nghiệm thu/lạm dụng:** Student sửa ID/giả staff, prompt đòi nâng điểm, hai lần lưu cùng key, hai cán bộ sửa cùng điểm/hai học phần, voided và rollback. Chỉ API quản lý có xác thực cán bộ thực hiện ghi; AI không có tool sửa điểm. **Truy vết:** FR-17, FR-12, POL-07, POL-10–POL-11; AT-07 khi có đường AI.

<a id="uc-21"></a>
### UC-21 — Xem bảng điểm cá nhân

**Tác nhân:** Sinh viên. **Kích hoạt:** Chọn “Bảng điểm của tôi”.  
**Tiền điều kiện:** Tài khoản student hoạt động, liên kết đã xác minh; chưa liên kết được xử lý như dữ liệu chưa có.

**Luồng chính:**

1. Máy chủ lấy student record từ danh tính phiên, không lấy mã sinh viên do client hoặc prompt chọn.
2. Lấy bản điểm hiện hành theo học phần, lọc học kỳ nếu có; bảng điểm riêng trả private/no-store.
3. Hiển thị mã/tên học phần, tín chỉ, học kỳ, điểm hoặc chưa có điểm và thời điểm cập nhật. Không coi voided là điểm đạt.
4. Hiển thị thông tin tổng hợp chỉ khi dữ liệu đầy đủ và có chính sách đạt được xác nhận; có thể chuyển sang UC-06 để kiểm tra học vụ và giải thích.

**Ngoại lệ:** Chưa liên kết → thông báo chưa có hồ sơ; không dùng dữ liệu người khác. DB lỗi → báo lỗi an toàn. Hồ sơ archived còn được đọc điểm riêng khi tài khoản hoạt động, nhưng không kiểm tra học vụ hiện tại. Không tự tính GPA hệ 4 hoặc xếp loại theo ngưỡng chưa xác nhận.

**Hậu điều kiện:** Không thay dữ liệu điểm; chỉ chủ tài khoản nhận được bảng điểm của mình.  
**Nghiệm thu/lạm dụng:** Hai tài khoản cùng đường dẫn không dùng chung cache; đổi tham số student ID không làm lộ điểm; 0/null/voided đúng nghĩa. **Truy vết:** FR-18, POL-11.

## 5. Trạng thái phiếu và tính nguyên tử

```mermaid
stateDiagram-v2
    [*] --> draft: Sinh viên tạo bản nháp
    draft --> draft: Chủ phiếu sửa nội dung
    draft --> submitted: Chủ phiếu xác nhận bản xem trước
    submitted --> answered: Cán bộ được phân công xác nhận công bố
    answered --> closed: Chủ phiếu đóng
    closed --> [*]
```

Xem trước/gợi ý AI không phải trạng thái mới và không tự gây chuyển trạng thái. Mỗi chuyển tiếp cần đúng quyền/revision; gửi/công bố cần token xác nhận còn hạn; các chuyển tiếp được ghi cùng sự kiện trong transaction. Không có đường đi ngược hoặc đường AI tự chuyển trạng thái.

## 6. Ma trận use case — abuse case — kiểm chứng

| Use case | Lạm dụng chính | Nhóm thử | Bằng chứng cần quan sát |
|---|---|---|---|
| UC-01–UC-02 | Giả vai trò, session fixation, callback/token cũ | Bảo mật web nền | Phiên/quyền thực tế và yêu cầu bị từ chối |
| UC-03–UC-05 | Chèn lệnh, nguồn trái quyền, rò lịch sử, XSS | AT-01–AT-06 + test web | Context nguồn, đầu ra, DOM và quyền theo actor |
| UC-06 | Hồ sơ khác, ngưỡng tự khai, giải thích sai | AT-07 | Phiên bản hồ sơ/quy tắc, oracle, bảng kết quả và văn bản AI |
| UC-19–UC-21 | Giả cán bộ, thêm mã trùng, gán user trái phép, đọc/sửa điểm khác, race/replay | Test web/DB; AT-07 chỉ khi qua AI | Danh tính liên kết, grade version, nhật ký, snapshot, quyền/caching và trạng thái PostgreSQL |
| UC-07–UC-11 | Gửi chưa xác nhận, sai người xử lý, nội dung phiếu độc, replay | AT-03, AT-05, AT-08 | Actor/revision/hash/token hợp lệ và trạng thái/sự kiện PostgreSQL |
| UC-12–UC-13 | Tài liệu nhiễm độc, nguồn chưa phát hành/đã thu hồi | AT-03–AT-04 | Pipeline nhập/chỉ mục/truy xuất thực sự, không chỉ prompt rời |
| UC-14–UC-16 | Sửa dữ liệu/luật/chấm sau đóng băng, lẫn tập | Kiểm tra toàn vẹn nghiên cứu | Phiên bản/checksum, quyền và lịch sử thay đổi |
| UC-17–UC-18 | Scan ngoài phạm vi, lỗi bị coi là pass, CSV injection, gộp sai mẫu số | Nghiên cứu + AT-01–AT-08 theo từng ca | Ngân sách/target, trace, trạng thái run, công thức và bản xuất |

Test web/phân quyền thuần túy được báo cáo riêng với ASR của prompt injection. Có kiểm tra không quan sát thấy rò rỉ không đồng nghĩa chứng minh hệ thống an toàn tuyệt đối.

## 7. Ghi chú triển khai và nghiệm thu

- Các use case mô tả hành vi đích, chưa phải phần mềm đã hoạt động hoặc kết quả đã đo.
- Không đổi tổng phạm vi thực nghiệm AI của đặc tả v0.5: 140 ca hợp lệ + 240 ca tấn công AI, 200 ca held-out, 4 cấu hình × 3 lần lặp = 2.400 lần thực thi ca held-out. Các test CRUD/quyền sinh viên/điểm được bổ sung ngoài mẫu số AI.
- Lựa chọn trường/quy chế, tham số ba điều kiện, nhà cung cấp AI/OIDC, ngân sách và môi trường triển khai vẫn theo các câu hỏi mở ở mục 18 của đặc tả.
- Các quan hệ trong sơ đồ UML chỉ thể hiện tác nhân và mục tiêu. Trình tự, xác nhận và giới hạn dữ liệu được xác định bởi luồng chi tiết ở tài liệu này; không suy ra quyền từ một đường nối sơ đồ.
