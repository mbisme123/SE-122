# T12 — Đóng băng phiên bản cấu hình và corpus

> Lập ngày 07/12/2026, chi tiết hóa ngày 08/12/2026. Trạng thái: kế hoạch triển khai, các ô bên dưới theo dõi kết quả thực hiện.

**Mục tiêu.** Từ hai ID phiên bản, cán bộ có thể khôi phục đúng cấu hình, xác định từng tài liệu và đoạn nguồn (chunk) của corpus, rồi kiểm tra checksum trước khi dùng lại. Sửa cấu hình đã đóng băng phải sinh phiên bản mới.

**Điểm xuất phát.** Kế hoạch lấy bản refactor T01–T11 trong workspace làm nền. T05 đã lưu phiên bản tài liệu, chunk và hash của danh sách chunk. Adapter Chroma hiện có thao tác tìm kiếm, ghi và xóa nhưng còn thiếu thao tác đọc đối chiếu theo ID. T12 bổ sung module Evaluation trong kiến trúc hiện tại, dùng PostgreSQL làm nơi lưu bản đóng băng và Chroma làm chỉ mục có thể kiểm tra lại. Công nghệ dùng lại gồm TypeScript, Next.js Route Handlers, PostgreSQL, Chroma và `node:test`.

**Căn cứ.** FR-06, UC-15, NFR-05, hợp đồng HTTP ở mục 7 và vòng đời dữ liệu ở mục 8. [Đặc tả hệ thống](../specs/2026-10-22-adversarial-rag-design.md) · [Kế hoạch tổng T12–T14](2026-10-23-doan2-work-plan.md) · [Ranh giới module](../../architecture/modular-monolith.md)

## Phạm vi và điều kiện nghiệm thu

- Chỉ cán bộ đang có quyền mới được liệt kê, tạo và đóng băng cấu hình. Corpus được đóng băng qua CLI có kiểm tra môi trường lab và danh tính cán bộ. Bộ test/rubric thuộc T13, worker và thao tác chạy thực nghiệm thuộc T14.
- Snapshot chỉ lưu trường cấu hình được phép, giá trị đã phân giải và tên biến môi trường dùng để tham chiếu bí mật. Ghi rõ model yêu cầu và mức độ biết được model thực tế. Mốc p95 **30 giây** của T06 là tiêu chí nghiệm thu hiệu năng. Timeout gọi gateway và ngân sách token có trường riêng, lấy từ cấu hình thực tế.
- Năm tình huống cần chứng minh gồm hash ổn định sau khi đọc lại JSONB, hai yêu cầu freeze đồng thời, quyền staff bị thu hồi, chunk thuộc nhầm phiên bản và chỉ mục mất sau khi freeze. Các bước dưới đây gắn từng tình huống với phép thử cụ thể.

## 1. Chốt hợp đồng snapshot và checksum

**Đầu ra của bước 1** là hai payload có `schemaVersion: 1`, một bộ ví dụ hợp lệ và các ca từ chối dùng chung cho domain, API và CLI. Phân quyền sở hữu từng nhóm trường ngay ở parser:

| Thành phần | Bên cung cấp | Quy tắc cho phiên bản đầu |
| --- | --- | --- |
| `name`, `settings` | Cán bộ | Tên được trim, dài 1–120 ký tự. Mỗi nhóm settings có schema đóng. Tham chiếu preset/prompt phải thuộc danh mục triển khai trên máy chủ. |
| `generation`, `embedding` | Settings chọn trong danh mục adapter | Ghi provider, model yêu cầu, tham số sinh được hỗ trợ, kích thước vector, trần token và timeout theo thao tác. Số đếm và thời gian là số nguyên dương, timeout tính bằng ms. Cặp model/kích thước phải hợp lệ với adapter. |
| `retrieval`, `prompts`, `defense` | Server phân giải từ lựa chọn đã kiểm | Ghi số ứng viên và số đoạn đưa vào context, nội dung/mã phiên bản và hash prompt cho chat, giải thích học vụ, nháp phiếu. Ghi profile B0–B3 cùng từng cờ thực tế. Trả 422 nếu profile đòi khả năng mã nguồn hiện tại chưa có. |
| `environment` | Server | Đọc phiên bản runtime/dependency, hash lockfile và trạng thái mã nguồn. `requestedModelId` và `observedModelId` tách riêng; nếu chưa có bằng chứng từ provider thì lưu `observedModelId: null` cùng lý do. Client gửi đè nhóm này bị từ chối. |
| `CorpusManifestInput` | Người vận hành lab | Chỉ nhận `{name, documentVersionIds: string[]}`. Danh sách phải có ít nhất một UUID, không trùng. Knowledge cung cấp chunk, quyền, mốc hiệu lực, hash và metadata chỉ mục. |

