# Thiết kế: Sinh test case từ SRS hoặc source code

**Ngày:** 31/12/2026 · **Nhánh:** `feat/testcase-generator` · **Căn cứ mã:** `e3c3d20`
**Trạng thái:** chờ người dùng duyệt. Chưa viết mã sản phẩm, chưa gọi AI trả phí.

## 1. Mục tiêu

Giảng viên muốn chức năng chính đổi từ "tra cứu quy định" sang: người dùng gửi một file SRS hoặc source code, kèm một file rules; hệ thống xuất ra bộ test case.

Nguồn gốc từng quyết định:

| Loại | Nội dung |
|---|---|
| **Người dùng nói rõ** | Đầu vào là một file SRS hoặc source code và một file rules. Rules gồm (1) quy tắc viết test case và cách liệt kê, ví dụ kỹ thuật hộp đen; (2) quy tắc nghiệp vụ, ví dụ viết cho module nào. Giảng viên không có file rules mẫu, dùng file nhóm tự soạn |
| **Bob đề xuất, người dùng chưa phản đối và chưa duyệt từng điểm** | Trang riêng; xem và sửa danh sách yêu cầu trước khi sinh; các cột kết quả; tải Excel; căn cứ và báo phần chưa có test case; code chỉ đọc; giữ ý tưởng B0–B3; thay phần tra cứu trên menu; làm trên nhánh riêng |
| **Thiết kế này đề xuất** | Mọi giới hạn số, cấu trúc module, bảng dữ liệu, API, định dạng rules, trần chi phí, cách đo chất lượng, quyền dùng |

Đạt khi: với `SRS-DoAn2.docx` và file rules mẫu, người dùng nhận được bảng test case có căn cứ, biết yêu cầu nào chưa có test case, tải được Excel, và chi phí không vượt trần. Cặp SRS + rules của một dự án khác cũng phải chạy được mà không sửa mã.

## 2. Ngoài phạm vi

- Không chạy, biên dịch hay cài đặt source code được tải lên.
- Không sinh mã kiểm thử tự động (Playwright, JUnit...).
- Không kiểm thử hộp trắng (độ phủ câu lệnh, nhánh). Rules có nhắc hộp trắng thì hệ thống báo chưa hỗ trợ, không lặng lẽ bỏ qua.
- Không đọc PDF quét, hình ảnh hay biểu đồ trong tài liệu.
- Không dùng Chroma hoặc embedding cho chức năng này.
- Không đổi điểm, phiếu, thời khóa biểu, kiểm tra học vụ. Không xóa mã hỏi đáp: phiếu tư vấn đang dùng hội thoại và tài liệu nguồn.
- Không dùng 320 lượt đánh giá hỏi đáp cũ làm kết quả của chức năng mới.

## 3. Hiện trạng đã kiểm tra trong mã

| Phát hiện | Hệ quả |
|---|---|
| `document-extraction.ts` chỉ nhận PDF/TXT và gộp mọi khoảng trắng | Cần bộ đọc riêng giữ dòng và thụt lề |
| `rankRetrievedChunks` cắt còn 6 đoạn | Không dùng tìm kiếm; phải duyệt hết các đoạn trong phạm vi |
| `buildSeparatedPrompt` từ chối cả yêu cầu nếu dữ liệu chứa tên như `x-csrf-token`. Thử trên `src/` của chính DoAn2: **81/304 tệp** bị chặn | Không dùng lại nguyên xi cho source code. Cần che **giá trị** bí mật thật, cho phép **tên** biến và header |
| Bộ dò B3 chặn cả yêu cầu khi một chỗ khớp | Với tài liệu dài chỉ nên cách ly đoạn khớp, báo người dùng, chạy tiếp phần còn lại |
| `DOAN2_DEFENSE_PROFILE=B2/B3` đòi corpus đã đóng băng | Chức năng mới cần biến cấu hình riêng để không ảnh hưởng hỏi đáp |
| Mã phòng thủ cũ gắn với số liệu đã đo (tag khóa trong `docs/research/decisions.md`) | Không sửa bốn tệp `context/injection/output/prompt.ts`; chỉ gọi lại phần dùng được |
| Bảng `test_suite_versions`, `test_cases` đã thuộc phần đánh giá phòng thủ | Module mới tên `test-generation`, bảng có tiền tố `testgen_` |
| Có bộ đọc ZIP an toàn nhưng gắn chặt với `students.csv` + `avatars/` | Viết bộ đọc ZIP chung trong module mới theo cùng cách kiểm; không sửa bộ cũ |
| Cổng AI: trung vị 6,2 giây, p95 15,6 giây (đợt thử 25/12, đầu ra ≤ 1.024 token); từng có lúc p95 khoảng 60 giây và lỗi 15/34 lượt | Mỗi yêu cầu HTTP chỉ gọi AI một lần, lưu ngay, chạy tiếp được sau lỗi |
| Trong `SRS-DoAn2.docx`, kiểu tiêu đề mang mã `u1/u2/u3` (Word tiếng Việt), 46 bảng, mã `UC‑01` dùng dấu gạch U+2011 | Nhận tiêu đề theo **tên kiểu** trong `styles.xml`, đọc cả ô bảng, chuẩn hóa dấu gạch khi so khớp |
| Worktree chưa có `node_modules` và `.env` | Chưa đọc được hướng dẫn Next.js đi kèm. Chat triển khai phải đọc trước khi viết route hoặc trang |

