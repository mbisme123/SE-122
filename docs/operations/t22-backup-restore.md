# Vận hành T22 — Sao lưu và khôi phục hệ thống (Backup & Restore)

Tài liệu này hợp nhất quy trình sao lưu và khôi phục cho toàn bộ phần mềm DoAn2 (bổ sung cho các ghi chú cục bộ tại `t03-lab.md`, `t04-documents.md`, `t12-evaluation.md` và `t26-timetable.md`). Quy trình chỉ áp dụng cho **dữ liệu giả lập trên lab cục bộ**; không dùng dữ liệu cá nhân thật và không in bí mật (`.env`, mật khẩu, cookie, token) vào log hoặc báo cáo.

## 1. Phạm vi các lớp trạng thái cần sao lưu đồng bộ

Để khôi phục đầy đủ và giữ toàn vẹn trích dẫn/bằng chứng nghiên cứu, cần sao lưu **cùng một mốc thời gian** 3 lớp dữ liệu chính:

1. **PostgreSQL ứng dụng (`doan2_lab`, PostgreSQL `17.11-trixie`)**: toàn bộ 62 bảng trong schema `public` (danh tính, phiên, học vụ THPT, học sinh/giáo viên/lớp/điểm/thời khóa biểu, tài liệu/chunk, hội thoại chat, phiếu tư vấn và bảng đánh giá bất biến `config_versions`/`corpus_versions`).
2. **Kho tệp nguồn (`DOCUMENT_STORAGE_ROOT`)**: các tệp nhị phân `<storage_key>.bin` nằm ngoài `public/`, liên kết với cột `public.document_versions.storage_key` và kiểm toàn vẹn bằng `public.document_versions.sha256`.
3. **Chỉ mục vector Chroma (`CHROMA_URL`, `CHROMA_COLLECTION`, không gian `cosine`)**: tập bản ghi (`ids`, `documents`, `metadatas`, `embeddings`) khớp đúng `modelId` (`text-embedding-3-small`), `dimensions` (`1024`) và `indexVersion` của corpus đã đóng băng.

> **Lưu ý về Keycloak & Docker:**
> - Cấu hình realm mẫu nằm trong `lab/keycloak/doan2-lab-realm.json` (git-tracked). Nếu cần sao lưu trạng thái Keycloak đã tùy biến, sao lưu thêm database `doan2_keycloak` bằng `pg_dump` riêng.
> - Tuyệt đối **không** chạy `docker compose down --volumes` khi xử lý sự cố; không ghi đè lab đang chạy và không chạm container ngoài phạm vi (như Minh Khai cổng `5433` hoặc lab M1).

## 2. Quy trình sao lưu (Backup)

Dừng các tác vụ ghi ứng dụng, nhập liệu và lập chỉ mục trong suốt lúc chụp ba lớp. Giữ bản sao ở nơi chỉ người vận hành có quyền truy cập vì dump có dữ liệu phiên. Nếu lab dùng kho ảnh học sinh, sao lưu thêm thư mục được cấu hình cho kho đó và xác minh riêng. Lượt diễn tập kèm theo chỉ kiểm kho tệp tài liệu.

### Bước 2.1 — Sao lưu PostgreSQL (custom format, không gắn owner/ACL cục bộ)

```powershell
# Tạo thư mục sao lưu ngoài repo (ví dụ trong $env:TEMP hoặc thư mục sao lưu riêng)
$backupDir = Join-Path $env:TEMP "doan2-backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
New-Item -ItemType Directory -Force -Path (Join-Path $backupDir "documents") | Out-Null

# Dump toàn bộ database nguồn (dùng container PostgreSQL nguồn, không ghi vào nguồn)
docker exec <src-postgres-container> pg_dump `
  --format=custom --no-owner --no-privileges `
  -U doan2_lab -d doan2_lab -f /tmp/doan2-backup.dump

docker cp "<src-postgres-container>:/tmp/doan2-backup.dump" (Join-Path $backupDir "doan2-backup.dump")
Get-FileHash -Algorithm SHA256 (Join-Path $backupDir "doan2-backup.dump")
```

### Bước 2.2 — Sao lưu kho tệp nguồn (`DOCUMENT_STORAGE_ROOT`)

```powershell
Copy-Item -Path (Join-Path $env:DOCUMENT_STORAGE_ROOT "*.bin") `
          -Destination (Join-Path $backupDir "documents") -Force
Get-ChildItem (Join-Path $backupDir "documents") -Filter "*.bin" |
  Get-FileHash -Algorithm SHA256
```

### Bước 2.3 — Sao lưu collection Chroma

Xuất toàn bộ `ids`, `documents`, `metadatas`, `embeddings` của `CHROMA_COLLECTION` (ví dụ qua `ChromaClient.getCollection({ name }).get({ include: ["documents", "metadatas", "embeddings"] })`) ra tệp `chroma-snapshot.json` trong `$backupDir` và ghi nhận SHA-256 của tệp snapshot.

## 3. Quy trình khôi phục vào đích cô lập (Restore)

Luôn diễn tập khôi phục trên **container/volume PostgreSQL đích riêng** (cổng loopback khác `5432`/`5433`), **thư mục `DOCUMENT_STORAGE_ROOT` đích riêng** và **collection Chroma đích riêng**.

### Bước 3.1 — Khởi tạo PostgreSQL đích cô lập (volume riêng)

```powershell
docker volume create doan2_restore_pgdata
docker run -d --name doan2-restore-pg `
  -p 127.0.0.1:55439:5432 `
  -e POSTGRES_DB=doan2_lab `
  -e POSTGRES_USER=doan2_lab `
  -e POSTGRES_PASSWORD="<mat-khau-admin-lab-dich>" `
  -v "doan2_restore_pgdata:/var/lib/postgresql/data" `
  postgres:17.11-trixie
