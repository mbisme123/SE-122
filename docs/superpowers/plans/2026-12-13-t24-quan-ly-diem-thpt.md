# Kế hoạch triển khai T24 — Nhập điểm THPT

> Khi triển khai từng tác vụ, dùng kỹ năng `superpowers:executing-plans` hoặc `superpowers:subagent-driven-development` theo phương thức đã thống nhất. Theo dõi từng bước bằng ô đánh dấu.

**Mục tiêu.** Giáo viên nhập hoặc sửa điểm từng phần, trực tiếp hoặc qua CSV, trong đúng lớp và môn được phân công. Hệ thống tự tính điểm tổng kết môn và điểm học kỳ ngay khi đủ dữ liệu.

**Kiến trúc.** Thêm module `grades` dùng danh mục lớp, hồ sơ và danh sách học sinh T23. Mỗi môn có một giáo viên phụ trách theo năm học, áp dụng cho cả sáu lớp và hai học kỳ. Nhập lẻ và CSV đi qua cùng nghiệp vụ ghi điểm, lưu phiên bản và cập nhật điểm tổng hợp trong PostgreSQL.

**Công nghệ.** Next.js App Router, TypeScript, PostgreSQL, Keycloak và Playwright. Trước khi viết mã Next.js, đọc hướng dẫn Route Handlers và Server/Client Components trong `node_modules/next/dist/docs/` theo AGENTS.md.

