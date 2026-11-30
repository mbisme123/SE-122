# SRS: Chuyển embedding Ollama sang Gemini API và sử dụng Tailwind CSS

**Phiên bản:** 1.0 — 14/11/2026
**Trạng thái:** Đặc tả yêu cầu; không phải báo cáo hoàn thành triển khai.

## 1. Mục đích và phạm vi

Tài liệu quy định yêu cầu và tiêu chí kiểm chứng cho việc thay Ollama bằng Gemini Developer API trong tạo embedding phục vụ lập chỉ mục và truy xuất tri thức T01–T05, đồng thời duy trì Tailwind CSS làm công cụ tạo kiểu chính cho giao diện trợ lý học vụ THPT. Đối tượng đọc gồm người phát triển, kiểm thử và người nghiệm thu đồ án.

Sinh câu trả lời bằng LLM ở T06, thay đổi nghiệp vụ học vụ, xác thực Keycloak và tự động xóa vector cũ không thuộc phạm vi chuyển đổi này. Phụ lục [phạm vi THPT](superpowers/specs/2026-10-24-thpt-scope-addendum.md) tiếp tục điều chỉnh nghiệp vụ; [đặc tả chính](superpowers/specs/2026-10-22-adversarial-rag-design.md) quy định các yêu cầu hệ thống còn lại.

## 2. Hiện trạng và mục tiêu

| Nội dung | Hiện trạng quan sát trong dự án | Mục tiêu |
| --- | --- | --- |
| Embedding | Composition sử dụng Ollama và `qwen3-embedding:0.6b` | Gemini Developer API, mặc định `gemini-embedding-2` |
| Vector | 1.024 chiều | Giữ 1.024 chiều, không trộn không gian vector của các model |
| Giao diện | Tailwind đã khai báo trong package và import ở CSS toàn cục | Tiếp tục dùng Tailwind qua PostCSS, giao diện thích ứng |
| Thực thi | Thiết kế Gemini đã có; mã provider hiện vẫn dùng Ollama | Triển khai và kiểm chứng theo các yêu cầu dưới đây |

Thiết kế không đồng nghĩa với việc migration đã hoàn tất. Lập chỉ mục và tìm kiếm sau chuyển đổi phụ thuộc mạng, hạn mức và khả dụng của Google; dữ liệu gửi ra ngoài phải được phép theo chính sách triển khai.

## 3. Tác nhân, môi trường và giả định

- **Học sinh (`student`):** truy cập nội dung được phép; không quản trị tài liệu.
- **Cán bộ (`staff`):** quản lý tài liệu, lập chỉ mục và phát hành theo quyền hiện có.
- **Người vận hành:** cấu hình bí mật, kiểm tra quota, quản lý collection và thực hiện kiểm thử có kiểm soát.
- Ứng dụng dùng Next.js/TypeScript, PostgreSQL và Chroma; backend truy cập Gemini qua HTTPS. Tailwind được tích hợp qua PostCSS trong quá trình build.
- Tài liệu `staff` hoặc nhạy cảm chỉ được gửi tới Gemini sau khi có quyết định chính sách dữ liệu phù hợp. Đây là điều kiện mở, không mặc định đã được chấp thuận.

## 4. Yêu cầu chức năng

| Mã | Yêu cầu | Kiểm chứng |
| --- | --- | --- |
| FR-G01 | Backend cung cấp embedding qua Gemini, giữ hợp đồng `EmbeddingProvider`; không cần Ollama hoặc công tắc chọn provider khi chạy. | Kiểm tra composition và test tích hợp không có `OLLAMA_*`. |
| FR-G02 | Đọc `GEMINI_API_KEY` không rỗng ở server; thiếu key phải thất bại trước khi gọi mạng. Model mặc định `gemini-embedding-2`, cho phép override qua `GEMINI_EMBEDDING_MODEL`. | Test cấu hình thiếu, mặc định và override. |
| FR-G03 | Gửi REST `POST` đến host sản xuất cố định `https://generativelanguage.googleapis.com`, đường dẫn `v1beta/models/{model}:batchEmbedContents`; gửi key qua header `x-goog-api-key`, không qua URL. | Kiểm tra request bằng fixture; không gọi dịch vụ thật. |
| FR-G04 | Batch có một request cho mỗi chuỗi, yêu cầu 1.024 chiều, giữ thứ tự đầu ra; đầu vào rỗng trả mảng rỗng không gọi mạng. | Test batch nhiều phần tử và đầu vào rỗng. |
| FR-G05 | Chỉ chấp nhận số vector đúng số đầu vào, mỗi vector đúng 1.024 số hữu hạn. Timeout tối đa 15 giây; hỗ trợ hủy; lỗi mạng, HTTP, JSON hoặc phản hồi sai cấu trúc trả lỗi an toàn `EMBEDDING_UNAVAILABLE`. | Test dữ liệu sai, timeout, hủy và HTTP 401/403/429/5xx. |
| FR-G06 | Upload tạo bản nháp không tự gọi Gemini; thao tác index gửi các chunk đã trích xuất. Chỉ báo index thành công sau khi xác thực và lưu toàn bộ vector thành công. | Test vòng đời và lỗi provider, kiểm tra không có thành công giả. |
| FR-G07 | Truy vấn chỉ so sánh vector được tạo bằng cùng model với collection; lưu đúng model và số chiều. Dữ liệu Ollama cần tạo phiên bản hoặc collection phù hợp và index lại trước khi chuyển truy vấn. | Test metadata, chặn hoặc loại trừ vector khác model và kiểm tra tập dữ liệu mới. |
| FR-G08 | Không tự xóa collection hay dữ liệu thật khi chuyển đổi; rollback phải dùng collection tương ứng với model cũ. | Rà quy trình và thử trên dữ liệu test tách biệt. |
| FR-G09 | Các quyền, hiệu lực, publish và revoke hiện có vẫn được áp dụng khi index, truy xuất và đọc nguồn. | Test hồi quy phân quyền và vòng đời. |
| FR-U01 | Giao diện dùng Tailwind CSS làm công cụ tạo kiểu chính, tích hợp PostCSS, không dùng CDN; CSS toàn cục dành cho import, theme và kiểu toàn cục cần thiết. | Kiểm tra cấu hình, build và mã giao diện. |
| FR-U02 | Các màn hình và biểu mẫu liên quan sử dụng HTML ngữ nghĩa, dùng được bằng bàn phím và thích ứng trên màn hình desktop và điện thoại. | Kiểm tra thao tác, nhãn và bố cục bằng trình duyệt ở hai kích thước. |