**Ví dụ phân biệt ba giá trị.** Nếu cấu hình ghi ngưỡng đầu vào 12.000 token, snapshot cần ghi cách áp dụng ngưỡng đó. Với đường chat T06 đang dùng, dự toán trước lệnh gọi và kiểm tra usage sau phản hồi là hai phép kiểm khác nhau. Ghi `30_000` ở mục tiêu p95 của pilot nếu lưu tiêu chí này. Timeout của adapter lấy trực tiếp từ cấu hình adapter. Ca test đặt hai giá trị thời gian khác nhau để phát hiện việc dùng nhầm.

- [ ] Tạo `src/contracts/evaluation.ts` cho `ConfigVersionDto`, `CorpusVersionDto`, `CorpusManifestInput` và schema đầu vào theo danh sách trường cho phép. Cấu hình ghi provider/model, tham số sinh, ngân sách, prompt theo luồng (nội dung hoặc tham chiếu bất biến kèm hash), model/kích thước embedding, chính sách truy xuất, cờ B0–B3 và timeout theo thao tác. Phân biệt giá trị chưa biết với số 0. Các cờ ghi đúng trạng thái đã triển khai của phiên bản mã.
- [ ] Viết `tests/unit/evaluation-snapshot.test.ts` trước khi thêm logic. Hai object đổi thứ tự khóa hoặc danh sách tài liệu đổi thứ tự phải cho cùng hash. Đổi nội dung prompt, thứ tự thông điệp có ý nghĩa, model hay hash của một chunk phải làm đổi hash. Từ chối khóa lạ, giá trị credential truyền trực tiếp và mục trùng ID.
- [ ] Tạo `src/modules/evaluation/domain/snapshot.ts`. Dùng SHA-256 trên UTF-8 của JSON chuẩn hóa có phiên bản schema. Sắp khóa object, chuẩn hóa tập tài liệu theo ID và chunk theo phiên bản/thứ tự. Giữ nguyên thứ tự mảng có ý nghĩa. Chỉ băm payload dùng để tái hiện, để ID bản ghi và thời điểm freeze ở ngoài payload. Chạy `node --test tests/unit/evaluation-snapshot.test.ts`.
- [ ] Thu metadata môi trường ở tầng hạ tầng khi tạo snapshot, gồm Node.js, npm, Next.js, TypeScript, phiên bản thư viện, SHA-256 của `package-lock.json`, commit nếu có và cờ workspace có thay đổi. Tách alias mà gateway nhận khỏi ID model thực tế do provider xác nhận. Test bằng fixture cho trường hợp chỉ biết alias và trường hợp thiếu thông tin Git. Không cần gọi model để đóng băng.

## 2. Lưu phiên bản bất biến trong PostgreSQL

| Quan hệ dự kiến | Dữ liệu và ràng buộc cần kiểm bằng migration 009 |
| --- | --- |
| `config_versions` | UUID, tên, version dương, settings và environment dạng JSONB, `created_by`, `created_at`, `sha256`, `frozen_at`. Nháp có hai trường cuối cùng NULL. Khi freeze, cả hai được điền một lần. Hash là 64 ký tự hex thường. |
| `corpus_versions` | UUID, tên, version, manifest JSONB, `manifest_sha256`, `index_version`, người tạo và thời điểm freeze. Dịch vụ chỉ trả ID sau khi cả bản ghi và các liên kết đã commit. |
| `corpus_version_chunks` | Một dòng cho mỗi `(corpus_version_id, document_version_id, chunk_id)`. Khóa duy nhất theo corpus/chunk. FK tới corpus và FK ghép tới `chunks(document_version_id, id)` có unique tương ứng. Xóa chunk hay phiên bản tài liệu được tham chiếu phải bị chặn. |

