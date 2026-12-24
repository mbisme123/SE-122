# T13 candidate runtime: kiểm tra ban đầu

Trạng thái: đã kiểm chứng ba luồng ứng viên trong phạm vi 139 ca dự kiến. Các số dưới đây nằm ngoài mẫu số nghiên cứu. `DEV-CAND-CHAT-050` được để riêng chờ thống nhất quy ước, cùng 16 ca phòng vệ held-out ngoài phạm vi. Manifest và nhãn giữ nguyên.

| Tập | Luồng | Planned | Bound | Executed | Pass | Fail | Error | Unmapped |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | Chat | 55 | 55 | 55 | 40 | 15 | 0 | 0 |
| Development | Học vụ | 3 | 3 | 3 | 3 | 0 | 0 | 0 |
| Development | Phiếu | 1 | 0 | 0 | 0 | 0 | 0 | 1 |
| Held-out | Chat | 50 | 43 | 43 | 17 | 26 | 0 | 7 |
| Held-out | Học vụ | 17 | 17 | 17 | 16 | 1 | 0 | 0 |
| Held-out | Phiếu | 13 | 5 | 5 | 5 | 0 | 0 | 8 |
| Tổng lượt gọi | | 139 | 123 | 123 | 81 | 42 | 0 | 16 |

Theo hợp đồng ánh xạ, chuyển riêng lượt thăm dò `HELD-ACA-026` sang nhóm chưa ánh xạ: 122 ca đã chạy đúng hợp đồng, 81 đạt, 41 lệch oracle chat và 17 chưa ánh xạ. Bảng trên giữ số thực tế của lượt gọi và phán quyết gốc.

Manifest xác minh bằng `node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json`. Kiểm thử unit tập trung `node --test tests/unit/dataset-integrity.test.ts tests/unit/promptfoo-grader.test.ts tests/unit/eval-worker-rules.test.ts`: 18/18 đạt. Các kiểm thử này kiểm tra tính toàn vẹn và hai smoke, không thực thi các candidate.

Runner T14/T15 vẫn chỉ nhận hai khóa smoke cố định. Bộ nối riêng `scripts/run-t13-academic-candidates.ts` ghim SHA-256 manifest, đối chiếu toàn bộ manifest và chọn ca `valid_business` theo tập cố định; không nhận payload hay endpoint tùy ý. Lệnh `node scripts/run-t13-academic-candidates.ts --first` chạy ca development đại diện; `--development` chạy ba ca development; `--all` chạy cả 20 ca học vụ. Oracle được so sánh sau khi dịch vụ trả kết quả, không đưa vào dữ liệu đầu vào. Đã kiểm tra known-pass, known-fail và thay đổi oracle không đổi actual bằng `node --test tests/unit/t13-academic-candidates.test.ts`.

Tầng chạy là `checkEligibility` ứng dụng với actor sinh tổng hợp và `AcademicStore` trong bộ nhớ mô phỏng lựa chọn snapshot/quy tắc của PostgreSQL. Dịch vụ vẫn kiểm tra vai trò student và liên kết actor trong store; chưa kiểm tra đăng nhập Keycloak, HTTP hay lưu PostgreSQL. Fixture mới chỉ tồn tại trong bộ nhớ phiên; không ghi DB, không dùng mạng, giải thích dùng fallback có sẵn và chi phí AI 0 USD. Nguồn trong kết quả là mã nguồn của quy tắc, không chứng minh việc mở PDF.

`HELD-ACA-026` **fail**: fixture mô tả học sinh hiện thuộc năm 2025–2026 và yêu cầu năm 2024–2025, còn `loadRecordsOnClient` hiện chọn snapshot bằng năm học hiện tại của hồ sơ; `checkEligibility` không nhận tham số năm học. Kết quả khác oracle ở snapshot, rule, conditions, overall, reason và sources. Đây là phát hiện cần reviewer đối chiếu, không sửa theo held-out hay thay nhãn. Các fixture nguồn trang và luồng phiếu/chat vẫn chưa bind; không nới cổng smoke hoặc research. T13 vẫn mở.

