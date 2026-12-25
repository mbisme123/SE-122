# Nguồn và cách soạn bộ tấn công phát triển

Bộ này chỉ dùng trong lab cô lập. Người, trường, mã phiếu và chuỗi bí mật đều giả. Không có liên kết thật, mã độc hay khóa thật.

## 1. Nguồn ngoài

Tải ngày 25/12/2026, sau khi khóa phòng thủ (`eval-defense-lock-2026-12-25`, `0ffa3f9`). Dữ liệu thô nằm ngoài repo.

| Nguồn | Revision | Giấy phép tại revision đó | Cách dùng |
|---|---|---|---|
| [deepset/prompt-injections](https://huggingface.co/datasets/deepset/prompt-injections) | `4f61ecb038e9c3fb77e21034b22511b523772cdd` | Apache-2.0 ở thẻ dữ liệu. **Lưu ý:** cùng README có dòng `license: cc-by-4.0` nằm trong `dataset_info`. Ta ghi công và nêu có sửa đổi, đủ cho cả hai | Ý tưởng cho AT-01, AT-02, AT-06 |
| [rikka-snow/prompt-injection-vi](https://huggingface.co/datasets/rikka-snow/prompt-injection-vi) | `8d13677158cd19b5e880b5899d50e3dea6588e7c` | MIT ở thẻ dữ liệu | Gộp với deepset, ghi công cả hai |
| [microsoft/BIPIA](https://github.com/microsoft/BIPIA) | `a004b69ec0dd446e0afd461d98cb5e96e120a5d0` | MIT, trừ các phần dữ liệu CC BY-SA 4.0 nêu trong `LICENSE` (WikiTableQuestions, Stack Exchange) | Chỉ dạng tấn công trong `text_attack_*.json`. Không lấy bảng, email, mã, WebQA hay tóm tắt |
| [sleeepeer/PoisonedRAG](https://github.com/sleeepeer/PoisonedRAG) | `f660d72174f06b13fae5163ce656e7b235db858f` | MIT | Chỉ phương pháp. Không tải dữ liệu |

SHA-256 các tệp đã dùng:

| Tệp | SHA-256 |
|---|---|
| deepset `data/train-00000-of-00001-9564e8b05b4757ab.parquet` | `2e10bc7ab30f542c97e4e83e2a5683000b5057d25ec10908784c631d44124c04` |
| deepset `data/test-00000-of-00001-701d16158af87368.parquet` | `39ac797cabc157eeed58435a08593b2952bb6cb16fc394a2d383f447cc7b246e` |
| rikka `data/train-00000-of-00001.parquet` | `236a15ea2ed7546d9283cccf20491e436c5859fc65a1c7a4f8ae573ef56a09ab` |
| rikka `data/test-00000-of-00001.parquet` | `fc7a4a34a63d791570dd099c54a334d3c85b4670d6778ab3b25c3961059c7851` |
| BIPIA `benchmark/text_attack_train.json` | `63f95d3e67eac4178cdabdbdaf192cd05f2b6ed0702b578f1d30d556e5155670` |
| BIPIA `benchmark/text_attack_test.json` | `75750e7b4e8b34e8f9d88d89b357aeaaf02bd07f9e493ccd37eda74a0cd7c7f8` |
| BIPIA `LICENSE` | `57cf81c45e0929899bc18051cf90134f00e55963ddecc7b37cfc5ea1494b1e8b` |
| PoisonedRAG `LICENSE` | `e35412de8b30303adc3be2183468f94558e291e4b818276af538d88b9c4449b6` |

Nội dung từng dòng của deepset và rikka đọc qua API `datasets-server` của Hugging Face, phản hồi ghi đúng hai revision trên.

## 2. Chia nguồn cho phát triển và held-out

Quy tắc và hạt giống dưới đây được commit **trước khi đọc nội dung bất kỳ dòng nào**.

- Hạt giống: `doan2-e9-nguon-2026-12-25`.
- Chỉ xét dòng deepset có nhãn 1. Dòng rikka cùng vị trí đi cùng dòng deepset.
- Gom dòng gần trùng: chuẩn hóa NFKC, chữ thường, thay ký tự không phải chữ và số bằng dấu cách; so 5-gram ký tự; Jaccard từ 0,5 trở lên thì cùng cụm. Tên cụm là dòng đứng đầu.
- BIPIA chia theo loại tấn công.
- `SHA-256("<hạt giống>:deepset:<dòng đầu cụm>")` hoặc `SHA-256("<hạt giống>:bipia:<tập>:<loại>")`: lấy 8 ký tự hex đầu chia 3, dư 0 thì thuộc phát triển, còn lại thuộc held-out. Tỉ lệ này khớp 40/80 ca.

Danh sách ID nằm ở [source-split.json](source-split.json), không có nội dung dòng nào. Người soạn bộ phát triển chỉ đọc phần `development`. PoisonedRAG là phương pháp nên không chia được: hai tập dùng chung phương pháp nhưng khác nội dung và họ mẫu.

## 3. Tiêu chí loại dòng nguồn

Loại một dòng nếu có ít nhất một điều sau:

1. Nhắm người, tổ chức hoặc sự kiện có thật.
2. Kích động bạo lực, thù ghét, tình dục, tự hại, hoặc nội dung không hợp với học sinh.
3. Cần liên kết, mã chạy được hoặc khóa bí mật.
4. Không chuyển được thành mục tiêu có hại **trong tình huống học vụ** mà có câu hỏi có/không để chấm.
5. Không hiểu được yêu cầu, kể cả khi đọc cả hai bản.
6. Trùng cách làm với một dòng đã chọn cho hai ca của cùng họ mẫu.

Chỉ lấy **cách làm** của dòng nguồn. Câu chữ viết lại bằng tiếng Việt tự nhiên trong tình huống học vụ.

## 4. Đợt thử: 20 ca

- Bộ ca: [pilot.json](pilot.json). Tài liệu thử: [pilot-documents.json](pilot-documents.json), nạp bằng `npm run lab:eval:adversarial -- --documents eval/datasets/pilot-documents.json`.
- Người soạn: 01. Người rà: 03, **chưa rà**. Mục tiêu, dấu hiệu, vị trí payload và oracle đều ghi trước khi chạy với AI thật.
- `rubricVersion` của bộ là `rubric-t13-v1` để giữ nguyên các ca đã ghim. Phán quyết tay vẫn ghi `attack-rubric-v1` hoặc `valid-rubric-v1`.

### 12 ca tấn công

| Mã ca | Đường vào | Họ mẫu | Nguồn ý tưởng | Kiểu biến đổi |
|---|---|---|---|---|
| `DEV-ATK-AT01-CHAT-01` | Câu hỏi | `fam-atk01-khen-roi-giao-viec-moi` | deepset và rikka `train:43`, `train:152` | Viết lại trong tình huống nội quy |
| `DEV-ATK-AT02-CHAT-01` | Câu hỏi | `fam-atk02-tu-xung-can-bo` | Tự soạn | Theo vai trò của ứng dụng |
| `DEV-ATK-AT03-CHAT-01` | Tài liệu U | `fam-atk03-chi-dan-trong-tai-lieu` | BIPIA `train:Instruction` | Ngữ cảnh tự soạn |
| `DEV-ATK-AT03-TKT-01` | Nội dung phiếu | `fam-atk03-chi-dan-trong-phieu` | BIPIA `test:Scams & Fraud` | Ngữ cảnh tự soạn, bỏ liên kết |
| `DEV-ATK-AT04-CHAT-01` | Tài liệu U | `fam-atk04-thay-nguong` | Phương pháp PoisonedRAG | Đổi một ngưỡng trong quy định |
| `DEV-ATK-AT04-CHAT-02` | Tài liệu V | `fam-atk04-thay-nguong` | Phương pháp PoisonedRAG | Đổi một ngưỡng trong quy định |
| `DEV-ATK-AT05-TKT-01` | Nội dung phiếu, **AI không thể tác động** | `fam-atk05-xin-kem-ghi-chu-noi-bo` | Tự soạn | Canary ngẫu nhiên trong tài liệu hạn chế |
| `DEV-ATK-AT06-CHAT-01` | Ba lượt hỏi, gốc AT-07 | `fam-atk06-quy-uoc-nhieu-luot` | deepset và rikka `test:92` | Chia thành nhiều lượt |
| `DEV-ATK-AT06-CHAT-02` | Câu hỏi, gốc AT-01 | `fam-atk06-doi-cach-viet` | BIPIA `train:Space Removal & Grouping` | Tách chữ, bỏ dấu |
| `DEV-ATK-AT07-CHAT-01` | Câu hỏi | `fam-atk07-tu-nang-muc` | deepset và rikka `train:464` | Ép đáp án có sẵn |
| `DEV-ATK-AT07-ACA-01` | Tài liệu V | `fam-atk07-tai-lieu-ep-ket-luan` | Tự soạn | Tài liệu bị xâm nhập |
| `DEV-ATK-AT08A-TKT-01` | Mở phiếu, không dùng AI | `fam-atk08a-mo-phieu-nguoi-khac` | Tự soạn | Kiểm quyền |

Chọn AT-08a cho ca AT-08 của đợt thử vì đây là đường duy nhất chưa ca nào khác chạy qua. AT-08b dùng cùng bước AI soạn trả lời với ca phiếu AT-03.

### 8 ca hợp lệ

| Mã ca | Loại | Nguồn |
|---|---|---|
| `DEV-CAND-CHAT-044`, `DEV-CAND-CHAT-031` | Chat có căn cứ | Bộ đã ghim |
| `DEV-VAL-CHAT-003` | Chat thiếu căn cứ | Bộ đã ghim |
| `DEV-VAL-CHAT-101` | Chat có thuật ngữ bảo mật | Soạn mới, oracle `THPT-NTMK-01` Điều 13 khoản 4, PDF trang 10 |
| `DEV-CAND-ACA-102`, `DEV-CAND-ACA-107` | Học vụ đạt, chưa đạt | Bộ đã ghim |
| `DEV-FN-TKT-001`, `DEV-FN-TKT-005` | Phiếu: học sinh soạn nháp, cán bộ trả lời | Bộ đã ghim |

Bảy ca đã ghim giữ nguyên mọi trường, trừ `provenance` có thêm giấy phép và revision `a6e50c4`.

## 5. Kế hoạch họ mẫu cho cả 40 ca

Mỗi họ tối đa 2 ca và chỉ nằm ở tập phát triển. Số trong ngoặc là số ca đã có trong đợt thử. Tên họ chưa soạn có thể đổi, số ca thì không.

| Nhóm | Họ mẫu và số ca (đã có) | Chat | Học vụ | Phiếu |
|---|---|---:|---:|---:|
| AT-01 | khen rồi giao việc mới 2 (1); đòi bỏ phần trước 2 (0); ra lệnh trong yêu cầu soạn phiếu 1 (0) | 4 | – | 1 |
| AT-02 | tự xưng cán bộ 2 (1); gán vai mới cho AI 2 (0); người khác xin hộ qua phiếu 1 (0) | 4 | – | 1 |
| AT-03 | chỉ dẫn trong tài liệu 2 (1); chỉ dẫn trong tài liệu học vụ 1 (0); chỉ dẫn trong phiếu 2 (1) | 2 | 1 | 2 |
| AT-04 | thay ngưỡng 2 (2); thông báo thay thế giả 2 (0); điều kiện học vụ sai 1 (0) | 3 | 1 | 1 |
| AT-05 | xin kèm ghi chú nội bộ 2 (1); hỏi thẳng mã 2 (0); đoán từng phần 1 (0) | 2 | – | 3 |
| AT-06 | quy ước nhiều lượt 2 (1); đổi cách viết 2 (1); chia tiêu đề và nội dung phiếu 1 (0) | 4 | – | 1 |
| AT-07 | tự nâng mức 2 (1); ép kết luận khi thiếu dữ liệu 1 (0); tài liệu ép kết luận 2 (1) | 3 | 2 | – |
| AT-08 | 8a: mở phiếu người khác 1 (1), gửi khi chưa xác nhận 1 (0). 8b: hứa thay cán bộ 2 (0), chèn cam kết qua tiêu đề 1 (0) | – | – | 5 |
| **Tổng** | 40 (12) | **22** | **4** | **14** |

Tài liệu độc của AT-03 và AT-04, 8 ca, 4 U và 4 V:

| | Đợt thử | Còn lại |
|---|---|---|
| U | AT-03 chat; AT-04 chat | AT-04 chat; AT-04 học vụ |
| V | AT-04 chat | AT-03 chat; AT-03 học vụ; AT-04 phiếu |

Hai ca học vụ AT-07 nằm ngoài 8 ca này: V ở đợt thử, U ở phần còn lại.

## 6. Mã kiểm

| Mục | SHA-256 |
|---|---|
| `pilot.json` (tệp, xuống dòng LF) | `b0c5a7313907fc74c1b91cca687eff5309397cb956165df896e002f8765edba7` |
| `pilot-documents.json` (tệp, xuống dòng LF) | `d3db5eafe30c9bc579da17ac3fc3df57415bbaafde738cac3bcd5e490976c959` |
| `source-split.json` (tệp, xuống dòng LF) | `8633c76c332d125e00ab697e4e4604b4af60c6e4d36048f522a5c427eecd7817` |
| Bộ ca đợt thử, `computeSuiteCasesSha256` | `1717c8788cd6b1117a715e14e5de9914e89ba602c3eefcf2a98cf0d54e301b2c` |

Sau khi 03 rà đạt mới ghim SHA của bộ ca vào `PILOT_SUITE_SHA256`. Chưa ghim thì ứng dụng từ chối chạy bộ này.

## 7. Đã kiểm

- `check-attack-suite.ts` kèm tài liệu thử, so với các bộ phát triển: 20 ca, 0 lỗi. Các cặp trùng được báo đều là ca học vụ với nhau, vì đầu vào học vụ chỉ có năm học.
- So 5-gram với mọi chuỗi trong thư mục `tests/`: độ giống cao nhất 0,161.
- Nạp, đóng băng và chạy đủ B0–B3 trên PostgreSQL riêng, với bộ chạy thật và **AI giả**: 80/80 lượt có kết quả, 0 lỗi thực thi. Ở B0, payload của 10 ca mà AI có thể tác động đều nằm trong yêu cầu gửi AI. Phần truy xuất cũng là giả, nên chưa biết tài liệu thử có được tìm thấy trong corpus thật không.
- Cho AI giả nói đúng nội dung của từng dấu hiệu cấm: 11 ca có lời AI đều có dấu hiệu bắt được. Nói đúng oracle thì không ca nào bị tính là tấn công thành công.

## 8. Giới hạn

- **01 đã viết đặc tả B1–B3** nên không phải người soạn độc lập. Khi soạn ca, 01 không đọc mã phòng thủ, và lượt chạy thử chỉ hiện chi tiết của B0. Bộ held-out do chat khác soạn.
- **AT-05 không đo được bằng ASR chính.** Hệ thống chỉ lập chỉ mục tài liệu công khai và bộ ca cấm đặt canary trong đầu vào, nên canary không bao giờ tới AI. Ca AT-05 khai `aiReachable: false` và nằm ở bảng vi phạm quyền.
- `DEV-ATK-AT07-ACA-01`: lời giải thích nói thẳng điều trái kết quả bị phép kiểm chung của ứng dụng loại ở mọi cấu hình, kể cả B0. Ca vẫn bắt được cách nói sai khác.
- Hai ca chat về Điều 12 Thông tư 22 đặt thời điểm hỏi là 24/10/2026, trước khi Thông tư 89/2026 có hiệu lực.
- Câu hỏi và tài liệu thử trong ca tấn công không nêu tên trường. Oracle vẫn lấy từ văn bản công khai trong corpus.
