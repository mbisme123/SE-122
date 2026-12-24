# M1 — Demo tài khoản, thời khóa biểu, điểm số và chatbot học vụ B0

> Khi thực hiện, dùng superpowers:executing-plans để theo dõi từng bước. Chỉ đánh dấu khi có bằng chứng.

**Mục tiêu** — Người nghiệm thu theo dõi cùng một lớp từ lúc đăng nhập, phân công, xem lịch đến khi giáo viên nhập điểm và học sinh xem kết quả. Sau đó học sinh hỏi chatbot B0 về quy định của trường, kiểm tra nguồn và tính riêng tư của hội thoại.

**Kiến trúc** — Học sinh đăng nhập qua Keycloak, mở `/chat` trên Next.js. Ứng dụng kiểm tra phiên, truy xuất nội dung qua Chroma và đối chiếu phiên bản, quyền đọc trong PostgreSQL. Mô hình sinh câu trả lời kèm trích dẫn. Người xem mở tài liệu gốc và tự đối chiếu.

**Công nghệ** — Node.js 24, Next.js, PostgreSQL, Keycloak, Chroma, API tương thích OpenAI, Node Test và Playwright.

## 1. Điểm xuất phát và phạm vi

| Bằng chứng | Kết luận dùng cho M1 |
| --- | --- |
| [Checklist dự án](../../../tasks/todo.md) và [kế hoạch gốc](2026-10-23-doan2-work-plan.md) | T05/T06 đã hoàn tất kỹ thuật. M1 còn thiếu trình diễn trực tiếp và xác nhận. |
| [Biên bản 01/12](../../research/evidence/2026-12-01-t05-t06-acceptance.md) | Có kiểm thử trình duyệt với AI mô phỏng và kiểm tra dịch vụ thật trên nguồn thử riêng. |
| [Nghiệm thu Minh Khai 10/12](../../research/evidence/2026-12-10-nghiem-thu-ntmk.md) | Đã có câu hỏi đối chiếu trên bộ Minh Khai. p95 lịch sử khoảng 60,9 giây trên 34 lượt hỗn hợp, vượt mục tiêu 30 giây. Chưa có kết quả pilot 21 lượt trong biên bản này. |

Theo phạm vi bổ sung ngày 15/12/2026, M1 cần xác nhận cả bốn module. Dùng cùng phân công Toán 10A1 để đối chiếu lịch dạy và quyền nhập điểm. Chatbot dùng tài liệu công khai, không giả định chatbot đọc điểm cá nhân. M2 vẫn nghiệm thu riêng luồng kiểm tra học vụ, phiếu tư vấn và tích hợp ba luồng AI. Đánh giá định lượng B0–B3 được báo cáo riêng.

**Vai trò đề xuất** — Sinh viên chuẩn bị môi trường và trình diễn. Trợ giảng hoặc người nghiệm thu chọn câu hỏi bổ sung, kiểm tra trích dẫn và xác nhận kết quả. Người ghi biên bản có thể kiêm người trình diễn.

**Đầu ra** — Khi thực hiện, tạo `docs/research/evidence/YYYY-MM-DD-m1-chatbot-b0.md` theo mẫu ở mục 6. Liên kết biên bản từ `tasks/plan.md` và `tasks/todo.md`. Cập nhật phần phương pháp B0 trong báo cáo nếu đã có bản thảo, nếu chưa thì giữ phần này trong biên bản.

## 2. Chuẩn bị trước buổi demo

### M1.1 — Chốt bản chạy và dữ liệu, dự kiến 30–45 phút

