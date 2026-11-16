# Tổng hợp thay đổi khi chuyển Ollama sang Gemini API (T01–T05)

## 1. Trạng thái và phạm vi tài liệu

Tài liệu này tổng hợp toàn bộ thay đổi dự kiến khi thay hệ thống embedding tự host bằng Ollama sang Gemini Developer API sử dụng API key.

- Trạng thái: **đã duyệt thiết kế, chưa coi là đã triển khai hoàn tất**.
- Phạm vi: embedding phục vụ lập chỉ mục và truy xuất kho tri thức trong T01–T05.
- Không thuộc phạm vi: sinh câu trả lời bằng LLM ở T06, thay đổi giao diện nghiệp vụ, thay đổi Keycloak, hoặc tự động xóa dữ liệu vector hiện có.
- Thiết kế đã duyệt: chỉ dùng Gemini cho embedding, không duy trì công tắc lựa chọn Ollama/Gemini khi chạy.

## 2. Tóm tắt thay đổi chính

| Nội dung | Hiện tại | Sau khi thay đổi |
| --- | --- | --- |
| Nhà cung cấp embedding | Ollama chạy cục bộ | Gemini Developer API |
| Model mặc định | `qwen3-embedding:0.6b` | `gemini-embedding-2` |
| Xác thực | Không cần API key | `GEMINI_API_KEY`, chỉ dùng ở backend |
| API | Ollama `/api/embed` | Gemini `batchEmbedContents` |
| Số chiều vector | 1.024 | Giữ nguyên 1.024 |
| Thời gian chờ tối đa | 15 giây | Giữ nguyên 15 giây |
| Phụ thuộc Internet | Không bắt buộc | Bắt buộc khi index hoặc tìm kiếm |
| Dữ liệu gửi ra ngoài | Không | Có: nội dung cần embedding được gửi đến Google |
| Chi phí/hạn mức | Tài nguyên máy cục bộ | Phụ thuộc quota/gói Gemini đang dùng |
| SDK mới | Không | Không; dùng `fetch` REST có sẵn |
| Dữ liệu vector cũ | Vector do Ollama tạo | Không dùng lẫn; phải tạo phiên bản và index lại bằng Gemini |

## 3. Thiết kế kỹ thuật đã duyệt

### 3.1. Adapter Gemini

Tạo `createGeminiEmbeddingAdapter(options)` để tiếp tục thực thi giao diện `EmbeddingProvider` hiện có:

```ts
type EmbeddingProvider = {
  modelId: string;
  dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
};
```

Adapter sẽ:

- Gửi `POST` đến endpoint cố định `v1beta/models/{model}:batchEmbedContents`.
- Gửi API key trong header `x-goog-api-key`, không đặt key trong URL.
- Tạo một request embedding cho mỗi chuỗi đầu vào trong batch.
- Yêu cầu `outputDimensionality: 1024`.
- Giữ nguyên thứ tự vector theo thứ tự đầu vào.
- Không gọi mạng khi danh sách đầu vào rỗng.
- Kiểm tra số lượng vector, số chiều và mọi giá trị phải là số hữu hạn.
- Chuyển lỗi mạng, timeout, HTTP, JSON hoặc dữ liệu phản hồi sai thành lỗi an toàn `EMBEDDING_UNAVAILABLE`.

### 3.2. Cấu hình backend

`getEmbeddingProvider()` sẽ:

- Bắt buộc có `GEMINI_API_KEY` khác rỗng và báo lỗi trước khi gọi mạng nếu thiếu.
- Dùng `GEMINI_EMBEDDING_MODEL` nếu được khai báo; mặc định là `gemini-embedding-2`.
- Cố định máy chủ sản xuất là `https://generativelanguage.googleapis.com`.
- Không cho cấu hình tùy ý URL bên ngoài trong `.env`.
- Không còn phụ thuộc `OLLAMA_URL` và `OLLAMA_EMBEDDING_MODEL`.

Ví dụ cấu hình công khai chỉ chứa tên biến, tuyệt đối không chứa key thật:

```dotenv
GEMINI_API_KEY=
GEMINI_EMBEDDING_MODEL=gemini-embedding-2
```

## 4. Ảnh hưởng đến từng giai đoạn T01–T05

### 4.1. T01 — Nghiên cứu, quyết định và yêu cầu

**Mức thay đổi: lớn.**