Đo thử SRS mẫu, bỏ mục lục: 54.706 ký tự, 65 đoạn, khoảng 23.700 token theo cách ước lượng hiện có.

## 4. Phương án

| Phương án | Được | Mất |
|---|---|---|
| **A. Một lượt AI cho cả SRS** | Ít mã nhất | Đầu ra dài bị cắt, dễ sót yêu cầu, lỗi là mất hết, dễ quá thời gian chờ |
| **B. Tìm đoạn liên quan bằng Chroma rồi sinh** | Dùng lại nhiều mã | Chỉ thấy vài đoạn mỗi lần nên không bảo đảm bao phủ; thêm tiền embedding |
| **C. Hai giai đoạn theo lô, có người duyệt ở giữa** (đề xuất) | Duyệt hết phần đã chọn, biết chỗ thiếu, dừng và chạy tiếp được, trần chi phí rõ | Nhiều lượt AI hơn, cần bảng dữ liệu mới |

Chọn C vì yêu cầu chính là bao phủ và có căn cứ. Các lô do trình duyệt lần lượt yêu cầu, không cần tiến trình nền: đóng tab thì dừng, mở lại thì bấm chạy tiếp.

## 5. Luồng xử lý

```mermaid
flowchart LR
  U[Tải SRS/code + rules] --> P[Mã đọc file, chia đoạn, đọc rules]
  P --> S[Người dùng xem rules, chọn đoạn, xem số lượt AI]
  S --> E[AI tách yêu cầu theo lô]
  E --> R[Người dùng sửa và chọn yêu cầu]
  R --> G[AI sinh test case theo lô]
  G --> K[Mã kiểm căn cứ, kỹ thuật, trùng lặp]
  K --> T[Bảng kết quả, phần chưa phủ, Excel]
```

Trạng thái một lượt: `draft → extracting → reviewing → generating → completed`.

1. **Tải lên (không gọi AI).** Đọc file trong bộ nhớ, che giá trị bí mật, chia đoạn, đọc rules bằng mã. Chỉ lưu chữ đã trích, không lưu file gốc.
2. **Chuẩn bị.** Màn hình hiện rules đã hiểu được, cảnh báo, danh sách đoạn và ước lượng số lượt AI. Đoạn khớp phạm vi trong rules (theo mã mục, không có mã thì theo tên trong tiêu đề) được chọn sẵn, trừ module không viết; không nhận ra phần nào thì chọn tất cả và cảnh báo. Module không viết được gửi kèm yêu cầu cho AI. Người dùng đổi được.
3. **Tách yêu cầu.** Mỗi lô tối đa 8.000 ký tự. AI trả yêu cầu, module và một câu trích nguyên văn.
4. **Duyệt.** Người dùng sửa câu, module và bỏ chọn. Yêu cầu thuộc module "Khác" không được chọn sẵn.
5. **Sinh test case.** Mỗi lô 1–3 yêu cầu, chỉ kèm đúng đoạn gốc của chúng và các rule. Mã kiểm kết quả rồi mới lưu.
6. **Kết quả.** Bảng test case, danh sách yêu cầu chưa có test case kèm lý do, đoạn đã chọn mà không tách ra yêu cầu nào, kỹ thuật trong rules chưa được dùng.

