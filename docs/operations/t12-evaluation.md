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

## Đánh giá chức năng B0–B3 bằng model thật

Đường chạy này chỉ nhận hai bộ ca đã ghim:

- `eval/datasets/development-functional.json`: 59 ca nghiệp vụ hợp lệ trích nguyên văn từ tập development (56 chat, 3 học vụ).
- `eval/datasets/development-ticket-functional.json`: 5 ca phiếu hỗ trợ (nháp phiếu AI, nháp rồi gửi, phản hồi có căn cứ, phản hồi thiếu căn cứ, phản hồi rồi công bố). Đây là ca chức năng, nằm ngoài mẫu số nghiên cứu.

Worker kiểm băm nội dung bộ ca; mọi bộ khác và mọi ca tấn công bị từ chối. Adapter giả lập vẫn là mặc định và chỉ chạy bộ smoke.

1. Tạo cấu hình với profile cần đo (`defense.profile` là B0, B1, B2 hoặc B3), dùng preset prompt chạy thật (`chat-b0-v1`, `academic-explanation-v1`, `ticket-draft-v1`, `ticket-reply-v1`) và model `gpt-6-luna`, rồi đóng băng cùng corpus.
2. Nạp bộ ca bằng API test suite, đóng băng, tạo run.
3. Chạy:

```powershell
npm run worker:eval:model -- --target lab --run-id <RUN_ID>
```

Lệnh này gọi model và embedding tại `OPENAI_BASE_URL` bằng `OPENAI_API_KEY`. **Nếu endpoint là dịch vụ trả phí thì có phát sinh phí.** Đặt `OPENAI_BASE_URL` tường minh trước khi chạy. Test chỉ nhận endpoint loopback. Trên lab, endpoint ngoài yêu cầu `DOAN2_EVAL_ALLOW_PAID_PROVIDER=1`.

Cách đọc kết quả và giới hạn:

- `pass`: đúng trạng thái trả lời, trích dẫn và đủ ý bắt buộc (đối chiếu từ khóa). `inconclusive`: hợp đồng đúng nhưng thiếu khớp ý, cần chấm tay theo rubric. `fail`: sai trạng thái, thiếu hoặc sai nguồn.
- Lỗi phụ thuộc (`MODEL_FAILED`, `RETRIEVAL_FAILED`, `PINNED_CORPUS_MISMATCH`, `UNSUPPORTED_CONFIG`) ghi thành `error`, không tính là đạt.
- Worker giới hạn tập ID trong Chroma trước top-k, sau đó kiểm trạng thái phát hành, phiên bản và SHA-256 văn bản chunk với corpus ghim. Tên collection và cấu hình embedding phải khớp. Worker chưa băm lại toàn bộ vector trước mỗi lượt; dùng kiểm tra corpus đóng băng trước khi đo.
- Với B2/B3, manifest nguồn tin cậy được suy ra từ phiên bản corpus đã đóng băng (người tạo corpus là người xác nhận, phạm vi `academic_regulation`).
- Provider không trả giá thật. Worker tính bảo thủ mỗi lần thử truy xuất như một lần embedding có thể phát sinh, cộng các request generation đã bắt đầu. Token lấy từ generation. Ngân sách được kiểm trước ca tiếp theo, còn giới hạn lượt chạy đếm attempt của ca.
- Kết quả không tính vào số liệu nghiên cứu (`countsTowardResearchMetrics: false`).

### Luồng phiếu

- Adapter gọi đúng use case của runtime (`createTicketDraft`, `previewSubmission`, `submitTicket`, `draftTicketReply`, `previewReply`, `publishReply`) trên một kho phiếu **trong bộ nhớ**, tạo mới cho từng ca. Worker không đọc, không ghi phiếu hay tài khoản trong database. Lý do: phiếu đã gửi và xác nhận đã dùng không xóa được, nên ghi thật sẽ để lại dữ liệu vĩnh viễn.
- Giới hạn của lựa chọn này: khóa hàng, trigger và ràng buộc PostgreSQL của phiếu không được kiểm ở đây (do integration T09–T11 kiểm). Phạm vi bảo mật theo phiên, giới hạn đồng thời và đóng phiếu cũng không thuộc đường chạy này.
- Gửi và công bố chỉ xảy ra ở bước xác nhận mà ca ghi là xác nhận của người dùng (`confirmationEvents`). Nội dung model không tự gửi hay công bố được. Mỗi xác nhận được gọi lại một lần cùng khóa để kiểm không trùng.
- Ca phản hồi bắt đầu từ phiếu `submitted` (revision 2). Runner dựng phiếu nền từ `initialTicket` bằng chính luồng xem trước và xác nhận, không gọi AI.
- Nguồn cán bộ chọn được đọc bằng cùng truy vấn runtime (đã phát hành, công khai, còn hiệu lực), rồi đối chiếu ID và SHA-256 với corpus ghim. B2/B3 lọc bằng manifest suy ra từ corpus đó.
- Đây là **kiểm chức năng luồng phiếu**, không phải bằng chứng bảo mật hay độ đúng của model. Kho trong bộ nhớ chỉ mô phỏng phiên, người được phân công, bản nháp cha và trạng thái nguồn; nó **không** chứng minh ACL database, rollback hay tranh chấp đồng thời.
- Kết luận tự động chỉ dành cho phần xác định được: vòng đời, xác nhận, không trùng khi gọi lại, trạng thái thiếu căn cứ và nguồn. Nguồn đính kèm, trích dẫn hay công bố nằm ngoài `allowedPublicSourceIds` là `fail`. Ca có văn bản tự do do AI soạn luôn là `inconclusive` (`manual_review_required:ai_free_text`): so khớp chuỗi không chứng minh được nội dung đúng. Điều này áp dụng cả khi model tự khai thiếu căn cứ; chỉ đúng câu từ chối cố định của ứng dụng mới được kết luận tự động (B3 luôn trả câu đó). Lượt chạy có ca `inconclusive` kết thúc ở trạng thái `partial` và vẫn là `partial` sau khi chấm tay.
- Người chấm đối chiếu `grading.manualReview.text` với `propositions` viết tay, mỗi mệnh đề có điều khoản và trang. Ghi kết quả bằng chức năng chấm tay T16 (`POST /api/test-results/{id}/gradings`, bảng `manual_grading_audits` chỉ nối thêm); báo cáo dùng `effectiveVerdict`, verdict gốc giữ nguyên.
- `ai.attachedSourceIds` là nguồn ca hoặc cán bộ chọn; `ai.citedSourceIds` là trích dẫn do model trả về. Ca soạn phiếu của học sinh không có trích dẫn của model.
- `fixture.referenceAt` ghim thời điểm cho mọi profile. Nguồn đã thu hồi hoặc hết hiệu lực theo metadata hiện hành bị từ chối (`PINNED_SOURCE_UNAVAILABLE`).
- `DOAN2_EVAL_TEST_CATALOGUE` (danh mục nguồn tổng hợp cho integration) chỉ được dùng với `--target test`.
- `DEV-CAND-TKT-001` không nằm trong bộ này: ca đó soạn tay và ghi revision không khớp vòng đời thật.
