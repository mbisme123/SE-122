# T26 — Kế hoạch triển khai thời khóa biểu THPT

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cán bộ lập, kiểm tra và công bố lịch tuần của trường. Học sinh xem lịch lớp mình, giáo viên xem lịch dạy cá nhân.

**Architecture:** Thêm module `timetable` vào kiến trúc modular monolith. Dùng danh sách lớp T23 và phân công T24 làm nguồn dữ liệu chung. Bộ xếp lịch chạy trên máy chủ, bộ kiểm tra độc lập áp dụng cho cả lịch sinh tự động và lịch sửa tay.

**Tech Stack:** Node.js 24.15+ dưới 25, Next.js 16.4.5 App Router, React 19.3.1, TypeScript, PostgreSQL qua pg, node:test và Playwright.

**Spec:** [Đặc tả trong kế hoạch](#đặc-tả-nghiệp-vụ). Đây là bản đề xuất để duyệt trước khi lập trình. T26 là mã tạm đặt tiếp sau T25.

## Global Constraints

- Mỗi ngày có 5 vị trí buổi sáng S1–S5 và 4 vị trí buổi chiều C1–C4. Mỗi tiết đúng 45 phút. Học đủ hai ca là 405 phút học, chưa tính nghỉ.
- Từng lớp học mỗi môn tối đa 2 tiết trong cả ngày. Cho phép học liền hoặc tách ra. S5 và C1 tính là hai tiết cùng ngày, khác ca.
- Mỗi khối dùng chung định mức tuần theo môn. Mỗi cặp lớp và môn có học có đúng một giáo viên phụ trách trong năm. Giáo viên có thể dạy nhiều lớp, mỗi thời điểm chỉ dạy một lớp.
- Dùng năm học, lớp và môn từ `src/contracts/grades.ts`. Đọc hướng dẫn Next.js cục bộ theo AGENTS.md trước khi viết mã. Giữ nguyên lịch sử điểm, duy trì kiểm tra quyền phía máy chủ và nhật ký thay đổi.

## Review Focus

1. Hai tiết sáng và một tiết chiều cùng môn bị từ chối dù từng ca riêng lẻ hợp lệ (bước 1).
2. Hai lớp cùng tổng số phút nhưng khác phân bổ môn phải bị chặn (bước 1).
3. Giáo viên của hai khối trùng tiết hoặc bị thay sau khi lập nháp (bước 2, 4, 5).
4. Hai cán bộ công bố cùng lúc hoặc sửa trên bản cũ (bước 5).
5. Học sinh vừa chuyển lớp, chưa xếp lớp hoặc nhận phản hồi cũ khi đổi kỳ (bước 6, 7).

---

## Đặc tả nghiệp vụ

### Hiện trạng đã kiểm tra

| Thành phần | Điểm cần tận dụng hoặc điều chỉnh |
| --- | --- |
| T23, `migrations/012-class-rosters.ts` | Lấy lớp đang hoạt động, thuộc diện quản lý, đúng năm, loại nhóm chờ. Dùng khối của lớp trong cơ sở dữ liệu. |
| T24, `src/contracts/grades.ts` | Năm 2026–2027, kỳ 1 và 2. Sáu lớp 10A1, 10A2, 11A1, 11A2, 12A1, 12A2. Sáu môn Toán, Lý, Hóa, Văn, Anh, Sinh. |
| `migrations/016-thpt-grades.ts` | Phân công hiện duy nhất theo năm và môn, đồng thời duy nhất theo năm và giáo viên. Lịch sử điểm và nhập CSV tham chiếu ID phân công. |
| `src/modules/grades/infrastructure/postgres.ts` | Khi tìm được phân công, danh sách sổ điểm hiện trả về toàn bộ lớp. Phải đối chiếu cả quyền đọc, ghi và nhập CSV nếu tách giáo viên theo lớp. |
| T25, `src/app/(protected)/my-grades/page.tsx` | Tận dụng cách xác định người xem từ phiên đăng nhập và liên kết từ Tài khoản. Giữ nguyên cách tính và hiển thị điểm. |

### Quy tắc đã xác nhận

**Các lớp cùng khối học đúng cùng thứ, ca và tiết.** Cán bộ bật một ô cho cả khối. Mỗi lớp của khối có đúng một môn ở ô đó, cùng giờ bắt đầu và kết thúc. Ô tắt thì mọi lớp cùng nghỉ. Thứ tự môn từng lớp được phép khác nhau. Mọi lớp trong khối phải có cùng số tiết của từng môn trong tuần. Các khối được dùng lịch khác nhau.

**Giáo viên được phân theo lớp và môn.** Ví dụ cô An dạy Toán 10A1, thầy Bình dạy Toán 10A2. Hai lớp có thể học Toán đồng thời. Nếu cô An dạy cả hai lớp, hệ thống phải xếp lệch tiết. Tất cả tiết Toán của 10A1 lấy cùng phân công, cán bộ không chọn giáo viên riêng ở từng ô. Đổi giáo viên của một lớp phải giữ nguyên các lớp còn lại.

### Phương án đề xuất và phạm vi

- **Xếp tay có kiểm tra** dễ triển khai, nhưng cán bộ phải tự xử lý xung đột dây chuyền giữa các khối.
- **Sinh bản nháp toàn trường rồi chỉnh tay** là phương án đề xuất. Cho phép khóa ô đã ưng ý, xếp lại phần còn trống, xem lỗi và chủ động công bố. Tốn thêm công xây bộ tìm kiếm nhưng dùng chung bộ kiểm tra với thao tác tay.
- Lịch tuần lặp theo học kỳ. Cấu hình chung toàn trường gồm các thứ có học và giờ bắt đầu từng tiết, theo giờ Việt Nam. Giờ kết thúc bằng giờ bắt đầu cộng 45 phút. Buộc đúng thứ tự, không chồng lấn, có khoảng nghỉ giữa hai ca. Mỗi khối chọn các ô học trong khung này. Chưa ấn định số ngày, giờ chuông, thời gian nghỉ hay định mức môn thực tế. Nếu trường học đủ hai ca mỗi ngày thì bật cả 9 ô.
- Giữ quy tắc T24 mỗi giáo viên phụ trách một môn trong năm, được dạy nhiều lớp. Hai kỳ có lịch riêng và dùng chung phân công năm. Mở rộng danh mục môn, lịch phòng, nghỉ lễ, dạy thay từng ngày và lịch bận riêng của giáo viên nằm ngoài đợt đầu đề xuất.
- Cán bộ có `students:manage` lập và công bố. Học sinh và giáo viên chỉ xem bản đã công bố. Mọi thay đổi lịch đi qua bản nháp mới.

### Ví dụ kiểm chứng

Ví dụ thu nhỏ cho hai lớp, chỉ xét bốn ô sáng thứ Hai. Mỗi lớp học 180 phút, gồm 2 Toán, 1 Văn và 1 Anh. Cô Lan dạy Văn và thầy Nam dạy Anh cho cả hai lớp.

| Lớp | S1 | S2 | S3 | S4 |
| --- | --- | --- | --- | --- |
| 10A1 | Toán · An | Toán · An | Văn · Lan | Anh · Nam |
| 10A2 | Văn · Lan | Anh · Nam | Toán · Bình | Toán · Bình |

Nếu 10A2 dời riêng S4 sang C1 thì sai khung chung dù số phút vẫn bằng nhau. Nếu đổi Văn của 10A2 sang S3 thì cô Lan bị trùng giờ với 10A1.

**Bộ dữ liệu nghiệm thu đủ sáu lớp.** Dùng thứ Hai đến thứ Sáu, mỗi ngày S1–S4 và C1–C2, tổng 30 tiết hay 1.350 phút mỗi lớp. Mỗi môn 5 tiết/tuần cho từng lớp. Dùng 6 giáo viên, mỗi người dạy một môn cho toàn trường. Tại mỗi ngày, lớp thứ i học môn có chỉ số (i + j) mod 6 ở ô thứ j, đánh số từ 0 theo thứ tự lớp và môn trong hợp đồng T24. Lịch mẫu có 180 lượt học, không giáo viên nào trùng giờ. Dùng mẫu này làm đáp án khả thi để kiểm tra bộ xếp, không buộc kết quả phải trùng thứ tự mẫu. Bổ sung biến thể thay giáo viên Toán riêng 10A2.

## Kế hoạch thực hiện

Các đường dẫn dưới đây tính từ gốc dự án. Mỗi bước bắt đầu bằng kiểm thử thất bại đúng nguyên nhân, chạy lại cùng lệnh sau khi làm, chỉ đánh dấu khi đạt. Khi triển khai, tách commit theo bước và chỉ chọn thay đổi liên quan vì cây làm việc hiện có nhiều tệp T23–T25 chưa commit.

### 1. Hợp đồng dữ liệu và kiểm tra quy tắc

**Tạo** `src/contracts/timetable.ts`, `src/modules/timetable/domain/rules.ts`, `tests/unit/timetable-rules.test.ts`.

- [x] Khai báo `Slot = { day: number, shift: "AM" | "PM", period: number }`, `Lesson = Slot & { classId: string, subjectCode: SubjectCode }`. Dữ liệu `PlanInput` gồm năm, kỳ, giờ chuông, danh sách lớp và khối, ô học theo khối, định mức theo khối và môn, phân công kèm ID giáo viên và revision, các tiết và trạng thái khóa. `Issue` gồm mã lỗi, lớp, môn, ô, số dự kiến/thực tế và lớp xung đột khi có.
- [x] Viết kiểm thử cho `validatePlan(input: PlanInput, mode: "draft" | "publish"): Issue[]`. Chạy `node --test tests/unit/timetable-rules.test.ts`. Các khẳng định mẫu dùng hàm trợ giúp trả danh sách mã lỗi của fixture.

```ts
assert.deepEqual(codes(math("S1", "S2")), [])
assert.deepEqual(codes(math("S5", "C1")), [])
assert.ok(codes(math("S1", "S3", "C1")).includes("DAILY_LIMIT"))
assert.ok(codes(moveOnly10A2("S4", "C1")).includes("GRADE_SLOT_MISMATCH"))
assert.ok(codes(replaceMathWithEnglish()).includes("WEEKLY_QUOTA_MISMATCH"))
```

- [x] Kiểm tra S6, C5, tiết 0, thứ ngoài cấu hình, giờ chồng lấn, tiết cuối ca và thời lượng 45 phút. Nhóm theo lớp, thứ và môn để đếm cả hai ca. Dùng khóa lớp–ô và giáo viên–ô trên toàn bộ trường. Từ chối môn ngoài danh mục, lớp ngoài phạm vi, thiếu hoặc trùng phân công.
- [x] Cho phép nháp còn ô trống, báo số tiết thiếu. Khi công bố, so sánh tập ô từng lớp với khung khối và so sánh từng môn với định mức. Không cho thừa tiết, sai ô, trùng lịch hoặc thay giáo viên tùy ý ở cả hai chế độ. Chạy lại bộ test, yêu cầu tất cả đạt.

### 2. Chuyển phân công T24 sang từng lớp

**Sửa** `src/contracts/grades.ts`, `src/modules/grades/{application/assignments,ports/store,infrastructure/postgres}.ts`, `src/server/grades-next-adapter.ts`, `src/app/(protected)/students/teaching-assignments-panel.tsx`, `src/app/(protected)/grades/gradebook-workspace.tsx`, `scripts/migrate.ts`, `scripts/provision-lab.ts`. **Tạo** `migrations/017-class-teaching-assignments.ts`.

- [x] Mở rộng `tests/integration/grade-assignments.test.ts`, `grades.test.ts`, `grade-imports.test.ts` cùng thư mục. Chạy `npm run test:integration` trên cơ sở dữ liệu kiểm thử. Xác minh trước sửa giáo viên có thể thấy lớp ngoài phân công mới.
- [x] Thêm cột lớp cho phân công và nhật ký. Giữ nguyên bản ghi cũ với lớp trống để bảo toàn khóa ngoại lịch sử, đánh dấu chỉ đọc và loại khỏi mọi truy vấn phân công hiện hành. Thay hai khóa duy nhất cũ bằng duy nhất năm–lớp–môn cho dòng hiện hành. Ràng buộc lớp khớp năm. Dùng khóa giao dịch theo năm hiện có và kiểm tra cùng giáo viên không được giữ hai môn khác nhau trong năm, kể cả hai yêu cầu đồng thời.
- [x] Trong giao dịch chuyển đổi, nhân từng phân công cũ ra các lớp hợp lệ, lưu liên kết về ID nguồn. Khi dữ liệu đủ, 6 phân công thành 36 phân công hiện hành. Nếu thiếu giáo viên, báo danh sách thiếu, không tự gán người khác. Đối chiếu số bản ghi, điểm và lịch sử trước/sau. Vô hiệu hóa xác nhận CSV cũ có phân công đã thay đổi.
- [x] `GET /api/teaching-assignments` trả ma trận lớp × môn. `PUT` nhận thêm `classId` bắt buộc và `expectedRevision` của đúng ô. Lọc quyền của giáo viên theo lớp trong mọi đường đọc, ghi, hủy và nhập CSV. Bỏ giả định lấy dòng phân công đầu tiên để dùng cho mọi lớp. Cập nhật màn hình chọn lớp và nhật ký.
- [x] Kiểm tra cô An dạy 10A1 và 11A1, thầy Bình dạy 10A2. Cô An chỉ thấy hai lớp được giao. Gọi trực tiếp vào 10A2 bị chặn. Đổi 10A1 sang thầy Bình thu hồi ngay quyền cũ ở lớp đó, giữ 11A1 và điểm cũ. Chạy lại kiểm thử tích hợp và `npm run test:e2e -- tests/e2e/grades.spec.ts`.

### 3. Lưu khung giờ, định mức và phiên bản lịch

**Tạo** `migrations/018-timetables.ts`, `src/modules/timetable/ports/store.ts`, `src/modules/timetable/infrastructure/postgres.ts`, `tests/integration/timetable-store.test.ts`. Đăng ký migration và quyền trong hai script ở bước 2.

- [x] Kiểm thử ghi trùng lớp hoặc giáo viên cùng ô, hai kỳ dùng cùng ô, sửa bản đã công bố, lỗi giữa giao dịch. Chạy `npm run test:integration`.
- [x] Tạo các bảng dưới đây. Các bảng con mang khóa ngoại `version_id`. Lưu cấu hình theo phiên bản để sửa nháp không làm thay đổi lịch đang xem.

| Bảng | Dữ liệu và ràng buộc |
| --- | --- |
| `timetable_versions` | Năm, kỳ, revision, trạng thái draft/published/archived, người và thời điểm tạo, công bố. Chỉ mục duy nhất có điều kiện cho tối đa một nháp và một bản công bố mỗi năm–kỳ. |
| `timetable_periods` | Ca, số tiết, phút bắt đầu trong ngày. Mỗi phiên bản có 9 vị trí duy nhất, kết thúc suy ra sau 45 phút. |
| `timetable_grade_slots` | Khối, thứ, ca, tiết. Mỗi ô được chọn một lần cho cả khối, tham chiếu vị trí hợp lệ. |
| `timetable_quotas` | Khối, mã môn, số tiết tuần nguyên không âm. Duy nhất theo phiên bản–khối–môn. |
| `timetable_lessons` | Lớp, khối, ô, môn, ID và revision phân công, ID giáo viên tại lúc xếp, cờ khóa. Khóa ngoại tới ô khối. Duy nhất theo phiên bản–lớp–ô và phiên bản–giáo viên–ô. |
| `timetable_events` | Người thao tác, phiên bản, hành động, thời điểm, revision trước/sau. Chỉ thêm nhật ký. |

- [x] Cài `loadPlan(versionId: string): Promise<PlanInput>` và `saveDraft(input: PlanInput, expectedRevision: number): Promise<number>` trong store gắn với giao dịch. Lấy giáo viên từ phân công trên máy chủ, kiểm tra lớp khớp khối. Chặn sửa dữ liệu con của lịch công bố/lưu trữ. Cấp quyền tối thiểu cho `doan2_app`.
- [x] Chạy migration trên cơ sở dữ liệu thử mới và bản sao có T24, chạy lại kiểm thử. Hai kỳ độc lập, lỗi ghi giữa chừng phải trả về trạng thái ban đầu.

### 4. Sinh lịch và giải thích xung đột

**Tạo** `src/modules/timetable/domain/solver.ts`, `tests/unit/timetable-solver.test.ts`. Dùng `PlanInput`, `Issue` và `validatePlan` ở bước 1.

- [x] Chạy `node --test tests/unit/timetable-solver.test.ts` với mẫu 180 lượt học, mẫu giáo viên riêng, hai ô khóa trùng giáo viên, môn 11 tiết trong 5 ngày, hai khối trùng giờ và giới hạn tìm kiếm bằng 0.
- [x] Cài `generate(input: PlanInput, maxNodes: number): SolveResult`. Thành công trả `{status:"solved", lessons: Lesson[]}`, thất bại trả `{status:"infeasible" | "limit", issues: Issue[]}`. Kiểm tra tổng định mức bằng số ô mỗi khối, từng môn không vượt tổng của min(2, số ô học mỗi ngày), đủ phân công và tải từng giáo viên không vượt số ô khác nhau có thể dạy.
- [x] Giữ nguyên ô khóa, trừ số tiết tương ứng. Dùng tìm kiếm quay lui toàn trường theo thứ tự sau.

```text
Chọn ô lớp còn ít môn hợp lệ nhất.
Loại môn hết định mức, đủ 2 tiết trong ngày hoặc giáo viên bận.
Ưu tiên môn còn ít cơ hội xếp so với số tiết cần học.
Thử gán, cập nhật lịch bận và số tiết còn thiếu.
Nếu thiếu chỗ cho một môn hoặc một giáo viên, hoàn tác và thử tiếp.
Khi đầy, chạy validatePlan ở chế độ publish trước khi trả kết quả.
```

- [x] Giữ thứ tự ổn định khi đồng hạng. Cho phép tiết đôi, không bắt buộc ghép đôi. Giới hạn số nút và thời gian chạy ở máy chủ. Hết ngân sách chỉ báo “Chưa tìm được lịch trong giới hạn”, cho phép giữ nháp và chỉnh tay. Chỉ kết luận vô nghiệm khi có mâu thuẫn chắc chắn hoặc đã xét hết khả năng.
- [x] Chạy lại test. Yêu cầu mẫu chuẩn có 180 lượt, không lỗi, mọi khóa còn nguyên. Nếu cô An cần 12 tiết nhưng các lớp cô dạy chỉ có 10 ô khác nhau, báo thiếu ít nhất 2 ô, nêu các lớp liên quan. Không lưu đè nháp khi thất bại.

### 5. Quản lý nháp và công bố nguyên tử

**Tạo** `src/modules/timetable/application/planning.ts`, `src/modules/timetable/public.ts`, `src/server/composition/timetable.ts`, `src/server/timetable-next-adapter.ts`, `src/app/api/timetables/route.ts`, `src/app/api/timetables/{generate,publish}/route.ts`, `tests/integration/timetable-publish.test.ts`.

- [x] Viết test hai yêu cầu công bố cùng revision, sửa phân công trong khi đang sinh lịch, thiếu ô và sai CSRF. Chạy `npm run test:integration`.
- [x] Cán bộ dùng GET/PUT `/api/timetables` để đọc/lưu nháp theo năm và kỳ, POST `/generate` và `/publish` dưới cùng đường dẫn. Lần đầu tạo nháp trống hoặc sao chép lịch hiện hành. Mọi lần ghi gửi revision dự kiến, kiểm phiên, quyền và CSRF theo adapter T24. Trả 401 khi thiếu phiên, 403 khi thiếu quyền, 409 khi bản cũ, 422 kèm danh sách lỗi quy tắc.
- [x] Sinh lịch ngoài giao dịch ghi. Khi lưu, kiểm lại revision nháp và nguồn phân công. Nếu đổi khung hay định mức ảnh hưởng ô đã khóa, hiển thị ô liên quan và yêu cầu mở khóa trước khi thay.
- [x] Khi công bố, khóa theo năm cùng cơ chế với T24 rồi khóa bản nháp. Đọc lại lớp, giáo viên hoạt động và phân công, kiểm đủ toàn trường. Trong một giao dịch, lưu trữ bản cũ, công bố bản mới và thêm nhật ký. Không công bố riêng một khối vì giáo viên có thể dạy nhiều khối.
- [x] Khi đổi giáo viên sau công bố, kiểm tra lịch đang áp dụng của cả hai kỳ trong cùng giao dịch với T24. Nếu không trùng, tạo phiên bản kế tiếp giữ nguyên ô và cập nhật giáo viên, lưu bản cũ để tra cứu. Nếu trùng, từ chối thay đổi và nêu ô cần dời trước. Đánh dấu nháp phụ thuộc phân công cũ cần cập nhật. Nếu hồ sơ ngừng hoạt động, ẩn lịch dạy của tài khoản đó, cảnh báo cán bộ và hiển thị “Chờ phân công lại” ở ô bị ảnh hưởng.
- [x] Chạy lại test. Hai lần công bố đồng thời chỉ một lần thành công. Nếu lỗi bất kỳ bước ghi nào, lịch công bố cũ và quyền nhập điểm vẫn nhất quán.

### 6. Tra cứu đúng người và đúng kỳ

**Tạo** `src/modules/timetable/application/view.ts`, `src/app/api/me/timetable/route.ts`, `tests/integration/timetable-view.test.ts`. Bổ sung hàm đọc trong store, public và composition.

- [x] Kiểm thử học sinh 10A1 chuyển sang 10A2, học sinh nhóm chờ, giáo viên nhiều khối, giáo viên cũ, chưa công bố và gửi kèm ID người khác. Chạy `npm run test:integration`.
- [x] `GET /api/me/timetable?term=1` gọi `getMyTimetable(ctx: RequestContext, term: 1 | 2): Promise<TimetableView>`. Tạo kiểu trả về trong hợp đồng bước 1 gồm kỳ, trạng thái, tên lớp nếu có, ngày, ca, tiết, giờ, môn và tên giáo viên hoặc lớp dạy. Xác định hồ sơ từ phiên và lớp hiện tại khi đọc. Từ chối tham số chọn hộ người khác, trả dữ liệu riêng tư với `Cache-Control: private, no-store`.
- [x] Chạy lại test. Không trả nháp, ID nội bộ hoặc lịch lớp cũ. Phân biệt chưa xếp lớp, chưa có phân công và chưa công bố. Giáo viên thấy đủ các lớp mình dạy trong một tuần.

### 7. Giao diện và nghiệm thu

**Tạo** `src/app/(protected)/timetable/page.tsx`, `timetable-workspace.tsx`, `week-grid.tsx`, `planning-panel.tsx` cùng thư mục, `tests/e2e/timetable.spec.ts`, `docs/operations/t26-timetable.md`. **Sửa** `src/app/account/account.tsx` để mở “Thời khóa biểu”.

- [x] Chạy `npm run test:e2e -- tests/e2e/timetable.spec.ts` với ba vai trò ở máy tính và điện thoại. Kiểm thử từ cấu hình đến công bố, đổi kỳ nhanh, xung đột khi sửa và chuyển lớp.
- [x] Cán bộ chọn năm/kỳ → đặt giờ chuông → bật ô từng khối → nhập định mức → kiểm tra phân công → sinh nháp → kiểm tra theo lớp hoặc giáo viên → đổi, khóa ô → công bố. Hiển thị tiến độ như “Toán 4/5 tiết”, số ô trống và lỗi có liên kết đến đúng ô. Đổi hai ô trong một lần lưu để tránh xung đột tạm thời.
- [x] Bảng tuần có cột theo thứ, hàng theo ca và tiết kèm giờ bắt đầu/kết thúc. Học sinh thấy môn và giáo viên, giáo viên thấy lớp và môn. Điện thoại cho chọn từng ngày. Dùng bàn phím được, lỗi có chữ bên cạnh màu. Bỏ phản hồi cũ khi đổi kỳ, xóa dữ liệu nhạy cảm khi hết phiên.
- [x] Cập nhật fixture phân công theo lớp trong `tests/e2e/student-grades.spec.ts` và `tests/integration/student-grades.test.ts`. Chạy lại E2E cùng `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:integration`, `npm run test:e2e`, `npm run build`. Yêu cầu các bộ kiểm thử T23–T25 và T26 đều đạt.
- [x] Ghi hướng dẫn cấu hình, cách đọc lỗi và phục hồi. Muốn dùng lại lịch cũ, sao chép sang nháp và kiểm lại với phân công hiện tại. Sao lưu trước chuyển đổi T24, diễn tập khôi phục trên bản thử. Không chạy ứng dụng cũ với dữ liệu đã tách phân công theo lớp.

## Điều kiện bàn giao

- [ ] Cán bộ xác nhận ngày học, giờ chuông, khung ô và số tiết từng môn của ba khối trước khi công bố dữ liệu thực.
- [ ] Mỗi lớp khớp hoàn toàn khung của khối và đủ định mức từng môn. Từng tiết dài 45 phút, không có tiết thứ ba cùng môn trong ngày.
- [ ] Không trùng giáo viên kể cả giữa hai khối. Giáo viên trên thời khóa biểu khớp với quyền nhập điểm từng lớp. Dữ liệu và lịch sử điểm cũ được bảo toàn.
- [ ] Lịch nháp hoặc lỗi công bố không ảnh hưởng lịch đang xem. Học sinh và giáo viên chỉ nhận lịch đúng phạm vi của mình.
