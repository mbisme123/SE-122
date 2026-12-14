# Kế hoạch chuyển corpus sang THPT Nguyễn Thị Minh Khai

Lập ngày 09/12/2026, chi tiết hóa ngày 10/12/2026. Triển khai dự kiến từ nhánh `refactor` sau T12 (`81e4eec`).

**Mục tiêu** là chuyển nguồn học vụ cấp trường của chatbot và bộ thực nghiệm sang THPT Nguyễn Thị Minh Khai, 275 Điện Biên Phủ, TP.HCM. Bộ mới cần trả lời được nhiều câu hỏi học vụ hơn, có dẫn nguồn đúng năm áp dụng và có thể đóng băng, khôi phục bằng T12. Phiên bản Nguyễn Thượng Hiền được lưu để đối chiếu các kết quả trước thời điểm chuyển đổi.

## 1. Chốt danh mục và phạm vi sử dụng

### Thứ tự rà và nhập

| Lô | Nguồn ưu tiên | Điều kiện chuyển lô |
| --- | --- | --- |
| A · Nhập thử 3 nguồn | Kế hoạch chuyển đổi môn 2026–2027, quy chế kiểm tra đánh giá, hướng dẫn chuyển trường/học lại/bảo lưu | Mỗi nguồn có SHA-256 đã đối chiếu, năm áp dụng rõ và một câu hỏi có trang đáp án. Dùng ba tệp này để thử hết upload → index → publish → truy xuất. |
| B · Bổ sung học vụ chính | Kế hoạch giáo dục 2026–2027, dạy học hai buổi/ngày, lịch tuyển sinh lớp 10, quy chế chuyên môn còn áp dụng và tài liệu Bộ/Sở liên quan | Ưu tiên bản lịch tuyển sinh có lớp chữ chính thức. Nếu chỉ có bản scan, nhập riêng sau khi đối chiếu ngày, hồ sơ, thời hạn và lưu liên kết PDF gốc. |
| C · Mở rộng độ bao phủ | Hướng nghiệp, hỗ trợ sách giáo khoa, công tác học sinh, kiểm tra HKII 2025–2026 và quy chế lịch sử đủ căn cứ | Nguồn lịch sử có năm áp dụng rõ và có ca kiểm riêng. Đánh giá sau khi loại bản lặp và các tài liệu thiếu quyền sử dụng hoặc thiếu nội dung trả lời được. |

Các lô là đề xuất ưu tiên từ khảo sát, chưa phải danh mục được duyệt. Trong bảng rà, mỗi nguồn phải có một quyết định `include`, `reference_only` hoặc `exclude` cùng lý do. Nếu kế hoạch tuyển sinh hoặc một nhóm học vụ bắt buộc chưa có nguồn đủ chất lượng, đánh dấu nhóm đó thiếu nguồn trước khi chốt danh mục.

- [x] Tạo bảng rà soát theo mẫu `source-register.csv`. Ghi mã nguồn, cơ quan ban hành, URL bài đăng, URL tệp nếu ổn định, SHA-256, số trang, mốc hiệu lực, tài liệu thay thế, trang có nội dung cần tra cứu và điều kiện sử dụng. Đối chiếu PDF với checksum khảo sát khi tải lại. Nếu hash đổi, đọc lại bản mới và ghi rõ lần cập nhật.
- [x] Ưu tiên các nhóm **kiểm tra và đánh giá**, **chuyển môn**, **chuyển trường, học lại và bảo lưu**, **tuyển sinh lớp 10**, **chương trình và tổ chức dạy học**. Mỗi nhóm cần có ít nhất một nguồn chính thức và đoạn có thể trả lời một câu hỏi cụ thể. Kiểm bản đang áp dụng của quy chế 2025–2026 trước khi dùng để trả lời câu hỏi 2026–2027. Giữ phiên bản lịch sử với mốc hiệu lực riêng.
- [x] Dùng khoảng **25–30 nguồn tổng cộng** làm mục tiêu, trong khung 20–40 của đặc tả. So sánh riêng số nguồn cấp trường và số chủ đề có đoạn dẫn với 11 nguồn Nguyễn Thượng Hiền. Giữ văn bản Bộ/Sở còn phù hợp, loại trùng theo hash và văn bản. Ghi đúng cơ quan ban hành khi trường đăng lại tài liệu cấp trên.
- [x] Sàng lọc 21 PDF đã khảo sát. Có 19 ứng viên vừa có chữ vừa trong ngưỡng 10 MiB. Với lịch tuyển sinh dạng scan, ưu tiên tìm bản văn bản chính thức; nếu dùng OCR thì đối chiếu ngày, hồ sơ và thời hạn với trang gốc. Với quy chế cũ vượt 10 MiB, ưu tiên bản đang áp dụng hoặc bản nhẹ hơn do trường phát hành. Ghi nguồn chỉ dùng để tham chiếu khi quyền sử dụng chưa rõ. Loại nội dung có hồ sơ, danh sách hoặc điểm của học sinh thật.