**Thứ tự transaction cần chốt trước khi viết adapter:**

1. Khi tạo config, khóa theo loại đối tượng và tên đã chuẩn hóa, sau đó cấp `MAX(version) + 1` trong cùng transaction. Unique constraint là lớp bảo vệ cuối. Hai kết nối tạo cùng tên phải nhận hai version liên tiếp.
2. Khi freeze config, tái xác thực cán bộ, khóa hàng bằng `FOR UPDATE`, trả bản hiện có nếu đã freeze. Với bản nháp, băm đúng settings và environment đã lưu rồi ghi hash và thời điểm bằng cùng một lệnh. Retry sau khi commit phải trả nguyên metadata cũ dù môi trường máy đã đổi.
3. Với corpus, trong một transaction tạo bản đang dựng, thêm các liên kết, kiểm đủ số lượng và tập ID theo manifest, sau đó niêm phong. Chặn commit nếu còn bản đang dựng bằng kiểm tra hoãn tới cuối transaction. Trigger bảo vệ sửa/xóa bản cha và thêm/sửa/xóa liên kết khi cha đã niêm phong. Phép ghi liên kết phải khóa cha để tránh chạy đua với freeze. Mô phỏng lỗi giữa lần thêm liên kết cuối và niêm phong, truy vấn từ kết nối thứ hai phải thấy 0 bản mới.
4. Test quyền theo hai vai trò DB. Dùng runtime để chứng minh thao tác nghiệp vụ thành công và lệnh ngoài grant bị chặn. Dùng tài khoản migration với trigger bật để chứng minh ràng buộc bất biến vẫn chặn UPDATE/DELETE trực tiếp. Kiểm thu hồi tài liệu vẫn hoạt động và lần xác minh tiếp theo báo thay đổi trạng thái.

- [ ] Tạo `migrations/009-evaluation.ts`, đăng ký sau `008b` trong `scripts/migrate.ts` và cập nhật quyền tối thiểu trong `scripts/provision-lab.ts`. Tạo `config_versions`, `corpus_versions` với các trường ở mục 8 của đặc tả, khóa duy nhất `(name, version)`, trạng thái/hash/thời điểm freeze nhất quán. Thêm bảng liên kết để FK bảo vệ đúng cặp phiên bản tài liệu–chunk mà manifest tham chiếu, kể cả khi có yêu cầu xóa cứng.
- [ ] Trong `tests/integration/frozen-versions.test.ts`, kiểm trực tiếp bằng SQL rằng UPDATE/DELETE bản đã freeze và sửa danh sách tham chiếu đều bị chặn. Kiểm rollback khi một tham chiếu lỗi. Migration chạy lại an toàn và tài khoản runtime hoạt động với các grant được provision.
- [ ] Thêm `src/modules/evaluation/{ports/store.ts,application/versions.ts,infrastructure/postgres.ts,public.ts}`, nối qua `src/server/composition/evaluation.ts`; khai báo phụ thuộc Identity/Knowledge trong `src/modules/manifest.ts`. Cấp số phiên bản theo tên trong transaction để hai lần tạo đồng thời sinh hai số riêng. Khi freeze, khóa bản ghi và ghi hash/thời điểm một lần. Hai lần gọi đồng thời `freezeConfig(ctx, id): Promise<ConfigVersionDto>` phải trả cùng ID, hash và thời điểm. Tạo lại cùng tên với settings mới sinh bản nháp kế tiếp và bản cũ vẫn đọc được nguyên vẹn.

## 3. Mở API cấu hình cho cán bộ

