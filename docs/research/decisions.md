# Quyết định nghiên cứu THPT

## Bổ sung bằng chứng nghiệm thu — 01/12/2026

[Bằng chứng T05.7/T06](evidence/2026-12-01-t05-t06-acceptance.md) tách rõ regression AI fixture khỏi smoke gateway thật; lưu cả lượt lỗi và lượt thành công, kiểm chứng cleanup sau khi đã index và giữ nguyên tài nguyên đối chứng. Không thay model, prompt budget hoặc chính sách dữ liệu; không gửi tài liệu staff. Phí/quota dashboard mới chưa được quan sát; dùng giá/ngân sách đã ghi ngày 26/11 để ước tính, không ghi đó là hóa đơn. M1 tự động không thay thế buổi demo có người dùng xác nhận.

## Cập nhật chuyển đổi sang OpenAI — 26/11/2026 (quyết định hiện hành)

Người dùng quyết định chuyển toàn bộ cả Embedding (T05) và LLM Generation (T06) từ Gemini sang giao thức chuẩn OpenAI thông qua cổng `OPENAI_BASE_URL=https://api.shopaikey.com/v1` và `OPENAI_API_KEY` (chỉ ở server):

- **Embedding (T05):** `POST /v1/embeddings`, model mặc định `text-embedding-3-small`, `dimensions: 1024`, `encoding_format: "float"`, timeout tối đa 15 giây. Biểu giá đã xác nhận: **$0.02 / 1M input tokens** (78 đ/1M).
- **LLM Generation (T06):** `POST /v1/chat/completions`, model được duyệt `gpt-6-luna`, `store: false`, `max_completion_tokens: 1024`, Structured Outputs (`response_format.type = "json_schema"`, `strict: true`), timeout tối đa 60 giây. Đếm token đầu vào trước khi gửi bằng bộ ước lượng cục bộ xác định (`estimateOpenAiPromptTokens`, ngưỡng 7.680 token) và ghi nhận token thực tế từ `usage.prompt_tokens` / `usage.completion_tokens`. Biểu giá đã xác nhận: **$0.24 / 1M input tokens** (780 đ/1M) và **$0.90 / 1M output tokens** (2.925 đ/1M).
- **Ngân sách đã xác nhận:** Người dùng hiện có **$10** trong tài khoản. Giữ nguyên quy tắc chỉ gửi dữ liệu giả lập và tài liệu `public` ra nhà cung cấp bên ngoài; tài liệu `staff` tiếp tục fail-closed trước network call. Vector Chroma tiếp tục lọc đồng thời `accessLevel`, `modelId` và `dimensions` để không trộn với vector Ollama hay Gemini cũ.

Các mục Gemini và Ollama bên dưới được giữ nguyên làm lịch sử truy vết.

## Cập nhật T06 (lịch sử Gemini) — 18/11/2026

Sau rà soát ngày 18/11, Next.js đã cập nhật 16.4.5 để vá hai advisory production đã xác định; audit production còn 0, trong khi audit toàn bộ vẫn có cảnh báo ở dependency phát triển. Người dùng chấp nhận Free level và chưa liên kết billing làm bằng chứng chi phí; charge vẫn không hiển thị. [Smoke đo token](evidence/2026-11-18-t06-gemini-smoke.md) ghi 121 token đếm trước, 122 token theo usage, delta +1 và cleanup thành công; giữ ngưỡng 7.680. T06 hoàn tất theo bằng chứng đã chấp nhận; M1 vẫn chờ trình diễn riêng.

Chat B0 dùng Gemini free tier `gemini-3.1-flash-lite`, Interactions API v1, `store: false`, không lưu trạng thái tại provider. Chỉ dùng câu hỏi giả lập và tài liệu public; dữ liệu free tier có thể được dùng để cải thiện sản phẩm. Smoke trước đó ngày 18/11/2026 đạt trả lời, trích dẫn, đọc nguồn và che sau thu hồi; 120 token vào, 73 token ra, 1.472 ms, dọn thành công. Các mô tả Ollama, ngân sách và trạng thái chưa có LLM phía dưới là lịch sử.