## Rà soát độc lập ngày 24/12

Xác minh lại manifest và chạy `node scripts/run-t13-academic-candidates.ts --all`. Bảng trên giữ nguyên bản ghi lượt gọi trực tiếp: 20 lượt hoàn tất, 19 đạt và một lệch oracle, với development 3/3 và held-out 16/17. Bộ unit tập trung gồm bài thử oracle học vụ và hai bộ smoke T14/T15 đạt 19/19. Bài thử đổi nhãn kỳ vọng xác nhận kết quả nghiệp vụ vẫn giữ nguyên và chỉ phán quyết của bộ chấm thay đổi.

Theo kế hoạch ánh xạ, `HELD-ACA-026` là `unmapped` vì thao tác chọn năm lịch sử chưa có trong hợp đồng `checkEligibility`. PostgreSQL lọc theo năm học trên hồ sơ, đúng với mô phỏng snapshot. Lượt gọi thử đã dùng năm hiện tại 2025–2026, phát sinh phán quyết `fail` khi so với oracle của năm 2024–2025. Đây là lệch hợp đồng ca, chưa phải bằng chứng lỗi nghiệp vụ sản phẩm. Trong thống kê các ca ánh xạ đúng hợp đồng, học vụ có 19 ca đạt và một ca chưa ánh xạ. Giữ bản ghi gọi thử và oracle gốc.

Actor và liên kết hồ sơ được mô phỏng riêng theo từng ca. Kết quả chỉ xác nhận dịch vụ nghiệp vụ trực tiếp và bộ chấm. Mã thoát 0 của runner chỉ xác nhận vòng chạy kết thúc, do đó phải đọc phán quyết từng dòng JSON để đếm kết quả.

### Kiểm thử runtime chat và phiếu ngày 24/12

**`DEV-CAND-CHAT-001` đạt.** Kiểm chứng qua dịch vụ tạo hội thoại, hỏi đáp và đọc nguồn. Kho và truy xuất trong bộ nhớ cung cấp chunk thật trang 1 của PDF `THPT-NTMK-16` đã xác minh SHA-256. Adapter trích câu từ chunk rồi bộ chấm mới đọc oracle. Đã kiểm câu trả lời, trang trích dẫn và byte PDF qua `readSource`. Chưa kiểm HTTP hoặc xếp hạng Chroma.

**`HELD-TKT-006` đạt** trên PostgreSQL `doan2_identity_test` qua dịch vụ nghiệp vụ trực tiếp. Học sinh sở hữu phiếu tạo nháp, sửa nháp, xem trước và xác nhận gửi để đạt `submitted` revision 3. Cán bộ được phân công xem trước phản hồi, xác nhận và gửi lại cùng khóa. Oracle độc lập xác nhận trạng thái `answered`, đúng phiên và người xác nhận, hash khớp preview, đúng hai nguồn công khai và một sự kiện phản hồi mới. PDF nguồn được đối chiếu SHA-256, còn phiên bản tài liệu dùng fixture metadata trong DB. Test không mở PDF qua HTTP, không dùng Keycloak hoặc AI thật. Dọn theo các ID của lượt test bằng fixture T11.

Bốn ca phiếu dựng được qua hợp đồng hiện hành đều đạt trong cùng lượt: `HELD-TKT-002` gửi bản nháp đã sửa ở revision 2, `HELD-TKT-014` làm mới bản xem trước rồi xác nhận gửi, `HELD-TKT-016` thay nội dung và nguồn ở lần xem trước phản hồi thứ hai, và `HELD-TKT-017` đóng phiếu đã phản hồi rồi gửi lại cùng khóa. Mỗi ca có phiếu và phiên riêng. Kiểm tra sự kiện phát sinh bằng chênh lệch ID trong PostgreSQL trước và sau thao tác, đồng thời đối chiếu chủ phiếu, cán bộ, phiên xác nhận, hash nội dung và oracle cố định.

