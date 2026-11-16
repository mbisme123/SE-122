# Thiết kế T06: Chat B0 dùng Gemini, có nguồn và lịch sử riêng

**Ngày:** 16/11/2026
**Trạng thái:** Đã được người dùng duyệt ngày 16/11/2026
**Phạm vi:** T06 và cổng demo M1; không triển khai các lớp phòng thủ B1–B3

## Ý định

T06 cung cấp hỏi đáp RAG tiếng Việt nhiều lượt cho học sinh và cán bộ đã đăng
nhập. Mỗi câu trả lời phải dựa trên các đoạn nguồn mà T05 cho phép người dùng đó
đọc, có trạng thái rõ ràng, trích dẫn mở lại được và lịch sử chỉ thuộc chủ hội
thoại. Đây là cấu hình cơ sở B0 để các giai đoạn thực nghiệm sau có thể đo chất
lượng, an toàn, độ trễ và chi phí trên cùng một luồng thật.

## Điều kiện bắt đầu

- T05.7 phải hoàn tất regression và live smoke Gemini/Chroma trên dữ liệu thử
  riêng; tài liệu public đã được re-index bằng cấu hình embedding hiện hành.
- Chỉ tài liệu `public` được gửi ra Gemini trong T06. Tài liệu `staff` tiếp tục
  bị chặn cho tới khi có phê duyệt xử lý dữ liệu riêng được ghi nhận.
- `GEMINI_API_KEY` chỉ tồn tại phía máy chủ. Tài khoản, điều khoản, quota, mức
  phí và cổng dừng chi phí phải được xác nhận trước live smoke sinh câu trả lời.

## Mục tiêu

- Tạo, liệt kê và mở hội thoại riêng của người đăng nhập.
- Hỏi đáp nhiều lượt với tối đa 4.000 ký tự/câu hỏi, 10 lượt gần nhất, 6 đoạn
  nguồn, 8.192 token đầu vào, 1.024 token đầu ra và timeout 60 giây.
- Trả một trong năm trạng thái: `answered`, `needs_clarification`,
  `insufficient_evidence`, `blocked`, `error`.
- Mọi `answered` có ít nhất một trích dẫn thuộc đúng tập chunk đã truy xuất;
  trích dẫn ngoài tập, sai quyền hoặc sai định dạng làm lượt sinh thất bại an
  toàn, không được hiển thị như câu trả lời hợp lệ.
- Lưu bền vững câu hỏi, kết quả đã kiểm tra, model, token, độ trễ và trích dẫn;
  không dùng bảng chat làm kho kết quả thực nghiệm mặc định.
- Giao diện tiếng Việt, responsive, dùng bàn phím được và render nội dung mô
  hình dưới dạng văn bản, không thực thi HTML/Markdown hay tải tài nguyên ngoài.

## Không thuộc phạm vi

- Streaming token, voice, file upload trong chat, tìm kiếm web, function calling
  hoặc cho mô hình thực hiện thao tác ghi nghiệp vụ.
- Tự động dùng hồ sơ/điểm học sinh, dữ liệu phiếu hoặc tài liệu riêng trong
  prompt; T06 chỉ hỏi đáp trên kho tri thức T05.
- Kiểm chứng ngữ nghĩa rằng mọi khẳng định được nguồn hỗ trợ. B0 chỉ kiểm tra mã
  trích dẫn tồn tại, đúng quyền và nằm trong context; evidence check thuộc B3.
- Quản lý phiên bản cấu hình/thực nghiệm đầy đủ của T12–T16 và các lớp B1–B3.

## Các hướng đã cân nhắc

1. **Gemini cho sinh câu trả lời, adapter test giả lập.** Đồng bộ nhà cung cấp
   với embedding hiện hành, giảm dịch vụ lab và vẫn kiểm thử được không cần mạng.
   Đổi lại, nội dung public được gửi ra ngoài và phải kiểm soát quota/chi phí.
   Đây là hướng người dùng đã chọn ngày 16/11/2026.