Các phần không thay đổi:

- Bộ tài liệu nguồn, checksum và quy tắc nghiệp vụ THPT.
- Danh mục nguồn và cách truy vết nguồn.
- Các yêu cầu chức năng không liên quan đến embedding.

Các phần phải thay đổi:

- Thay quyết định “Ollama chạy loopback, không dùng cloud” bằng “Gemini Developer API là nhà cung cấp embedding”.
- Thay model embedding từ `qwen3-embedding:0.6b` sang `gemini-embedding-2`.
- Ghi nhận hệ thống có phụ thuộc Internet và dịch vụ bên ngoài khi index/tìm kiếm.
- Thay giả định ngân sách cloud bằng quyết định quota/chi phí Gemini thực tế.
- Ghi nhận các lỗi mới: key không hợp lệ, không có quyền, hết quota, giới hạn tần suất, lỗi mạng và lỗi dịch vụ Google.
- Bổ sung quyết định quyền riêng tư vì đoạn văn được index sẽ được gửi ra ngoài hệ thống.
- Xác định rõ tài liệu phân loại `staff` có được gửi tới Gemini hay không. Nếu không được phép, phải chặn index loại tài liệu này hoặc thay đổi lại kiến trúc; không thể vừa thay hoàn toàn Ollama vừa giữ nội dung đó chỉ ở máy cục bộ.

Các testcase T01 cần viết lại hoặc chạy lại:

- `TC-T01-07`: nhà cung cấp, model, sử dụng cloud và phụ thuộc mạng.
- `TC-T01-08`: quota, ngân sách thử nghiệm và cách ghi nhận chi phí.
- `TC-T01-11`: quản lý `GEMINI_API_KEY` và ngăn rò rỉ bí mật.

### 4.2. T02 — Khung ứng dụng và cấu hình nền

**Mức thay đổi: nhỏ.**

Các phần không thay đổi:

- Next.js, React, TypeScript và cấu trúc ứng dụng.
- Giao diện và luồng điều hướng cơ bản.
- Quy trình build không được phép tự gọi Gemini.

Các phần phải thay đổi:

- Thay biến môi trường Ollama bằng biến Gemini trong `.env.example`.
- Bảo đảm API key chỉ được đọc ở backend, không dùng tiền tố `NEXT_PUBLIC_`.
- Bảo đảm API key không xuất hiện trong bundle trình duyệt, URL, log, lỗi trả về, báo cáo kiểm thử hoặc ảnh chụp.
- Bổ sung kiểm tra build khi có tên biến cấu hình nhưng không phát sinh request thật tới Gemini.

### 4.3. T03 — Xác thực và phân quyền

**Mức thay đổi: gần như không có.**

Không thay đổi:

- Keycloak, phiên đăng nhập, CSRF và vai trò người dùng.
- Quy tắc truy cập các route và quyền quản trị.
- Các testcase đăng nhập, đăng xuất, phiên và phân quyền.

Chỉ cần kiểm tra hồi quy để chắc chắn lỗi Gemini không làm lộ key hoặc bỏ qua kiểm soát truy cập hiện có.

### 4.4. T04 — Tải lên và quản lý tài liệu

**Mức thay đổi: chức năng nhỏ, chính sách dữ liệu lớn.**

Các phần không thay đổi:

- Luồng tải file, lưu trữ riêng tư và giới hạn 10 MiB.
- Trạng thái bản nháp và metadata tài liệu.
- Việc tải file ở T04 tự thân chưa cần gọi Gemini.

Các phần phải thay đổi hoặc xác nhận:

- Thông báo/chính sách phải nêu rõ nội dung được trích xuất từ file sẽ được gửi tới Gemini khi người dùng thực hiện index ở T05.
- Xác nhận loại tài liệu nào được phép gửi tới nhà cung cấp bên ngoài.
- Với tài liệu `staff`, phải có quyết định phê duyệt rõ ràng trước khi cho phép index bằng Gemini.
- Testcase T04 liên quan riêng tư và vòng đời tài liệu cần thêm bước xác nhận rằng upload không gọi Gemini, còn index mới gọi.

### 4.5. T05 — Lập chỉ mục, vector và truy xuất

**Mức thay đổi: lớn nhất.**

#### T05.1 — Schema và hợp đồng dữ liệu