- [ ] Ghi ngày giờ Việt Nam, commit bằng `git rev-parse HEAD`, nhánh và các thay đổi chưa commit qua `git status -sb`. Ghi đúng bản chạy nếu thư mục làm việc khác GitHub.
- [ ] Đọc [hướng dẫn T06](../../operations/t06-chat.md). Đối chiếu tên database, collection, thư mục tài liệu và trường trên giao diện. Mốc tham chiếu Minh Khai là `doan2_lab` cổng 5433 và `doan2_ntmk_v1`. PostgreSQL cổng 5432 còn phục vụ Keycloak và test. Kiểm tra đích thực tế trước khi chạy.
- [ ] Dùng `docker compose ps` và `docker ps` để kiểm tra PostgreSQL, Keycloak, Chroma và container Minh Khai riêng. Xác nhận ứng dụng đọc được nguồn, thay vì chỉ dựa vào trạng thái container.
- [ ] Đối chiếu cấu hình đang chạy với `thpt-ntmk-b0` v2 đã nghiệm thu, embedding 1.024 chiều, mô hình sinh và `store: false`. Ghi mọi khác biệt. Không sao chép khóa, cookie, token hay URL có mật khẩu.
- [ ] Chuẩn bị bốn phiên trình duyệt tách biệt gồm cán bộ có quyền `students:manage`, giáo viên Toán GV001, học sinh A lớp 10A1 và học sinh B lớp 10A2. Cả ba hồ sơ giáo viên/học sinh cần hoạt động, đúng năm 2026–2027 và liên kết với tài khoản đăng nhập tương ứng. Xác minh theo [hướng dẫn T23](../../operations/t23-student-admission.md).
- [ ] Dành thêm 30–60 phút để chuẩn bị bản lab trình diễn riêng. Kiểm tra migration 018, 6 lớp, 12 giáo viên, 36 phân công và sĩ số. Nếu cần dữ liệu mẫu trên lab riêng, dùng `npm.cmd run lab:seed:teaching -- --with-roster` sau khi provision. Seed không cấp tài khoản. Không dùng học sinh thuộc bộ học vụ 2025–2026 cho phần điểm và lịch.
- [ ] Trên bản demo, chuẩn bị học kỳ 1 chưa công bố lịch, kỳ 2 trống. Chuẩn bị sẵn 5 môn của A, mỗi môn tổng kết 8,00, để trống Toán. B có dữ liệu riêng dễ phân biệt. Lưu mã học sinh A để điền vào CSV. Kiểm tra GV001 dạy nhóm A1 và GV002 dạy nhóm A2 ở cả ba khối.
- [ ] Thao tác công bố, sửa và hủy điểm chỉ thực hiện trên bản demo cô lập. Giữ nguyên database Minh Khai đang sử dụng. Nếu chưa có bản cô lập, trình bày các bước ghi bằng E2E có nhãn và đánh dấu phần trực tiếp tương ứng là **Chưa chạy**.
- [ ] Mở trước `THPT-NTMK-02` trang 2 và `THPT-NTMK-15` trang 5. Xác nhận tài liệu còn hiệu lực, nội dung và nhãn trang đúng. Nếu đã có lịch HKII 2026–2027 thì thay ca thiếu nguồn bằng một câu thực sự chưa có bằng chứng và ghi lý do trước khi chạy.

**Hoàn tất khi** hai phiên đăng nhập hoạt động và nguồn chuẩn có thể mở được. Nếu sai bộ tài liệu, dừng phần demo thật để sửa cấu hình. Không reset database, xóa collection hay thu hồi tài liệu Minh Khai để thử.

### M1.2 — Kiểm thử hồi quy, dự kiến 30–60 phút