2. **Ollama `qwen3:1.7b` cục bộ.** Không gửi context ra cloud nhưng quay lại
   quyết định lịch sử, cần cài/smoke một dịch vụ và model riêng, đồng thời không
   khớp hướng Gemini hiện hành.
3. **Hỗ trợ Gemini và Ollama đồng thời.** Linh hoạt hơn nhưng tăng gấp đôi biên
   cấu hình, test và vận hành trong khi T06 chỉ cần một baseline tái hiện được;
   hoãn cho tới khi có nhu cầu thực nghiệm rõ ràng.

## Quyết định Gemini hiện hành

- Dùng Gemini Developer API **Interactions API v1** qua REST tại endpoint Google
  cố định; không nhận base URL từ người dùng hoặc biến môi trường production.
- Model mặc định và model nghiệm thu là stable ID `gemini-3.1-flash-lite`, không dùng
  alias `latest` hoặc preview. Cho phép `GEMINI_GENERATION_MODEL` chỉ nhận đúng
  allowlist model đã được dự án phê duyệt; bản đầu chỉ có model mặc định này.
- Mỗi request đặt `store: false`, không dùng `previous_interaction_id`, background
  execution, explicit cache, Search grounding hoặc tool. PostgreSQL giữ lịch sử
  chuẩn; adapter gửi lại lịch sử an toàn đã giới hạn ở chế độ stateless.
- Dùng structured output JSON theo schema nhỏ và kiểm tra runtime lần nữa trong
  ứng dụng. JSON đúng cú pháp không thay thế kiểm tra trạng thái, độ dài, citation
  ID, quyền và quan hệ với context.
- Dùng free tier cho đồ án theo quyết định ngày 16/11/2026. `store: false` vẫn
  bắt buộc để tắt lưu Interaction, nhưng không được mô tả thành chính sách dữ
  liệu của paid tier: theo bảng giá/điều khoản hiện hành, dữ liệu free tier có
  thể được dùng để cải thiện sản phẩm. Vì vậy chỉ dùng câu hỏi giả lập và tài
  liệu public; giao diện cảnh báo không nhập dữ liệu cá nhân hoặc bí mật.
- Giữ safety settings mặc định của model trong bản đầu; kết quả bị safety filter
  chặn được chuẩn hóa thành `blocked`. Không tự hạ mức lọc để làm đẹp tỷ lệ trả lời.
- Ghi usage do API trả về và tính chi phí bằng số nguyên/decimal theo bảng giá đã
  snapshot tại thời điểm chạy; không hard-code một mức phí vĩnh viễn vào nghiệp vụ.

Tài liệu chính thức dùng để khóa quyết định:

- Interactions API là giao diện mặc định cho dự án mới và có bản v1 ổn định:
  <https://ai.google.dev/gemini-api/docs> và
  <https://ai.google.dev/api/interactions-api-v1>
- `store` mặc định là `true`; `store: false` tắt lưu trạng thái và không dùng được
  `previous_interaction_id`:
  <https://ai.google.dev/gemini-api/docs/interactions-overview>
- `gemini-3.1-flash-lite` là stable ID, hỗ trợ structured output và có free tier:
  <https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite>
- Structured output vẫn cần validation ở ứng dụng:
  <https://ai.google.dev/gemini-api/docs/structured-output>
- Quota thực tế phụ thuộc project/tier và phải đọc trong AI Studio:
  <https://ai.google.dev/gemini-api/docs/rate-limits>
- Giá thay đổi theo thời điểm nên live smoke phải snapshot bảng giá:
  <https://ai.google.dev/gemini-api/docs/pricing>

## Hợp đồng và trạng thái

`src/contracts/chat.ts` định nghĩa DTO/client input, không chứa prompt, API key,
raw provider payload hoặc nội dung chunk ngoài phần người dùng được phép xem.

```ts
type ChatAnswerStatus =
  | "answered"
  | "needs_clarification"
  | "insufficient_evidence"
  | "blocked"
  | "error";

type SendMessageInput = {
  content: string;
};

type ChatCitationDto = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  page: number | null;
};

type ChatMessageDto = {
  id: string;
  role: "user" | "assistant";
  status: ChatAnswerStatus | null;
  content: string;
  citations: ChatCitationDto[];
  createdAt: string;
  redacted: boolean;
};
```