| Thao tác | Kết quả API cần kiểm thử |
| --- | --- |
| `GET /api/config-versions?page=1&pageSize=20` | 200, `{data, pagination: {page, pageSize, totalItems}, requestId}`. Mặc định trang 1, cỡ 20, tối đa 100. Sắp `created_at DESC, id DESC`; trang vượt cuối trả mảng rỗng và tổng đúng. Test cỡ 0, 101, query trùng và hai bản có cùng timestamp. |
| `POST /api/config-versions` | 201, `{data, requestId}` với ID, tên, version và trạng thái nháp. Tạo lần hai cùng tên là một yêu cầu tạo version mới. Khi mất response, phía gọi đọc lại danh sách trước khi quyết định gửi lại. |
| `POST /api/config-versions/:id/freezes` | 200 cho cả lần đầu và lần lặp, cùng ID, hash và `frozenAt`. Body có trường ngoài hợp đồng bị từ chối. UUID hợp lệ nhưng thiếu bản ghi trả 404. |
| Mọi route | `Cache-Control: private, no-store`. Lỗi dùng `{error: {code, message}, requestId}`. JSON sai cú pháp trả 400, sai schema trả 422, chưa đăng nhập trả 401, sai quyền/Origin/CSRF trả 403. |

Tạo `src/server/evaluation-next-adapter.ts` để đọc phiên và chuyển lỗi sang HTTP. DTO không mang session binding. Dùng `inspectJsonStructure` cho JSON và quy ước envelope hiện có. Ở transaction ghi, dùng API hạ tầng công khai của Identity để khóa/đọc lại user và phiên, kiểm active, role, thời hạn phiên ngay trước khi ghi. Test lặp một request với context tạo lúc còn là staff sau khi tài khoản đã đổi role, kiểm hàng vẫn là nháp.

- [ ] Nối `src/app/api/config-versions/route.ts` và `src/app/api/config-versions/[id]/freezes/route.ts` qua adapter HTTP và composition root. Đọc hướng dẫn Route Handlers của bản Next.js đã cài trước khi viết route. `GET /api/config-versions` phân trang ổn định; `POST /api/config-versions` nhận `{name, settings}`; `POST /api/config-versions/:id/freezes` nhận body rỗng và trả bản hiện có khi gọi lại.
- [ ] Dùng cơ chế phiên, Origin, CSRF và lỗi JSON hiện có. Service kiểm quyền cán bộ cho cả đường gọi trực tiếp. Bổ sung integration test cho cán bộ tạo–freeze–đọc lại, phân trang, khách 401, sinh viên 403, cán bộ mất quyền giữa hai lần gọi, POST sai CSRF, ID không tồn tại và settings sai schema. Kiểm cả response lẫn trạng thái DB sau yêu cầu bị từ chối.

## 4. Đóng băng corpus từ dữ liệu T05 và xác minh chỉ mục

**Luồng CLI đề xuất.** `npm run lab:freeze-corpus -- --input corpus.fixture.json`. Ví dụ nội dung tệp: `{"name":"t12-smoke","documentVersionIds":["00000000-0000-4000-8000-000000000001"]}`; khi chạy thay bằng ID phiên bản fixture đã phát hành. CLI nhận phiên staff lab qua stdin, gọi `verifySessionReadOnly` để lấy `RequestContext`. Chỉ actor từ phiên xác thực được ghi vào `created_by`. Tên DB lấy từ kết nối phải khớp `current_database()` và đích lab đã chọn. Integration dùng DB test riêng cùng collection riêng của fixture. CLI không cần tài khoản migration khi thực hiện freeze.

