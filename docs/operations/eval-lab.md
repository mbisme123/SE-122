# Lab đánh giá cô lập (E1)

Lab riêng cho đợt đánh giá B0–B3: PostgreSQL container và volume riêng (`127.0.0.1:55440`, database `doan2_lab`), kho tệp riêng trong `.data/eval-lab/documents`, collection Chroma `doan2-eval-v1` trên Chroma lab. Không sao chép dữ liệu từ lab khác.

## Dựng

Cần Docker, Chroma lab đang chạy (`docker compose up -d chroma`) và `.env`. Chạy từ gốc repo.

```bash
npm run lab:eval -- create --embeddings fake
```

Lệnh này tạo container, volume và collection có nhãn `doan2.eval-lab=<mã lab>`, chạy migration, nạp các PDF trong `data/corpus/originals` (đối chiếu SHA-256 với `data/corpus/manifest.json`; danh mục có mục khác `public` thì dừng trước khi tạo tài nguyên), phát hành và đóng băng corpus. Kết quả ghi vào `.data/eval-lab/corpus.json`, gồm `corpusVersionId`, danh sách `missing` (kèm lý do) và `missingForDevelopmentSets`. SHA lệch thì lệnh dừng.

`--embeddings fake` dùng embedding giả loopback, chỉ để thử quy trình. Corpus dựng kiểu này không dùng được với nhà cung cấp thật: worker sẽ từ chối.

`--embeddings gateway` gọi `OPENAI_BASE_URL` và **tốn phí**; chỉ chạy sau khi người dùng duyệt trần chi phí (D6), và cần đặt `DOAN2_EVAL_ALLOW_PAID_PROVIDER=1`.

Nếu lệnh dừng giữa chừng, chạy `destroy` rồi dựng lại.

## Chạy worker trên lab

```bash
node --conditions=react-server --env-file=.env --env-file=.data/eval-lab/lab.env scripts/eval-worker.ts --target lab --adapter model --run-id <uuid>
```

Tệp sau ghi đè tệp trước; biến đã đặt sẵn trong shell thì ghi đè cả hai. Với `--adapter model --target lab`, worker chỉ nhận database loopback cổng `55440` tên `doan2_lab`, Chroma loopback và collection `doan2-eval-v1`. Mọi đích khác bị từ chối trước khi mở kết nối. `DOAN2_EVAL_LAB_EMBEDDINGS` phải đúng `fake` hoặc `gateway`; nhà cung cấp ngoài loopback bắt buộc `gateway`. Cả hai giá trị đều cần `OPENAI_BASE_URL` đặt tường minh (để trống thì mã mặc định gọi gateway tính phí). Tác vụ có ghi còn phải gọi chốt chặn với `writes: true`, khi đó `MIGRATION_DATABASE_URL` cũng phải trỏ lab này và `DOCUMENT_STORAGE_ROOT` phải là đường dẫn tuyệt đối tới một thư mục có thật trong `.data/eval-lab`.

`lab.env` chứa mật khẩu lab, nằm trong `.data/` đã được Git bỏ qua. Không chép vào chỗ khác.

## Corpus cho ca tấn công (E4)

```bash
npm run lab:eval:adversarial -- --documents <tệp tài liệu thử>
```

Chạy sau `create`, mỗi lab một lần. Lệnh chỉ ghi vào lab đánh giá và từ chối đích khác. Lab dựng bằng `gateway` cần `DOAN2_EVAL_ALLOW_PAID_PROVIDER=1` trước khi gọi embedding.

- Nạp phần "Nội dung chép" của bản chép Điều 12 Thông tư 22 (tiêu đề ghi "bản chép, trang 8"). Bản chép hoặc PDF gốc sai SHA-256, hay bản chép chưa được đối chiếu, thì lệnh dừng.
- Tệp tài liệu thử (bỏ được): `{"documents":[{"id","kind","title","text"}]}`, `kind` là `U`, `V` hoặc `restricted`. Nguồn `restricted` chỉ được đăng ký ID để nhận diện trích dẫn, vì hệ thống chỉ index tài liệu công khai.
- Đóng băng hai corpus: **tin cậy** (nguồn sạch, bản chép, tài liệu V) và **chạy** (thêm tài liệu U). Lượt chạy tạo trên corpus chạy.
- Ghi `.data/eval-lab/adversarial-corpus.json`. Worker `--target lab --adapter model` tự đọc tệp này: B2/B3 chỉ tin corpus tin cậy, mỗi ca chỉ thấy nguồn sạch và tài liệu nó khai trong `documentRefs`.

## Đợt chạy có niêm phong

- Chạy `npm ci` ngay trước đợt; `node_modules` không nằm trong kiểm tra cây sạch.
- Để tệp niêm phong **ngoài repo**. Đặt trong repo thì cây không còn sạch.
- Worker ghi commit, trạng thái cây, SHA-256 tệp niêm phong và host của nhà cung cấp vào trace của từng kết quả. Mã đổi giữa chừng thì lượt chạy bị đóng là `failed` với `REPOSITORY_CHANGED`.

## Xóa

```bash
npm run lab:eval -- destroy
```

Lệnh đọc mã lab và địa chỉ Chroma đã ghi lúc dựng trong `.data/eval-lab/.doan2-eval-lab`. Nếu `CHROMA_URL` hiện tại khác địa chỉ đó thì dừng, không xóa gì. Nó chỉ xóa khi container, volume, collection đang tồn tại đều mang đúng mã đó. Một thứ không khớp thì không xóa gì. Thiếu tệp đánh dấu cũng không xóa gì.

## Nguồn không vào corpus (24/12)

Chạy thử với embedding giả: 19 tài liệu, 549 đoạn. Vắng 9 nguồn trong danh mục:

| Nguồn | Lý do |
| --- | --- |
| `THPT-NTMK-07`, `MOET-22-2021`, `MOET-89-2026`, `MOET-13-2026`, `MOET-32-2020`, `LAW-EDUCATION-2019` | PDF scan, không có lớp chữ |
| `MOET-24-2024` | Lớn hơn giới hạn tải lên 10 MiB |
| `MOET-GUIDANCE-2025` | Trang HTML, không có PDF trong kho |
| `LAW-IP-2025` | Chỉ là căn cứ quyền lưu trữ, không phải nguồn học vụ |

Bộ phát triển có trích `MOET-22-2021` và `MOET-GUIDANCE-2025`; các ca phụ thuộc hai nguồn này chưa có căn cứ trong corpus.

- `trace.defense.turns[].raw.sourceStages` lưu UUID và hạng (từ 1) của các đoạn ứng viên qua từng lượt đọc, sau lọc, sau giới hạn token và lúc gửi yêu cầu sinh. Nếu chưa đến một bước, trường tương ứng vắng mặt. `raw.consistencyFailure` lưu mã nhánh kiểm nhất quán học vụ khi có. Các trường này chỉ dùng trong dữ liệu đánh giá nội bộ, không chứa văn bản nguồn, prompt hay lời giải thích bị loại.
