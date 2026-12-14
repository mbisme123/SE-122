import { isAbsolute, join, resolve } from "node:path";
import { validateEndpoint } from "../../identity/public.ts";

export interface StudentStorageConfig {
  avatarStorageRoot: string;
  importStagingRoot: string;
}

export interface KeycloakProvisionerConfig {
  baseUrl: string;
  realm: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  loopbackHttp: boolean;
}

export function readStudentStorageConfig(
  env: Record<string, string | undefined> = process.env,
): StudentStorageConfig {
  const docRoot = env.DOCUMENT_STORAGE_ROOT?.trim();
  const avatarRoot =
    env.STUDENT_AVATAR_STORAGE_ROOT?.trim() ||
    (docRoot ? join(docRoot, "student-avatars") : "");
  const stagingRoot =
    env.STUDENT_IMPORT_STAGING_ROOT?.trim() ||
    (docRoot ? join(docRoot, "student-import-staging") : "");

  if (!avatarRoot || !isAbsolute(avatarRoot)) {
    throw new Error(
      "STUDENT_AVATAR_STORAGE_ROOT or DOCUMENT_STORAGE_ROOT must be an absolute path",
    );
  }
  if (!stagingRoot || !isAbsolute(stagingRoot)) {
    throw new Error(
      "STUDENT_IMPORT_STAGING_ROOT or DOCUMENT_STORAGE_ROOT must be an absolute path",
    );
  }
  return {
    avatarStorageRoot: resolve(avatarRoot),
    importStagingRoot: resolve(stagingRoot),
  };
}

export function readKeycloakTarget(
  env: Record<string, string | undefined> = process.env,
) {
  const loopbackHttp = env.AUTH_ALLOW_LOOPBACK_HTTP === "true";
  const baseUrl = (env.KEYCLOAK_ADMIN_BASE_URL ?? "http://127.0.0.1:8080")
    .trim()
    .replace(/\/+$/, "");
  const realm = (env.KEYCLOAK_REALM ?? "doan2-lab").trim();
  const issuer = (env.OIDC_ISSUER ?? `${baseUrl}/realms/${realm}`)
    .trim()
    .replace(/\/+$/, "");
  return { baseUrl, realm, issuer, loopbackHttp };
}

export function readKeycloakProvisionerConfig(
  env: Record<string, string | undefined> = process.env,
): KeycloakProvisionerConfig {
  const { baseUrl, realm, issuer, loopbackHttp } = readKeycloakTarget(env);

  validateEndpoint(baseUrl, { loopbackHttp });
  validateEndpoint(issuer, { loopbackHttp });

  if (!/^[A-Za-z0-9._-]{1,100}$/.test(realm)) {
    throw new Error("Invalid KEYCLOAK_REALM");
  }
  const clientId = (
    env.KEYCLOAK_PROVISIONER_CLIENT_ID ?? "doan2-student-provisioner"
  ).trim();
  const clientSecret = (env.KEYCLOAK_PROVISIONER_CLIENT_SECRET ?? "").trim();
  if (!clientId || !clientSecret || clientSecret.length < 16) {
    throw new Error("Keycloak provisioner client credentials are missing");
  }
  return {
    baseUrl,
    realm,
    issuer,
    clientId,
    clientSecret,
    loopbackHttp,
  };
}
