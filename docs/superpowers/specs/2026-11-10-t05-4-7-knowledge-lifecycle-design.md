# Thiết kế T05.4–T05.7: hoàn tất vòng đời tri thức

## Ý định

Hoàn tất phần còn lại của T05 từ một bản nháp đã lưu riêng: lập chỉ mục bằng
Ollama/Chroma, tạo phiên bản kế tiếp, phát hành hoặc thu hồi, truy xuất lại qua
PostgreSQL và phục vụ tệp nguồn đúng quyền. Kết quả cần đủ an toàn để T06 dùng
trực tiếp làm tầng retrieval, nhưng chưa xây chat hay gọi LLM sinh câu trả lời.

## Trạng thái đầu vào

- T05.1 đã khóa schema, trạng thái, revision, audit và DTO an toàn.
- T05.2 đã khóa trích xuất PDF/TXT xác định, 1.200 code point với overlap 200.
- T05.3 đã khóa Ollama loopback, `qwen3-embedding:0.6b`, 1024 chiều, timeout tối
  đa 15 giây và không có fallback giả/cloud.
- T04 đã có upload bản nháp, kho tệp UUID ngoài `public/`, session, role,
  Origin và CSRF.

## Mục tiêu

- PostgreSQL tiếp tục là nguồn chuẩn cho trạng thái, quyền, hiệu lực và nội dung
  chunk; Chroma chỉ trả ứng viên theo vector.
- Lập chỉ mục có thể retry mà không đổi chunk UUID, không tạo vector trùng và
  không làm lộ trạng thái `indexed` một phần.
- Tối đa bốn pipeline index trong một tiến trình; yêu cầu thứ năm bị từ chối
  trước khi đọc tệp hoặc lấy kết nối DB.
- Publish/revoke dùng revision, có retry idempotent và revoke có hiệu lực ngay
  cả khi xóa vector thất bại.
- Mọi route mutation dùng session, role, exact Origin và CSRF; mọi response dữ
  liệu/tệp dùng `Cache-Control: private, no-store`.
- UI chỉ hiển thị DTO an toàn; smoke cuối dùng Ollama và Chroma thật trong lab,
  ghi model, kích thước, phiên bản và chi phí thực tế.

## Không thuộc phạm vi

- Chat, prompt, LLM generation và citation validation thuộc T06.
- OCR, Office, URL ingestion, hosted Chroma, hàng đợi nền và triển khai public.
- Không tự động thu hồi phiên bản cũ khi phát hành phiên bản mới; cán bộ phải
  thu hồi rõ ràng, còn hiệu lực thời gian quyết định phiên bản nào được dùng.
- Không đưa hồ sơ học sinh, bảng điểm hoặc dữ liệu cá nhân vào Chroma.

## Các hướng đã cân nhắc

1. **Một kế hoạch lớn T05.4–T05.7.** Ít tài liệu nhưng khó review, khó khôi phục
   giữa phiên và dễ khóa nhầm giao diện của route/UI trước khi pipeline ổn định.
2. **Hai kế hoạch backend và UI.** Gọn hơn nhưng backend vẫn trộn Chroma,
   lifecycle, quyền và HTTP thành một phạm vi quá lớn.
3. **Bốn kế hoạch tuần tự T05.4–T05.7.** Mỗi phần tạo một deliverable có thể
   kiểm thử độc lập và chỉ khóa giao diện cho phần kế tiếp sau khi đã có bằng
   chứng. Đây là hướng người dùng đã chọn.

## Kiến trúc và hợp đồng

### T05.4 — Chroma adapter và pipeline index

`src/server/vector-index.ts` là cổng duy nhất tới `chromadb@3.4.3`. Production
dùng Chroma server `1.5.3`, collection mặc định `doan2-knowledge`, HNSW cosine và
`embeddingFunction: null`; ứng dụng luôn truyền embedding 1024 chiều đã tạo.
`CHROMA_URL` và `CHROMA_COLLECTION` chỉ được đọc trong composition server-only,
chỉ chấp nhận HTTP loopback, không credentials/query/hash.
`client.version()` ghi lại phiên bản do API báo, không dùng để suy ra Docker
image: Rust server trong image `1.5.3` hiện trả hằng `1.0.0`. Image tag được
xác minh tại biên triển khai; health chỉ yêu cầu heartbeat hữu hạn và version
API là chuỗi hợp lệ trước khi thực hiện thao tác tương thích thật.
Collection được `getOrCreateCollection`; nếu đã tồn tại thì adapter kiểm
`configuration.hnsw.space === "cosine"` và fail-closed nếu không khớp.

Hợp đồng ổn định:

```ts
type VectorRecord = {
  chunkId: string;
  documentVersionId: string;
  accessLevel: AccessLevel;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
  embedding: number[];
};

type VectorCandidate = { chunkId: string; distance: number };

type VectorIndex = {
  health(signal?: AbortSignal): Promise<{
    heartbeat: number;
    serverVersion: string;
  }>;
  upsert(records: readonly VectorRecord[], signal?: AbortSignal): Promise<void>;
  query(input: {
    embedding: readonly number[];
    limit: number;
    accessLevels: readonly AccessLevel[];
  }, signal?: AbortSignal): Promise<VectorCandidate[]>;
  deleteByDocumentVersion(
    documentVersionId: string,
    signal?: AbortSignal,
  ): Promise<void>;
};
```

Mỗi lời gọi adapter tạo `ChromaClient` với `fetchOptions.signal`, do SDK không
nhận signal ở từng method. Adapter gọi `heartbeat()` và `version()` trước khi
ghi trong gate tích hợp; không dùng `reset()`. Test tạo collection riêng theo
run và chỉ xóa collection đó.

Pipeline index lấy permit trước mọi I/O, đọc tệp và kiểm SHA-256, trích xuất,
rồi giữ session advisory lock cho đúng `versionId`. Không giữ transaction trong
lúc gọi Ollama/Chroma. Một transaction ngắn upsert chunks bằng
`(document_version_id, chunk_index)`, giữ UUID cũ và loại chunk thừa. Embedding
theo batch 32; Chroma upsert theo giới hạn batch server. Toàn pipeline sau lock
có budget 40 giây cho công việc index; mỗi request embedding/Chroma tối đa 15 giây.
Khi xảy ra lỗi hoặc PostgreSQL không phản hồi, ưu tiên cố ghi trạng thái lỗi,
dọn vector và giải phóng tài nguyên, nên tổng thời gian có thể vượt 40 giây.
Không thể bảo đảm ghi được trạng thái lỗi khi database không sẵn sàng. Chỉ transaction
cuối mới kiểm lại state/revision/checksum/manifest rồi chuyển `indexed`.
Nếu kết nối mất trong `COMMIT` cuối và kết quả chưa thể xác định, giữ các vector
để tránh xóa dữ liệu của một phiên bản có thể đã `indexed`; trả lỗi an toàn và
kiểm tra trạng thái trong PostgreSQL khi kết nối hoạt động trở lại.
Failure chuẩn hóa thành `failed` với code an toàn; permit, lock và client luôn
được giải phóng trong `finally`.

Chỉ lỗi xảy ra trong pipeline của một version hợp lệ mới ghi `failed`: lỗi
extract giữ code `INVALID_UTF8`, `INVALID_PDF`, `ENCRYPTED_PDF`,
`PAGE_LIMIT_EXCEEDED` hoặc `NO_TEXT`; storage/checksum là `SOURCE_INTEGRITY`;
embedding là `EMBEDDING_UNAVAILABLE`; Chroma là `VECTOR_INDEX_UNAVAILABLE`;
manifest cuối là `INDEX_INTEGRITY`. Mỗi lần vào `failed` tăng `revision`, rồi
hàm ném `KnowledgeError` an toàn tương ứng để HTTP trả lỗi. `INDEX_BUSY`,
`INDEX_CAPACITY`, input/state không hợp lệ và revision đổi đồng thời không sửa
state/revision/failure code. Gọi index cho `indexed`, `published` hoặc `revoked`
trả DTO hiện tại mà không có side effect.

### T05.5 — Version, publish/revoke, retrieval và source

`KnowledgeServices` là dependency container duy nhất cho domain tests:

```ts
type KnowledgeServices = {
  pool: Pool;
  storage: DocumentStorage;
  embeddings: EmbeddingProvider;
  vectors: VectorIndex;
  extract: typeof extractDocument;
  permits: IndexingPermitPool;
  now(): Date;
};
```

`createDocumentVersion` tái dùng validation của T04, khóa parent document bằng
`FOR UPDATE`, lấy `max(version) + 1`, viết object mới và bù xóa đúng object vừa
tạo nếu DB thất bại. Vì title nằm trên parent `documents`, title đã normalize
trong input phải bằng title hiện tại; T05 không đổi title và không làm các
version cũ đổi tên. Không ghi đè object hoặc metadata của version cũ.

Publish chỉ nhận `indexed`; revoke chỉ nhận `published`; cả hai tăng revision.
Trước publish, server đọc lại object và kiểm byte length/SHA-256 ngoài
transaction, sau đó khóa row và kiểm lại state/revision trước update. Retry khi
trạng thái đích đã đạt chỉ idempotent nếu `expectedRevision` bằng revision hiện
tại hoặc `currentRevision - 1`; giá trị cũ hơn trả conflict. Revision cũ ở trạng
thái nguồn luôn conflict. Phát hành version mới không tự thu hồi version cũ.

