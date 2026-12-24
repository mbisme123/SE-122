import { defineConfig, devices } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { validateLabUrls } from "./scripts/provision-lab.ts";

process.loadEnvFile(".env");
const port = Number(process.env.DOAN2_E2E_PORT ?? 3000);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Invalid DOAN2_E2E_PORT");
const appUrl = `http://127.0.0.1:${port}`;
if (!process.env.TEST_DATABASE_URL || !process.env.TEST_MIGRATION_DATABASE_URL)
  throw new Error("Dedicated test database URLs are required for E2E");
validateLabUrls(
  process.env.TEST_MIGRATION_DATABASE_URL,
  process.env.TEST_DATABASE_URL,
  "doan2_identity_test",
);
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.MIGRATION_DATABASE_URL = process.env.TEST_MIGRATION_DATABASE_URL;

if (
  !process.env.DOAN2_E2E_STORAGE_ROOT &&
  !process.env.DOAN2_E2E_STORAGE_TOKEN
) {
  const token = randomUUID();
  const root = mkdtempSync(join(realpathSync(tmpdir()), "doan2-e2e-"));
  writeFileSync(join(root, ".doan2-e2e-owner"), token, { flag: "wx" });
  process.env.DOAN2_E2E_STORAGE_ROOT = root;
  process.env.DOAN2_E2E_STORAGE_TOKEN = token;
}
const root = process.env.DOAN2_E2E_STORAGE_ROOT;
const token = process.env.DOAN2_E2E_STORAGE_TOKEN;
if (
  !root ||
  !token ||
  !isAbsolute(root) ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    token,
  )
)
  throw new Error("Invalid E2E storage ownership");
const resolvedRoot = realpathSync(root);
if (
  dirname(resolvedRoot).toLowerCase() !==
    realpathSync(tmpdir()).toLowerCase() ||
  !/^doan2-e2e-[a-z0-9]+$/i.test(basename(resolvedRoot)) ||
  readFileSync(join(resolvedRoot, ".doan2-e2e-owner"), "utf8") !== token
)
  throw new Error("Unsafe E2E storage root");
process.env.DOCUMENT_STORAGE_ROOT = resolvedRoot;
const collection = `doan2-e2e-${token}`;
if (
  process.env.DOAN2_E2E_COLLECTION &&
  process.env.DOAN2_E2E_COLLECTION !== collection
)
  throw new Error("Invalid E2E collection ownership");
process.env.DOAN2_E2E_COLLECTION = collection;
process.env.CHROMA_COLLECTION = collection;

const defenseProfile = process.env.DOAN2_DEFENSE_PROFILE?.trim() || "B0";
const isDefenseE2e =
  Boolean(process.env.DOAN2_E2E_DEFENSE_FIXTURE) ||
  defenseProfile === "B2" ||
  defenseProfile === "B3";

export default defineConfig({
  testDir: "./tests/e2e",
  testIgnore: isDefenseE2e ? undefined : ["**/defense-b2-b3.spec.ts"],
  fullyParallel: true,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  use: {
    baseURL: appUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    {
      name: "mobile",
      use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" },
    },
  ],
  webServer: [
    {
      command: "node tests/fixtures/embedding-service-cli.ts",
      url: "http://127.0.0.1:11435/health",
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npm run build && npm run start -- --port ${port}`,
      url: appUrl,
      reuseExistingServer: false,
      timeout: 120_000,
      // Intercept the configured OpenAI host inside the test server process only.
      env: {
        ...process.env,
        APP_URL: appUrl,
        DOAN2_E2E_PORT: String(port),
        OPENAI_BASE_URL: "https://api.shopaikey.com/v1",
        OPENAI_API_KEY: "fixture-key",
        OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
        OPENAI_GENERATION_MODEL: "gpt-6-luna",
        ACADEMIC_REFERENCE_AT: "2026-10-24T12:00:00+07:00",
        TICKET_DEFAULT_STAFF_USER_ID: "",
        TICKET_DEFAULT_STAFF_ISSUER:
          "https://tickets-e2e-default-staff.invalid",
        TICKET_DEFAULT_STAFF_SUBJECT: "default-staff",
        NODE_OPTIONS: `--require "${resolve("tests/fixtures/gemini-e2e-interceptor.cjs").replaceAll("\\", "/")}"`,
      },
    },
  ],
});