**Đầu ra** là danh mục đã duyệt và bảng nguồn còn thiếu theo chủ đề. Mỗi tài liệu được duyệt có bằng chứng nguồn, phạm vi áp dụng và mục đích sử dụng trong corpus. Chỉ lưu bản gốc vào Git khi căn cứ cho phép lưu và phân phối lại. Trước khi lập chỉ mục bằng cấu hình T05 hiện tại, kiểm tra nguồn đó được phép gửi tới nhà cung cấp embedding. [Khảo sát 21 PDF](../../research/evidence/2026-12-08-khao-sat-thpt-nguyen-thi-minh-khai.md) · [Đặc tả 20–40 nguồn](../specs/2026-10-22-adversarial-rag-design.md)

## 2. Đồng bộ dữ liệu ứng dụng và bộ kiểm thử

| Tệp | Thay đổi và phép kiểm |
| --- | --- |
| `data/corpus/manifest.json`, `docs/research/source-register.csv` | Gán mã mới dạng `THPT-NTMK-xx` cho tài liệu Minh Khai. Giữ mã văn bản cấp trên. Lưu bản manifest Nguyễn Thượng Hiền theo commit hoặc bản sao trước khi đổi, để có thể nối lại kết quả cũ với danh mục cũ. |
| `data/academic-references.json` | Chuyển tên trường, các nguồn cấp trường và đoạn tham chiếu. Đối chiếu `sourceId`, `corpusSourceIds`, ngày tham chiếu và phạm vi áp dụng với manifest. Ba quy tắc học vụ chỉ đổi khi văn bản có thẩm quyền cho thấy điều kiện thực sự khác. |
| `eval/fixtures/lab.json` | Cập nhật ngữ cảnh trường và nguồn của hồ sơ giả lập. Đối chiếu bộ 18 oracle hiện có. Nếu một nhãn phải đổi, lưu căn cứ và xác nhận độc lập từ tài liệu thay vì sinh kỳ vọng bằng engine đang kiểm thử. |
| `tests/unit/{corpus-manifest,academic-references,academic-contracts}.test.ts`, `tests/e2e/app-shell.spec.ts` | Cập nhật mã, tên và host có kiểm chứng. Kiểm mọi nguồn đang dùng trong catalogue/fixture đều tìm được và câu hỏi tại ranh giới hiệu lực chọn đúng phiên bản. |
| `README.md`, `docs/research/{decisions,academic-rules,protocol}.md` | Ghi trường áp dụng cho bộ mới, ngày chuyển đổi và phiên bản bộ cũ. Tài liệu hoặc kết quả lịch sử tiếp tục ghi trường thực tế của lượt đó. |

- [x] Chạy `npm test` sau khi cập nhật mapping. Kiểm link đến trang gốc, trường/ngày hiển thị trên catalogue và nguồn đi kèm quy tắc. Giữ bộ học sinh và phiếu dưới dạng giả lập.
- [x] Với các tài liệu nghiên cứu sẽ freeze, đối chiếu từng SHA-256 giữa tệp chuẩn bị nhập và manifest. Catalogue T12 có thể tìm mục nguồn bằng URL khi không thấy hash, nên file có cùng URL nhưng byte thay đổi phải được phát hiện ở bước này và rà lại trước khi nhập.