**Đặc tả.** Quy tắc T24 nằm ngay dưới đây. [Kế hoạch cũ](2026-10-23-doan2-work-plan.md#t24--nhậpsửa-điểm-và-snapshot-học-vụ-tuần-6) cung cấp yêu cầu phiên bản, gửi lặp an toàn, nhật ký và snapshot nguyên tử. [Phụ lục THPT](../specs/2026-10-24-thpt-scope-addendum.md) xác định phạm vi mô phỏng.

## Quy tắc điểm và quyền nhập

- Mỗi năm học có học kỳ 1 và 2. Mỗi học kỳ có đúng sáu môn: Toán, Lý, Hóa, Văn, Anh, Sinh. Mỗi môn có bốn cột nhập và một cột tổng kết tự tính.
- Khi đủ bốn cột, **tổng kết môn = (miệng + 15 phút + 3 × giữa kỳ + 5 × cuối kỳ) / 10**. Khi đủ tổng kết của cả sáu môn, **điểm học kỳ = tổng sáu điểm tổng kết / 6**. Hai học kỳ tính độc lập.
- Đề xuất dùng điểm từ 0 đến 10, tối đa hai chữ số thập phân. Ô chưa nhập hiển thị trống, điểm 0 vẫn được tính. Hiển thị kết quả đến hai chữ số thập phân, làm tròn nửa lên. Tính điểm học kỳ từ tổng kết môn ở độ chính xác đầy đủ trước khi làm tròn hiển thị.
- Cho phép nhập một hoặc nhiều ô trong mỗi lần lưu. Hủy hiệu lực điểm là thao tác riêng có lý do và lịch sử. Sau khi hủy, ô trở về trạng thái thiếu dữ liệu và các tổng kết phụ thuộc được tính lại ngay.
- Cán bộ có quyền `students:manage` chọn đúng sáu hồ sơ giáo viên T23, mỗi giáo viên cho một môn. Quyền ghi thuộc về tài khoản có vai trò `teacher`, liên kết với hồ sơ giáo viên đang hoạt động và được phân công môn đó trong năm học. Quyền này áp dụng cho cả hai kỳ và sáu lớp trong bảng dưới. Cán bộ quản lý phân công. Giáo viên chủ nhiệm nhập điểm môn được giao qua cùng quy tắc với giáo viên bộ môn.
- Môn khai báo trong hồ sơ T23 là văn bản tự do. Khi phân công, cán bộ xác nhận môn chuẩn và hồ sơ giáo viên bằng mã giáo viên, tránh cấp quyền tự động dựa trên tên hoặc chữ hiển thị. Nếu thay giáo viên giữa năm, cán bộ cập nhật một phân công của môn, áp dụng ngay cho cả sáu lớp và hai kỳ. Điểm cũ giữ người đã ghi.
- Chuyển lớp cùng năm giữ điểm theo học sinh. Sau khi chuyển từ 10A1 sang 10A2, giáo viên bộ môn vẫn có quyền nhập qua bảng điểm 10A2. Yêu cầu còn gửi theo 10A1 phải tải lại dữ liệu lớp. Nhật ký giữ lớp, giáo viên và phiên bản phân công tại thời điểm ghi. Học sinh ở nhóm chờ hoặc đã lưu trữ bị chặn ghi điểm.
- Điểm học kỳ được lưu để T25 đọc khi xây bảng điểm cá nhân. T24 cung cấp màn nhập điểm theo lớp và môn của giáo viên. Dữ liệu và kết luận học vụ T07/T08 tiếp tục dùng quy tắc riêng đã định nghĩa cho luồng đó.

### Phân công năm học 2026–2027

| Môn | Hồ sơ được phân công | Các lớp trong cả học kỳ 1 và 2 |
| --- | --- | --- |
| Toán | Giáo viên Toán | 10A1, 10A2, 11A1, 11A2, 12A1, 12A2 |
| Lý | Giáo viên Lý | 10A1, 10A2, 11A1, 11A2, 12A1, 12A2 |
| Hóa | Giáo viên Hóa | 10A1, 10A2, 11A1, 11A2, 12A1, 12A2 |
| Văn | Giáo viên Văn | 10A1, 10A2, 11A1, 11A2, 12A1, 12A2 |
| Anh | Giáo viên Anh | 10A1, 10A2, 11A1, 11A2, 12A1, 12A2 |
| Sinh | Giáo viên Sinh | 10A1, 10A2, 11A1, 11A2, 12A1, 12A2 |

Lưu **6 phân công** cho năm học. Mỗi giáo viên mở được **12 bảng điểm** theo lớp và học kỳ. Danh sách lớp lấy từ các lớp thực trong T23 và chỉ mở sáu mã trên cho năm học 2026–2027. Nếu lớp hoặc phân công thiếu trong lab, phần quản trị hiển thị trạng thái cần cấu hình. Môn chưa có phân công chưa mở nhập điểm.

## Luồng nhập và nhập CSV

1. Cán bộ mở **Phân công bộ môn** trong khu vực quản lý lớp, chọn năm học và gán hồ sơ giáo viên cho từng môn. Mỗi dòng hiển thị mã giáo viên, tên và môn trên hồ sơ để đối chiếu, cùng phạm vi sáu lớp và hai kỳ. Lưu một dòng áp dụng cho toàn bộ phạm vi của môn đó.
2. Giáo viên mở **Nhập điểm**, thấy tên môn cố định từ phân công, chọn một trong sáu lớp và học kỳ 1 hoặc 2. Danh sách hiển thị mã, họ tên, bốn ô điểm, tổng kết môn và trạng thái lưu. Giáo viên lưu một hàng ngay cả khi các ô còn thiếu.
3. Giáo viên tải CSV mẫu hoặc tải CSV lên trong lớp–môn–học kỳ đang chọn. Mẫu UTF-8 dùng tiêu đề `student_code,oral,quiz_15m,midterm,final`. Dấu chấm dùng cho phần thập phân trong CSV. Mã học sinh giữ số 0 ở đầu. Ô trống giữ nguyên giá trị hiện tại, ô có số 0 ghi điểm 0. Đề xuất giới hạn 100 dòng và 64 KiB theo luồng CSV xếp lớp.
4. Màn xem trước báo số dòng sẽ đổi, dòng giữ nguyên và lỗi từng dòng. Mã trùng, học sinh ngoài lớp hoặc điểm sai làm bản nhập chưa thể xác nhận. Xác nhận ghi toàn bộ các thay đổi trong một giao dịch. Nếu phân công, lớp hoặc điểm hiện hành đã đổi, báo bản xem trước cũ để giáo viên tải lại.

```csv
student_code,oral,quiz_15m,midterm,final
00101,8,7,,
00102,,0,7.5,
```

Ví dụ, nếu tải mẫu trên vào **Toán · 10A1 · Học kỳ 1**, dòng đầu chỉ cập nhật điểm miệng và 15 phút của `00101`. Dòng thứ hai ghi điểm 15 phút bằng 0 và giữa kỳ bằng 7,5 cho `00102`. Bản xem trước luôn hiện tên lớp, môn và học kỳ sắp ghi. Một CSV áp dụng cho đúng một bảng điểm.

## Cấu trúc dự kiến

| Khu vực | Trách nhiệm |
| --- | --- |
| `migrations/016-thpt-grades.ts`, `scripts/migrate.ts`, `scripts/provision-lab.ts` | Danh mục sáu môn, phân công, điểm hiện hành, lịch sử, snapshot học kỳ, biên nhận CSV và quyền PostgreSQL. |
| `src/contracts/grades.ts`, `src/modules/grades/domain/rules.ts` | Mã môn, kiểu dữ liệu, chuẩn hóa điểm và tính tổng kết. |
| `src/modules/grades/application/assignments.ts`, `grades.ts`, `imports.ts`, `ports/store.ts`, `infrastructure/postgres.ts`, `public.ts` trong module `grades` | Phân công, đọc/ghi theo quyền, xem trước CSV, giao dịch và API công khai của module. |
| `src/modules/manifest.ts`, `src/server/composition/grades.ts`, `src/server/grades-next-adapter.ts`, `src/app/api/teaching-assignments/`, `src/app/api/gradebooks/` | Đăng ký module, khởi tạo store, kiểm tra phiên/CSRF và các điểm vào HTTP. |
| `src/app/(protected)/grades/page.tsx`, `gradebook-workspace.tsx` cùng thư mục, `src/app/(protected)/students/roster-workspace.tsx` | Nhập điểm theo phân công và quản lý phân công trong luồng quản lý lớp. |

### Dữ liệu và khóa chính

| Dữ liệu | Khóa hoặc phạm vi | Quy tắc |
| --- | --- | --- |
| Phân công bộ môn | `(school_year, subject_code)` | Mỗi hồ sơ giáo viên xuất hiện tối đa một môn trong mỗi năm. Tăng revision khi thay giáo viên, ghi lịch sử ai đổi và thời điểm. |
| Bảng điểm | `classId`, `term`, môn suy từ phiên giáo viên | Máy chủ lấy năm học từ lớp và đối chiếu danh mục sáu lớp trước khi truy vấn học sinh. |
| Điểm môn hiện hành | `(student_id, school_year, term, subject_code)` | Bốn cột điểm tùy chọn, trạng thái từng cột và revision. Tổng kết có thể rỗng. Lưu lớp lúc ghi trong nhật ký thay đổi. |
| Phiên bản điểm | Khóa điểm môn và revision | Lưu thay đổi và lý do hủy hiệu lực. Thêm bản ghi mới cho mỗi lần dữ liệu thực sự đổi. |
| Snapshot học kỳ | `(student_id, school_year, term, revision)` | Lưu trạng thái sáu môn, điểm kỳ nếu đủ và phiên bản công thức. Điểm và snapshot cùng commit hoặc cùng rollback. |
| Bản xem trước CSV | `importId` gắn với người tạo và `classId`, `term`, môn, revision phân công | Lưu mã học sinh, revision điểm của dòng được ghi và dữ liệu đã kiểm tra. Xác nhận lặp trả biên nhận cũ nếu vẫn có quyền. |

Điểm nhập được chuẩn hóa thành số nguyên phần trăm. Tổng kết môn lưu ở độ chính xác phần nghìn vì tổng có trọng số chia 10. Điểm kỳ lấy tổng sáu kết quả phần nghìn chia 6 và chỉ làm tròn tại bước xuất kết quả. Phân biệt ba trạng thái của từng cột: **chưa nhập**, **có điểm**, **đã hủy**. Cả hai trạng thái thiếu điểm đều đưa `null` vào công thức.

### Phản hồi khi không thể ghi

| Tình huống | Kết quả |
| --- | --- |
| Phiên hết hạn, tài khoản có quyền không phù hợp hoặc chưa được phân công | 401 khi thiếu phiên. 403 khi phiên hợp lệ nhưng thiếu quyền. |
| Mã lớp ngoài phạm vi hoặc học sinh ngoài bảng điểm đang mở | 404. Phản hồi không chứa dữ liệu điểm của lớp hoặc học sinh đó. |
| Điểm ngoài thang, kỳ sai hoặc payload cố chỉ định môn | 400. Hiện thông báo ở trường tương ứng. |
| Điểm hoặc phân công đã đổi từ lúc mở bản chỉnh sửa | 409. Tải lại dữ liệu trước khi lưu. |
| CSV có dòng không hợp lệ | Hiện lỗi theo dòng ở bản xem trước. Máy chủ kiểm tra lại trước khi cho xác nhận. |

## Các bước triển khai

### 1. Khoá quy tắc tính bằng unit test

- [x] Trong `tests/unit/grades.test.ts`, kiểm tra `calculateSubjectTotal({oral: 8, quiz15m: 7, midterm: 9, final: 8})` trả **8,20**, ô thiếu trả `null` và bốn số 0 trả 0. Kiểm tra sáu tổng kết 8,20 / 7,00 / 8,00 / 9,00 / 6,00 / 10,00 cho điểm kỳ **8,03**. Với năm môn, kỳ trả `null`. Kiểm thêm biên 0/10, điểm âm, điểm trên 10, hơn hai chữ số thập phân và ca làm tròn đúng nửa.
- [x] Chạy `node --test tests/unit/grades.test.ts` để xác nhận các ca mới thất bại trước khi triển khai.
- [x] Tạo kiểu `SubjectCode` từ `MATH | PHYSICS | CHEMISTRY | LITERATURE | ENGLISH | BIOLOGY`, `Term = 1 | 2`, và `GradeScores` với bốn trường điểm hoặc `null`. Tạo `calculateSubjectTotal(scores: GradeScores): number | null` và `calculateTermTotal(totals: Record<SubjectCode, number | null>): number | null`. Chuẩn hóa điểm và tính bằng số nguyên theo thang thích hợp để tránh sai số khi làm tròn.
- [x] Chạy lại unit test. Ghi thay đổi tính điểm thành một commit riêng khi triển khai.

### 2. Phân công giảng dạy và chặn truy cập sai phạm vi

- [x] Viết `tests/integration/grade-assignments.test.ts`. Với sáu giáo viên đã gán, kiểm tra mỗi người mở được sáu lớp × hai kỳ và kết quả chỉ chứa điểm môn của họ. Kiểm tra giáo viên Lý gửi thêm trường `subject: "MATH"` bị từ chối, lớp 10A3 hoặc nhóm chờ bị chặn, và giáo viên Lý làm GVCN 10A1 vẫn chỉ nhập được Lý. Kiểm thêm học kỳ 3, tài khoản chưa liên kết, hồ sơ lưu trữ, gán trùng một giáo viên cho hai môn và thay người phụ trách.
- [x] Chạy nhóm test để xác nhận thất bại. Tạo migration và grant, áp dụng khóa duy nhất theo môn–năm học và giáo viên–năm học. Đăng ký module, composition và quyền truy cập qua `listTeachingAssignments(ctx, schoolYear)` và `setTeachingAssignment(ctx, {schoolYear, subject, teacherId, expectedRevision})`. Dùng danh sách giáo viên T23 khi chọn người và ghi nhật ký phân công.
- [x] Mở `GET/PUT /api/teaching-assignments` dành cho cán bộ, `GET /api/gradebooks?schoolYear=2026-2027` trả các lớp, kỳ và môn của giáo viên, cùng `GET /api/gradebooks/[classId]/terms/[term]` trả bảng điểm. Máy chủ xác định môn từ phiên và phân công đang có hiệu lực. Kiểm tra quyền ở mọi điểm vào. Chạy nhóm integration và `npm run architecture:check` trước khi commit lát cắt.

### 3. Nhập lẻ, chỉnh sửa và lưu snapshot nguyên tử

- [x] Viết `tests/integration/grades.test.ts` cho nhập hai ô rồi thêm hai ô, môn thứ sáu kích hoạt điểm kỳ, sửa và hủy làm tính lại, hai giáo viên ghi hai môn đồng thời, kỳ 1 và kỳ 2 độc lập, và lỗi ghi snapshot làm rollback cả điểm. Kiểm tra khi học sinh chuyển 10A1 → 10A2, giáo viên của cùng môn thấy điểm ở 10A2 và thao tác từ 10A1 bị từ chối. Kiểm tra revision cũ trả 409, gửi lại cùng khóa và cùng payload chỉ tạo một phiên bản, và lưu điểm đồng thời với thay giáo viên.
- [x] Chạy nhóm test để xác nhận thất bại. Triển khai `saveGrade(ctx, {classId, term, studentId, expectedRevision, scores}, idempotencyKey)` và `voidGrade(ctx, {classId, term, studentId, expectedRevision, field, reason}, idempotencyKey)`. Trường vắng trong `scores` giữ nguyên, điểm 0 được ghi như điểm khác. Mỗi thay đổi thực lưu một phiên bản gồm actor, thời gian và lớp lúc ghi.
- [x] Lưu điểm theo học sinh–năm học–học kỳ–môn. Trong giao dịch, khóa và xác thực phân công cùng hồ sơ giáo viên để thao tác thay người phụ trách hoặc khóa tài khoản có thứ tự rõ với thao tác ghi điểm. Khóa hồ sơ học sinh để tuần tự hóa cập nhật nhiều môn vào cùng snapshot, rồi kiểm lại học sinh còn hoạt động và đang ở lớp được chọn. Thống nhất thứ tự khóa với các luồng T23 và dùng cùng quy trình cho CSV. Ghi phiên bản điểm, tổng kết môn và snapshot học kỳ gồm điểm hiện hành của sáu môn, trạng thái đầy đủ và phiên bản công thức trước khi commit. Giữ snapshot cũ bất biến.
- [x] Mở `PATCH /api/gradebooks/[classId]/terms/[term]/students/[studentId]` và `POST` ở cùng đường dẫn nối thêm `/voids`. Dùng khóa idempotency theo người gọi và thao tác, đối chiếu lớp, kỳ, học sinh, môn và payload. Cùng khóa với payload khác trả 422, lần gửi lại vẫn phải qua kiểm tra quyền và phạm vi lớp hiện tại.
- [x] Chạy lại nhóm integration và unit. Kiểm tra fixture T07/T08 vẫn đọc đúng dữ liệu trước khi commit lát cắt.

### 4. Xem trước CSV và ghi theo lô

- [x] Viết `tests/integration/grade-imports.test.ts` với BOM, mã `00101`, ô trống giữ điểm 8, ô `0` ghi 0 và dòng có mã lặp hoặc sai lớp. Kiểm tra thay đổi điểm hoặc phân công sau xem trước, ghi lỗi giữa lô rollback toàn bộ và xác nhận lặp trả cùng kết quả.
- [x] Chạy nhóm test để xác nhận thất bại. Tái sử dụng phần đọc CSV đang có trong T23 qua giao diện dùng chung, theo ranh giới module. Triển khai `previewGradeImport(ctx, {classId, term}, bytes)` và `confirmGradeImport(ctx, {classId, term}, importId)`. Thêm `POST` ở `/api/gradebooks/[classId]/terms/[term]/imports` và đường dẫn nối thêm `/[importId]/confirmations`.
- [x] Lưu nội dung đã chuẩn hóa, revisions và người tạo của bản xem trước. Khi xác nhận, khóa học sinh theo thứ tự ID, kiểm lại quyền và revision, rồi gọi cùng nghiệp vụ ghi điểm trong một giao dịch. Đọc và trả biên nhận đã ghi cho lượt xác nhận lặp còn hợp quyền.
- [x] Chạy lại nhóm integration. Commit lát cắt CSV cùng test hồi quy.

### 5. Nối giao diện và nghiệm thu

- [x] Thêm `tests/e2e/grades.spec.ts` với luồng cán bộ lưu phân công Toán một lần → giáo viên Toán thấy sáu lớp → lưu điểm dở ở 10A1 kỳ 1 → tải lại → nhập phần còn thiếu qua CSV → nhìn thấy tổng kết môn. Đổi sang kỳ 2 và lớp 10A2 để kiểm tra dữ liệu riêng. Xác minh qua API/test store rằng điểm kỳ xuất hiện khi môn thứ sáu đủ điểm. Chạy test trước khi nối UI để xác nhận thiếu luồng.
- [x] Nối màn hình phân công và trang **Nhập điểm**. Thể hiện rõ `0`, ô trống, tổng kết chưa đủ điểm, lỗi dòng CSV và trạng thái dữ liệu đã đổi. Dùng phiên máy chủ cho dữ liệu điểm, phản hồi riêng tư và không cache.
- [x] Chạy `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run build` và `npm run test:e2e -- tests/e2e/grades.spec.ts --project=desktop --project=mobile` trên lab kiểm thử. Ghi kết quả và mẫu CSV trong `docs/operations/t24-grades.md`. Đối soát sáu cặp môn–mã giáo viên với hồ sơ T23, kiểm tra 12 bảng điểm của từng tài khoản và ghi tình trạng tài khoản chưa liên kết để xử lý trước khi mở tính năng. Commit cùng kết quả nghiệm thu và cập nhật checklist.

## Điểm cần rà soát khi nghiệm thu

| Tình huống | Kết quả phải đạt | Tác vụ |
| --- | --- | --- |
| Điểm 0, cột thiếu hoặc hủy hiệu lực | 0 vẫn tính, cột thiếu làm tổng kết liên quan để trống | 1, 3, 5 |
| Sáu giáo viên mở bảng điểm hoặc GVCN gọi API trực tiếp | Mỗi giáo viên nhập đúng một môn tại đủ sáu lớp, trong cả hai kỳ. URL và payload không cấp thêm quyền | 2, 5 |
| Hai giáo viên ghi đồng thời, hoặc học sinh vừa chuyển lớp | Snapshot có đầy đủ dữ liệu đã commit. Điểm đi theo học sinh và thao tác từ bảng điểm lớp cũ bị chặn sau khi chuyển | 3 |
| CSV sửa dữ liệu cũ hoặc được gửi lại | Ô trống giữ điểm, bản xem trước cũ bị từ chối, xác nhận lặp dùng biên nhận | 4 |
| Lỗi ở bước cuối một giao dịch | Điểm, lịch sử và snapshot cùng rollback | 3, 4 |