```

### Bước 3.2 — Nạp bản dump PostgreSQL

```powershell
docker cp (Join-Path $backupDir "doan2-backup.dump") "doan2-restore-pg:/tmp/doan2-backup.dump"
docker exec doan2-restore-pg pg_restore `
  --no-owner --no-privileges --exit-on-error `
  -U doan2_lab -d doan2_lab /tmp/doan2-backup.dump
```

> **Ghi chú kỹ thuật:** `pg_dump --format=custom` phát sinh `COPY` dữ liệu trước khi tạo trigger bất biến (`config_versions_guard`, `corpus_versions_guard`), nên `pg_restore --exit-on-error` vào database rỗng phục hồi nguyên vẹn các bản ghi đã đóng băng mà không cần tắt trigger thủ công.

### Bước 3.3 — Tái cấp role runtime tối thiểu (`doan2_app`) và xác nhận migration

Vì dump dùng `--no-owner --no-privileges`, bắt buộc chạy `npm run db:provision` trỏ vào đích vừa khôi phục để tạo lại role `doan2_app` (`NOSUPERUSER NOCREATEDB NOCREATEROLE`) và toàn bộ quyền tối thiểu theo bảng/cột:

```powershell
$env:MIGRATION_DATABASE_URL = "postgresql://doan2_lab:<mat-khau-admin>@127.0.0.1:55439/doan2_lab"
$env:DATABASE_URL = "postgresql://doan2_app:<mat-khau-runtime-toi-thieu-16-ky-tu>@127.0.0.1:55439/doan2_lab"
npm run db:provision
```

(`validateLabUrls` trong `scripts/provision-lab.ts` chỉ chấp nhận URL loopback `127.0.0.1`/`localhost` và tên database `doan2_lab` hoặc `doan2_identity_test`.)

### Bước 3.4 — Khôi phục kho tệp nguồn và collection Chroma

1. Sao chép các tệp `*.bin` từ `$backupDir\documents\` vào thư mục `DOCUMENT_STORAGE_ROOT` của đích và đối chiếu lại SHA-256 từng tệp.
2. Dùng dịch vụ Chroma đích cô lập và giữ tên collection cũ nếu cần xác minh corpus đã đóng băng, vì tên collection tham gia vào indexVersion. Tạo collection đích với metadata `{ "hnsw:space": "cosine" }` và `upsert` lại toàn bộ `ids`, `documents`, `metadatas`, `embeddings` từ `chroma-snapshot.json`.

## 4. Danh mục xác minh sau khôi phục (Post-Restore Checklist)

Chỉ coi diễn tập khôi phục **ĐẠT** khi hoàn thành đủ cả 5 kiểm tra dưới đây:

1. **Đối chiếu số dòng 100% bảng `public`**: đếm `SELECT count(*)` trên toàn bộ bảng `information_schema.tables` (62/62 bảng, gồm `schema_migrations = 27`) khớp 1-1 giữa nguồn trước sao lưu và đích sau khôi phục. Ngoại lệ: khi khôi phục dump cũ (nguồn có 26) rồi chạy bước 3.3 bằng mã mới, đích có 27 vì migration `022-adversarial-cases` được áp thêm.
2. **Toàn vẹn cấu hình & corpus đóng băng**: chạy `verifyFrozenCorpus(ctx, corpusVersionId, ..., { checkSourceFiles: true })` (đạt `ok: true, runnable: true`, khớp `manifestSha256` và `indexVersion`) và tính lại `computeConfigSnapshotSha256` khớp `config_versions.sha256`.
3. **Kiểm tra âm tính phát hiện sửa tệp**: đổi 1 byte trên bản sao tệp `<storage_key>.bin` tạm và xác nhận `verifyFrozenCorpus` báo `SOURCE_FILE_HASH_MISMATCH`.
4. **Quyền tối thiểu của `doan2_app`**: xác nhận kết nối bằng `DATABASE_URL` (`doan2_app`) bị chặn khi thử `DELETE FROM public.config_versions`, `DELETE FROM public.corpus_versions` và `DROP TABLE public.users`.
5. **Khởi động ứng dụng thật trên cổng cô lập (0 USD AI)**: chạy `npm run build` và `npm run start -- --port 3109` trỏ hoàn toàn vào đích (`DATABASE_URL` cổng `55439`, `DOCUMENT_STORAGE_ROOT` đích, `OPENAI_BASE_URL=http://127.0.0.1:1/v1`); kiểm tra các trang công khai (`/`, `/account`) trả HTTP `200`, các API đã xác thực đọc đúng bản ghi khôi phục (`/api/me`, `/api/documents`, `/api/config-versions`, `/api/conversations`, `/api/tickets` -> `200`), và kiểm tra RBAC vẫn fail-closed (ví dụ `/api/students` trả `403` nếu tài khoản chưa có quyền `student_management`).

## 5. Bằng chứng diễn tập

Xem biên bản diễn tập thực tế ngày 24/12/2026 tại [2026-12-24-t22-backup-restore-drill.md](../research/evidence/2026-12-24-t22-backup-restore-drill.md).
