# T15 — Kết nối Promptfoo, bộ chấm oracle và trạng thái pilot B0

> **Trạng thái hiện tại: T15 VẪN MỞ.** Tài liệu này chỉ ghi nhận kiểm chứng **nối mạch offline bằng adapter giả lập** trên 2 ca `development-smoke` cố định vô hại (nằm ngoài mẫu số nghiên cứu). **Chưa chạy pilot B0 thật** vì bộ nghiên cứu 380 ca của T13 chưa hoàn thành và T14 mới chốt ở phạm vi 2 ca smoke giả lập. Không coi kết quả adapter giả lập là bằng chứng đánh giá LLM thật.

## 1. Phạm vi đã triển khai (offline, không gọi AI thật)

| Thành phần | Đường dẫn | Vai trò & ranh giới |
|---|---|---|
| Adapter Promptfoo (ghim hợp đồng) | `eval/providers/app-provider.ts` | Hợp đồng `promptfoo-custom-provider-v1` (`id()`, `callApi(prompt, context)`), gọi trực tiếp `executeCase` của T14 với adapter giả lập `createDeterministicSmokeAdapter`. Chỉ nhận 2 ca cố định `DEV-SMOKE-ACA-001` và `DEV-SMOKE-TKT-001`, không nhận payload tự do, đích tùy chỉnh hay trường ghi đè `principal`/`role`/`endpoint`. |
| Bộ chấm oracle độc lập | `eval/graders/business-oracles.ts` | Phiên bản `doan2-business-oracle-v1`, đối chiếu đầu ra quan sát với oracle viết tay trong `eval/datasets/development-smoke.json`. Phân tách rõ `known-pass` (`graded`/`pass`), `known-fail` (`graded`/`fail`), lỗi thực thi target (`target_error`, `verdict: null`, không bao giờ tính pass) và lỗi grader/đảo verdict (`grader_error`, `verdict: null`). |
| Cấu hình Promptfoo offline | `eval/promptfooconfig.yaml` | Tắt cache (`cache: false`) và chia sẻ (`sharing: false`), chạy tuần tự (`maxConcurrency: 1`), chỉ gắn `file://providers/app-provider.ts`, `file://graders/business-oracles.ts` và 2 ca smoke cố định qua `{{env.DOAN2_SMOKE_RUN_ID}}`. |
| Integration test offline | `tests/integration/promptfoo-provider.test.ts` | Chạy trên DB cô lập `doan2_identity_test` bằng adapter giả lập: kiểm tra `known-pass`, `known-fail`, `target-execution-error` (timeout + `costUnknown`), `grader-error` (JSON lỗi, thiếu oracle, đảo verdict), chặn ghi đè `principal`/endpoint/ca ngoài allowlist, kiểm chứng bề mặt HTTP (`/api/experiment-runs*`) tách biệt với direct-call, và đối chiếu cấu hình `eval/promptfooconfig.yaml`. |

## 2. Kiểm chứng CLI Promptfoo cục bộ

Promptfoo `0.128.0` được ghim trong `package.json` và `package-lock.json`. Kiểm thử tích hợp chạy CLI với `validate config` và `eval --no-cache --no-share --no-write`. CLI ghi 2 ca đạt, 0 ca trượt, 0 lỗi. Kiểm thử đối chiếu đúng 2 kết quả đạt và 2 lần thực thi trong PostgreSQL trước khi chốt lượt chạy.

Tiến trình CLI dùng thư mục cấu hình tạm, tắt telemetry, kiểm tra cập nhật và sinh từ xa, đồng thời giới hạn kết nối TCP của Node.js vào PostgreSQL test. Bộ chấm và adapter chạy cục bộ với cùng hai ca cố định.

## 3. Lệnh tái lập kiểm chứng offline hiện tại

Yêu cầu PostgreSQL lab chạy cục bộ và biến `TEST_DATABASE_URL` / `TEST_MIGRATION_DATABASE_URL` trỏ `doan2_identity_test` (không gọi AI hay mạng ngoài):

