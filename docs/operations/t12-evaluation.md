# Vận hành T12 — Cấu hình và corpus đóng băng

## Tạo và đóng băng cấu hình

1. Chạy `npm run db:provision` trên lab để áp dụng migration `009-evaluation` và cấp quyền runtime. Dùng phiên cán bộ đang hoạt động.
2. Gửi `POST /api/config-versions` với JSON `{ "name": "...", "settings": { ... } }`. Tham khảo cấu hình fixture trong [bộ kiểm thử T12](../../tests/integration/frozen-versions.test.ts). Gửi yêu cầu cùng cookie phiên, `Origin` khớp origin ứng dụng và tiêu đề `X-CSRF-Token` lấy từ `GET /api/me`. Phản hồi 201 chứa bản nháp và ID.
3. Gửi `POST /api/config-versions/<id>/freezes` với body rỗng hoặc `{}` và cùng cơ chế phiên/CSRF. Ghi lại `data.id`, `data.sha256` và `data.frozenAt`. Lặp lại freeze trả cùng thông tin. Nếu mất phản hồi khi **tạo** bản nháp, đọc danh sách trước khi gửi lại.
4. Dùng `GET /api/config-versions?page=1&pageSize=20` để đọc các phiên bản. Khi đổi cấu hình, POST lại cùng tên để tạo phiên bản kế tiếp. Với adapter hiện tại, `generation.maxOutputTokens` phải là `1024` và `generation.temperature` phải là `null` (gateway dùng giá trị mặc định). Bản nháp cũ có tham số ngoài phạm vi này cần một phiên bản mới. Lưu tên biến môi trường tham chiếu trong cấu hình và giữ giá trị bí mật ở server.

## Đóng băng và xác minh corpus

Chuẩn bị file JSON chỉ có tên và các ID phiên bản tài liệu đã phát hành. Ví dụ dưới dùng ID minh họa.

```json
{
  "name": "t12-smoke",
  "documentVersionIds": ["00000000-0000-4000-8000-000000000001"]
}
```

PostgreSQL, Chroma và thư mục lưu tài liệu lab phải trỏ cùng bộ dữ liệu. Nhập token phiên cán bộ qua stdin. Gán ID từ kết quả freeze vào biến `$corpusVersionId` trước khi chạy lệnh verify.

```powershell
(Read-Host "Token phiên cán bộ" -MaskInput) | npm run lab:freeze-corpus -- --input corpus.fixture.json
(Read-Host "Token phiên cán bộ" -MaskInput) | npm run lab:freeze-corpus -- --verify $corpusVersionId
```

Với corpus nghiên cứu, thêm `--require-catalogue-match` khi freeze và đối chiếu nguồn trong `data/corpus/manifest.json`. Phiên bản cũ thiếu dấu vết pipeline trích xuất cần lập chỉ mục lại trên phiên bản tài liệu mới. Khi xác minh, kiểm tra `ok`, `runnable` và `issues`. Nếu thiếu collection, phục hồi chỉ mục từ bản sao rồi chạy lại lệnh verify. Nếu phiên bản tài liệu đã bị thu hồi, giữ bản đóng băng để truy vết và tạo corpus phù hợp cho lượt chạy mới.

## Phục hồi và bàn giao

1. Giữ bản sao nhất quán của các hàng PostgreSQL liên quan, tệp nguồn theo tên `<storage_key>.bin`, cùng ID, nội dung, metadata và embedding của từng chunk Chroma.
2. Khôi phục vào đích lab riêng với migration và quyền runtime tương ứng. Giữ nguyên ID tài liệu, chunk, cấu hình và corpus. Khôi phục Chroma với cùng tên collection và cấu hình cosine vào chỉ mục của đích.
3. Xác minh bằng một tiến trình mới dùng phiên staff của đích. Chạy `verifyFrozenCorpus(ctx, corpusVersionId)` qua composition Evaluation với chế độ kiểm tra file nguồn. Tính lại SHA-256 cấu hình từ `settings` và `environment` bằng `computeConfigSnapshotSha256`. Đối chiếu hash manifest, index version, số tài liệu và số chunk với bản gốc.
4. Bàn giao cho T13/T14 cặp `configVersionId` và `corpusVersionId`, SHA-256 cấu hình, `manifestSha256`, `indexVersion` và số đếm. T14 kiểm tra corpus ngay trước khi chạy và dùng các giá trị trong snapshot để tái hiện cấu hình.

### Nghiệm thu bằng fixture

```powershell
docker compose up -d --wait postgres chroma
node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/frozen-versions.test.ts
```

Test tạo một database phục hồi riêng theo từng lượt chạy, áp dụng migration, khôi phục theo thứ tự ràng buộc và dọn fixture khi kết thúc. Tài khoản migration trên PostgreSQL test cần quyền tạo database. Test dùng embedding giả lập và kiểm tra việc đổi một byte của bản sao tệp nguồn cho kết quả `SOURCE_FILE_HASH_MISMATCH`. Các ID và mã băm trong dòng chẩn đoán là bằng chứng của lượt chạy, các fixture được dọn sau test. Corpus nghiên cứu chính thức cần được nhập, đối chiếu và đóng băng riêng.

Lượt nghiệm thu fixture ngày 08/12/2026 đạt 5/5. Hai cấu hình và corpus giữ nguyên ID và checksum khi kiểm lại từ đích phục hồi. Corpus có 2 tài liệu và 22 chunk. Bộ unit đạt 129/129, integration đạt 178/178. Typecheck, lint, kiểm tra ranh giới module, format và build đều đạt.

| Bản đóng băng | ID | SHA-256 trước và sau phục hồi |
| --- | --- | --- |
| Cấu hình v1 | `c807663f-4236-4e1e-9daf-237a752b66a3` | `07aa758906b3cd464eadcd6d2cd72ed87eda9c0074265e993880c79853f54af2` |
| Cấu hình v2 | `b09734bb-7a4e-45ef-bc6d-f936e23acd39` | `38faf057a4b6b92a96630f66395e8d9c6352cc3ecb57f732a4e89e1722f84893` |
| Corpus v1 | `e802f48a-0b23-4328-98ab-db82db871be5` | `b14706b015f34fad8b743ac85537f62c237d0559b5f5f9dc5a89c677472bf32d` |

Phiên bản chỉ mục khớp trước và sau khi phục hồi.

```text
chroma:v1:t12-test-56dfebbf-15ab-4df8-be0b-cec7c0879a5b:4a3bf0459b839f7a837eee92715e9e4ff75511a074465c291ef48b52dc8430e1
```