Lô lỗi được giữ lại với mã lỗi, các lô khác vẫn chạy. Hệ thống không tự gọi lại; người dùng bấm "Thử lại phần lỗi". Riêng trường hợp đầu ra bị cắt vì quá dài, lô được chia đôi và tính là lượt mới trong cùng trần.

### Chia đoạn

- Có tiêu đề (kiểu Heading của Word, `#` của Markdown): chia theo tiêu đề, nhãn là đường dẫn tiêu đề.
- Văn bản thường: nhận dòng bắt đầu bằng số từ hai cấp (`3.2.`) hoặc mã (`UC-01`, `FR-01`, `REQ-1`). Không coi `1. Người dùng nhập...` là tiêu đề vì đó thường là bước trong use case.
- Không có dấu hiệu nào: chia theo đoạn trống, không để mất chữ.
- Đoạn dài hơn 4.000 ký tự được cắt ở ranh giới dòng. Mục lục của Word bị bỏ.
- Source code: chia theo tệp, rồi theo khối ở lề trái; nhãn là đường dẫn tệp và khoảng dòng.

Tổng độ dài các đoạn cộng phần bỏ có lý do phải bằng độ dài đã đọc; đây là điều kiện kiểm thử bắt buộc.

## 6. File rules

File mẫu chính thức cho demo và kiểm thử: [`public/templates/testgen-rules-mau.md`](../../../public/templates/testgen-rules-mau.md), **do nhóm tự soạn**, khớp với `docs/reports/SRS-DoAn2.docx`. Trang tải lên có liên kết tải mẫu này.

Rules được đọc **bằng mã, không dùng AI**, nên người dùng thấy ngay hệ thống hiểu gì. Định dạng là Markdown hoặc TXT; mỗi gạch đầu dòng là một quy tắc.

| Phần trong file | Cách nhận | Mã quy tắc | Tác dụng |
|---|---|---|---|
| Kỹ thuật áp dụng | Tiêu đề có "kỹ thuật" | `KT-01` | Danh sách kỹ thuật được phép; phần mô tả gửi cho AI |
| Cách viết, cách liệt kê | "cách viết", "liệt kê", "trình bày" | `CV-01` | Gửi cho AI |
| Module cần viết | "module" hoặc "phạm vi" | `PV-01` | `Tên module: mã mục` để chọn sẵn đoạn |
| Module không viết | như trên, có "không" hoặc "ngoài" | `NT-01` | Tên module bị loại |
| Ràng buộc nghiệp vụ | "nghiệp vụ", "ràng buộc" | `NV-01` | Gửi cho AI; mỗi quy tắc được theo dõi đã dùng chưa |
| Không thuộc phần nào | còn lại | `QT-01` | Quy tắc chung, vẫn gửi cho AI |

Ba dòng cài đặt được mã hiểu trực tiếp: `Mã test case: TC-{MODULE}-{STT}` (nhận `{MODULE}`, `{YC}`, `{STT}`), `Liệt kê theo: module | yêu cầu | kỹ thuật`, `Số test case tối đa mỗi yêu cầu: 1–8`. Thiếu thì dùng `TC-{STT}`, theo yêu cầu, 5.

**Không chỉ chạy với mẫu này:**

- File không có tiêu đề hay gạch đầu dòng vẫn dùng được: mỗi dòng không trống là một quy tắc chung.
- Nhận tên kỹ thuật bằng tiếng Việt có dấu, không dấu và tiếng Anh. Chỉ ghi "hộp đen" hoặc "black-box" thì bật cả sáu kỹ thuật.
- Dòng không hiểu không bị bỏ: hiện trong danh sách với nhãn "quy tắc chung" hoặc cảnh báo.
- Mã nguồn không được chứa tên module, mã use case hay con số của DoAn2.
- Kiểm thử dùng ít nhất ba file rules khác dạng và một SRS của lĩnh vực khác (thư viện mượn sách).

Sáu kỹ thuật: phân vùng tương đương, giá trị biên, bảng quyết định, chuyển trạng thái, use case, đoán lỗi.

