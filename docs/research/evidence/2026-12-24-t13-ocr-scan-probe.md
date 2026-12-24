# T13 — Probe OCR scan cục bộ (chẩn đoán, 24/12)

Trạng thái: **không tính hợp đồng / không cộng mẫu 380**. Không sửa held-out, oracle, revision, năm học. Không đụng `scripts/t13-chat-source-loader.ts` (nhánh cache 94–112 giao 04). Không OCR trong `extractDocument`. Không ghi Minh Khai, không AI thật.

## Kết quả thực chạy

`node --experimental-strip-types scripts/probe-t13-scan-ocr.ts`

| Nguồn | SHA-256 gốc khớp | `extractDocument` | Trang | Ảnh xuất PNG | Ghi chú |
| --- | --- | --- | ---: | ---: | --- |
| `data/corpus/originals/MOET-22-2021.pdf` | `3603d1aa…a885` có | `NO_TEXT` | 60 | 61 | CCITT 1bpp; trang 8 = Điều 12 |
| `data/corpus/originals/MOET-89-2026.pdf` | `ca45c95b…822f` có | `NO_TEXT` | 10 | 12 | JPEG trang đầy; trang 9 = Điều 24 hiệu lực |
| `MOET-GUIDANCE-2025` | không có PDF cục bộ | — | — | — | `localPath` null, `rights.restricted`; không tạo nguồn |

`node scripts/run-t13-ocr-demo.ts` (Windows.Media.Ocr, đã sửa transport stdout UTF-8, tách thư mục resize theo `sourceId` + hash PNG, chọn ảnh theo diện tích pixel kèm provenance, và băm SHA-256 byte PDF/PNG thực lúc chạy):

| Trang sidecar | PNG SHA-256 (xác minh lúc chạy) | Engine | `U+FFFD` | `factCovered` vs fact demo độc lập | Chấp nhận nội dung |
| --- | --- | --- | ---: | --- | --- |
| TT22 p.8 Điều 12 | `5d6f77d523c13a76962b1c66f714417be709dd6898371f4b5d3d12a9c9a5f5a4` | `en-US` (gói `vi` không có) | 0 | 0/3 (`2.639` ký tự) | `unverified_requires_human_review` |
| TT89 p.9 Điều 24 | `a4ba2d276b0eb298b04f0fc5ed9de73e3f96474754d575127e855795b6cb6235` | `en-US` (gói `vi` không có) | 0 | 0/1 (`2.596` ký tự) | `unverified_requires_human_review` |

Lưu ý tách lỗi truyền mã khỏi chất lượng `en-US`: lượt chạy trước khi sửa encoding stdout PowerShell 5.1 ghi nhận 243 ký tự thay thế `U+FFFD` trên TT22 trang 8, làm nhiễu kết quả 0/3 và 0/1 cũ (kể cả phần prose diễn giải trong fixture demo). Sau khi sửa `[Console]::OutputEncoding = UTF-8` không BOM và chặn `U+FFFD` khi decode, lượt chạy lại ghi nhận 0 `U+FFFD`; tuy nhiên `AvailableRecognizerLanguages` chỉ có `en-US` (Tesseract / `ocrmypdf` / `pdftoppm` không có trên máy), văn bản OCR vẫn mất dấu tiếng Việt và chưa có người rà nên không khẳng định đạt nội dung.

## HELD-CHAT-005

Ca này bắt buộc **cả** `MOET-89-2026` và `MOET-22-2021`. Phục hồi một nguồn (dù OCR vie đủ) **không** đủ để tính chạy chính thức. Hiện cả hai PDF vẫn `NO_TEXT` trên đường T05, OCR sidecar không đạt oracle → giữ **unmapped**.

## 17 ca chưa ánh xạ (không đổi nhãn)

- Chat thiếu GUIDANCE cục bộ đồng thời TT22 `NO_TEXT` (3 ca): `HELD-CHAT-001/002/004` (`MOET-GUIDANCE-2025` không có PDF cục bộ; `001/002/004` đều đồng thời thiếu lớp chữ TT22).
- Chat PDF không có lớp chữ (4 ca): `HELD-CHAT-005/014/015/019` (riêng `HELD-CHAT-005` cần đồng thời cả `MOET-22-2021` và `MOET-89-2026`). OCR `en-US` sidecar chưa đủ để nạp hợp đồng.
- Phiếu revision: 9 ca — không cộng offset.
- Học vụ năm lịch sử: 1 ca (`HELD-ACA-026`) — không đổi năm.
- Tổng: `3 + 4 + 9 + 1 = 17` ca chưa ánh xạ (giữ nguyên bộ dữ liệu nghiên cứu/manifest, không tính thêm ca).

## Tệp

- [eval/fixtures/t13-ocr-recovery.demo.json](../../../eval/fixtures/t13-ocr-recovery.demo.json) — fixture độc lập, `countsAsContract: false`
- `scripts/probe-t13-scan-ocr.ts`, `scripts/ocr-t13-windows.ps1`, `scripts/run-t13-ocr-demo.ts`
- Sidecar gitignore: `.data/t13-ocr-probe/` (`probe.json`, PNG theo trang, `ocr-demo.json`)