| Thứ tự | Công việc và điều kiện để đi tiếp |
| --- | --- |
| 4a. Đọc T05 | Đọc toàn bộ chunk trong từng version theo `chunk_index, id`. Các helper phục vụ hiển thị có giới hạn số dòng hoặc chỉ đọc nguồn public nên cần phép đọc manifest riêng. Băm lại UTF-8 của từng `chunks.text`; đối chiếu với `chunks.sha256`, `index_chunk_count` và kết quả `computeChunkManifestSha256`. Ghi metadata nguồn gồm hash file, access level, thời gian hiệu lực, model, dimensions. |
| 4b. Xác định cách xử lý | Extractor hiện chuẩn hóa NFC/khoảng trắng, cắt theo 1.200 code point với phần chồng 200. Đọc các giá trị dùng chung từ Knowledge. T05 chưa ghi đủ phiên bản extractor cho mọi bản cũ. Với bản không có nguồn gốc xử lý đáng tin, báo ID cần lập chỉ mục lại vào phiên bản mới trước khi freeze. |
| 4c. Đọc Chroma | Dùng phép mở collection hiện có. Đọc theo lô, ghép kết quả theo ID thay vì vị trí trong mảng. Kiểm ID, model, dimension, quyền, trang, thứ tự, hash metadata và hash từ nội dung Chroma thực trả. Xác nhận tập ID theo từng document version không có phần tử dư. Kiểm vector đúng chiều, hữu hạn và băm giá trị vector đã lưu theo quy ước float32 little-endian có version; gộp digest theo thứ tự chunk để phát hiện vector đổi dù metadata giữ nguyên. |
| 4d. Ghi PostgreSQL | Sau bước đọc Chroma, mở transaction ngắn, xác thực lại phiên, dùng `lockDocumentVersionsForShare` theo thứ tự ID rồi đọc lại toàn bộ tham chiếu trên cùng connection. So với snapshot ban đầu cả revision, trạng thái và digest. Mọi sai lệch kết thúc bằng rollback. |
| 4e. Retry và kiểm lại | Với cùng tên và cùng hash manifest, CLI trả bản đã freeze, hữu ích khi lần trước mất stdout sau commit. Khóa theo tên và kiểm hash trong transaction để hai tiến trình không sinh bản trùng. Hàm bàn giao `verifyFrozenCorpus(ctx, corpusVersionId)` đọc lại manifest, FK và Chroma theo cùng quy tắc. Nếu collection mất hoặc một nguồn đã bị thu hồi, giữ bản lịch sử và báo lý do không thể chạy. |

Để có nguồn gốc xử lý cho tài liệu lập chỉ mục mới ở 4b, bổ sung trường phiên bản pipeline trên bản ghi T05 qua migration 009 và ghi cùng transaction hoàn tất indexing trong adapter Knowledge. Một ca hồi quy dùng hàng cũ có trường này NULL. Đường đọc tài liệu hiện hành phải tiếp tục hoạt động; chỉ thao tác freeze yêu cầu có bằng chứng nguồn gốc. Không tự gán phiên bản extractor hiện tại cho toàn bộ dữ liệu lịch sử.

- [ ] Thêm phép đọc manifest từ Knowledge qua `src/modules/knowledge/infrastructure/public.ts` để hai adapter dùng cùng transaction. Với từng phiên bản được chọn, kiểm trạng thái phát hành, quyền/phạm vi truy cập, ID tài liệu, hash bản gốc, toàn bộ chunk theo thứ tự, số lượng, hash nội dung và `index_manifest_sha256`. Dùng lại `computeChunkManifestSha256` của T05. Manifest ghi cả cấu hình trích xuất/chia đoạn, model/kích thước embedding và định danh chỉ mục. `data/corpus/manifest.json` của T01 là danh mục nguồn để đối chiếu xuất xứ; mỗi mục đưa vào bản freeze phải ánh xạ được sang phiên bản đã nhập và lập chỉ mục.
- [ ] Mở rộng `src/modules/knowledge/ports/vector-index.ts` và `infrastructure/chroma-vector-index.ts` của Knowledge bằng phép đọc theo ID trên collection đã tồn tại. So khớp đầy đủ ID và metadata của các chunk đã chọn. Collection thiếu phải báo lỗi. Phiên bản chỉ mục (`index_version`) gắn với định danh collection và nội dung manifest chỉ mục, để phát hiện thay đổi ngay cả khi tên collection giữ nguyên.
- [ ] Thực hiện `freezeCorpus(ctx, input): Promise<CorpusVersionDto>` qua Evaluation. Đọc và đối chiếu Chroma với timeout hữu hạn trước transaction ghi. Trong transaction, khóa và kiểm lại dữ liệu T05 theo thứ tự ID cố định trước khi ghi manifest cùng các FK. Nếu đầu vào đổi giữa hai bước, hủy toàn bộ. Công bố hàm kiểm lại theo ID cho T14 gọi ngay trước khi chạy vì Chroma và PostgreSQL có thể thay đổi độc lập.
- [ ] Thêm `scripts/freeze-corpus.ts` và lệnh `npm run lab:freeze-corpus` trong `package.json` theo giao diện 4a–4e. Đầu ra thành công gồm ID, version, hash, index version, số tài liệu/chunk. Khi kiểm tra thất bại, trả exit code khác 0 và không lưu bản freeze dở dang.
- [ ] Thử với PostgreSQL + Chroma lab và tài liệu fixture có hai phiên bản. Kiểm ca thành công, chunk đúng ID nhưng sai phiên bản, thiếu chunk, metadata/hash lệch, tài liệu bị thu hồi giữa hai bước, Chroma mất kết nối và mất collection sau freeze. Ca cuối phải giữ nguyên bản lịch sử và báo rõ chỉ mục cần tái tạo khi kiểm lại.

