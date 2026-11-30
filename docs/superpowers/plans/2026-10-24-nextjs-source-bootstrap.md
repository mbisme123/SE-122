# Next.js and THPT source bootstrap

> Execute with superpowers:subagent-driven-development. This is the authorized T01/T02 slice of the 14-week plan, not authorization to implement the entire application.

**Goal:** Initialize a runnable Vietnamese academic assistant shell and apply verified public regulations from one Vietnamese high school (THPT) to its source catalogue and research documentation.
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
- Source links must lead to official school or Ministry publications; unavailable PDFs remain labelled unverified.
- Mobile and desktop render usable Vietnamese content without horizontal overflow.
- Public shell contains no private records and clearly identifies research status.
- Lab services bind to localhost and have documented disposable data volumes.

### Task 1: Initialize Next.js (parent T02)

**Files:** package.json/lock, tsconfig.json, next.config.ts, postcss.config.mjs, ESLint/Prettier config, .env.example, .gitignore, compose.yaml, src/app/{layout,page}.tsx, src/app/globals.css, playwright.config.ts, tests/e2e/app-shell.spec.ts, README.md.
**Produces:** npm dev/typecheck/build/test/test:e2e/lint/format scripts and Vietnamese shell. Home heading exactly `Trợ lý học vụ`. Static source catalogue integration is reserved for Task 2.

- [x] Smoke heading/audience/language/anchor/no errors/no overflow passed desktop/mobile; Task 1 unit RED was source-only, browser first run after implementation (limitation recorded, source-only test removed in Task 2).
- [x] Supported exact packages locked; App Router/src/server components, strict TypeScript and Tailwind; minimal research layout and system font, no external font/secrets.
- [x] PostgreSQL/Chroma Compose localhost config validated in Task 1; services not started, no schemas.
- [x] Typecheck/lint/format/unit/build and desktop/mobile E2E passed; Windows process/filesystem limitations documented in implementation reports.
- [x] README and Task 1 report complete; controller committed Task 1 as 9b7fa88 and review approved.

### Task 2: Apply high-school references (parent T01 partial)

**Files:** docs/research/{decisions.md,source-register.csv,protocol.md,academic-rules.md}; data/academic-references.json; tests/unit/academic-references.test.ts; src/app/page.tsx; README.md; existing spec/plan/tasks tracker updates.
**Consumes:** verified research report and Task 1 shell/scripts.
**Produces:** one source-of-truth public reference dataset displayed in the shell; links, scope, verification and rule provenance. No RAG index yet.

- [x] Research report and official sources cross-checked; school selection is author decision, THPT is user-confirmed; unavailable PDF recheck explicitly labelled.
- [x] Dataset integrity test RED→GREEN; browser catalogue test RED→GREEN; one static JSON renders server catalogue and three reference-only rules with source links/scope/article/verification.
- [x] Rules/decisions/source register/protocol documented; university rules superseded, provider/OIDC/budget/deadline open, no fabricated LLM results.
- [x] Authoritative THPT spec/plan amendment and detailed addendum; T01 partial, THPT redesign before T07/T08/T24.
- [x] Unit 1/1, E2E desktop/mobile 4/4, typecheck/lint/format/build passed; report/screenshot evidence prepared. Controller owns final review and commit; no implementer commit claimed.