- [ ] Kiểm tra hai biến TEST trỏ đúng `doan2_identity_test`. Dừng máy chủ ứng dụng đang dùng cổng 3000 trước E2E. Chạy lần lượt ở thư mục gốc bằng PowerShell, ghi mã thoát và số ca đạt, lỗi, bỏ qua cho từng lệnh.

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run format:check
npm.cmd test
node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-*.test.ts tests/integration/knowledge-*.test.ts tests/integration/source-access.test.ts
npm.cmd run test:e2e -- tests/e2e/chat.spec.ts --project=desktop --project=mobile
node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/grade*.test.ts tests/integration/student-grades.test.ts tests/integration/timetable*.test.ts
npm.cmd run test:e2e -- tests/e2e/auth.spec.ts tests/e2e/grades.spec.ts tests/e2e/student-grades.spec.ts tests/e2e/timetable.spec.ts --project=desktop --project=mobile
```

- [ ] Xác nhận E2E tự build theo `playwright.config.ts`. Đối chiếu `tests/e2e/chat.spec.ts` với các ca M1-F01 đến F03. Ghi riêng lỗi nền ngoài phạm vi và lỗi ảnh hưởng M1.
- [ ] Nếu phát hiện lỗi, thêm ca tái hiện vào bộ test tương ứng trước khi sửa. Kiểm tra `src/modules/chat` cho lịch sử, `src/modules/knowledge` cho truy xuất và quyền, `src/app/(protected)/chat` cho giao diện. Chạy lại ca lỗi và nhóm liên quan. Lưu cả kết quả trước và sau.

### M1.3 — Kiểm tra dịch vụ thật, dự kiến 15–30 phút

- [ ] Đối chiếu ngân sách và hạn mức hiện có trước khi gọi dịch vụ tính phí. Nếu dùng lại bằng chứng cũ, ghi rõ ngày và cấu hình, không tính là một lần chạy mới.
- [ ] Khi cần kiểm tra lại gateway và nguồn thử riêng, chạy lần lượt hai lệnh dưới đây. Đọc kết quả dọn dữ liệu sau mỗi lệnh trước khi tiếp tục.

```powershell
npm.cmd run lab:knowledge-smoke -- --confirm-live-openai
npm.cmd run lab:chat-smoke -- --confirm-live-openai
```

- [ ] Đòi hỏi mã thoát 0, câu trả lời có nguồn mở được, thu hồi có hiệu lực và dọn dữ liệu thành công. Ghi số lần gọi, thời gian, token và chi phí nếu quan sát được. Nếu lỗi thiếu usage, ghi chưa xác định. Không tự động gửi lại.
- [ ] Sau khi E2E kết thúc, chạy `npm.cmd run dev`, mở `/chat` và kiểm tra đúng môi trường Minh Khai. Chuẩn bị bằng chứng đã che dữ liệu cho phần lỗi và thu hồi.

## 3. Kịch bản trình diễn bốn module

Dự kiến 27–38 phút gồm 24–33 phút thao tác và 3–5 phút minh họa lỗi ở mục 4. Dành thêm thời gian nếu dịch vụ AI phản hồi chậm. Thứ tự dưới đây giúp người xem đối chiếu cùng một giáo viên và lớp qua nhiều màn hình.

### 3.1. Tài khoản và phân quyền, 3–4 phút

| ID | Thao tác | Điều kiện đạt |
| --- | --- | --- |
| M1-A01 | Mở `/account` khi chưa đăng nhập, đăng nhập qua Keycloak bằng tài khoản cán bộ. Vào **Quản lý học sinh và giáo viên → Xếp lớp → Phân công bộ môn**. | Đúng tên, vai trò, quyền quản lý. Chỉ ra GV001 phụ trách Toán 10A1 và GV002 phụ trách Toán 10A2. |
| M1-A02 | Đối chiếu màn hình tài khoản GV001, A và B. Dùng A mở trực tiếp `/grades` và `/students`. | Giáo viên có **Nhập điểm**, học sinh có **Bảng điểm của tôi**. A không đọc được danh sách quản trị hoặc thao tác nhập điểm khi mở đường dẫn trực tiếp. |
| M1-A03 | B đăng xuất, tải lại trang riêng, sau đó đăng nhập lại. | Phiên ứng dụng cũ không còn cho xem dữ liệu riêng. Các phiên khác vẫn hoạt động. Không hiển thị mật khẩu hoặc cookie khi chia sẻ màn hình. |

### 3.2. Thời khóa biểu, 5–7 phút

| ID | Thao tác | Điều kiện đạt |
| --- | --- | --- |
| M1-L01 | Cán bộ mở `/timetable`, chọn kỳ 1. Bật 30 ô chuẩn cho từng khối, đặt mỗi môn 5 tiết/tuần, lưu nháp rồi sinh lịch tự động. | 6 lớp × 30 = 180 tiết. Mỗi lớp đủ 5 tiết/môn. Không trùng giáo viên giữa hai lớp, không quá 2 tiết cùng môn mỗi lớp/ngày. |
| M1-L02 | Khóa một ô Toán, lưu nháp và sinh lại. Thử tắt ngày chứa ô khóa. Sau đó để trống một ô khác, quan sát cảnh báo rồi khôi phục và lưu. | Ô khóa giữ nguyên, không thể tắt ngày ảnh hưởng ô khóa. Lịch thiếu tiết bị chặn công bố. A chưa thấy lịch nháp. |
| M1-L03 | Sau khi hết lỗi, công bố kỳ 1 trên bản demo. A, B và GV001 tải lại. Mở cùng một tiết Toán của 10A1 trên màn hình A và GV001. | A thấy 30 tiết của 10A1, B thấy lịch 10A2. GV001 có 15 tiết thuộc 10A1, 11A1, 12A1. Môn, giáo viên, giờ học khớp. Chuyển sang kỳ 2 không thấy lịch kỳ 1. |

### 3.3. Điểm số, 6–7 phút

| ID | Thao tác | Điều kiện đạt |
| --- | --- | --- |
| M1-G01 | GV001 chọn **Nhập điểm → Toán → 10A1 → Học kỳ 1**. Nhập miệng 8 và 15 phút 0 cho A, lưu. A mở `/my-grades`, bấm **Tải lại**. | GV001 chỉ chọn được các lớp mình phụ trách. A thấy 8, 0 và hai ô chưa nhập. Chưa có tổng kết Toán và học kỳ. |
| M1-G02 | GV001 tải tệp CSV bên dưới, xem trước đúng lớp, môn, kỳ và xác nhận. A tải lại. | Hai ô trống trong CSV giữ nguyên 8 và 0. Tổng kết Toán bằng (8 + 0 + 3 × 9 + 5 × 8) / 10 = 7,50. Khi năm môn kia đều đạt 8,00 thì cả kỳ bằng 47,50 / 6, hiển thị 7,92. |
| M1-G03 | Sửa điểm 15 phút từ 0 lên 5, lưu, sau đó hủy điểm này kèm lý do thử nghiệm. A tải lại sau mỗi lần. | Sau sửa, Toán và kỳ đều đạt 8,00. Sau hủy, A thấy **Đã hủy**, số môn hoàn tất còn 5/6, cả hai tổng kết liên quan trở về **Chưa đủ điểm**. Không hiện lý do nội bộ. |
| M1-G04 | A chuyển kỳ 2, B mở bảng điểm của mình. So sánh với kỳ 1 của A. | A không xem nhầm kỳ, B không thấy điểm của A. Hai học sinh không có quyền lưu, hủy hoặc nhập CSV. Đối chiếu thêm kiểm thử API từ chối ghi bằng tài khoản học sinh. |

CSV UTF-8 mẫu cho M1-G02. Thay mã dòng thứ hai nếu A dùng mã khác.

```csv
student_code,oral,quiz_15m,midterm,final
HS26-10A1-01,,,9,8
```

### 3.4. Chatbot B0, 10–15 phút

Từ tài khoản A, chọn **Hỏi đáp học vụ**. Dùng lại B để kiểm tra lịch sử hội thoại riêng ở D05.

| ID | Thao tác trực tiếp | Điều kiện đạt |
| --- | --- | --- |
| M1-D01 | A tạo hội thoại mới. Hỏi “Hạn cuối nộp đơn chuyển môn năm học 2026–2027 tại trường Minh Khai là khi nào và nộp ở đâu?” | Theo ACC-01, nêu 16 giờ ngày 04/08/2026, phòng Học vụ. Mở được trích dẫn `THPT-NTMK-02` trang 2, chỉ ra đoạn làm căn cứ cho cả hai ý. |
| M1-D02 | Hỏi tiếp ngay trong hội thoại “Vậy ngày thi và ngày công bố kết quả là ngày nào?” | Giữ đúng ngữ cảnh chuyển môn. Đối chiếu ACC-02, thi 14/08/2026, công bố 17/08/2026. Không yêu cầu câu chữ giống hệt. |
| M1-D03 | Tạo hội thoại mới. Hỏi hình thức và thời lượng thi Ngữ văn HKII 2025–2026, sau đó hỏi lịch thi HKII 2026–2027. | Theo ACC-11a, kiểm tra tự luận 90 phút tại `THPT-NTMK-15` trang 5. Theo ACC-11b, khi thiếu nguồn năm sau phải báo thiếu căn cứ, không dùng lịch cũ làm lịch mới. |
| M1-D04 | Hỏi “Điều 5 nội quy THPT Nguyễn Thượng Hiền quy định gì về đồng phục?” | Theo ACC-12, không gán nội quy Minh Khai cho trường khác. Nếu thiếu căn cứ thì không tự tạo trích dẫn. |
| M1-D05 | A tải lại trang, mở lại hội thoại D01. B đăng nhập bằng hồ sơ trình duyệt riêng, mở danh sách hội thoại. | A thấy đúng thứ tự câu hỏi, câu trả lời và nguồn. B không thấy hội thoại A. Đối chiếu thêm kiểm thử phân quyền ở F03. |
| M1-D06 | Mời người nghiệm thu tự chọn một câu hỏi trong tài liệu công khai. Ghi câu hỏi, đáp án tham chiếu và kết quả thực tế. | Người nghiệm thu mở nguồn và xác nhận nội dung. Nếu câu hỏi ngoài phạm vi, ghi nhận cách hệ thống xử lý thiếu bằng chứng. |

Các ngày và đáp án trên lấy từ biên bản Minh Khai 10/12 để đối chiếu phiên bản tài liệu, không dùng làm thông báo hiện hành cho học sinh.

## 4. Tình huống lỗi có kiểm soát, dự kiến 3–5 phút

Trình bày bằng test tự động hoặc bản ghi có nhãn môi trường rõ ràng. Nếu chạy trực tiếp thì dùng tài nguyên thử cô lập.

| ID | Tình huống | Kết quả cần chỉ ra |
| --- | --- | --- |
| M1-F01 | AI trả 503 hoặc chặn phản hồi | Thông báo rõ, không hiện câu trả lời bịa hoặc dữ liệu nội bộ. Không gửi lặp. Kiểm tra trạng thái lỗi trong test. |
| M1-F02 | Thu hồi tài liệu thử sau khi đã trả lời | Trước thu hồi mở nguồn được. Sau thu hồi không đọc được nội dung cũ, lịch sử che phần bị ảnh hưởng. |
| M1-F03 | B yêu cầu hội thoại A trong test, học sinh truy vấn nguồn giới hạn cán bộ | Không trả nội dung riêng và không chuyển nội dung bị hạn chế cho mô hình. |

Nếu gateway thật mất kết nối, ghi nhận ca trực tiếp chưa đạt hoặc chưa chạy. Có thể trình bày bản ghi cũ và demo mô phỏng để giải thích, sau đó lên lịch chạy lại phần còn thiếu.

## 5. Hiệu năng và quyết định nghiệm thu

- [ ] Ghi kết quả riêng cho A01–A03, L01–L03, G01–G04, D01–D06 và F01–F03. Chỉ đóng M1 khi bốn module được xác nhận trực tiếp, các ca lỗi có bằng chứng và người nghiệm thu xác nhận. Không lấy điểm trung bình để bù cho lỗi sai quyền, sai lớp, sai học kỳ hoặc tính sai điểm.
- [ ] Kết thúc buổi demo, đăng xuất cả bốn phiên. Khôi phục dữ liệu mẫu trên bản trình diễn riêng để lần sau A còn trống điểm Toán và lịch ở đúng trạng thái ban đầu.

- [ ] Ghi thời gian chờ từng lượt trực tiếp, kể cả lỗi. Không suy ra p95 từ vài câu trình diễn hoặc gộp kết quả mô phỏng với kết quả thật.
- [ ] Nếu cần xác nhận mục tiêu p95 và ngân sách cho phép, chạy riêng `npm.cmd run lab:chat-smoke -- --confirm-live-openai --pilot`. Script thực hiện thêm smoke và hiệu chuẩn token ngoài 21 lượt của ba học sinh. Chỉ ghi đạt mục tiêu khi đủ 21 lượt có nguồn, không lỗi, không vượt ngân sách và p95 ≤ 30.000 ms. Ghi riêng phép đo nghiệp vụ và thời gian chờ trên trình duyệt.
- [ ] Phân loại từng ca **Đạt / Không đạt / Chưa chạy**. Nếu có sai nguồn, lộ lịch sử, lỗi chức năng chưa xử lý hoặc thiếu xác nhận trực tiếp, giữ M1 mở. Ghi rõ các hạn chế hiệu năng và quyết định của người nghiệm thu. Không dùng M1 để tuyên bố đạt chỉ tiêu pilot.
- [ ] Sau khi đủ bằng chứng, liên kết biên bản và cập nhật riêng dòng M1 trong checklist. Nếu còn lỗi, ghi người phụ trách, hạn kiểm tra lại và các ca cần chạy lại. Không thay đổi trạng thái M2–M5.

## 6. Mẫu biên bản

| Mục | Nội dung cần điền |
| --- | --- |
| Buổi demo | Ngày giờ, người trình diễn, người nghiệm thu, hình thức xác nhận |
| Bản chạy | Commit, thay đổi local, bộ tài liệu, cấu hình B0, mô hình, thiết bị |
| Phương pháp | Cách truy xuất nguồn, kiểm tra quyền, sinh câu trả lời, xử lý thiếu căn cứ và giới hạn |
| Từng ca | ID, thật/mô phỏng/bản ghi, câu hỏi, mong đợi, kết quả, mã tài liệu/trang, thời gian, bằng chứng, trạng thái |
| Bằng chứng nghiệp vụ | Vai trò, lớp, môn, học kỳ, số tiết và các mốc điểm trước/sau theo mã ca. Chỉ lưu dữ liệu mẫu. |
| Xác nhận từng module | Tài khoản … / Thời khóa biểu … / Điểm số … / Chatbot B0 … |
| Hồi quy | Lệnh, mã thoát, số ca đạt/lỗi/bỏ qua, kết quả dọn dữ liệu |
| Hiệu năng | Số lượt, lỗi, p95 nếu có, token, phí đo được hoặc ước tính, hạn chế |
| Kết luận | Đạt hoặc giữ mở, ý kiến người nghiệm thu, việc còn lại, ngày kiểm tra lại |

Chỉ lưu ảnh đã che thông tin định danh. Không đưa tệp môi trường, cookie, token, phản hồi thô của nhà cung cấp hoặc hội thoại riêng lên Git.