- Giữ nguyên trường model và số chiều đã có.
- Giữ nguyên kích thước vector 1.024 nên dự kiến không cần migration database mới.
- Không được coi vector chỉ giống nhau vì cùng số chiều; model tạo vector vẫn phải khớp.

#### T05.2 — Trích xuất và chia đoạn

- Không thay đổi cách đọc file, làm sạch và chia chunk.
- Nội dung chunk sau khi trích xuất sẽ là dữ liệu được gửi tới Gemini ở bước embedding.

#### T05.3 — Nhà cung cấp embedding

- Thay `createOllamaEmbeddingAdapter` bằng `createGeminiEmbeddingAdapter`.
- Thay cấu hình từ `OLLAMA_*` sang `GEMINI_*`.
- Xóa kiểm tra URL loopback dành riêng cho Ollama khỏi composition sản xuất.
- Thêm kiểm tra request REST Gemini, header API key, batch, timeout và phản hồi.
- Không thêm SDK Google và không thêm công tắc provider khi chạy.

#### T05.4 — Điều phối index

- Luồng điều phối tiếp tục gọi qua `EmbeddingProvider`, nên nghiệp vụ chính hầu như không đổi.
- Bổ sung xử lý và kiểm thử cho HTTP `401`, `403`, `429`, lỗi `5xx`, timeout, mất mạng và phản hồi sai cấu trúc.
- Chỉ đánh dấu index thành công sau khi toàn bộ vector Gemini được kiểm tra hợp lệ và lưu thành công.

#### T05.5 — Publish, revoke và truy xuất

- Quy tắc publish, revoke, thời gian hiệu lực và quyền truy cập không đổi.
- Truy vấn tìm kiếm phải dùng vector query do cùng model Gemini tạo ra.
- Không được tìm kiếm bằng vector query Gemini trên collection chứa vector Ollama.

#### T05.6 — API route

- Hợp đồng route nghiệp vụ dự kiến không đổi.
- Lỗi provider vẫn phải được ánh xạ thành lỗi ứng dụng an toàn, không trả chi tiết Google hoặc API key về client.

#### T05.7 — E2E và smoke test

- Test thông thường dùng fixture cục bộ mô phỏng đúng giao thức Gemini; không gọi cloud thật.
- Smoke test thật chỉ chạy khi được xác nhận rõ, có API key hợp lệ và dùng dữ liệu/collection thử nghiệm tách biệt.
- Báo cáo smoke phải ghi provider, model, số chiều, thời gian, kết quả, quota/chi phí quan sát được; không ghi key.

Các testcase T05 phải viết lại hoặc chạy lại:

- `TC-T05-10`: thay kiểm tra an toàn `OLLAMA_URL` bằng kiểm tra `GEMINI_API_KEY` chỉ ở server và endpoint cố định.
- `TC-T05-11`: thay request Ollama `/api/embed` bằng Gemini `batchEmbedContents`.
- `TC-T05-12`: giữ mục tiêu timeout/lỗi nhưng mở rộng cho `401`, `403`, `429`, `5xx`, mạng và phản hồi Gemini sai.
- `TC-T05-46`: thay smoke Ollama thật bằng smoke Gemini thật có kiểm soát.
- `TC-T05-47`: thay mô phỏng Ollama ngừng hoạt động bằng lỗi Gemini/mất Internet/hết quota.

## 5. Danh sách file dự kiến thay đổi

### 5.1. Mã nguồn và cấu hình

- `src/server/embedding-adapter.ts`: triển khai adapter Gemini và loại bỏ implementation Ollama sau khi đã chuyển hết caller.
- `src/server/embedding-provider.ts`: đọc `GEMINI_API_KEY`, model tùy chọn và dùng endpoint Google cố định.
- `.env.example`: thay các biến Ollama bằng biến Gemini dạng rỗng/an toàn.
- `scripts/smoke-knowledge.ts`: chuyển smoke test từ Ollama sang Gemini.
- `playwright.config.ts`: thay cấu hình fixture Ollama bằng fixture giao thức Gemini.
- `tests/fixtures/embedding-service.ts`: mô phỏng request/response Gemini.
- `tests/fixtures/embedding-service-cli.ts`: khởi động fixture Gemini cho E2E.

Các file dự kiến **không cần đổi logic** nếu hợp đồng 1.024 chiều được giữ nguyên:

- `src/server/knowledge-base.ts`
- `src/server/vector-index.ts`
- `migrations/002b-knowledge-indexing.ts`

Những file này vẫn phải được chạy kiểm thử hồi quy.

### 5.2. Kiểm thử tự động

- `tests/unit/embedding-provider.test.ts`
- `tests/integration/embedding-provider.test.ts`
- `tests/unit/embedding-fixture-health.test.ts`
- `tests/integration/knowledge-adapter.test.ts`
- `tests/integration/knowledge-indexing.test.ts`
- Các E2E đang dựa vào fixture Ollama trong Playwright.

### 5.3. Tài liệu và bằng chứng

- `docs/research/decisions.md`: quyết định provider, model, cloud, bảo mật, quyền riêng tư, quota và re-index.
- `docs/research/protocol.md`: cách kiểm thử, điều kiện gọi cloud thật và cách ghi bằng chứng.
- `README.md`: hướng dẫn cấu hình/chạy mới.
- `docs/test-cases/t01-t05.md`: cập nhật các testcase nêu ở trên.
- `docs/test-cases/ket-qua-t01-t05.xlsx`: chạy lại và cập nhật kết quả sau khi triển khai; kết quả Ollama cũ không được dùng để chứng minh Gemini đã đạt.
- `tasks/todo.md`: chỉ cập nhật trạng thái hoàn thành sau khi có bằng chứng kiểm thử mới.

Các kế hoạch cũ có bằng chứng Ollama nên được giữ làm lịch sử, không sửa như thể trước đây đã dùng Gemini. Nếu còn được xem là tài liệu hiện hành thì thêm ghi chú migration có ngày và liên kết tới thiết kế mới.

## 6. Dữ liệu cần index lại

Vector do hai model khác nhau tạo ra không nằm trong cùng không gian ngữ nghĩa, dù đều có 1.024 chiều. Vì vậy:

- Không trộn vector Ollama và Gemini trong cùng một collection phục vụ truy vấn.
- Tài liệu đang ở trạng thái indexed/published bằng Ollama phải được tạo phiên bản mới hoặc index lại hoàn toàn bằng Gemini.
- Chỉ chuyển traffic truy vấn sau khi chứng minh toàn bộ dữ liệu thuộc collection mới dùng đúng `gemini-embedding-2` và 1.024 chiều.
- Với dữ liệu lab/test tách biệt, có thể reset collection do bài test sở hữu.
- Không tự động xóa collection hoặc dữ liệu thật của người dùng.
- Nếu rollback về Ollama, phải dùng lại collection/phiên bản vector tương ứng với Ollama; không dùng vector Gemini cho query Ollama.

## 7. Yêu cầu bảo mật và quyền riêng tư

- `GEMINI_API_KEY` chỉ tồn tại ở biến môi trường backend.
- Không commit key thật vào Git, `.env.example`, tài liệu hoặc testcase.
- Không dùng `NEXT_PUBLIC_GEMINI_API_KEY`.
- Không đưa key vào URL, query string, log, exception, response, file Excel hoặc ảnh chụp.
- Endpoint sản xuất là cố định để tránh cấu hình gửi key/nội dung tới máy chủ tùy ý.
- Thông báo lỗi cho client chỉ dùng mã lỗi an toàn như `EMBEDDING_UNAVAILABLE`.
- Cần phê duyệt chính sách dữ liệu trước khi gửi tài liệu nhạy cảm hoặc tài liệu `staff` tới Gemini.
- Cần xác nhận gói Gemini đang dùng, điều khoản xử lý dữ liệu, quota và chi phí tại thời điểm triển khai; các điều kiện dịch vụ có thể thay đổi.

## 8. Ma trận kiểm thử sau thay đổi

### 8.1. Unit test adapter

- Model mặc định là `gemini-embedding-2`, số chiều là 1.024.
- Request dùng đúng endpoint và `batchEmbedContents`.
- API key chỉ có trong `x-goog-api-key`.
- Body có một request cho mỗi input và `outputDimensionality: 1024`.
- Input rỗng trả về mảng rỗng, không gọi mạng.
- Batch nhiều input giữ đúng số lượng và thứ tự đầu ra.
- Timeout và tín hiệu hủy của caller đều dừng request an toàn.
- HTTP lỗi, JSON lỗi, thiếu embedding, sai số lượng, sai số chiều, `NaN` hoặc vô cực đều thất bại an toàn.