**Kiểm tra từng nguồn trước khi chuyển sang nhập.** Đọc URL bài đăng và xác nhận liên kết đến đúng tệp, đối chiếu SHA-256 từ file đã tải bằng `Get-FileHash -Algorithm SHA256 -LiteralPath <file>`, rồi kiểm tên văn bản, cơ quan ban hành và ít nhất một trang có dữ liệu dùng cho đáp án. Khi chuyển OCR/PDF sang TXT, ghi riêng hash tệp gốc và hash bản TXT dùng để nhập, liên kết hai thông tin qua cùng quyết định nguồn và lưu chỉ dẫn trang gốc. Chỉ đưa bản dẫn xuất vào bản freeze khi manifest nhận diện được đúng artifact sẽ lưu.

**Đầu ra dữ liệu.** Mỗi nguồn trong `data/academic-references.json` và các fixture có một ID hợp lệ trong manifest cùng mốc áp dụng. Rà lại các chuỗi `THPT-NTH-` và `nguyenthuonghien` trong cấu hình đang sử dụng. Các báo cáo lịch sử tiếp tục dùng ID trường cũ.

## 3. Nhập thử và đóng băng T12

### Chuẩn bị đích trước khi khởi động

CLI `freeze-corpus.ts` hiện kiểm tra tên DB. Với đích lab, URL phải trỏ đến `doan2_lab`. Dựng bộ Minh Khai trên instance PostgreSQL lab riêng và cổng loopback riêng nếu bộ cũ đang dùng cùng cổng. Giữ tên DB được hỗ trợ, rồi cấu hình riêng `MIGRATION_DATABASE_URL`, `DATABASE_URL`, `DOCUMENT_STORAGE_ROOT`, `CHROMA_URL` và `CHROMA_COLLECTION`. Ghi tên đích và cổng trong hồ sơ chuyển đổi, lưu credential trong môi trường local. Kiểm `current_database()`, endpoint Chroma, thư mục tuyệt đối và tên collection trước thao tác ghi đầu tiên.

### Sổ nhập và xử lý khi bị gián đoạn

| Trạng thái | Việc cần thực hiện | Bằng chứng ghi vào sổ nhập |
| --- | --- | --- |
| Sẵn sàng | Đối chiếu hash của đúng tệp sẽ gửi, đọc metadata và đặt năm áp dụng theo nguồn | `sourceId`, URL, SHA-256, năm áp dụng, quyết định sử dụng |
| `draft` | Upload PDF/TXT từ giao diện staff. Đọc lại bản ghi nếu phản hồi upload bị mất | `documentVersionId`, hash từ hệ thống, số phiên bản và revision |
| `indexed` | Chạy index, kiểm trạng thái và số chunk. Khi lỗi, ghi mã lỗi rồi kiểm lại bản ghi trước khi xử lý | Trạng thái, model, số chunk, phiên bản pipeline và mã lỗi nếu có |
| `published` | Publish với revision mới nhất. Dùng một phiên học sinh để kiểm đường truy xuất/citation tại mốc áp dụng | Revision sau publish, giờ thao tác, kết quả mở citation hoặc lý do không đọc được |
| Đã freeze | Đối chiếu danh sách UUID với sổ nhập trước khi chạy CLI | `corpusVersionId`, `manifestSha256`, `indexVersion`, số tài liệu và chunk |

Tạo khóa đối chiếu trong sổ nhập theo `(sourceId, SHA-256)` để nhận ra lần nhập trước. Khi hash mới xuất hiện ở cùng URL, dùng phiên bản tài liệu mới sau khi duyệt lại. Nếu hết phiên staff hoặc có revision conflict, đăng nhập lại và đọc bản ghi hiện tại. Khi Chroma hoặc gateway lỗi, dừng lô và tiếp tục từ dòng chưa hoàn tất sau khi dịch vụ phục hồi.