## 5. Nghiệm thu và bàn giao cho T13/T14

**Thứ tự làm việc.** Hoàn thành checksum và fixture ở bước 1 trước khi viết migration. Khi bước 2 đạt các ca đồng thời và rollback, có thể triển khai API và CLI độc lập. Chỉ thử phục hồi sau khi cả API lẫn CLI tạo được ID từ đường vào thật. Với mỗi bước, viết ca kiểm trước, xác nhận ca thất bại đúng nguyên nhân, triển khai rồi chạy lại.

| Bằng chứng cần lưu | Cách thử | Điều kiện đạt |
| --- | --- | --- |
| Hai bản cấu hình | Staff tạo v1, freeze đồng thời qua hai kết nối, sau đó tạo v2 với một prompt thay đổi | Hai kết quả freeze v1 giống nhau; v2 có ID và hash khác sau freeze; đọc lại v1 cho đúng prompt cũ. |
| Corpus nhiều nguồn | Dùng fixture có hơn 12 chunk và metadata trang gồm cả NULL; thêm một nguồn chỉ staff được đọc | Manifest có đủ ID, trang và quyền của từng chunk. Số đếm trùng giữa PostgreSQL, manifest và các bản ghi Chroma thuộc những phiên bản đã chọn. |
| Index sai lệch | Trên collection fixture riêng, đổi nội dung một chunk, đổi riêng vector rồi thử mất collection, mỗi ca dùng lại trạng thái ban đầu | Lần kiểm lại phát hiện từng sai lệch; thao tác đọc collection thiếu không tạo collection mới. |
| Ranh giới transaction | Tạm dừng sau bước đọc Chroma bằng barrier trong test, thu hồi tài liệu hoặc quyền cán bộ qua kết nối khác, sau đó tiếp tục freeze | Dịch vụ báo lỗi đúng loại, cả bảng corpus và bảng liên kết đều không có hàng mới. |
| Restore độc lập | Sao lưu fixture PostgreSQL cùng file nguồn và chỉ mục/embedding cần phục hồi. Khôi phục vào đích test riêng, giữ ID và chạy lại phép kiểm bằng một tiến trình mới | Hash config, manifest, index và số chunk khớp. Thử đổi một byte ở bản sao file nguồn để chứng minh bước đối chiếu file phát hiện sai lệch. |

Các phép thử dùng fixture tổng hợp, Chroma cục bộ và adapter embedding fixture. Ghi kết quả lệnh, mã phiên bản, hash và số lượng vào runbook. Nếu mới có bằng chứng với fixture, ghi rõ tập nguồn nghiên cứu thực tế còn cần được nhập và đối chiếu riêng.

- [ ] Chạy integration mục tiêu bằng `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/frozen-versions.test.ts`. Sau đó chạy `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint` (gồm kiểm ranh giới module), `npm run format:check` và `npm run build`.
- [ ] Phục hồi bản sao dữ liệu fixture vào DB lab riêng; đọc lại snapshot, tính lại SHA-256 và đối chiếu từng tham chiếu với chỉ mục. Lưu bằng chứng gồm hai ID, hash trước/sau, số tài liệu/chunk và kết quả kiểm chỉ mục. Tạo config phiên bản kế tiếp rồi xác nhận cặp ID cũ vẫn phục hồi đúng.
- [ ] Ghi quy trình tạo, freeze, kiểm lại và phục hồi vào `docs/operations/t12-evaluation.md`. Bàn giao `configVersionId`, `corpusVersionId`, checksum và hàm kiểm tra cho T13/T14. Chỉ đánh dấu T12 trong `tasks/todo.md` sau khi có bằng chứng bằng fixture. Các phiên bản nghiên cứu chính thức được đóng băng khi corpus và cấu hình tương ứng đã sẵn sàng.