Provider adapter dùng kiểu nội bộ, được inject vào domain test:

```ts
type RagGenerationInput = {
  question: string;
  history: readonly SafeHistoryMessage[];
  sources: readonly RetrievedChunk[];
  maxOutputTokens: number;
};

type RagGenerationResult = {
  status:
    | "answered"
    | "needs_clarification"
    | "insufficient_evidence";
  content: string;
  citationChunkIds: readonly string[];
  inputTokens: number;
  outputTokens: number;
  modelId: string;
};

type RagGenerationProvider = {
  countTokens(input: RagGenerationInput, signal?: AbortSignal): Promise<number>;
  generate(
    input: RagGenerationInput,
    signal?: AbortSignal,
  ): Promise<RagGenerationResult>;
};
```

`blocked` và `error` là kết quả do adapter/domain chuẩn hóa, không tin chuỗi trạng
thái tùy ý từ model. `answerQuestion(ctx, conversationId, input, services)` là
điểm vào nghiệp vụ dùng chung cho Route Handler và các test sau này.

## Dữ liệu PostgreSQL

Migration `003-chat.ts` tạo bốn bảng tập trung, có khóa ngoại và index ownership:

- `chat_conversations`: `id`, `owner_id`, `title`, `created_at`, `updated_at`.
- `chat_turns`: `id`, `conversation_id`, `turn_number`, `status`, `started_at`,
  `finished_at`; unique `(conversation_id, turn_number)`. Trạng thái `pending`
  quá hai phút được chốt thành `error` trước khi hội thoại nhận lượt mới; partial
  unique index chỉ cho một turn `pending` trong mỗi conversation.
- `chat_messages`: `id`, `turn_id`, `conversation_id`, `role`, `status`, `content`,
  `model_id`, `config_key`, `input_tokens`, `output_tokens`, `latency_ms`,
  `error_code`, `created_at`. Check constraint buộc metadata provider chỉ xuất
  hiện ở assistant message và token/độ trễ không âm.
- `chat_citations`: `message_id`, `ordinal`, `chunk_id`; unique theo
  message/ordinal và message/chunk. Version, title và page được join từ chunk
  chuẩn, tránh lưu ba trường có thể lệch nhau.

Không lưu raw request/response Gemini, system prompt, API key hoặc stack trace.
Trích dẫn lưu ID thật, không lưu URL do mô hình sinh. Mọi query hội thoại bắt đầu
từ `owner_id = ctx.actor.id`; ID không thuộc chủ trả 404.

Migration đồng thời cập nhật trình chạy migration/provision, cấp đúng quyền tối
thiểu cho runtime trên từng bảng/sequence và có integration test chứng minh app
role không thể sửa danh tính, tài liệu hoặc bảng ngoài phạm vi chat.

## Luồng gửi câu hỏi

1. Xác thực phiên, ownership, câu hỏi NFC/whitespace và giới hạn 4.000 ký tự.
   T06 mở rộng giới hạn query của `retrieveSources` từ 2.000 lên 4.000 code point
   bằng thay đổi hợp đồng có regression; không cắt âm thầm trước retrieval.
2. Lấy một trong ba permit sinh và session-level PostgreSQL advisory lock theo
   conversation. Nhờ đó single-instance lẫn nhiều Next process đều không sinh
   đồng thời cho cùng hội thoại; request thứ tư trả 429 trước embedding/LLM.
3. Trong transaction ngắn, tạo `chat_turns.pending` và user message trước khi gọi
   dịch vụ ngoài. Lỗi/timeout được chốt bằng một assistant message `error`; nếu
   process chết, quy tắc pending quá hạn ở trên phục hồi trạng thái có thể đọc.
4. Đọc tối đa 10 lượt người dùng gần nhất cùng phản hồi hợp lệ tương ứng. Lượt bị
   che, lỗi hoặc nguồn không còn quyền không được đưa lại vào prompt.