- [x] Chuẩn bị cấu hình lab ứng viên với PostgreSQL, `DOCUMENT_STORAGE_ROOT` và collection Chroma riêng của bộ Minh Khai. Ghi lại các tham số đang dùng của bộ hiện hành để phục hồi khi cần. Cấp tài khoản và role lab theo runbook, rồi kiểm migration `009-evaluation`.
- [x] Nhập trước một nhóm nhỏ qua `/documents` với phiên cán bộ. Gọi lần lượt upload → index → publish theo T04/T05. Sau mỗi lượt ghi `sourceId → documentVersionId`, hash gốc, revision, trạng thái, số chunk và lỗi nếu có. Nếu thao tác mất phản hồi, đọc lại trạng thái và revision trước khi thử lại.
- [x] Kiểm nguồn thử qua câu hỏi có đáp án và trang nguồn đã biết. Khi đạt, nhập phần danh mục còn lại theo lô và đối chiếu số lượng theo nhóm. Phiên bản thiếu dấu vết pipeline cần bản tài liệu mới đã lập chỉ mục để freeze theo T12. Mục bị lỗi được giữ để chẩn đoán và đứng ngoài danh sách ID đóng băng cho đến khi xử lý xong.
- [x] Tạo tệp đầu vào `{ "name": "thpt-nguyen-thi-minh-khai", "documentVersionIds": [...] }` từ bảng mapping. Chạy `npm run lab:freeze-corpus -- --input <file> --require-catalogue-match` theo hướng dẫn nhập token staff qua stdin. Chạy tiếp `npm run lab:freeze-corpus -- --verify <corpusVersionId>`. Lưu ID corpus, SHA-256 manifest, index version, số tài liệu/chunk và cặp ID/SHA-256 cấu hình sẽ dùng. Cổng đạt là `ok=true`, `runnable=true`, `issues=[]` và số đếm khớp bảng mapping.

Tạo bản sao thống nhất của PostgreSQL, thư mục tệp và collection Chroma cho corpus đã freeze. Khôi phục và kiểm lại bằng tiến trình mới. Giữ cả ba thành phần khi cần tái hiện đúng ID và hash. [T04](../../operations/t04-documents.md) · [T05](../../operations/t05-knowledge.md) · [T12](../../operations/t12-evaluation.md)

## 4. Nghiệm thu trước khi chuyển sang corpus Minh Khai

| Ca nghiệm thu | Điều kiện đạt |
| --- | --- |
| Đổi môn, đánh giá, bảo lưu, tuyển sinh, chương trình học | Chuẩn bị ít nhất hai câu có đáp án cho mỗi nhóm. Từng câu trả về đúng thủ tục hay quy định, năm áp dụng, nguồn và trang hỗ trợ. |
| Cùng chủ đề, khác năm | Câu hỏi hiện hành dùng nguồn đúng mốc. Câu hỏi về năm cũ có câu trả lời và trích dẫn theo ngữ cảnh lịch sử hoặc báo thiếu bằng chứng nếu luồng chưa hỗ trợ mốc đó. |
| Câu hỏi riêng của Nguyễn Thượng Hiền và câu không có trong bộ mới | Lab Minh Khai không đưa nguồn của trường cũ vào câu trả lời. Hỏi ngoài nguồn thì báo thiếu bằng chứng. |
| Truy cập tài liệu | Học sinh mở được trích dẫn hợp lệ. Khi phiên bản nguồn bị thu hồi hoặc quá hiệu lực, đường đọc và truy xuất không trả nội dung của nó. Dùng fixture riêng cho các thao tác đổi trạng thái để giữ bản chuẩn đã freeze. |
| Chat và hiệu năng | Chạy smoke với fixture, rồi đo pilot 21 lượt/3 học sinh trên corpus mới khi có điều kiện chạy gateway. Ghi p95, tỷ lệ có citation, lỗi và usage. So với mục tiêu T06 p95 ≤ 30 giây và ghi rõ kết quả thực tế. |
| Tái hiện | `verify` lại sau khôi phục giữ nguyên ID và hash, và tất cả ID bàn giao thuộc đúng corpus Minh Khai. |

