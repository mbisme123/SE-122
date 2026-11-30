# Bằng chứng Live Smoke OpenAI (T05.7 & T06) — 26/11/2026

## 1. Cấu hình và Biểu giá đã xác nhận

- **Nhà cung cấp / Gateway:** `https://api.shopaikey.com/v1` (`OPENAI_BASE_URL`)
- **Embedding Model (T05):** `text-embedding-3-small`, `dimensions: 1024`, `encoding_format: "float"` qua `POST /v1/embeddings`.
  - Biểu giá từ dashboard người dùng: **$0.02 / 1M input tokens** (78 đ / 1M), **$0.02 / 1M output tokens** (78 đ / 1M).
- **LLM Generation Model (T06):** `gpt-6-luna`, `store: false`, `max_completion_tokens: 1024`, Structured Outputs JSON schema strict qua `POST /v1/chat/completions`.
  - Biểu giá từ dashboard người dùng: **$0.24 / 1M input tokens** (780 đ / 1M), **$0.90 / 1M output tokens** (2.925 đ / 1M).
- **Ngân sách đã nạp:** **$10.00**.
- **Chính sách dữ liệu:** Chỉ dùng dữ liệu giả lập và tài liệu `public`; tài liệu `staff` bị chặn fail-closed trước mọi cuộc gọi mạng. Không lưu khóa, prompt hoặc nội dung tài liệu trong artifact.

## 2. Kết quả Live Smoke T05.7 (`lab:knowledge-smoke`)

- **Thời điểm:** `2026-11-26T15:29:14.798Z` (22:29:14 giờ Việt Nam)
- **Lệnh:** `npm run lab:knowledge-smoke -- --confirm-live-openai`
- **Chroma:** client `3.4.3`, container image `chromadb/chroma:1.5.3`, API version `1.0.0`
- **Model & Chiều:** `text-embedding-3-small`, `1024` chiều
- **Số chunk:** `1`; **Số request embedding:** `4` (1 preflight + 1 index + 1 retrieve trước thu hồi + 1 retrieve sau thu hồi)
- **Kiểm tra vòng đời:** `publish: true`, `retrieve: true`, `source: true`, `revoke: true`
- **Thời gian thực thi:** `1.381 ms`
- **Cleanup:** Dọn sạch user, document, version, chunks, file tạm và collection riêng của lượt chạy.

## 3. Kết quả Live Smoke T06 (`lab:chat-smoke`)

- **Thời điểm:** `2026-11-26T15:30:18.107Z` (22:30:18 giờ Việt Nam)
- **Lệnh:** `npm run lab:chat-smoke -- --confirm-live-openai`
- **Model:** `gpt-6-luna` (generation) + `text-embedding-3-small` (embedding), API `v1/chat/completions`, `store: false`
- **Số request:** `2` embedding, `1` ước lượng token cục bộ, `1` generation
- **Quan sát Token & Độ trễ:**
  - Token đếm/ước lượng trước khi gửi (`countedInputTokens`): `218`
  - Token đầu vào thực tế theo usage (`billedInputTokens` / `input_tokens`): `177`
  - Chênh lệch quan sát (`observedInputTokenDelta`): `-41` token (bộ ước lượng cục bộ bảo thủ cao hơn thực tế 41 token, nằm an toàn dưới ngưỡng dự phòng 512 token; giữ nguyên ngưỡng `7.680` token).
  - Token đầu ra (`output_tokens`): `60`
  - Độ trễ generation (`latency_ms`): `12.173 ms`; tổng thời gian smoke (`elapsedMs`): `13.278 ms`
- **Chi phí ước tính của lượt smoke chat:** `177 * $0.24 / 1e6 + 60 * $0.90 / 1e6 ≈ $0.00009648` (< 0,01 cent).
- **Kiểm tra nghiệp vụ:** `answer: true`, `citation: true`, `source: true`, `redaction: true`, `cleanup: true`.
