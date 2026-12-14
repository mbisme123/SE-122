# Vận hành tri thức T05 (OpenAI-compatible)

Chỉ staff quản lý tại `/documents`; nhập tệp tạo draft, index gửi tài liệu public ra provider, publish cho phép đọc theo quyền/hiệu lực, revoke chặn đọc/retrieval qua PostgreSQL. Tài liệu staff vẫn bị chặn index trước network call. Không dùng dữ liệu thật.

Smoke chỉ chạy trên PostgreSQL test `doan2_identity_test`, Chroma loopback, collection và private storage có ownership riêng. Cần key server, model `text-embedding-3-small`/1024 chiều, Chroma client `3.4.3`, container `chromadb/chroma:1.5.3` (API báo `1.0.0`).

```powershell
npm run lab:knowledge-smoke -- --confirm-live-openai --fail-after-index
npm run lab:knowledge-smoke -- --confirm-live-openai
```

Lệnh đầu cố ý lỗi sau khi đã tạo vector và phải exit 1. Chỉ coi phép thử cleanup đạt nếu stdout ghi `outcome=controlled_failure_after_index` và `cleanup=true`. Lệnh sau phải exit 0 với publish/retrieve/source/revoke đều true. Script xác minh user, collection và thư mục riêng đã biến mất sau cleanup; nếu cleanup lỗi thì không in báo cáo đạt. Không dừng/xóa dịch vụ hoặc collection dùng chung.

Khi mất phản hồi mutation trên UI, đọc lại danh sách để kiểm tra trạng thái và revision trước khi thử lại. Không tự gửi lại publish/revoke. Chỉ xóa tài nguyên có ownership của lượt smoke; không dùng reset Chroma, drop DB hoặc xóa volume.

[Bằng chứng nghiệm thu ngày 01/12/2026](../research/evidence/2026-12-01-t05-t06-acceptance.md) phân biệt fixture và live. Giá/ngân sách ngày 26/11 là thông tin đã ghi nhận; phí/quota mới trên dashboard chưa quan sát, không tuyên bố 0 chi phí.
