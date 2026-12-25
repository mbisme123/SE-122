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
