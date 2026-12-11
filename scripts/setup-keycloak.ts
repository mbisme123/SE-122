import { appendFile, readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { Client, escapeLiteral } from "pg";
import { validateLabUrls } from "./provision-lab.ts";

export async function setupKeycloak(envOnly = false): Promise<void> {
  const adminUrl = process.env.MIGRATION_DATABASE_URL ?? "";
  if (!envOnly)
    validateLabUrls(adminUrl, process.env.DATABASE_URL ?? "", "doan2_lab");
  const current = await readFile(".env", "utf8");
  const defaults: Record<string, string> = {
    APP_URL: "http://127.0.0.1:3000",
    OIDC_ISSUER: "http://127.0.0.1:8080/realms/doan2-lab",
    OIDC_CLIENT_ID: "doan2-web",
    AUTH_ALLOW_LOOPBACK_HTTP: "true",
    KEYCLOAK_ADMIN_BASE_URL: "http://127.0.0.1:8080",
    KEYCLOAK_REALM: "doan2-lab",
    KEYCLOAK_PROVISIONER_CLIENT_ID: "doan2-student-provisioner",
  };
  for (const name of [
    "AUTH_CSRF_SECRET",
    "KEYCLOAK_DB_PASSWORD",
    "KEYCLOAK_ADMIN_PASSWORD",
    "KEYCLOAK_PROVISIONER_CLIENT_SECRET",
    "LAB_STUDENT1_PASSWORD",
    "LAB_STUDENT2_PASSWORD",
    "LAB_STAFF1_PASSWORD",
    "LAB_STAFF2_PASSWORD",
  ])
    defaults[name] = randomBytes(32).toString("hex");
  let addition = "";
  for (const [key, value] of Object.entries(defaults)) {
    if (!new RegExp(`^${key}=`, "m").test(current)) {
      addition += `${key}=${value}\n`;
      process.env[key] = value;
    }
  }
  if (addition)
    await appendFile(
      ".env",
      `\n# Local Keycloak lab (generated; keep private)\n${addition}`,
    );
  if (envOnly) return;
  const password = process.env.KEYCLOAK_DB_PASSWORD;
  if (!password || !/^[a-f0-9]{64}$/.test(password))
    throw new Error("Use a generated Keycloak database password");
  const client = new Client({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(207619, 4)");
    const role = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = 'doan2_keycloak'",
    );
    if (!role.rowCount)
      await client.query(
        `CREATE ROLE doan2_keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${escapeLiteral(password)}`,
      );
    const unsafe = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = 'doan2_keycloak' AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) UNION ALL SELECT 1 FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = 'doan2_keycloak')",
    );
    if (unsafe.rowCount)
      throw new Error("Existing Keycloak role has unsafe privileges");
    const db = await client.query(
      "SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = 'doan2_keycloak'",
    );
    if (!db.rowCount)
      await client.query("CREATE DATABASE doan2_keycloak OWNER doan2_keycloak");
    else if (db.rows[0].owner !== "doan2_keycloak")
      throw new Error("Existing Keycloak database has an unexpected owner");
    await client.query(
      "REVOKE CONNECT ON DATABASE doan2_keycloak FROM PUBLIC, doan2_app",
    );
    await client.query(
      "GRANT CONNECT ON DATABASE doan2_keycloak TO doan2_keycloak",
    );
    await client.query(
      "REVOKE CONNECT ON DATABASE doan2_lab, doan2_identity_test FROM PUBLIC, doan2_keycloak",
    );
    await client.query(
      "GRANT CONNECT ON DATABASE doan2_lab, doan2_identity_test TO doan2_app",
    );
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length && !(args.length === 1 && args[0] === "--env-only"))
      throw new Error("Invalid setup arguments");
    await setupKeycloak(args[0] === "--env-only");
    console.log("Local Keycloak setup ready; existing secrets preserved");
  } catch {
    console.error(
      "Keycloak setup failed; verify guarded lab URLs and local configuration",
    );
    process.exitCode = 1;
  }
}
