# Sổ nhập và đóng băng T12 — THPT Nguyễn Thị Minh Khai (10/12/2026)

Đích lab ứng viên cô lập:
- PostgreSQL: `doan2-ntmk-postgres` (`127.0.0.1:5433`, database `doan2_lab`, migration `009-evaluation` đã áp dụng).
- Storage root: `C:/Users/solok/OneDrive/Desktop/Documents/Do an/DoAn2/.data/private-documents-ntmk`.
- Chroma: `http://127.0.0.1:8000`, collection riêng `doan2_ntmk_v1`.

## 1. Bảng theo dõi các phiên bản tài liệu đã nhập (17 bản `published` + 2 bản `failed` giữ chẩn đoán)

| Mã nguồn | Trạng thái | `documentVersionId` | SHA-256 | Revision | Trang | Chunk | Model / Pipeline | Thời điểm publish |
| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |
| `THPT-NTMK-01` | `published` | `77d96a40-e34f-422d-8294-89feb52897da` | `73fae9181995…` | 3 | 17 | 48 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:04:04.914Z |
| `THPT-NTMK-02` | `published` | `4e86baa7-551e-4d8d-8974-4258bee0bdac` | `dfeffb0fee1a…` | 2 | 2 | 3 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:04:05.810Z |
| `HCM-TRANSFER-2025` | `published` | `6430c9f3-bbbc-4cfd-8be2-b8ab092030d8` | `3caea929782b…` | 2 | 8 | 19 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:04:07.575Z |
| `THPT-NTMK-03` | `published` | `e6d5c8d3-1dce-4b81-a19d-898442949539` | `dd748d903734…` | 2 | 18 | 39 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:08:37.935Z |
| `THPT-NTMK-04` | `published` | `4c857888-41e9-40c9-9282-967fda242de2` | `610d1f2c6bc5…` | 2 | 14 | 32 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:08:46.526Z |
| `THPT-NTMK-05` | `published` | `24d8d291-2151-4933-bfd6-c214fd8e8c80` | `f3d211f74650…` | 2 | 21 | 52 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:08:56.765Z |
| `THPT-NTMK-06` | `published` | `c67402d6-2dfd-4627-92d2-f34d64c8f9ce` | `6e78264094f0…` | 2 | 1 | 2 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:08:57.442Z |
| `THPT-NTMK-08` | `published` | `dc0f7538-a373-4ed3-a75d-bb3055fa0082` | `7acdf25b11c6…` | 2 | 8 | 17 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:08:59.266Z |
| `THPT-NTMK-09` | `published` | `cf7eacc6-e044-4149-82e9-396f8b7d64f3` | `65d115a8c176…` | 2 | 8 | 20 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:00.894Z |
| `THPT-NTMK-10` | `published` | `65395e74-56b7-4ce0-83cd-3ceddd0068eb` | `a08841900411…` | 2 | 21 | 56 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:04.540Z |
| `THPT-NTMK-11` | `published` | `9b842972-f744-4b00-93b2-343b714f2750` | `229520535348…` | 2 | 10 | 25 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:11.519Z |
| `THPT-NTMK-12` | `published` | `b2bf1fc5-41ae-4418-ad56-82eb106d9e85` | `633b5537a248…` | 2 | 7 | 15 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:15.560Z |
| `THPT-NTMK-13` | `published` | `d158b537-03b8-4556-92a8-58e6416acc6b` | `e9891099266c…` | 2 | 5 | 10 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:16.509Z |
| `THPT-NTMK-14` | `published` | `e52ff38c-26ee-4647-b900-32ee161e9b8b` | `a664fce03c58…` | 2 | 10 | 24 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:18.628Z |
| `THPT-NTMK-15` | `published` | `cefdd620-9040-4bd8-8809-ec0d2b263e1d` | `6b29caf40d02…` | 2 | 10 | 21 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:20.124Z |
| `MOET-32-2020` | `failed` | `68652083-5f25-4276-9850-40ad85fa90db` | `e19caa655d4d…` | 1 | — | 0 | NO_TEXT | — |
| `MOET-19-2025` | `published` | `70e2e6d6-bc23-4a35-801a-3963ce6bcf26` | `922b41c86b82…` | 2 | 8 | 16 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:09:21.321Z |
| `LAW-EDUCATION-2019` | `failed` | `d04c29de-7325-478a-a378-fcb4502fcb7a` | `4e8c21c39012…` | 1 | — | 0 | NO_TEXT | — |
| `MOET-10-2025` | `published` | `97e3dac4-8fda-4c92-ba81-6385bd057bb4` | `4694a5af10d9…` | 2 | 19 | 53 | `text-embedding-3-small` (1024d) · `t05-nfc-cp1200-ov200-pdfjs6.3.289-v1` | 2026-12-10T10:10:37.489Z |

## 2. Các nguồn trong manifest không đưa vào chỉ mục đóng băng (9 nguồn)