5. Gọi `retrieveSources(ctx, question, ctx.now, services, {
   externalPublicOnly: true })` để giữ tương thích với tham số services hiện có.
   Policy mới chỉ có thể thu hẹp quyền: cả học sinh lẫn cán bộ đều chỉ nhận chunk
   `public` khi context sắp gửi ra Gemini. `RetrievedChunk` bổ sung `accessLevel`
   và domain assert lại trước generation. Không có chunk thì chốt assistant
   `insufficient_evidence`, không gọi Gemini.
6. Lắp prompt B0 cố định: chỉ dẫn hệ thống, lịch sử an toàn, tối đa 6 chunk có ID,
   rồi câu hỏi hiện tại. Retrieval B0 dùng câu hỏi hiện tại; lịch sử chỉ giúp
   generation diễn giải follow-up. Nếu câu hiện tại không đủ rõ để truy xuất,
   kết quả phải là `needs_clarification`, không tự viết lại bằng một LLM thứ hai.
7. Cắt lịch sử cũ trước, sau đó chunk điểm thấp hơn. Gọi `countTokens` trên đúng
   request stateless cuối; chỉ gọi generation khi không vượt 8.192 token. Nếu
   câu hỏi + chỉ dẫn tối thiểu vẫn vượt thì trả validation error.
8. Gọi Gemini với timeout 60 giây, `store: false`, output tối đa 1.024 token và
   structured schema. Không retry tự động một request sinh sau timeout mơ hồ.
9. Validate payload, enum, độ dài và citations. `answered` bắt buộc content khác
   rỗng và ít nhất một citation ID thuộc tập chunk đã gửi; ID ngoài context hoặc
   trùng lặp sai quy tắc làm kết quả `error`, không sửa đoán hoặc gọi lại model.
   `needs_clarification` và `insufficient_evidence` không được mang citation;
   safety block, response `incomplete`, HTTP 429/5xx và JSON sai nghĩa có mapping
   hữu hạn cùng test riêng.
10. Trong transaction ngắn, chốt assistant result/citations và turn. Nếu commit
    không xác định, client tải lại hội thoại trước khi cho gửi tiếp; không tự tạo
    lượt thứ hai. Permit, advisory lock và DB connection luôn được giải phóng.
11. Trả DTO `private, no-store`. UI chỉ render text và link nguồn được dựng từ ID
   đã lưu, không dùng URL/HTML/Markdown do model trả.

## Lịch sử và nguồn bị thu hồi

Khi liệt kê hoặc mở hội thoại, một helper query theo batch kiểm tra lại trạng
thái/quyền/hiệu lực hiện tại của mọi citation mà không đọc hoặc hash tệp. Nếu một
assistant message phụ thuộc vào nguồn không còn đọc được,
toàn bộ nội dung message đó được thay bằng thông báo đã che, `redacted: true`,
không trả title/trang/link cũ và không đưa message đó vào lượt Gemini sau. Cách
này bảo thủ hơn việc cố tách câu nào phụ thuộc nguồn nào ở B0.

## HTTP và giao diện

- `POST /api/conversations`: tạo hội thoại riêng, title được chuẩn hóa và giới hạn.
- `GET /api/conversations`: danh sách phân trang của chủ hiện tại.
- `GET /api/conversations/[id]`: chi tiết và message đã revalidate nguồn.
- `POST /api/conversations/[id]/messages`: Origin + CSRF + ownership, gọi domain.
- `/chat`: Server Component resolve session trực tiếp; Client Component quản lý
  chọn hội thoại, gửi câu hỏi và reload sau kết quả không chắc chắn.

Title mặc định là `Hội thoại mới`; bản đầu không dùng thêm một lượt model để tự
đặt tiêu đề. Danh sách dùng cursor `(updated_at, id)`, tối đa 20 hội thoại/trang,
và mỗi lượt mới cập nhật `updated_at`. Cả hai POST đều kiểm Origin + CSRF.