## Cập nhật migration 14/11/2026 — quyết định hiện hành

Embedding T05 chuyển sang Gemini Developer API REST `batchEmbedContents`, model mặc định `gemini-embedding-2`, 1.024 chiều, endpoint Google cố định và timeout tối đa 15 giây. LLM T06 không thuộc phạm vi quyết định này. Các quyết định Ollama embedding và ngân sách cloud 0 VND bên dưới là lịch sử, không còn là cấu hình embedding hiện hành.

Document dùng `title: {title} | text: {content}` (title thiếu dùng `none`); query dùng `task: question answering | query: {content}`. Định dạng hoặc model khác yêu cầu index lại; không trộn không gian vector. Kích thước 1.024 nằm trong dải hỗ trợ nhưng không thuộc ba kích thước khuyến nghị; giữ để tương thích schema và phải đo chất lượng retrieval trước nghiệm thu.

Chỉ tài liệu `public` được phép gửi trong lab; tài liệu `staff` bị chặn cho đến khi có phê duyệt được ghi nhận. Live smoke embedding đã đạt trên dữ liệu thử riêng ngày 16/11/2026; lab không có corpus tồn đọng cần re-index khi kiểm tra. Cần xác nhận quota và chi phí thực tế trên dashboard trước nghiệm thu.

Ngày tham chiếu: **24/10/2026**. Bản nền có thể tái sử dụng:
[academic-references.json](../../data/academic-references.json). Danh mục chỉ để
tham khảo; chưa phải corpus nhập vào RAG hoặc quy tắc hoạt động.

| Nội dung | Căn cứ/quyết định | Trạng thái |
|---|---|---|
| Cấp học THPT | Người dùng yêu cầu chuyển sang một trường THPT | Đã xác nhận cấp học |
| Trường THPT Nguyễn Thượng Hiền, TP.HCM | Người triển khai chọn vì có tài liệu công khai truy vết được | Quyết định tác giả; không có xác nhận/hợp tác của trường |
| Next.js App Router, TypeScript strict, React, Tailwind; PostgreSQL | Lựa chọn đã được người dùng xác nhận trong đặc tả | Khung chạy được; chưa có schema/kết nối dữ liệu |
| Hai vai trò `student` và `staff` | Giữ ranh giới quyền trong đặc tả; thuật ngữ mới là học sinh/cán bộ | Chưa có đăng nhập |
| Ba phép kiểm tra lên lớp, lớp 10–11 | Kết quả học tập, rèn luyện cả năm từ Đạt; nghỉ không quá 45 buổi | Ứng viên từ hướng dẫn Bộ; chưa xác minh đủ văn bản, chưa kích hoạt |
| Điều kiện đại học | Tín chỉ, học phần bắt buộc, chuẩn ngoại ngữ đầu ra không phù hợp THPT | Bị thay thế; không chuyển tên trường dữ liệu cũ |
| LLM và embedding | Ollama chỉ chạy loopback; LLM `qwen3:1.7b`, embedding `qwen3-embedding:0.6b`, fallback lab `qwen3:0.6b`; không gọi trong build/test | Đã khóa cấu hình lab ngày 05/11/2026; chưa smoke model thật |
| OIDC | Người dùng chọn Keycloak cục bộ ngày 24/10/2026 vì chưa có SSO trường; realm `doan2-lab`, client `doan2-web` | Lab đã đăng nhập thật; không xác nhận tích hợp SSO trường hoặc dịch vụ trả phí |
| Ngân sách, ngày nộp, nhân lực, triển khai | Cloud 0 VND; pilot tối đa 80 lượt, 8.192 token vào + 1.024 token ra/lượt; mốc nội bộ 29/01/2027 | Mốc nội bộ do tác giả đặt; hạn nộp bên ngoài vẫn chưa được cơ sở đào tạo xác nhận |