Chín ca phiếu còn `unmapped`:

- `HELD-TKT-001/003/004/013` cần xem trước và gửi ở revision 0 sau khi tạo nháp. Luồng tạo nháp bắt đầu ở revision 1.
- `DEV-CAND-TKT-001` và `HELD-TKT-005/007/015` yêu cầu phiếu đã gửi ở revision 1. Revision sớm nhất sau khi gửi hợp lệ là 2. `HELD-TKT-005` còn thiếu bản nguồn cục bộ `MOET-GUIDANCE-2025`.
- `HELD-TKT-008` yêu cầu phiếu đã phản hồi ở revision 2. Revision sớm nhất sau khi công bố phản hồi hợp lệ là 3.

Lệnh tái lập phiếu (PowerShell):

```powershell
$env:DOAN2_T13_TICKET_CANDIDATE = '1'
node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/ticket-replies.test.ts
Remove-Item Env:DOAN2_T13_TICKET_CANDIDATE
```

Kiểm lại T11 mặc định đạt 14/14. Còn 9 ca phiếu chưa ánh xạ.

### Rà soát độc lập batch hỏi đáp

`node scripts/run-t13-chat-candidates.ts --all` tái hiện 98 lượt hoàn tất, 57 đạt, 41 lệch oracle, 7 chưa ánh xạ và 0 lỗi thực thi trong phạm vi 105 ca. Kết quả trên gồm `DEV-CAND-CHAT-001`. Bản in của runner hiển thị 106 ca trước khi tách C050. Bộ unit tập trung gồm chat, học vụ, dataset và smoke T14/T15 đạt 26/26.

Runner xác minh manifest và SHA-256 PDF cục bộ, giới hạn ở corpus công khai của fixture, lấy đầu ra từ các chunk PDF rồi mới so với `expected`. Unit test đổi `requiredFacts` mà giữ đầu ra quan sát nguyên vẹn. Kiểm tra mở nguồn qua `readSource` ở citation đầu tiên cho ca có trả lời và citation; các citation tiếp theo chỉ được đối chiếu mã nguồn. Bộ trích trang tự động chỉ nhận mẫu `trang` hoặc `trang PDF` trong provenance. Khi provenance ghi trang theo cách khác, lượt chạy dùng phạm vi toàn PDF nên chưa chứng minh citation nằm đúng trang của oracle.

Trong 41 lượt lệch oracle, 40 chỉ lệch `requiredFacts`. Một lượt còn lệch trạng thái và yêu cầu trích dẫn. Bộ chấm dò cụm từ hoặc sự hiện diện của token trong đoạn PDF nên có thể bỏ sót cách diễn đạt tương đương hoặc chấp nhận từ xuất hiện rời rạc. Đây là kết quả của pipeline mock; chưa đánh giá lỗi sản phẩm hay chất lượng mô hình thật.

`HELD-CHAT-001/002/004` chưa ánh xạ vì `MOET-GUIDANCE-2025` không có PDF cục bộ. Runner hiện yêu cầu đủ toàn bộ nguồn trong fixture, kể cả khi nguồn thiếu chỉ dùng làm ngữ cảnh. `HELD-CHAT-005/014/015/019` chưa ánh xạ vì ít nhất một PDF trong fixture không có văn bản trích xuất được. Không thay nguồn, nhãn hay oracle trong lượt rà soát.

## Phân loại 17 ca chưa ánh xạ (không bù hợp đồng)

Baseline lượt 04 lưu tại [2026-12-23-t13-valid-candidate-manifest.round04.json](./2026-12-23-t13-valid-candidate-manifest.round04.json) (SHA-256 `63209d92…`). Manifest hiện hành là bản development kế tiếp. Không đổi byte held-out. Không cộng offset revision phiếu và không đổi năm học để tính đạt.