### 8.2. Integration test composition

- Thiếu hoặc để trống `GEMINI_API_KEY` phải fail trước khi gọi mạng.
- Không cần bất kỳ biến `OLLAMA_*` nào.
- Model mặc định và model override hoạt động đúng.
- Endpoint sản xuất không lấy từ biến môi trường tùy ý.
- Không lộ key qua thông báo lỗi.

### 8.3. Integration test index và retrieval

- Index chunk thành công bằng vector 1.024 chiều.
- Lưu đúng model và dimensions trong metadata.
- Publish/revoke và quyền truy cập vẫn hoạt động.
- Query dùng cùng provider/model với collection.
- Lỗi provider không để lại trạng thái thành công giả hoặc dữ liệu dở dang.
- Có bằng chứng không trộn vector Ollama cũ với Gemini mới.

### 8.4. E2E và hồi quy

- E2E desktop và mobile chạy với fixture Gemini cục bộ, không tiêu tốn quota thật.
- Upload không gọi Gemini; index mới gọi fixture Gemini.
- Các luồng T02–T04 không liên quan vẫn đạt.
- Build không gọi Gemini.
- Smoke thật dùng tài khoản/dữ liệu test, collection riêng và dọn đúng dữ liệu do bài test tạo.

## 9. Tiêu chí nghiệm thu

Chỉ coi migration hoàn tất khi đáp ứng đồng thời:

1. Adapter và composition Gemini đã thay hoàn toàn đường chạy Ollama của embedding.
2. Không còn yêu cầu Ollama để chạy T05 embedding.
3. API key không xuất hiện ở client, URL, log, lỗi, Git hoặc báo cáo.
4. Tất cả vector mới có đúng 1.024 số hữu hạn và metadata model chính xác.
5. Unit test, integration test, typecheck, lint, format check và build đạt.
6. E2E desktop/mobile đạt bằng fixture Gemini cục bộ.
7. Smoke Gemini thật đạt trong môi trường test được cho phép.
8. Dữ liệu cần sử dụng đã được index lại và không trộn vector Ollama/Gemini.
9. Quyết định quyền riêng tư cho tài liệu `staff` đã được phê duyệt.
10. Bộ testcase T01–T05 và file Excel kết quả đã được chạy/cập nhật lại, không tái sử dụng kết quả Ollama cho các ca Gemini.

## 10. Thứ tự triển khai đề xuất

1. Cập nhật quyết định T01 về provider, quyền riêng tư, quota và ngân sách.
2. Viết các test adapter Gemini ở trạng thái thất bại.
3. Cài đặt adapter Gemini và đưa unit test về trạng thái đạt.
4. Chuyển composition/env và integration test sang Gemini.
5. Chuyển fixture, Playwright và smoke test sang giao thức Gemini.
6. Tạo collection/phiên bản mới và index lại dữ liệu thử nghiệm.
7. Chạy toàn bộ hồi quy T01–T05.
8. Thực hiện smoke thật có kiểm soát.
9. Cập nhật testcase, Excel kết quả, tài liệu vận hành và bằng chứng hoàn thành.

## 11. Rủi ro và giới hạn còn lại

- Index và tìm kiếm phụ thuộc Internet, quota và độ sẵn sàng của Gemini.
- Nội dung chunk được gửi tới nhà cung cấp bên ngoài; cần quyết định pháp lý/quyền riêng tư trước khi dùng dữ liệu thật.
- Giá, quota và điều khoản dịch vụ có thể thay đổi.
- Vector cũ không tương thích với vector mới, nên re-index là bắt buộc.
- Chuyển embedding không tự động chuyển model sinh câu trả lời ở T06; đó là một quyết định và phạm vi riêng.
- Nếu API key đã từng được ghi vào log, commit hoặc ảnh chụp, phải thu hồi/đổi key trước khi tiếp tục.

## 12. Tài liệu thiết kế và kế hoạch liên quan

- `docs/superpowers/specs/2026-11-13-gemini-embedding-adapter-design.md`
- `docs/superpowers/plans/2026-11-13-gemini-embedding-adapter.md`

Tài liệu hiện tại là bản tổng hợp tác động T01–T05; hai tài liệu trên mô tả chi tiết thiết kế adapter và kế hoạch triển khai mã nguồn.
