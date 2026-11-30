# Skills của DoAn2

Rà soát ngày 23/10/2026 theo [đặc tả v0.5](superpowers/specs/2026-10-22-adversarial-rag-design.md): Next.js App Router, TypeScript cho FE/BE/worker, Tailwind CSS cho frontend, PostgreSQL, Chroma và Promptfoo. Các skill hiện có vẫn đủ cho module quản lý sinh viên/điểm bổ sung.

Tất cả 10 skill nằm trong `DoAn2/.agents/skills`. Đợt rà soát này không cài skill vào thư mục user và không cài thư viện/runtime của ứng dụng.

## Danh sách và cách dùng

| Skill | Kết quả rà soát | Dùng khi |
|---|---|---|
| [find-skills](../.agents/skills/find-skills/SKILL.md) | Giữ | Tìm thêm skill khi xuất hiện nhu cầu cụ thể |
| [rag-implementation](../.agents/skills/rag-implementation/SKILL.md) | Giữ làm tài liệu về RAG | Thiết kế chia đoạn, embedding, truy xuất, trích nguồn và đánh giá retrieval |
| [supabase-postgres-best-practices](../.agents/skills/supabase-postgres-best-practices/SKILL.md) | Giữ | Thiết kế schema, migration, chỉ mục, giao dịch và quyền trong PostgreSQL; không bắt buộc dùng dịch vụ Supabase |
| [promptfoo-provider-setup](../.agents/skills/promptfoo-provider-setup/SKILL.md) | Giữ | Kết nối provider TypeScript/HTTP vào đúng luồng ứng dụng, kiểm tra kết nối với fixture |
| [promptfoo-evals](../.agents/skills/promptfoo-evals/SKILL.md) | Giữ | Đánh giá chất lượng câu trả lời, assertion và hồi quy trên câu hỏi hợp lệ |
| [promptfoo-redteam-setup](../.agents/skills/promptfoo-redteam-setup/SKILL.md) | Giữ | Xác định ranh giới tin cậy, chính sách, nhóm tấn công và cấu hình sinh probe |
| [promptfoo-redteam-run](../.agents/skills/promptfoo-redteam-run/SKILL.md) | Giữ | Chạy bộ tấn công đã chuẩn bị, phân loại lỗi, đọc bằng chứng và tính tỷ lệ tấn công thành công |
| [vercel-react-best-practices](../.agents/skills/vercel-react-best-practices/SKILL.md) | Cài mới từ Vercel | Viết/rà soát React và Next.js, data fetching, ranh giới server/client và hiệu năng |
| [security-best-practices](../.agents/skills/security-best-practices/SKILL.md) | Cài mới từ OpenAI | Viết mã an toàn hoặc rà soát bảo mật Next.js/React/TypeScript: session, phân quyền, XSS, CSRF và bí mật máy chủ |
| [playwright-cli](../.agents/skills/playwright-cli/SKILL.md) | Cài mới từ Microsoft | Kiểm tra giao diện đang chạy, thao tác form, cookie, network và làm việc với Playwright test |

Đã bỏ `developing-with-streamlit` vì ứng dụng không còn sử dụng Python/Streamlit.

Bốn skill Promptfoo có nhiệm vụ khác nhau: kết nối, đánh giá thông thường, chuẩn bị tấn công và chạy/phân tích tấn công. Giữ cả bốn để không thiếu bước hoặc dùng nhầm đánh giá chất lượng thay cho red team.

## Giới hạn áp dụng theo dự án

- `rag-implementation` có ví dụ Python/LangGraph/Pinecone và các tên model mẫu. Chỉ lấy nguyên tắc RAG phù hợp; triển khai bằng TypeScript với Chroma như đặc tả. Không cài Python, LangGraph, Pinecone hoặc đổi nhà cung cấp chỉ để làm theo ví dụ. Kiểm tra tài liệu chính thức của phiên bản SDK/model được chọn trước khi dùng.
- Với `security-best-practices`, đọc các tài liệu `javascript-typescript-nextjs-web-server-security.md`, `javascript-typescript-react-web-frontend-security.md` và `javascript-general-web-frontend-security.md` trong thư mục `references/`. Các tài liệu Python/Express đi kèm không phải yêu cầu chuyển stack.
- Các gợi ý cache của skill React phải tuân thủ đặc tả: dữ liệu theo người dùng không được dùng cache chia sẻ; không lộ session, hồ sơ hoặc phiếu giữa các tài khoản. Tác vụ thực nghiệm dài vẫn chạy trong worker riêng, không thay bằng tác vụ nền ngắn sau response.
- Playwright kiểm tra UI/API và trạng thái ứng dụng; Promptfoo kiểm tra hành vi AI. Cần bằng chứng từ trạng thái PostgreSQL khi xác minh thao tác trái phép, không chỉ dựa vào lời trả lời của LLM.
- Skill là hướng dẫn cho agent, không phải dependency đã được cài hoặc bằng chứng phần mềm đã hoạt động. Khi khởi tạo ứng dụng, cài và khóa công cụ Node.js cần thiết trong dự án. Test dùng TypeScript và dữ liệu giả lập; không tự chạy scan tốn phí chỉ vì cài skill.
- Không cần nạp toàn bộ skill cho mọi tác vụ; chỉ đọc skill liên quan tới phần đang làm. Đặc tả và quyết định của người dùng là ràng buộc của dự án.

## Nguồn và phiên bản của ba skill mới

Đã dùng trình cài skill với `--dest` trỏ rõ vào `.agents/skills` của DoAn2, tải tại các commit cố định sau:

| Skill | Nguồn | Đường dẫn trong nguồn | Commit |
|---|---|---|---|
| vercel-react-best-practices | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | `skills/react-best-practices` | `063bee94c3f4df8453406c830b0a7df0f2860278` |
| security-best-practices | [openai/skills](https://github.com/openai/skills) | `skills/.curated/security-best-practices` | `49f948faa9258a0c61caceaf225e179651397431` |
| playwright-cli | [microsoft/playwright-cli](https://github.com/microsoft/playwright-cli) | `skills/playwright-cli` | `b1a5903c5b633b8c9f843ad7b629c2a78437040c` |

`skills-lock.json` hiện chỉ ghi nhận `find-skills` từ lần cài bằng Skills CLI trước đây. Trình cài skill dùng trong đợt này không cập nhật lock của CLI; bảng trên ghi nguồn/commit của ba skill mới. Bảy skill giữ lại không được nâng cấp hoặc ghi đè trong đợt rà soát này.

Các skill mới có thể được nhận diện từ lượt trao đổi tiếp theo.