## 5. Yêu cầu phi chức năng

| Mã | Yêu cầu | Kiểm chứng |
| --- | --- | --- |
| NFR-01 | API key không có trong mã nguồn được commit, bundle client, URL, log, phản hồi, ảnh hay báo cáo; không dùng biến `NEXT_PUBLIC_` cho key. | Rà cấu hình, bundle và các đường lỗi với key giả. |
| NFR-02 | Lỗi bên ngoài không tiết lộ key hoặc chi tiết nhạy cảm; không bỏ qua kiểm soát truy cập khi provider lỗi. | Test lỗi và phân quyền. |
| NFR-03 | Chỉ gửi dữ liệu được chính sách cho phép; trước khi xử lý dữ liệu thật phải xác nhận điều khoản xử lý dữ liệu, quota và chi phí. | Ghi quyết định và bằng chứng phê duyệt trước khi vận hành. |
| NFR-04 | Build và kiểm thử thông thường không gọi Gemini thật hoặc tiêu thụ quota; test dùng fixture cục bộ. | Theo dõi request trong build và bộ test. |
| NFR-05 | Giữ truy vết model, số chiều, trạng thái index và phiên bản nguồn; kết quả Ollama cũ không được xem là bằng chứng Gemini. | Rà metadata, testcase và báo cáo. |

## 6. Giao diện và dữ liệu

Luồng dự kiến: cán bộ tải tệp và metadata → tạo bản nháp → yêu cầu index → trích xuất/chia đoạn → backend gửi chunk được phép đến Gemini → kiểm tra và lưu vector vào Chroma → cán bộ phát hành theo quyền. Khi tìm kiếm, backend kiểm tra quyền, tạo embedding cho câu truy vấn bằng cùng model và chỉ truy xuất collection tương thích. Upload không tự phát hành hoặc tự gọi embedding.

Key chỉ nằm trong biến môi trường backend. `GEMINI_EMBEDDING_MODEL` là tùy chọn; không cấu hình host sản xuất tùy ý. Chỉ đặt tên biến hoặc giá trị rỗng trong tài liệu và cấu hình mẫu. Vector cũ và mới có thể cùng 1.024 chiều nhưng không vì vậy mà tương thích. Không áp dụng tự động migration hoặc xóa dữ liệu cũ.

## 7. Kiểm thử và nghiệm thu

1. Unit test request Gemini, batch, rỗng, kiểm tra vector, timeout, hủy và lỗi; integration test cấu hình, index, retrieval, phân quyền và lifecycle.
2. Chạy typecheck, lint, format check, build, unit và integration phù hợp; E2E desktop/mobile dùng fixture Gemini cục bộ. Kiểm tra build không gọi Gemini.
3. Smoke Gemini thật chỉ thực hiện khi được phép, với key hợp lệ và dữ liệu/collection thử nghiệm riêng. Ghi model, số chiều, thời gian, kết quả và quota/chi phí quan sát được; không ghi key.
4. Chứng minh dữ liệu cần dùng đã index lại, collection không trộn model và có phương án rollback không phá hủy dữ liệu. Cập nhật testcase và kết quả sau khi thực sự chạy; không dùng kết quả Ollama làm bằng chứng Gemini.
5. Xác nhận chính sách xử lý tài liệu `staff`, điều khoản dịch vụ, quota và chi phí trước khi đưa dữ liệu thật vào. Nếu chưa có quyết định này hoặc chưa có smoke thật, không kết luận toàn bộ migration đã nghiệm thu.

## 8. Rủi ro và nội dung còn mở

- Dịch vụ, mạng, quota hoặc key có thể làm index/tìm kiếm thất bại; giao diện cần báo lỗi an toàn và cho phép vận hành xử lý.
- Gửi chunk và câu truy vấn ra ngoài làm thay đổi ranh giới riêng tư. Quyền xử lý tài liệu `staff` chưa được xác nhận.
- Tên model, khả dụng, giá và điều khoản phải được kiểm tra tại thời điểm triển khai; model override cũng phải đáp ứng hợp đồng 1.024 chiều.
- Chuyển embedding không xác định nhà cung cấp hoặc model sinh câu trả lời T06.

## 9. Nguồn đối chiếu

- [Tổng hợp tác động chuyển đổi T01–T05](thay-doi-ollama-sang-gemini-t01-t05.md).
- [Thiết kế adapter Gemini](superpowers/specs/2026-11-13-gemini-embedding-adapter-design.md) và [kế hoạch triển khai](superpowers/plans/2026-11-13-gemini-embedding-adapter.md).
- [Bộ testcase T01–T05](test-cases/t01-t05.md); cần cập nhật và chạy lại các ca bị ảnh hưởng sau triển khai.