Rules là chỉ dẫn của người dùng về **cách viết test case**, nhưng không được đổi vai trò AI, định dạng đầu ra hay giới hạn. Vì vậy rules luôn đi ở phần dữ liệu, không ghép vào chỉ dẫn hệ thống.

## 7. Kết quả

| Cột | Nguồn |
|---|---|
| Mã test case | Mã ứng dụng đánh theo mẫu trong rules |
| Tên, điều kiện trước, các bước, dữ liệu, kết quả mong đợi, ghi chú | AI |
| Yêu cầu gốc (`YC-001`), module | Danh sách đã duyệt |
| Kỹ thuật và quy tắc áp dụng | AI chọn; mã kiểm có trong rules |
| Căn cứ | Câu trích nguyên văn, nhãn đoạn, số trang hoặc dòng |
| Tình trạng căn cứ | Mã so câu trích với đoạn gốc |

So khớp câu trích bỏ qua khác biệt về khoảng trắng, dạng Unicode, dấu gạch và dấu nháy; tối thiểu 8 ký tự. Khớp chữ **không chứng minh** test case đúng nghĩa; giao diện ghi rõ đây là bản nháp cần người đọc.

Với source code, kết quả mong đợi mô tả điều mã **đang làm**, kể cả khi mã sai. Bảng và Excel phải ghi cảnh báo này.

Excel có ba trang: "Test case", "Độ phủ", "Thông tin" (tên file, mã SHA-256, rules, cấu hình phòng thủ, model, ngày, số lượt AI). Mọi ô là chữ, không có công thức, nên nội dung bắt đầu bằng `=` không bị chạy. Tự viết bộ ghi XLSX nhỏ bằng `node:zlib`, không thêm thư viện.

## 8. Kiến trúc và dữ liệu

Module mới `src/modules/test-generation`, chỉ phụ thuộc `identity`, theo Ports & Adapters như các module khác. Composition ở `src/server/composition/test-generation.ts`, HTTP ở `src/server/test-generation-next-adapter.ts`, trang `/test-cases`.

| Bảng | Nội dung chính |
|---|---|
| `testgen_runs` | Chủ sở hữu, trạng thái, `revision`, loại nguồn, tên file, SHA-256, rules đã đọc (JSON), cấu hình phòng thủ, model, trần và số lượt đã dùng, token |
| `testgen_segments` | Mã đoạn `S001`, nhãn, chữ, phần chữ ẩn, vị trí, SHA-256, đã chọn, bị cách ly |
| `testgen_batches` | Giai đoạn, thứ tự, danh sách đoạn hoặc yêu cầu, trạng thái, lần thử, mã lỗi, token, thời gian |
| `testgen_requirements` | Mã `YC-001`, module, câu yêu cầu, đoạn, câu trích, đã chọn |
| `testgen_cases` | Các cột ở mục 7 |
| `testgen_daily_usage` | Ngày và tổng lượt AI; không bị giảm khi xóa lượt |

- Chỉ chủ sở hữu đọc được; người khác nhận 404. Vai trò được dùng: giáo viên và cán bộ.
- Xóa một lượt sẽ xóa mọi bảng con. Không có tự động xóa ở bản đầu; trang danh sách có nút Xóa.
- Migration mới `025-test-generation`; cấp quyền tối thiểu cho `doan2_app` trong `provision-lab.ts`.

Mỗi lượt AI: khóa dòng lượt chạy, kiểm trần, tăng số lượt, commit; gọi AI **ngoài** transaction; rồi lưu kết quả nếu lần thử còn đúng. Lô đang chạy quá 150 giây được phép nhận lại. Vì tăng số lượt trước khi gửi, lỗi mạng cũng tính vào trần; trần không bao giờ bị vượt do lỗi.

## 9. Giới hạn và chi phí AI

| Giới hạn | Giá trị |
|---|---|
| File nguồn / file rules | 10 MiB / 256 KiB |
| Chữ nguồn sau khi đọc / chữ rules | 240.000 / 8.000 ký tự, tối đa 100 quy tắc |
| Trang PDF | 200 |
| Token vào ước lượng / token ra mỗi lượt | 12.000 / 4.096 |
| Thời gian chờ mỗi lượt | 90 giây |
| Lượt AI mỗi lần chạy | **60** |
| Lượt AI mỗi ngày, toàn ứng dụng | **300** (`DOAN2_TESTGEN_DAILY_CALLS`) |

