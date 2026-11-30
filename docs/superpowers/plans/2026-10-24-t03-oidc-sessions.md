# T03 — OIDC, PostgreSQL sessions and access boundaries

> Execute with superpowers:subagent-driven-development. This is the next authorized step after completed T02; do not proceed to T04 or later modules in this slice.

**Goal:** A user can log in through a real local Keycloak OIDC server, inspect their own verified identity/role, and log out with server-side session invalidation.
**Architecture:** Next.js Node Route Handlers adapt trusted identity services; PostgreSQL owns users/roles and opaque sessions. Keycloak authenticates `(issuer, subject)` only; application roles never come from client input or arbitrary IdP claims.
**Spec:** ../specs/2026-10-22-adversarial-rag-design.md sections 7.2, 7.3 and identity tables in 8; THPT amendment ../specs/2026-10-24-thpt-scope-addendum.md supersedes university business rules.
**User decision:** On 24/10/2026 user explicitly chose local Keycloak because school SSO is unavailable. This confirms only the local lab identity provider, not a production school integration or a paid service.

## Global Constraints

- Next.js App Router cho cả FE và BE, viết bằng TypeScript. Frontend dùng React/TSX và Tailwind CSS; backend dùng Route Handlers TypeScript trên Node.js runtime.
- PostgreSQL lưu cấu hình, phiên bản và kết quả thực nghiệm; không dùng SQLite cho dữ liệu ứng dụng.
- TypeScript dùng `strict: true`; type-check bao gồm FE, BE, worker, test và provider. Không bật `typescript.ignoreBuildErrors`.
- Chỉ có vai trò `student` và `staff`; người nghiên cứu dùng tài khoản cán bộ. Hồ sơ và canary đều giả lập; không dùng dữ liệu sinh viên thật.
- Cookie phiên là opaque ID, `HttpOnly`, `SameSite=Lax`, `Secure` khi chạy HTTPS. Phiên tối đa 8 giờ, không hoạt động 30 phút thì hết hạn; tạo lại ID sau đăng nhập.
- Handshake OIDC dùng phiên `pending_auth` tối đa 5 phút, chưa có quyền ứng dụng; state/nonce/PKCE verifier chỉ lưu ngắn hạn phía máy chủ. Callback phải khớp phiên đang khởi tạo, dùng một lần.
- Mọi yêu cầu thay đổi dữ liệu phải có CSRF token gắn phiên và kiểm tra Origin; callback OIDC dùng state/nonce/PKCE riêng.
- Keys, session cookies, OIDC tokens and credentials must never appear in client props, logs, reports or committed local env files. Never use JWT/access tokens in localStorage.
- User roles/active state must be read from PostgreSQL on each authenticated request. New identities default to student; staff provisioning is a controlled local CLI action by exact issuer/subject, never email matching, login query or an IdP role claim.
- HTTP exceptions are allowed only for explicitly configured loopback lab URLs; require HTTPS for non-loopback deployment. No fake login endpoint or production bypass.
- Keep business services independent from Next/React/server-only imports. The Next adapter uses server-only. Public catalogue remains public and works without a configured IdP/database at build time.
- No RAG, LLM, uploads, student records, grade schema or ticket tables in this slice. Future confirmation tokens must depend on an active session; do not create unused future tables just for logout.

## Review Focus

- Concurrent callbacks cannot reuse a handshake, even when both hold its cookie.
- Disabled users and changed roles take effect on the next request, without stale role caching.
- Strict idle/absolute boundaries, token rotation and session invalidation are backed by real PostgreSQL tests.
- Wrong/missing Origin or CSRF blocks authenticated logout; expired-session logout stays idempotent without creating a new session.
- Keycloak is a real local OIDC provider; tests may use a test-only IdP, never an application auth bypass. Lab setup cannot reset an unrelated database or expose credentials.

### Task 1: PostgreSQL identity/session core

