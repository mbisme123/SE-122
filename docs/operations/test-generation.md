# Sổ tay vận hành — Sinh test case

Chức năng ở `/test-cases`, dành cho giáo viên và cán bộ. Đầu vào là một SRS (`.docx`, `.pdf`, `.md`, `.txt`) hoặc mã nguồn (một file, hoặc dự án nén `.zip`), cộng một file rules (`.md`, `.txt`, `.docx`, `.pdf`). Đầu ra là bảng test case hộp đen và file Excel. Mỗi người chỉ thấy lượt của mình.

Kết quả là **bản nháp do AI soạn, phải có người đọc lại**. Số đo và các lỗi đã thấy: [lần chạy AI thật 01/01/2027](../research/evidence/2027-01-01-testgen-real-ai.md).

## 1. Cấu hình

| Biến | Ý nghĩa |
|---|---|
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Khóa và địa chỉ dịch vụ AI, chỉ ở máy chủ |
| `OPENAI_GENERATION_MODEL` | Chỉ nhận `gpt-6-luna` |
| `DOAN2_TESTGEN_DEFENSE_PROFILE` | `B0`–`B3`, mặc định `B3` |
| `DOAN2_TESTGEN_DAILY_CALLS` | Trần lượt gọi mỗi ngày, tối đa 300 |
| `DOAN2_TESTGEN_TOTAL_CALLS` | Trần tổng số lượt trong một cơ sở dữ liệu, qua mọi ngày; bỏ trống là không giới hạn; `0` là không gọi AI |

Giá trị giới hạn sai thì máy chủ dừng ngay khi khởi động. Cơ sở dữ liệu cần migration `025-test-generation`, `026-test-case-edits` và `027-test-case-own-note` (`npm run db:provision` cho lab).

## 2. Giới hạn

| Mục | Giá trị |
|---|---|
| File nguồn / rules | 10 MiB / 256 KiB |
| PDF | tối đa 200 trang |
| ZIP | tối đa 2.000 mục, 50 MiB sau giải nén; mỗi tệp mã 512 KiB |
| Chữ nguồn; một đoạn | 240.000; 4.000 ký tự |
| Một lượt tách | tối đa 4.000 ký tự |
| Một lượt sinh | 1–3 yêu cầu, tùy số test case tối đa mỗi yêu cầu |
| Token vào mỗi lượt (ước lượng trước khi gửi) | 12.000 |
| `max_completion_tokens` | 4.096 (**cổng không ép**, xem mục 3) |
| `reasoning_effort` | `none` |
| Chờ một lượt | 90 giây |
| Một lượt chạy; một ngày | 60; 300 lượt gọi |

Lượt gọi được tính khi giữ chỗ, kể cả khi sau đó lỗi.

### Đọc PDF

PDF không lưu tiêu đề, mục lục hay đầu trang, nên hệ thống đoán theo hình thức: dòng đậm không nhỏ hơn chữ thân bài là tiêu đề (cỡ chữ quyết định cấp); dòng lặp lại ở mép trên và dưới và số trang bị bỏ. Dòng mục lục chỉ bị bỏ khi chắc chắn (ít nhất ba dòng chấm dẫn gần nhau, tiêu đề xuất hiện lại phía sau, số trang không giảm) và được ghi vào danh sách bỏ qua; không chắc thì giữ. Kiểm thử trên `SRS-DoAn2.pdf` cho cùng 9 phần được chọn, cùng số chữ như bản Word.

- PDF quét (chỉ có ảnh), PDF chỉ có chữ ẩn và PDF có mật khẩu bị từ chối; trang không có chữ được ghi vào danh sách bỏ qua, của cả file rules.
- Lượt có PDF (nguồn hoặc rules) chỉ gửi tới AI sau khi người dùng đánh dấu "Tôi đã xem bản trích từ PDF"; máy chủ cũng kiểm.
- Đọc PDF quá 30 giây thì dừng và báo.
- Bảng được đọc thành từng dòng chữ, không giữ cột. PDF từ công cụ khác Word hoặc trình duyệt có thể chia đoạn sai: xem lại nội dung từng đoạn trước khi gửi.
- Chữ vẽ ở chế độ ẩn của PDF được xếp vào phần chữ ẩn (B2, B3 không gửi; rules thì bỏ). Chữ trắng, cực nhỏ, bị che hay nằm ngoài trang **không** nhận ra được: nó được gửi đi cùng phần chữ thường, nên phải xem bản trích.
- File rules dạng PDF vẫn giới hạn 256 KiB; PDF nhúng font thường nặng hơn bản `.docx`.