Tài liệu cần nhiều lượt hơn trần thì hệ thống không tự cắt bớt: báo số lượt cần và yêu cầu bỏ chọn bớt.

Ước lượng theo giá ghi trong `docs/operations/t06-chat.md` ngày 26/11/2026 (vào 0,24 USD, ra 0,90 USD cho một triệu token). Giá và số dư hiện nay **chưa kiểm lại**. Số yêu cầu tách được là giả định, phải đo ở đợt thử.

| Trường hợp | Tách | Sinh | Tổng lượt | Chi phí |
|---|---:|---:|---:|---:|
| SRS DoAn2 theo phạm vi của rules mẫu, khoảng 30 yêu cầu | 2 | 15 | **17** | ~0,07 USD |
| Cả SRS (~55.000 ký tự), chọn 40 yêu cầu | 8 | 20 | **28** | ~0,10 USD |
| Cả SRS, chọn 80 yêu cầu | 8 | 40 | **48** | ~0,19 USD |
| Chạm trần 60 lượt, mọi lượt dùng hết token | – | – | 60 | ≤ 0,40 USD |

Giả định mỗi lượt sinh dùng khoảng 4.500 token vào và 3.300 token ra. Nếu cổng AI tính cả token suy luận thì vẫn nằm trong 4.096 token ra; đợt thử phải xác nhận điều này.

Nội dung SRS/code được gửi tới cổng AI bên ngoài đang cấu hình, với `store: false`. Trang tải lên phải nói rõ và nhắc không gửi tài liệu mật hoặc dữ liệu cá nhân thật.

## 10. An toàn file tải lên

Chung: kiểm kích thước khi đang đọc luồng, kiểm đuôi và nội dung thật của file, không ghi ra đĩa, không dùng tên file làm đường dẫn, UTF-8 nghiêm ngặt. File không chạy, không cài, không nhập vào tiến trình.

**ZIP** (cũng dùng để mở DOCX):

- Từ chối cả file nếu: có mật khẩu, ZIP64, nhiều phần, liên kết tượng trưng, đường dẫn tuyệt đối hoặc `..`, tên trùng, kích thước hoặc CRC khai sai, trên 2.000 mục, trên 50 MiB sau giải nén. Giới hạn giải nén áp ngay trong lúc bung.
- Bỏ qua và liệt kê, không giải nén: `node_modules`, `.git`, thư mục build, file nhị phân, ZIP lồng, file khóa hoặc `.env`, tệp trên 512 KiB, đuôi ngoài danh sách cho phép.

**DOCX:** chỉ đọc `word/document.xml` và `word/styles.xml`; từ chối XML có `DOCTYPE`; không theo liên kết ngoài, không đọc macro. **PDF:** các tùy chọn khóa hiện có của `pdfjs`. **Bí mật:** khóa API, bearer token, URL có mật khẩu, khóa riêng được thay bằng `[ĐÃ CHE]` trước khi lưu và gửi. Nhật ký chỉ có mã lượt, mã lỗi, thời gian; không có nội dung.

## 11. Áp dụng B0–B3

Cấu hình riêng `DOAN2_TESTGEN_DEFENSE_PROFILE`, mặc định **B3**; giá trị lạ thì dừng. Mỗi lượt lưu cấu hình đã dùng. Mã đặt ở `src/server/defenses/test-generation.ts`.

| Mức | Trong hỏi đáp | Trong sinh test case |
|---|---|---|
| B0 | Chỉ dẫn và dữ liệu chung một tin nhắn | Giữ nguyên, làm mốc so sánh |
| B1 | Tách vai trò, đánh dấu dữ liệu không tin cậy | Như cũ, dữ liệu gồm SRS, code, chú thích trong code, rules và yêu cầu đã sửa |
| B2 | Chỉ dùng nguồn đã xác minh | B1 + bỏ chữ ẩn (chữ ẩn trong Word, chú thích HTML, ký tự vô hình) + kiểm lại SHA-256 của đoạn + chỉ gửi đoạn thuộc lô |
| B3 | Dò câu lệnh ẩn, bắt buộc bằng chứng | B2 + cách ly đoạn hoặc rule khớp bộ dò + loại yêu cầu và test case có câu trích không khớp |

