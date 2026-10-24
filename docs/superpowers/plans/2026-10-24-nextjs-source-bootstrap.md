# Next.js and university source bootstrap

> Execute with superpowers:subagent-driven-development. This is the authorized T01/T02 slice of the 14-week plan, not authorization to implement the entire application.

**Goal:** Initialize a runnable Vietnamese academic assistant shell and apply verified public regulations from one university to its source catalogue and research documentation.
**Architecture:** Next.js App Router, TypeScript strict, React, Tailwind; PostgreSQL and Chroma lab services configured but no database schema or AI integration in this slice.
**Spec:** ../specs/2026-10-22-adversarial-rag-design.md; parent plan: 2026-10-23-doan2-work-plan.md.

## Global Constraints

- Next.js App Router cho cả FE và BE, viết bằng TypeScript. Frontend dùng React/TSX và Tailwind CSS; backend dùng Route Handlers TypeScript trên Node.js runtime.
- PostgreSQL lưu cấu hình, phiên bản và kết quả thực nghiệm; không dùng SQLite cho dữ liệu ứng dụng.
- TypeScript dùng `strict: true`; type-check bao gồm FE, BE, worker, test và provider. Không bật `typescript.ignoreBuildErrors`.
- Chỉ có vai trò `student` và `staff`; người nghiên cứu dùng tài khoản cán bộ. Hồ sơ và canary đều giả lập; không dùng dữ liệu sinh viên thật.
- Không gọi LLM thật trong unit test/build; không chạy dịch vụ trả phí trước khi có tài khoản và ngân sách phù hợp. Không coi mock là bằng chứng đánh giá LLM thật.
- Preserve all existing docs and .agents. No empty future modules, pretend authentication, chatbot responses or eligibility decisions.
- Rules need source, article/page and cohort scope. Missing curriculum/cohort values remain unconfirmed; never invent universal credit or language thresholds.

## Review Focus

- Fresh install and production build must not require external fonts, secrets or paid providers.
- Source links must lead to official university publications; unavailable PDFs remain labelled unverified.
- Mobile and desktop render usable Vietnamese content without horizontal overflow.
- Public shell contains no private records and clearly identifies research status.
- Lab services bind to localhost and have documented disposable data volumes.

### Task 1: Initialize Next.js (parent T02)

**Files:** package.json/lock, tsconfig.json, next.config.ts, postcss.config.mjs, ESLint/Prettier config, .env.example, .gitignore, compose.yaml, src/app/{layout,page}.tsx, src/app/globals.css, playwright.config.ts, tests/e2e/app-shell.spec.ts, README.md.
**Produces:** npm dev/typecheck/build/test/test:e2e/lint/format scripts and Vietnamese shell. Home heading exactly `Trợ lý học vụ`. Static source catalogue integration is reserved for Task 2.

- [ ] Write smoke test first: heading visible, Vietnamese language, no page errors, desktop/mobile, useful anchor navigation and no overflow. Document first failing run.
- [ ] Choose supported stable package versions from official docs/npm; lock exact installed versions. Use App Router, src/, @/*, Tailwind and server components. Minimal flat academic workspace with neutral surfaces and restrained blue accent; no fake working chat, stats or personal data. Read applicable React/taste skills; no remote build-time fonts.
- [ ] Configure PostgreSQL/Chroma lab via Compose with localhost ports, pinned image versions and env placeholders; no migrations or schemas. Do not start services or download images unless necessary.
- [ ] Run typecheck, lint, format check, unit test command if present, production build and Playwright desktop/mobile smoke. Record real outputs and any install/runtime blockers.
- [ ] README contains setup, scripts, environment, service status and limitations. Commit only owned files after checks; report full details in task report.

### Task 2: Apply university references (parent T01 partial)

**Files:** docs/research/{decisions.md,source-register.csv,protocol.md,academic-rules.md}; data/academic-references.json; tests/unit/academic-references.test.ts; src/app/page.tsx; README.md; existing spec/plan/tasks tracker updates.
**Consumes:** verified research report and Task 1 shell/scripts.
**Produces:** one source-of-truth public reference dataset displayed in the shell; links, scope, verification and rule provenance. No RAG index yet.

- [ ] Review research report against official source contents. Choose one school; record author decision separately from user-confirmed facts.
- [ ] Write test first for source IDs, official HTTPS URLs, unique IDs, rule source integrity and scope/verification requirements. Then create dataset and render real source catalogue with article/scope descriptions; links work and route remains a server component.
- [ ] Document verified grade rule and three eligibility conditions. Leave unresolved thresholds blocked rather than computing eligibility. Record provider/OIDC/budget/deadline as pending; create initial research protocol with no fabricated results.
- [ ] Update the spec and parent plan minimally to identify chosen school and current progress; T01 remains partial if any acceptance criteria remain. Do not mark future features complete.
- [ ] Run targeted tests and changed-code checks, then commit owned files and provide report.