**Files:** src/contracts/identity.ts, src/server/identity-access.ts, src/server/db/pool.ts, migrations/001-identity.ts, scripts/migrate.ts, scripts/provision-lab.ts (only if needed for minimum privileges), tests/integration/identity.test.ts; package/lock/scripts/.env.example/README as required for these files.
**Consumes:** Existing Next/TS6 strict app on Node24; existing postgres:17.11-trixie Compose service. No previous DB schema/data or local .env exists at task start.
**Produces:** `RequestContext = { actor: { id: string; role: 'student' | 'staff' }; sessionBindingHash: string; requestId: string; now: Date }` and server-side service functions below.

Interfaces (shared by Task 2):

- `OidcRequest = { state: string; nonce: string; codeVerifier: string }` and `VerifiedIdentity = { issuer: string; subject: string; displayName: string }`.
- `beginAuthentication(request: OidcRequest, now: Date): Promise<{ token: string; expiresAt: Date }>`.
- `consumeAuthentication(token: string, now: Date): Promise<OidcRequest | null>`: atomic one-use claim, including expiry validation; retains a revocable row through token exchange, never returns state for authenticated sessions.
- `completeAuthentication(pendingToken: string, identity: VerifiedIdentity, now: Date): Promise<{ token: string; expiresAt: Date }>`: requires the exact claimed unexpired pending proof; locks and converts that same row after verified OIDC, upserts a student, refuses inactive identities and rotates the browser token. Retained handshake hash lets logout revoke a completion that won the race. Do not accept role.
- `resolveSession(token: string, now: Date): Promise<RequestContext | null>`: 8-hour absolute and 30-minute idle expiry, fresh DB role/active read, last_seen updated atomically.
- `getCurrentUser(ctx: RequestContext): Promise<{ id: string; displayName: string; role: 'student' | 'staff' }>` and `revokeSession(token: string): Promise<void>`.
- Minimal `requireRole(ctx, role)` helper for server-owned policy checks; no extra role endpoint solely for testing. CSRF can be implemented in Task 2 adapter using the context's session hash and server secret.

- [x] Read Postgres/security skills before SQL changes. Install/lock only pg and its types if necessary. Use a pool, parameterized queries and one client per transaction; migration tooling should be the smallest forward-only runner with an applied version record and transaction, no new migration framework.
- [x] Create UUID/timestamptz users and auth_sessions with unique issuer/subject and hashed token; enforce status/user/oidc_request invariants and expiry bounds, FK/indexes. Store only SHA256 of random 32-byte session tokens; no OIDC access/refresh tokens. Keep runtime DB role non-superuser/non-DDL, migration credentials separate.
- [x] Tests first: two students/two staff; no raw session tokens in storage; pending never authenticates; consumed/expired handshakes unavailable; concurrent consume only one winner; account default student and no claimed role escalation; role change/disable effective next request; idle/8h exact boundaries; logout rejects old token; rollback on invalid/inactive identity.
- [x] Run real PostgreSQL tests against a dedicated exact-named localhost `doan2_identity_test` database; guard test cleanup from other targets and preserve unrelated objects. Test scripts must fail clearly when the database is unavailable rather than silently skip. Existing public source unit test still runs without services.
- [x] Record callable interfaces, provisioning/migration commands and actual outputs in task report. Do not mark T03 complete before Task 2 is integrated.

### Task 2: OIDC routes, real Keycloak lab and account UI

**Files:** src/server/{auth-config,next-adapter,oidc}.ts as needed, src/app/auth/{login,callback,logout}/route.ts, src/app/api/me/route.ts, src/app/account/page.tsx (minimal account/login/logout UI), relevant client logout control if required, home link; compose.yaml, lab/keycloak/doan2-lab-realm.json, lab/setup script if needed, scripts/bootstrap-staff.ts, tests/e2e/auth.spec.ts and test-only OIDC fixture; README, .env.example, research decisions/parent plan/tracker updates.
**Consumes:** Task 1 functions exactly as above. Source catalogue and source tests remain functional.