Retrieval chuẩn hóa query NFC/whitespace, giới hạn 1–2.000 code point, embed một
lần, lấy tối đa 60 ứng viên Chroma rồi join chunk UUID trong PostgreSQL. Chỉ tối
đa sáu chunk hiện còn `published`, đúng access level và đúng khoảng hiệu lực mới
được trả. Distance cosine được đổi thành score chặn trong `[0, 1]` bằng
`1 - distance`; thứ tự được khóa bởi score giảm dần rồi chunk UUID tăng dần.
Không tin document text/title/access metadata từ Chroma.

`readSource` chỉ đọc version đang published, đúng quyền và còn hiệu lực tại
`ctx.now`, sau đó kiểm byte length và SHA-256 trước khi trả. Page chỉ là hint
dương trong range của PDF, không chọn object/path và không cắt PDF phía server.

### T05.6 — HTTP boundary

Route Handlers chỉ xác thực, parse input và gọi domain. Dynamic params dùng
`RouteContext<"/.../[id]">` và `await ctx.params` theo Next.js 16.4.3. Server
Components gọi domain trực tiếp, không fetch vòng qua API.

Một `knowledge-next-adapter.ts` dùng cùng semantics T03/T04 cho cookie, exact
Origin, CSRF và envelope. Domain error code được map cố định: unauthenticated
401, forbidden 403, invalid request 400/422, not found 404, revision/index busy
409, process capacity 429, dependency unavailable 503. Không trả stack, URL nội
bộ, storage key, model config hoặc lỗi gốc.

### T05.7 — UI, source delivery, E2E và smoke thật

Trang `/documents` giữ server-side auth/DAL, truyền DTO tối thiểu vào client.
UI cho tạo version kế tiếp, index, publish, revoke; action không hợp lệ bị disable,
trạng thái/revision/failure hiển thị bằng text và dữ liệu được reload sau mutation.

`GET /api/sources/[id]` gọi `readSource`, tạo filename từ title/media type,
`Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, CSP sandbox và
`private, no-store`. Không có URL kho tệp công khai.

E2E dùng loopback fixture ở cổng riêng do Playwright khởi động như một webServer;
production code vẫn dùng `OLLAMA_URL`, không import fixture hoặc nhánh test.
Smoke thật là script riêng, bắt buộc cờ xác nhận local lab, dùng test database,
storage/collection riêng theo run, chạy create → index → publish → retrieve →
revoke, rồi dọn đúng dữ liệu/collection của run. Bằng chứng ghi model ID, 1024
chiều, Chroma client/server version, thời gian, kết quả quyền và chi phí 0 VND;
không ghi vector, bytes, token, cookie hoặc secret.

## Mô hình lỗi chung

`KnowledgeError` có code hữu hạn để domain và HTTP không phụ thuộc message:
`INVALID_DOCUMENT`, `INVALID_QUERY`, `FORBIDDEN`, `NOT_FOUND`,
`INVALID_STATE`, `REVISION_CONFLICT`, `INDEX_BUSY`, `INDEX_CAPACITY`,
`DEPENDENCY_UNAVAILABLE`, `SOURCE_INTEGRITY`. Lỗi parser/provider/SDK gốc chỉ
được giữ nội bộ nếu có logging đã lọc; response và DTO chỉ dùng code/message an
toàn.

`failure_code` lưu bằng union riêng cho bằng chứng pipeline:
`INVALID_UTF8`, `INVALID_PDF`, `ENCRYPTED_PDF`, `PAGE_LIMIT_EXCEEDED`,
`NO_TEXT`, `SOURCE_INTEGRITY`, `EMBEDDING_UNAVAILABLE`,
`VECTOR_INDEX_UNAVAILABLE`, hoặc `INDEX_INTEGRITY`. Domain ném
`INVALID_DOCUMENT`, `SOURCE_INTEGRITY` hay `DEPENDENCY_UNAVAILABLE` tương ứng
sau khi đã ghi trạng thái `failed`; không đưa lỗi gốc vào DTO/HTTP.

## Thứ tự triển khai

T05.4 khóa `VectorIndex`, permit và indexing state machine. T05.5 chỉ bắt đầu
khi focused gate T05.4 chạy lặp lại không đổi UUID/vector. T05.6 chỉ bắt đầu khi
domain lifecycle/access đã đạt. T05.7 là cổng cuối, gồm E2E và smoke thật; chỉ
khi smoke và toàn bộ regression đạt mới đánh dấu T05 hoàn thành.

## Rủi ro và kiểm soát

- SDK/server Chroma không tương thích: gate `heartbeat()`/`version()` dừng trước
  write; không tự nâng server hoặc volume.
- Timeout không hủy request SDK: tạo client theo operation với signal thật,
  không chỉ `Promise.race`.
- Vector stale sau revoke/failure: PostgreSQL recheck là quyền cuối; Chroma
  cleanup chỉ best-effort.
- Retry sau partial failure: chunk UUID ổn định, upsert idempotent, state chỉ đổi
  khi manifest cuối khớp.
- Test phá dữ liệu lab: database, storage và collection riêng theo run; không
  dùng `reset()` hoặc xóa dữ liệu không có ownership marker.