Ngân sách dịch vụ AI bên ngoài là **0 VND** và cloud bị tắt. Lab chỉ được gọi
Ollama tại `http://127.0.0.1:11434`; embedding dùng `POST /api/embed` với trường
`model` và `input`, không có secret/API key. Adapter phải timeout sau 15 giây,
không tự chuyển sang cloud hoặc model giả. Model embedding đã khóa là
`qwen3-embedding:0.6b` (1024 chiều); kích thước thực tế vẫn phải được smoke và
đối chiếu trước khi ghi Chroma. Cấu hình này đủ làm decision gate cho T05.3,
nhưng chưa chứng minh Ollama/model đã được cài và chạy trên máy lab.

T05.3 đã hoàn thành composition cho embedding: `EmbeddingProvider` và
`createOllamaEmbeddingAdapter` là hợp đồng duy nhất, dùng Ollama
`POST /api/embed` với `qwen3-embedding:0.6b` (1024 chiều). Provider chỉ chạy
trên server, fail-closed khi thiếu `OLLAMA_URL`, và chỉ chấp nhận origin HTTP
loopback không có credentials, query hay fragment. Lỗi dịch vụ, mạng, timeout,
payload sai định dạng hoặc sai số chiều đều được chuẩn hóa thành
`EMBEDDING_UNAVAILABLE`; không có fallback cloud hay embedding giả.

Không chọn hoặc cho phép sử dụng dịch vụ trả phí bên ngoài trong bước này.
Không đưa hồ sơ, điểm hoặc dữ liệu cá nhân thật vào Git, corpus, log hay ảnh chụp.

## Chứng cứ và giới hạn

Khảo sát gốc: [báo cáo nguồn](university-research-report.md) (giữ tên tệp lịch sử,
nội dung THPT). [Sổ nguồn CSV](source-register.csv) là bản chụp từ JSON để rà soát;
JSON là dữ liệu duy nhất được giao diện đọc. Cập nhật JSON rồi xuất lại CSV khi đổi
nguồn, giữ URL chính xác và chứng cứ gắn trường, không tin mọi tệp trên CDN.

Đã đối chiếu phần trả lời Bộ GDĐT, văn bản chính thức TT22/TT89, metadata
TT24/TT13 và hai PDF THPT-NTH-02/03. Ngày 26/03/2026 của THPT-NTH-03 được xác nhận trực tiếp từ trang 1;
báo cáo gốc trước đó chủ động để mở ngày này. THPT-NTH-01 từng đọc được lớp văn bản
trong khảo sát gốc; công cụ web không mở lại PDF trong lần tích hợp. Giữ hạn chế
đó, không nâng thành bản ký/đã xác nhận hiệu lực. Trang đăng nội quy vẫn mở được.

Ngày 05/11/2026 đã lập snapshot corpus gồm 22 hồ sơ tại
[`data/corpus/manifest.json`](../../data/corpus/manifest.json), giữ 20 bản gốc
có checksum SHA-256 và ghi căn cứ quyền sử dụng. Kiểm tra tự động xác nhận số
lượng 20–40, URL chính thức, tính duy nhất, checksum, đường dẫn an toàn và cấu
hình AI chỉ loopback. Ba nguồn trong chuỗi TT22/hướng dẫn Bộ/TT89 đã được xác
minh cho các quy tắc mô phỏng; những nguồn còn lại giữ nguyên mức xác minh riêng,
không được nâng hạng theo lô. Hai bản gốc `MOET-24-2024` và `THPT-NTH-04` lớn hơn giới hạn nhập
10 MiB của T04/T05 nên chưa thể đưa vào pipeline nguyên trạng.

## Việc phải làm trước nghiệp vụ

T01 hoàn thành ở mức khóa đầu vào nghiên cứu: 22 nguồn, 20 bản gốc/checksum,
quyền lưu, ba quy tắc mô phỏng có chuỗi hiệu lực, provider, ngân sách và mốc nội
bộ. Những việc sau không thuộc T01: cài/smoke Ollama (T05), nhập hai PDF vượt
10 MiB, triển khai bộ tính và rà ngoại lệ nghiệp vụ khi có hồ sơ cụ thể (T07/T08),
hay chạy thực nghiệm. Hạn nộp bên ngoài phải thay mốc nội bộ khi có thông báo.