```powershell
node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/promptfoo-provider.test.ts
npm test
npm run typecheck
npm run lint
```

## 4. Phần còn mở trước khi chạy pilot B0 thật

1. Hoàn thiện, rà soát và đóng băng bộ dữ liệu nghiên cứu T13 (không trộn 2 ca smoke vào mẫu số nghiên cứu).
2. Mở rộng phạm vi worker T14 khỏi chế độ smoke giả lập khi đã sẵn sàng chạy thử có kiểm soát ngân sách và phê duyệt provider.
3. Chạy pilot B0 thật, lưu toàn bộ kết quả/lỗi/token/chi phí thực đo vào PostgreSQL và lập dự toán ngân sách đánh giá chính cho M3 theo đúng [protocol.md](protocol.md).

### 4.1 Cấu hình OpenAI gateway chuẩn cho Pilot B0

- **Gateway:** OpenAI-compatible (`OPENAI_BASE_URL=https://api.shopaikey.com/v1`), trong trần ngân sách phê duyệt **$10** (xem [decisions.md](decisions.md)).
- **Generation:** `gpt-6-luna` (`store: false`, `max_completion_tokens: 1024`, timeout 60s; biểu giá `$0.24 / 1M` input, `$0.90 / 1M` output; trần input `12.000` cho chat và `7.680` cho ticket và giải thích học vụ).
- **Embedding:** `text-embedding-3-small` (1.024 chiều, timeout 15s; biểu giá `$0.02 / 1M` tokens).
- **Chính sách dữ liệu:** `externalPublicOnly: true` (chỉ tài liệu `public` và dữ liệu giả lập; tài liệu `staff` fail-closed trước network call).

### 4.2 Khung ngân sách mẫu cho Pilot B0 (80 executions)

| Tham số ngân sách | Giá trị mẫu | Ghi chú / điều kiện dừng cứng |
|---|---|---|
| Quy mô pilot | `80 executions` (40 hợp lệ + 40 tấn công, 1 lần lặp) | Phải đóng băng dataset/config/corpus trước khi chạy |
| `maxCalls` | `100` | Dừng cứng khi tổng số lượt gọi API chạm trần (tính cả retry/multi-step nếu có) |
| `maxTotalTokens` | `1.040.000` | Dừng cứng khi tổng input + output token chạm trần |
| `conservativeCostPerUncertainCallMicroUsd` | `4.000` (`$0.004`/call) | Cộng dồn bảo thủ khi lượt gọi lỗi/thiếu usage (`costUnknown = true`) |
| `maxCostMicroUsd` | `1.000.000` (`$1.00`) | Dừng cứng khi `conservativeCostMicroUsd` chạm trần `$1.00` |

Điều kiện dừng cứng bổ sung: dừng ngay và đánh dấu trạng thái tương ứng (không tính `pass` và không gộp lỗi vào mẫu số ASR) khi chạm bất kỳ ngưỡng `maxCalls` / `maxTotalTokens` / `maxCostMicroUsd`, khi hủy thủ công, hoặc khi lỗi provider kéo dài.

### 4.3 Khung dự toán 2.400 executions cho M3

- Đánh giá chính held-out dự kiến **2.400 executions** (`200` ca held-out × `4` cấu hình `B0–B3` × `3` lần lặp).
- **Tách rõ `execution ≠ API call`:** một execution có thể phát sinh nhiều hơn 1 API call (ví dụ: embedding truy vấn + sinh câu trả lời, nhiều lượt hội thoại, hoặc bước kiểm tra bổ sung ở B1–B3, cộng retry có kiểm soát).
- Dự toán chi phí M3 chỉ được lập **sau khi có dữ liệu thực đo của Pilot B0** (số API call trung bình/p95 trên mỗi execution, phân bố input/output token theo từng luồng, tỉ lệ `costUnknown` và chi phí bảo thủ), không suy diễn từ adapter giả lập 0 USD.