Chạy `npm run test:integration`, `npm run lint`, `npm run build` và E2E cho Documents, Chat, Academic trên bộ ứng viên. Các câu nghiệm thu dùng để quyết định chuyển corpus, tách khỏi bộ 380 ca của T13.

**Phiếu chấm câu hỏi** ghi `caseKey`, vai trò, câu hỏi, năm hỏi, `sourceId`, trang/mục, ý bắt buộc và kết quả quan sát. Soạn 10 câu có câu trả lời được kiểm trước với PDF: hai câu thuộc từng nhóm trong bảng nghiệm thu. Thêm ca sai trường, ca thiếu nguồn và ca ở ranh giới hiệu lực. Khi chấm, mở citation và đối chiếu đúng đoạn. Một đường dẫn truy cập được nhưng trỏ nhầm trang hoặc nhầm phiên bản vẫn tính là lỗi.

**Điều kiện quyết định chuyển lab.** Mọi câu có đáp án đã chọn phải có bằng chứng phù hợp. Tất cả ca sai trường, sai hiệu lực và quyền đọc nguồn phải đạt. T12 phải xác minh thành công trên bản phục hồi. Nếu pilot chưa chạy hoặc không đạt 30 giây, ghi rõ trạng thái để quyết định riêng việc dùng cho demo có chỉ tiêu hiệu năng.

## 5. Chuyển đổi lab và cách quay lại

| Mốc | Kiểm tra và dấu hiệu hoàn thành |
| --- | --- |
| Trước cửa sổ chuyển đổi | Lưu bộ cấu hình đích cũ và mới, commit ứng dụng/danh mục cho mỗi bộ, phiên bản corpus nếu có và kết quả smoke hiện tại của bộ cũ. Xác minh có thể khởi động lại bộ cũ bằng cấu hình đã lưu. |
| Khi chuyển | Tạm ngừng nhập tài liệu vào lab đang dùng. Chuyển cùng lúc mã/danh mục và ba đích dữ liệu. Dùng hội thoại mới, kiểm tên trường trong catalogue, hỏi một câu về chuyển môn và một câu về chuyển trường, rồi mở nguồn của cả hai. |
| Khi cần quay lại | Kích hoạt nếu sai trường hoặc sai nguồn, lỗi mở citation, không phục hồi được corpus, hay luồng upload/đăng nhập/retrieval của lab hỏng. Trả ứng dụng về commit và ba đích cũ cùng lúc, khởi động lại, chạy smoke cũ và ghi lỗi của bộ mới. |
| Sau chuyển thành công | Ghi ngày giờ chuyển, SHA commit và ID corpus thực dùng. Đánh dấu bộ Minh Khai sẵn sàng cho T13/T14 sau khi bàn giao đủ bằng chứng. |

- [x] Sau khi nghiệm thu, trỏ cấu hình lab/demo sang bộ PostgreSQL, storage và Chroma của Minh Khai cùng lúc. Khởi động lại ứng dụng, xác nhận nguồn học vụ hiển thị đúng trường và mở được ít nhất một trích dẫn mới.
- [x] Nếu có lỗi sau chuyển đổi, dừng ghi vào bộ mới, chuyển lại cả ba cấu hình của bộ Nguyễn Thượng Hiền và chạy smoke trên bộ cũ. Giữ bộ mới để chẩn đoán. Các báo cáo đã chạy tiếp tục giữ ID và checksum của corpus tại thời điểm chạy.
- [x] Bàn giao bảng mapping, commit danh mục, cặp cấu hình/corpus đã freeze, hash, index version và kết quả nghiệm thu cho T13/T14. Ghi ngày bắt đầu dùng corpus Minh Khai trong quyết định nghiên cứu và runbook.