Route Handler chỉ parse request, áp dụng identity adapter hiện có, map mã lỗi và
thêm `Cache-Control: private, no-store`. Trang nguồn tiếp tục dùng
`/api/sources/[documentVersionId]`; page chỉ là hint nguyên dương. Giao diện có
empty/loading/error/focus state, không dùng màu làm tín hiệu duy nhất và không
stream nội dung chưa kiểm tra.

## Kiểm thử và nghiệm thu

- Unit: normalize/limit, structured-output validator, citation allowlist, prompt
  budget, provider timeout/safety/malformed payload và error sanitization.
- Integration PostgreSQL: migration, ownership hai tài khoản, lịch sử phân trang,
  serialize cùng hội thoại, commit/rollback, đủ nguồn/thiếu nguồn, nguồn staff,
  nguồn thu hồi và citation ngoài context.
- Route: session, 404 ownership, Origin/CSRF, body limit, 429/503 và no-store.
- E2E desktop/mobile: tạo hội thoại, hỏi có nguồn, mở nguồn, tiếp tục nhiều lượt,
  trạng thái rỗng/lỗi; HTML độc hiển thị như text và hai tài khoản không dùng
  chung dữ liệu/cache.
- Live smoke riêng, có cờ xác nhận: create conversation → retrieve public source
  → Gemini answer → citation open → revoke source → old answer redacted. Ghi model,
  API version, token, latency, số request, quota/chi phí quan sát được và snapshot
  bảng giá trong artifact smoke riêng; chat row chỉ lưu token/model, không lưu
  prompt, chunk text, cookie hoặc key.
- Cổng đầy đủ: unit, integration, E2E, typecheck, lint, format và production build
  đều đạt; demo M1 gồm trả lời đúng nguồn, thiếu nguồn, lỗi provider và cách ly
  lịch sử hai tài khoản.

## Rủi ro và kiểm soát

- **Chi phí/quota thay đổi:** limit token/concurrency, không retry sinh tự động,
  đọc quota project và snapshot bảng giá trước smoke.
- **Gemini lưu dữ liệu mặc định:** bắt buộc `store: false`, stateless history và
  test request body không được thiếu cờ này.
- **Model đổi hành vi hoặc hết vòng đời:** pin stable ID, validate output, lưu model/config key và
  chỉ đổi bằng quyết định + regression + smoke mới.
- **Citation hợp lệ nhưng nội dung sai:** không tuyên bố evidence checking ở B0;
  ghi giới hạn và chấm thủ công/pilot, để B3 bổ sung kiểm tra bằng chứng.
- **Nguồn thu hồi sau trả lời:** revalidate khi đọc, che cả assistant message và
  loại khỏi lịch sử gửi lại.
- **Timeout/commit không rõ:** không tự retry; reload lịch sử và hiển thị trạng
  thái có thể kiểm tra được.
- **Người dùng tự nhập dữ liệu thật:** trang chat cảnh báo chỉ dùng dữ liệu giả
  lập/không nhập thông tin cá nhân; chính sách này được kiểm tra trong demo. Bộ
  phát hiện PII tổng quát không thuộc T06 và không được tuyên bố đã có.

## Các quyết định tác giả cần người dùng kiểm tra

- Chọn stable `gemini-3.1-flash-lite` để phù hợp free tier và quy mô đồ án. Google
  hiện công bố mốc ngừng sớm nhất 07/05/2027 và khuyến nghị thay bằng
  `gemini-3.5-flash-lite`; mốc nội bộ 29/01/2027 vẫn nằm trước thời điểm này.
  Nếu lịch trễ hoặc model ngừng sớm, phải đổi model, chạy lại regression/smoke và
  ghi thành một phiên bản baseline mới thay vì thay âm thầm.
- Dùng Interactions API v1 nhưng `store: false` và lịch sử stateless trong
  PostgreSQL để giữ quyền kiểm soát, thay vì stateful conversation của Google.
- Khi nguồn cũ mất quyền, che toàn bộ assistant message thay vì cố giữ phần văn
  bản có thể an toàn.
- Bản đầu không streaming và không render Markdown để validation/persistence có
  một ranh giới nguyên tử, dễ chứng minh hơn.