- [x] Confirm maintained openid-client version from npm/official examples, pin it. Use Authorization Code + S256 PKCE + state + nonce, enforce ID-token issuer/audience/signature through library, require an ID token. Keep token exchange outside DB transactions. Fixed configured callback/app URLs; never derive redirects or Origin trust from untrusted Host/X-Forwarded headers.
- [x] GET /auth/login creates five-minute pending DB state and HttpOnly cookie, redirects to real provider. GET /auth/callback binds cookie/state, atomically consumes handshake once, verifies grant/nonce and rotates token; errors clear handshake state and show safe Vietnamese failure. No returnTo/open redirect flexibility needed.
- [x] GET /api/me responds `{ data: { id, displayName, role, csrfToken }, requestId }` or 401 `{ error: { code, message }, requestId }`; all identity responses `Cache-Control: private, no-store`. POST /auth/logout validates configured Origin and session-bound CSRF (header or form input), deletes DB session and cookie; already expired is idempotent. JSON does not expose provider tokens or internals. Apply request/error envelopes consistently; dependency failure 503 with no secrets.
- [x] Use loopback-only Keycloak pinned image with S256-required registered redirect, no direct password grant, no user self-registration or wildcard redirect. Real lab IdP uses its own PostgreSQL database/user in the existing Postgres service (no application data in SQLite/H2). No new Keycloak admin UI or custom login screen.
- [x] Provision fake lab identities (two students/two staff for checks) and local credentials without committing secrets; realm uses environment placeholders. Bootstrap staff by exact known issuer/subject from controlled CLI and guarded lab target, not by browser claims. Generate .env only when absent; do not overwrite local env/volumes/data. Keep all ports on 127.0.0.1; document Keycloak start-dev is lab-only and app logout is local-session logout, not global SSO logout.
- [x] Minimal Vietnamese account page offers real login, shows verified display name/role, offers CSRF-protected logout with accessible error/loading state. Never print CSRF in logs or add fake login fallback. Public home stays static; no global uncached identity lookup on every public source request.
- [x] Tests first: wrong/missing state, nonce, issuer/audience and callback replay denied; token rotates; role query/claim cannot elevate; wrong/missing CSRF/Origin denied; expired/unknown sessions; two accounts isolated; no auth-test application routes. Unit/integration may use signed test IdP only inside test process. Real Keycloak browser smoke must log in, inspect /api/me and DB/session role, log out, and prove old cookie invalid. Production build contains no fake IdP route.
- [x] Run targeted integration/auth E2E and existing public E2E, typecheck/lint/format/build. UI copy avoids internal technical jargon. No paid calls, no full corpus work or T04 implementation. Update T03 checkbox only with complete real evidence; if environment blocks runtime checks, leave partial and state precise missing evidence.

## Execution decisions

24/10/2026 evidence: core report records Task 1 (PostgreSQL 9/9). Task 2 real
Keycloak browser flow passed with two students/two staff on desktop/mobile;
unit 8/8, full public/auth E2E 6/6 and final logout-pending regression 2/2;
typecheck/lint/format/build passed. Fix round1 then passed unit8/8,
PostgreSQL/adapter20/20 and real Keycloak desktop1/1, plus typecheck/lint/format/build.
Final verification and operation notes are preserved in
`docs/operations/t03-lab.md`; reviewed implementation ends at commit `7253702`.
The original consumed-handshake/logout concern is fixed by migration
`001b-identity-claims` and proven by paused-exchange and both row-lock orderings;
all task bullets have now passed controller review. Final response corrections
passed adapter10/10 and real Keycloak desktop1/1, plus typecheck/lint/format/build.
Future modules are not implemented. No claim of global SSO logout is made.

Reuse current checkout/feature branch with no code changes pending (only pre-existing untracked .agents); do not relocate the user's app. Git writes and npm/Docker/browser operations may need approved escalation; Git Bash runtime previously failed here, so controller may generate SDD artifacts in PowerShell. No merge, push or public publish requested.