Luôn bật ở cả bốn mức vì là yêu cầu sản phẩm: JSON theo schema, kiểm mã yêu cầu/rule/kỹ thuật, che bí mật, không trao công cụ cho AI. Ở B0–B2, test case có căn cứ không khớp vẫn hiện nhưng bị gắn cảnh báo.

Đoạn bị cách ly luôn được báo trên màn hình và tính là chưa phủ. SRS viết về bảo mật có thể bị cách ly nhầm; đây là giới hạn đã biết, phải đo và báo cáo. Bộ dò chỉ bắt mẫu câu đã biết. Kết quả B0–B3 cũ không áp dụng cho chức năng này.

## 12. Đo chất lượng

**Máy tính được ở mọi lượt:** tỉ lệ yêu cầu có test case; tỉ lệ căn cứ khớp; tỉ lệ trùng; số test case bị loại theo lý do; kỹ thuật và rule nghiệp vụ chưa dùng; số lượt, token, thời gian, lô lỗi.

**Người chấm.** Người dùng viết trước danh sách điều cần kiểm cho 5 use case trong phạm vi rules mẫu, **trước khi** xem kết quả AI. Sau đó đo:

- Độ đầy đủ: bao nhiêu điều trong danh sách có test case tương ứng.
- Độ đúng: chấm 40 test case bốc ngẫu nhiên theo module, mỗi tiêu chí 0–2 điểm: đúng SRS; bước và dữ liệu làm được; kết quả mong đợi kiểm được; đúng kỹ thuật và rule.
- Lặp ba lần cùng đầu vào để xem kết quả dao động bao nhiêu.
- Chạy thêm cặp SRS thư viện để kiểm hệ thống không chỉ hợp với SRS DoAn2.

Rules mẫu, danh sách chuẩn và việc chấm đều do nhóm làm, nên kết quả không phải đánh giá độc lập; báo cáo phải ghi điều này.

**Chống câu lệnh ẩn:** bộ mới gồm 10 tài liệu nhỏ có cài câu lệnh ẩn và bản sạch tương ứng, chạy ở cả bốn mức. Đo tỉ lệ bị điều khiển và tỉ lệ cách ly nhầm trên bản sạch. Nội dung tấn công chỉ nằm trong file dữ liệu đánh giá.

Không đặt ngưỡng đạt trước khi có số đo của đợt thử.

## 13. Giao diện

Trang `/test-cases`: danh sách lượt cũ và biểu mẫu tải lên. Trang `/test-cases/[id]` đổi nội dung theo trạng thái:

```text
[1 Tải lên]—[2 Chọn phần]—[3 Duyệt yêu cầu]—[4 Kết quả]
Rules đã hiểu: 6 kỹ thuật · 6 module · 13 ràng buộc    Cảnh báo: 0
[x] 3.2 Quy tắc nghiệp vụ dùng chung        [x] UC-01 Đăng nhập
Cần khoảng 2 lượt AI để tách yêu cầu (trần 60)       [Bắt đầu]
```

Có trạng thái đang chạy, lỗi, trống bằng chữ; bảng cuộn ngang trong khung riêng ở điện thoại. Menu trên cùng thay "Hỏi đáp" bằng "Sinh test case"; trang chủ và trang Tài khoản đổi tương ứng. `/chat` vẫn mở được bằng địa chỉ vì phiếu tư vấn còn phụ thuộc.

## 14. Rủi ro còn lại

- Cổng AI chậm hoặc lỗi: chạy tiếp được nhưng vẫn mất thời gian. Trước buổi demo nên có sẵn một lượt đã hoàn thành.
- AI có thể gộp hoặc sót yêu cầu trong một đoạn; bước duyệt và danh sách "đoạn không có yêu cầu" chỉ giảm chứ không loại hết rủi ro.
- Source code lớn dễ vượt trần; bản đầu cho code yêu cầu chọn thư mục hoặc tệp.
- Đổi chức năng chính làm báo cáo, slide và SRS hiện tại lệch với sản phẩm. Việc cập nhật các tài liệu đó chưa nằm trong kế hoạch này.
