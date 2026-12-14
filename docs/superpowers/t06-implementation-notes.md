# T06 — Ghi chú trong quá trình triển khai

## Cập nhật OpenAI — 01/12/2026

- Các ghi chú Gemini phía dưới giữ làm lịch sử; hiện dùng `gpt-6-luna`/OpenAI-compatible và embedding `text-embedding-3-small`/1024 theo quyết định 26/11.
- [Bằng chứng nghiệm thu mới](../research/evidence/2026-12-01-t05-t06-acceptance.md) ghi cả lượt live smoke thất bại (không xác định nguyên nhân từ thông báo cũ) lẫn lượt kế tiếp đạt answer/citation/source/redaction/cleanup. Không xóa lượt lỗi khỏi bằng chứng.
- Đã bổ sung summary lỗi smoke không chứa bí mật và E2E provider503/safety block, kiểm trạng thái DB và không tự retry. Usage lượt thành công: 176 input, 57 output; delta token -42, giữ ngưỡng 7.680.
- Phí/quota dashboard mới chưa quan sát; chi phí tính theo giá 26/11 chỉ là ước tính, không bao gồm lượt lỗi thiếu usage. M1 demo tự động và xác nhận buổi trình diễn trực tiếp được ghi riêng trong checklist.

## Lịch sử triển khai Gemini

- Task 3: `countTokens` đo văn bản prompt gửi tới Gemini; overhead do structured schema phía provider có thể không được tính. Cần dự phòng khi áp dụng ngưỡng đầu vào ở Task 6.
- Task 5: cursor giữ đủ micro giây của PostgreSQL; test bao phủ nguồn bị thu hồi, hết hạn, staff và câu trả lời mất trích dẫn. Không đưa các lượt bị che vào lịch sử model.
- Task 6 dùng ngưỡng prompt 7.680 token để dành 512 token cho overhead schema so với giới hạn 8.192. Đây là dự phòng, không chứng minh chính xác overhead phía Gemini; cần đo khi smoke thật. Prompt tối thiểu vượt ngưỡng được lưu thành lượt lỗi và trả validation; kết nối đang giữ khóa được tái sử dụng để tránh tắc khi pool chỉ có một kết nối.
- Task 7: giới hạn body 8 KiB theo kế hoạch có thể từ chối một câu hỏi ít hơn 4.000 code point nếu mã hóa UTF-8 chiếm nhiều byte; hai giới hạn này cần được ghi rõ khi hoàn thiện giao diện và tài liệu.
- Task 8: khi khởi động `next dev` cho E2E, Next.js cảnh báo phiên bản hiện tại có lỗ hổng đã biết và đề nghị nâng cấp bảo mật. Cần đánh giá/nâng cấp riêng; không tự thay phiên bản trong phạm vi T06. Lần chạy E2E đầu dừng do cảnh báo này, cần chạy lại.
- Task 9: live smoke ngày 18/11/2026 lúc 10:04:37 UTC đạt answer/citation/source/redaction và cleanup; model `gemini-3.1-flash-lite`, 2 embedding request, 1 token count, 1 generation, 120 input token, 73 output token, độ trễ 1.472 ms. Chưa quan sát quota, mức phí hay snapshot bảng giá trong dashboard, do đó không khẳng định chi phí bằng 0 và chưa đánh dấu nghiệm thu T06/M1.
- Rà soát cuối: bổ sung kiểm tra fail-closed cho số token không phải số nguyên hữu hạn/không âm và test đảm bảo nguồn staff không tới provider. Không thay thế đánh giá chất lượng ngữ nghĩa của câu trả lời.

## Trạng thái đóng ghi chú — 18/11/2026

- Giới hạn kép: `tests/integration/chat-route.test.ts` xác nhận JSON chứa 3.000 emoji vượt 8 KiB trả 413, `private, no-store`, không tạo turn/message và không gọi provider. Runbook đã nêu hai giới hạn độc lập.
- Regression: `node --test tests/unit/gemini-generation-adapter.test.ts` đạt 7/7; nhóm `chat-history.test.ts`, `chat-answer.test.ts`, `chat-route.test.ts` đạt 3/3 trên PostgreSQL test.
- Cursor micro giây, che nguồn thu hồi/hết hạn/staff, citation mất, prompt quá ngưỡng và chặn token sai đã có regression; giữ các ghi chú lịch sử phía trên.
- Next.js: `npm audit --omit=dev` trước vá phát hiện GHSA-mfr8-8qww-v76h (CVE-2026-119790) và GHSA-vc7v-qv4w-wrv8 (CVE-2026-119351), mức moderate, ảnh hưởng 16.4.3; advisory ghi bản vá 16.4.5. Đã cập nhật `next` và `eslint-config-next` lên 16.4.5, giữ React và Webpack; `npm audit --omit=dev` sau vá đạt 0 advisory. Chat E2E desktop/mobile 2/2, unit 61/61, integration 119/119, typecheck/lint/format/build đạt. Không còn cảnh báo Next.js đó khi chạy chat E2E/build.
- `npm audit` đầy đủ vẫn báo 15 mục trong dependency phát triển (6 moderate, 9 high), gồm chuỗi `picomatch`/`micromatch`/`fast-glob` qua công cụ lint; `npm audit --omit=dev` không báo lỗ hổng. Không dùng `npm audit fix --force` hay hạ major ESLint/Next; cần đánh giá riêng các dependency phát triển.
- Preflight smoke đo token: [bằng chứng 18/11](../research/evidence/2026-11-18-t06-gemini-preflight.md) ghi Free level và quota từ ảnh do người dùng cung cấp; mục charge không hiển thị nên `not observed`. Chưa chạy smoke đo delta mới; không đóng cổng chi phí hay T06/M1.
- Sau vá Next.js 16.4.5: unit 61/61, integration 119/119, E2E đầy đủ 14/14, typecheck/lint/format/build đạt. Các giới hạn quota được cung cấp là ảnh chụp không có thời điểm xác thực; cần kiểm tra lại trước lần chạy mới.
- Cập nhật sau chấp nhận của người dùng: Free level + chưa liên kết billing được chấp nhận làm bằng chứng cho cổng chi phí; charge dashboard vẫn `not observed`, không tuyên bố đã quan sát hóa đơn bằng 0. [Smoke đo token](../research/evidence/2026-11-18-t06-gemini-smoke.md) lúc 14:43:44 UTC đạt, 121 token đếm trước, 122 token đầu vào theo usage, delta +1, cleanup thành công. Giữ 7.680; một mẫu không chứng minh overhead cố định.

## Kết luận sau kiểm tra cuối ngày 18/11/2026

- T06 hoàn tất theo bằng chứng chi phí thay thế đã được người dùng chấp nhận. Quota sau smoke: 1/15 RPM, 123/250.000 TPM, 3/500 RPD; charge không hiển thị. Chi tiết và biểu giá nằm trong [bằng chứng smoke](../research/evidence/2026-11-18-t06-gemini-smoke.md).
- Unit 61/61, integration 119/119, E2E 14/14, typecheck, lint, format và build đạt. Một lần build gặp EPERM khi tạo thư mục `.next/types/app/api`; chạy lại thành công, nguyên nhân chưa xác định.
- Kiểm thử tự động bao phủ trả lời có nguồn, thiếu nguồn không gọi generation, lỗi provider, thu hồi nguồn và cô lập hai người dùng; M1 vẫn mở cho tới khi ghi nhận trình diễn riêng đủ các nhánh. Chất lượng ngữ nghĩa thuộc T15/B3.