### Đọc dự án ZIP

Mỗi tệp mã được chia đoạn riêng, nhãn dạng `đường/dẫn.ts:12-80`, và được nhóm theo thư mục ở bước chọn. Giới hạn chữ (240.000) và dòng (50.000) tính trên cả dự án.

- Bỏ `node_modules`, `.git` và thư mục bản dựng trước khi nén: quá 2.000 mục thì cả file bị từ chối.
- Không đọc, và ghi trong danh sách bỏ qua: thư mục thư viện, bản dựng và công cụ; `.env`, tệp khóa bí mật; tệp khóa phiên bản thư viện; tệp `.min.*`; file nén lồng bên trong; loại tệp ngoài danh sách mã; tệp trên 512 KiB hoặc không phải UTF-8.
- Khi cần quá 30 lượt tách thì không chọn sẵn đoạn nào: chọn theo thư mục.
- Tên thư mục, tên tệp được gửi tới AI cùng nội dung. Giá trị bí mật trong nội dung và trong tên đường dẫn được che (hai tên khác nhau vẫn khác nhau sau khi che), cũng không bắt được hết.

### Bỏ một phần không viết

Ghi tên phần dưới mục `## Module không viết`, mỗi phần một dòng, là chắc nhất. Dòng nằm trong mục Kỹ thuật, Cách viết, Ràng buộc nghiệp vụ hay Module cần viết giữ nguyên nghĩa của mục đó. Dòng ở phần chung (hoặc file không có tiêu đề) được hiểu là bỏ phần trong hai trường hợp:

- Có lời từ chối ("Không viết", "Không viết test case cho", "Không kiểm thử", "Bỏ qua", "Loại trừ"), chữ "phần", "module", "chức năng" hoặc "phân hệ", rồi **một** tên ngắn: "Không viết cho phần báo cáo thống kê".
- "Không viết/kiểm thử cho <tên>" (thiếu chữ trên), hoặc nhiều tên cách nhau bằng dấu phẩy: chỉ áp dụng khi **mọi** tên đều có trong tiêu đề, đường dẫn mã hoặc mục Module cần viết. Không thì dòng được giữ làm quy tắc chung và lượt có cảnh báo "chưa được tự áp dụng".

Tên quá 6 chữ, có điều kiện ("khi", "của", "ngoài", "trừ"…) hoặc nói về ô của test case ("phần ghi chú") không được hiểu là tên phần. Xem dòng "Không viết: …" ở mục "Rules đã hiểu" trước khi tách.

- Được bỏ chọn sẵn: nếu có tiêu đề (bỏ số mục, mã UC/FR, chữ "Module/Chức năng" ở đầu, chữ đậm và ngoặc chỉ chứa mã như "(FR-18)") hay thư mục, tên tệp mã **đúng bằng** tên đó thì chỉ bỏ phần ấy và các mục con, không kéo theo mục tên dài hơn; không có cái nào đúng tên thì bỏ mọi đoạn có tiêu đề chứa tên. Ngoặc có chữ như "(Nội bộ)" được giữ để phân biệt hai mục trùng tên (ghi tên kèm ngoặc). Đúng tên chỉ thu hẹp số đoạn có tiêu đề chứa tên, không bao giờ thêm, nên ghi "X (FR-18)" mà tài liệu chỉ ghi "X" thì không loại. Ở dòng viết tự do "Không viết cho …", ngoặc chỉ ghi chú (không chứa mã) đứng cuối tên thì bị bỏ đi, vì vậy muốn phân biệt bằng chữ trong ngoặc thì ghi dưới "## Module không viết". Thư mục chung của cả dự án mà đúng tên cũng được tính. Yêu cầu AI xếp vào module đó cũng được bỏ chọn. Tên AI viết hơi khác ("Báo cáo và thống kê", "Module báo cáo thống kê") vẫn nhận; tên dài hơn hoặc ngắn hơn thì không.
- Module nêu rõ ở mục Module cần viết thắng các cách khớp gần đúng ở trên. Cùng đúng một tên vừa cần viết vừa bị loại thì vẫn bỏ đoạn có tiêu đề đó.
- **Đánh dấu lại đoạn hoặc yêu cầu đã bị loại thì AI vẫn được dặn bỏ phần đó**, nên có thể không tách yêu cầu hoặc không viết ca. Muốn viết thì bỏ dòng loại trừ trong rules rồi tải lại.
- Lượt đã tải lên trước đây giữ cách hiểu rules cũ; tải lại file để áp dụng.