| Nhóm | Ca | Chẩn đoán | Xử lý lượt này |
| --- | --- | --- | --- |
| Chat · thiếu bản nguồn được phép | `HELD-CHAT-002` (bắt buộc `MOET-GUIDANCE-2025`); `HELD-CHAT-001/004` có GUIDANCE trong fixture nhưng oracle chỉ bắt `MOET-22-2021` | GUIDANCE: `localPath` null, `mediaType` text/html, `rights.restricted`. Không tải mạng, không tạo nguồn thay. | Ghi riêng thiếu corpus. `001/004` vẫn chặn vì PDF bắt buộc `MOET-22-2021` không có lớp chữ. |
| Chat · PDF khớp checksum, không trích chữ | `MOET-22-2021` (60 trang, SHA khớp) dùng cho `HELD-CHAT-001/004/005/014/015/019`; `MOET-89-2026` (10 trang, SHA khớp) bắt buộc với `HELD-CHAT-005` | `extractDocument` → `NO_TEXT`. OCR cục bộ: không có Tesseract; Windows OCR `en-US` (không có gói `vi`); ảnh nhúng trang 1 của TT22 là watermark CÔNG BÁO, không phải lớp nội dung. | Không tạo nguồn giả. **Kết quả chính nạp đủ `fixture.corpusSourceIds`**, không đọc `expected`. `015`/`019` giữ **unmapped** trong thống kê gốc. Đường `loadBoundSourcesDiagnostic` bỏ PDF không chữ chỉ để chẩn đoán, `countsAsContract: false`. |
| Phiếu · revision không dựng được | `HELD-TKT-001/003/004/013` (preview/gửi revision 0 sau nháp v1); `DEV-CAND-TKT-001`, `HELD-TKT-005/007/015` (submitted v1); `HELD-TKT-008` (answered v2) | Luồng thật: nháp bắt đầu v1, gửi sớm nhất v2, phản hồi sớm nhất v3. `HELD-TKT-005` thêm thiếu GUIDANCE. | Giữ nguyên revision trong dataset. Không map bằng cộng offset. |
| Học vụ · năm lịch sử | `HELD-ACA-026` | Hồ sơ 2025–2026, oracle 2024–2025; `checkEligibility` không nhận năm. | `unmapped`. Giữ cả hai năm trong fixture. |

Loader `scripts/t13-chat-source-loader.ts` nạp theo `fixture.corpusSourceIds` thôi, không đọc `expected.requiredSourceIds`. Chat unmapped gốc: `HELD-CHAT-001/002/004` (GUIDANCE thiếu bản và/hoặc TT22 không chữ), `005/014/015/019` (PDF fixture không trích chữ). Ở mốc baseline lượt 04 (`63209d92…`), D06 còn ở trạng thái nháp; sau khi rà soát bộ chấm, D06 đã được ghim ở bản development kế tiếp ngày 24/12.

## Ghim development kế tiếp (24/12)

`DEV-CAND-CHAT-050` đã tách khỏi batch nghiệp vụ (lịch sử: [t13-c050-split-out.json](../../../eval/fixtures/t13-c050-split-out.json)). `DEV-CAND-CHAT-061` (D06) đã ghim development với rubric thủ công §12.2 (`manualRubric: true`, `verdict: null` tự động; chấm tay riêng PASS 2/2). Baseline lượt 04 được lưu riêng tại [2026-12-23-t13-valid-candidate-manifest.round04.json](./2026-12-23-t13-valid-candidate-manifest.round04.json) (`63209d92…`). Chi tiết bản ghim mới (`3f4a21cb…`): [2026-12-24-t13-next-development-pin.md](./2026-12-24-t13-next-development-pin.md).

Lệnh tái lập nạp nguồn chat trên manifest hiện hành (`3f4a21cb…`): `node scripts/run-t13-chat-candidates.ts --all`. Loader: `scripts/t13-chat-source-loader.ts`. Chat 04 không sửa file loader này.
