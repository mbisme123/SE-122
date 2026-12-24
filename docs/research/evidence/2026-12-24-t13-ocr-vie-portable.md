# T13 — OCR tiếng Việt portable (chẩn đoán, 24/12)

Không tính hợp đồng / không cộng 380 / **không đánh dấu ca đã phục hồi**. Không sửa dataset, oracle, manifest. Không sửa file 04 đang review (`scripts/ocr-t13-windows.ps1`, `scripts/run-t13-ocr-demo.ts`, `scripts/probe-t13-scan-ocr.ts`, `scripts/t13-chat-source-loader.ts`). PDF không rời máy; không gọi AI trả phí.

## Công cụ

| Mục | Giá trị |
| --- | --- |
| Engine | Tesseract-OCR **5.5.6.20261219** (`tesseract v5.5.6.20261219`) |
| Nguồn | [Release 5.5.6](https://github.com/tesseract-ocr/tesseract/releases/tag/5.5.6) — installer Windows 64-bit Apache-2.0 |
| URL | `https://github.com/tesseract-ocr/tesseract/releases/download/5.5.6/tesseract-ocr-w64-setup-5.5.6.20261219.exe` |
| SHA-256 installer | `094084a2c183be3b2d834ae5e15a942ebb85695ea164b1364e50d650c931d7e8` (winget verify + `Get-FileHash`) |
| Cài | Silent `/S /LANGUAGES=vie /D=.data/t13-ocr-tools/tesseract-5.5.6` — **không nâng quyền**, không Program Files |
| `vie.traineddata` | SHA-256 `79df64caf7bcfb2a27df5042ecb6121e196eada34da774956995747636d5bfa1` |
| Windows OCR en-US | Giữ kết quả 04: TT22 p.8 **0/3**, TT89 p.9 **0/1** |

## Hai trang đã hash

| Trang | PDF SHA-256 | PNG SHA-256 | Sidecar TXT SHA-256 | `factCovered` |
| --- | --- | --- | --- | --- |
| TT22 **p.8 Điều 12** | `3603d1aa…a885` khớp | `5d6f77d5…f5a4` khớp | `0ee55773…a0a1` | **0/3** |
| TT89 **p.9 Điều 24** | `ca45c95b…822f` khớp | `a4ba2d27…6235` khớp | `8f5a3f9f…a373` | **0/1** |

Lệnh (cục bộ): `tesseract.exe <png> <out> -l vie --psm 6 --oem 1` với `TESSDATA_PREFIX` trỏ tessdata trong `.data`.

## Đối chiếu thủ công

**Điều 12 TT22 (ảnh + OCR vie):** khoản 1 a/b/c hiện đủ ý — rèn luyện cả năm mức Đạt trở lên; học tập cả năm mức Đạt trở lên; nghỉ không quá 45 buổi/năm. OCR lệch chữ: `buổi`→`buôi`, `Điều` đôi khi `Điêu`, nhiễu scan. Grader `factCovered` vẫn 0/3 vì câu oracle không khớp nguyên văn từng đoạn.

**Điều 24 TT89:** dòng “Hiệu lực thi hành” đọc được. Ngày **viết tay** trên PNG là **01 tháng 12 năm 2026**. OCR: `ngày0ƒtháng /ÂÍnăm 2026` — **không** phục hồi `01/12`. Bản chép kiểm thủ công (chẩn đoán, kèm trang 9 + hash PNG/PDF ở bảng trên): *Thông tư này có hiệu lực kể từ ngày 01 tháng 12 năm 2026.*

## Không phục hồi ca

- T05 `extractDocument` vẫn `NO_TEXT` trên PDF gốc.
- Fixture đầy đủ cho HELD-CHAT-005 vẫn cần **cả** TT22 và TT89 (riêng MOET-GUIDANCE-2025 vẫn thiếu PDF cục bộ cho HELD-CHAT-001/002/004).
- Sidecar OCR + bản chép kiểm **không** đưa ca vào mapped/pass.

Tệp: [eval/fixtures/t13-ocr-vie-portable.demo.json](../../../eval/fixtures/t13-ocr-vie-portable.demo.json) · sidecar `.data/t13-ocr-probe/vie-sidecar/` (gitignore).