## 3. Chi phí

Giá ghi ngày 26/11/2026: 0,24 USD mỗi triệu token vào, 0,90 USD mỗi triệu token ra. **Chưa được xác nhận lại.**

Cổng AI **không ép `max_completion_tokens`**: đã thấy một lượt trả 4.331 token ra khi đặt trần 4.096. Số usage cổng báo cũng có lúc tự mâu thuẫn (token ra bằng token suy nghĩ bằng 4.096 trong khi vẫn trả hơn 10.000 ký tự). Vì vậy:

- Không dùng `4.096 × số lượt` làm trần chi phí. Trần chắc chắn trong ứng dụng là **số lượt gọi** (`DOAN2_TESTGEN_TOTAL_CALLS`).
- Khi chi phí quan trọng, đặt thêm hạn mức tiền ở phía nhà cung cấp.

Số đo thật: trung bình khoảng 0,003 USD một lượt; lượt đắt nhất khoảng 0,009 USD.

## 4. Vận hành một lượt

1. Tải hai file, xem rules đã hiểu và cảnh báo.
2. Chọn đoạn cần viết. Mở từng đoạn để xem đúng nội dung sẽ gửi (khóa và mật khẩu quen thuộc đã được che, không bắt được hết).
3. Tách yêu cầu, duyệt và bỏ chọn yêu cầu trùng hoặc không cần. Đây là cách giảm số lượt hiệu quả nhất. Dòng "Gần trùng với YC-…" chỉ là gợi ý. Yêu cầu thuộc module rules dặn không viết, hoặc (khi rules có liệt kê module cần viết) AI không xếp vào module nào trong đó ("Khác"), được bỏ chọn sẵn: **đọc lại các dòng đó**, đã thấy AI xếp nhầm.
   - Xem mục "Câu trong tài liệu chưa có yêu cầu nào nhắc" trước khi sinh: AI có thể bỏ sót, hoặc tài liệu có câu bảo AI bỏ qua. Cần kiểm thử câu đó thì ghi thêm vào một yêu cầu của cùng đoạn rồi lưu. Danh sách chỉ so chữ và con số, không áp dụng cho mã nguồn, có thể sót hoặc báo dư. Dòng tác nhân và kích hoạt chỉ được nêu khi có con số chưa nhắc, hoặc chữ chỉ giới hạn, quyền, đăng nhập, trạng thái; tên hình, bảng chỉ khi có con số. Tiền điều kiện được xét như câu thường. Câu viết lặp ở nhiều đoạn chỉ được nêu khi không đoạn nào trong số đó có yêu cầu nhắc tới; hàng tiêu đề bảng lặp lại thì bỏ qua. Với PDF, câu bị ngắt theo dòng in được nối lại; vẫn có câu không nối được, và hàng bảng rộng có thể dính vào hàng sau.