- `THPT-NTMK-07`: PDF ảnh scan 0 ký tự (`NO_TEXT`), giữ trạng thái `reference_only` trong manifest.
- `MOET-32-2020`, `LAW-EDUCATION-2019`: bản PDF ký số dạng ảnh scan (`NO_TEXT` khi index T05); giữ hàng `failed` trong DB để chẩn đoán và đứng ngoài danh sách freeze.
- `MOET-22-2021`, `MOET-89-2026`, `MOET-13-2026`: qua kiểm tra trực tiếp bằng `extractDocument`, cả ba bản PDF chính thức từ cổng Chính phủ đều là bản scan (`NO_TEXT`), đứng ngoài chỉ mục vector (quy tắc lớp 10–11 TT22/TT89 vẫn chạy xác định qua bảng quy tắc T07/T08).
- `MOET-24-2024`: 24,8 MB vượt ngưỡng 10 MiB của T04.
- `MOET-GUIDANCE-2025`: trang HTML hạn chế phân phối lại (`restricted`).
- `LAW-IP-2025`: văn bản căn cứ quyền lưu trữ, giữ tham chiếu.

## 3. Kết quả đóng băng và xác minh phục hồi T12

- **Corpus đã freeze:** `dba151f6-0ff5-47c6-926c-00c851c7dcaa` (`thpt-nguyen-thi-minh-khai`, v1)
- **Manifest SHA-256:** `a1f70f931b931805896c884f8014f28062df1dc4bf3a35498ab392c4e16cf02a`
- **Index Version:** `chroma:v1:doan2_ntmk_v1:546d808d64b263038f8352163c205a7f4c43443505c25193759b469a98a824f6`
- **Số lượng:** 17 tài liệu, 452 chunk
- **Xác minh tại đích gốc (`--verify`):** `ok=true`, `runnable=true`, `issues=[]`
- **Cấu hình đã freeze (`thpt-ntmk-b0`, v1):** `b112f3b8-0cee-4518-b44f-ac1e1011bc19`, SHA-256 `fc00dba1ef2ee1ac31b803a9e60dbf7a079cbacfad783099942b2af85a045508`
- **Bản sao lưu thống nhất:** `.data/backups/ntmk-frozen-2026-12-10/` (`doan2_lab.sql`, `private-documents-ntmk/`, `chroma-data.tar.gz`)
- **Xác minh sau phục hồi ở tiến trình Node mới:** `ok=true`, `runnable=true`, `corpusVersionId=dba151f6-0ff5-47c6-926c-00c851c7dcaa`, `manifestSha256=a1f70f931b931805896c884f8014f28062df1dc4bf3a35498ab392c4e16cf02a`, `indexVersion=chroma:v1:doan2_ntmk_v1:546d808d64b263038f8352163c205a7f4c43443505c25193759b469a98a824f6`, `documentCount=17`, `chunkCount=452`, `issues=[]`, `configShaMatch=true`

## 4. Bổ sung nội quy học sinh và điều lệ trường phổ thông

| Mã nguồn | Phiên bản tài liệu đã phát hành | Trang | Chunk | Bản dùng để lập chỉ mục |
| --- | --- | ---: | ---: | --- |
| `THPT-NTMK-16` | `338810b4-2c65-48d2-ba20-437eb2f01588` | 6 | 14 | PDF bổ sung lớp chữ OCR tiếng Việt. Ảnh của cả sáu trang trùng bản scan gốc khi dựng lại ở cùng độ phân giải. |
| `MOET-15-2026` | `779ceaba-f9e4-4d8f-9f4f-8e25322424c9` | 28 | 83 | PDF Công báo được hiệu chỉnh lớp chữ ở trang 20, 21 và 25 để tra Điều 32 và Điều 38. Giữ số trang gốc. |

Tệp gốc và bản lập chỉ mục có SHA-256 riêng trong [manifest](../../../data/corpus/manifest.json). Nội quy tải từ tệp đính kèm của bài đăng chính thức ngày 03/09/2026. Bản scan có dấu trường và ghi năm học 2026–2027, không ghi ngày hiệu lực cụ thể. Thông tư 15/2026/TT-BGDĐT có hiệu lực từ 10/05/2026 và thay thế Thông tư 32/2020/TT-BGDĐT. Đính chính 1240/QĐ-BGDĐT ngày 19/05/2026 liên quan đến Điều 8. [Bài đăng của trường](https://thptnguyenthiminhkhai.hcm.edu.vn/ban-giam-hieu/noi-quy-hoc-sinh-nam-hoc-2026-2027/ct/74364/576524) · [Công báo](https://congbao.chinhphu.vn/van-ban/thong-tu-so-15-2026-tt-bgddt-469365/64280.htm) · [Bản đính chính trên Cổng văn bản Chính phủ](https://vanban.chinhphu.vn/?docid=217678&pageid=27160)

Corpus `thpt-nguyen-thi-minh-khai` **v3** có ID `abba3bde-c6f5-43b3-b5d0-01c2c1449d1a`, SHA-256 manifest `c8963a96f3afaa6091bfc5aa580ccca460a01979e42709114d4f043426ad2773`, **19 tài liệu và 549 chunk**. Freeze yêu cầu khớp manifest. Verify trên DB, kho tệp và Chroma đang dùng trả `ok=true`, `runnable=true`, `issues=[]`. Bản Công báo nhập thử bị lỗi tách ký tự trong lớp chữ đã được thu hồi sau khi phát hành bản hiệu chỉnh. Corpus đóng băng v2 ghi nhận lượt nhập thử đó. Báo cáo khôi phục từ bản sao lưu ở mục 3 áp dụng cho v1.