4. Sinh test case. **Giữ trang mở**: trình duyệt gọi từng lô một. Đóng trang thì mở lại và bấm "Chạy tiếp".
5. "Thử lại phần lỗi" hoặc "Sinh lại cho N yêu cầu chưa có test case" chạy lại lô lỗi và các yêu cầu mà lô đã xong không trả test case.
6. Xem mục "Ràng buộc nghiệp vụ còn thiếu test case": rule chưa ca nào dẫn, hoặc mốc số chưa ca nào thử. Nút "Sinh bổ sung cho …" ghi trước số lượt AI sẽ dùng. Danh sách so chữ và con số nên vẫn sót và báo dư (có rule nằm ngoài phần đã chọn vẫn được nêu).
7. Đọc lại các ca có ghi chú "Cần kiểm tra lại số" (phép tính sai hoặc không kiểm được; "min(8,4)" đọc được là số 8,4 hoặc hai số 8 và 4: khi hai cách cho kết quả hoặc đáp án đúng khác nhau thì ghi là không kiểm được) và "Cần xem lại" (kết quả trùng tên ca, hoặc chép nguyên câu quy tắc). Ô "Chỉ hiện ca có cảnh báo (N)" lọc riêng các ca này, gồm cả ca có câu trích không khớp. **Ca không có ghi chú chưa chắc đúng.**
8. Sửa hoặc xóa ca viết sai bằng hai nút dưới mã ca (chỉ khi lượt đã xong):
   - Sửa được tên, điều kiện trước, các bước (mỗi dòng một bước), dữ liệu, kết quả mong đợi, ghi chú và kỹ thuật trong danh sách rules cho phép. Mã, yêu cầu và câu trích giữ nguyên. Khóa và mật khẩu quen thuộc gõ vào được che như phần duyệt yêu cầu.
   - Ca đã sửa mang dấu "Người dùng đã sửa" trên trang và ở cột "Chỉnh sửa" của Excel. Cảnh báo phép tính và độ phủ được tính lại. Muốn cảnh báo phép tính tính theo phép tính của mình, ghi một dòng bắt đầu bằng "Phép tính:" trong ghi chú.
   - Xóa có hỏi lại và không khôi phục được. Mã các ca khác không đổi. Yêu cầu không còn ca nào hiện là "người dùng đã xóa"; "Sinh lại" không viết lại cho yêu cầu đó.
   - "Sinh bổ sung" không ghi đè ca đã sửa và không nhận ca giống hệt ca đang lưu, hoặc trùng điều kiện trước, các bước, dữ liệu và kết quả với ca đã xóa dù đổi tên. Nhưng nó vẫn có thể thêm một ca **gần giống** ca bạn đã xóa, hoặc giống bản AI viết trước khi bạn sửa: đọc lại các ca mới.
9. Tải Excel.

Một lượt chạy đã dùng hết 60 lượt gọi thì không thử lại được; tạo lượt mới và chỉ chọn phần còn thiếu.

## 5. Sự cố thường gặp

| Hiện tượng | Nguyên nhân | Xử lý |
|---|---|---|
| Lô lỗi "quá thời gian" | Cổng AI chậm theo từng lúc; cùng cỡ lô lúc khác chạy 3–21 giây | Thử lại sau |
| Yêu cầu "AI không trả test case" | Model bỏ sót trong lô, thường vì câu trả lời chạm 4.096 token | Bấm sinh lại |
| "Đã hết lượt" | Trần của lượt chạy, ngày hoặc tổng | Xem bảng ở mục 2 và biến ở mục 1 |
| Máy chủ báo bận | Lô trước bị ngắt còn đang giữ | Đợi tối đa 150 giây |

## 6. Mở thử trên máy phát triển

Script mở thử `mo-testgen.cjs` được giữ ngoài repo, không commit, vì nó đọc cấu hình AI của máy đang chạy. Chạy trong thư mục chứa script:

```
node mo-testgen.cjs --tat-ai    # xem và tải Excel, không gọi AI
node mo-testgen.cjs             # gọi AI thật, tốn tiền
node mo-testgen.cjs --tong=120  # trần tổng số lượt trong database này (mặc định 120)
node mo-testgen.cjs --tran=0.90 # trần tiền USD của bộ chặn chi phí
```

Script dùng bản build của worktree (`npm run build` sau khi sửa mã), database riêng `doan2-testgen-real-pg` (cổng 55484, bản sao dữ liệu demo đã chạy migration 025 đến 027) và Keycloak của lab. Đăng nhập bằng tài khoản `staff1` để thấy các lượt đã chạy sẵn.
