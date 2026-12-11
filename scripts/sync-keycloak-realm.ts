import { validateEndpoint } from "../src/modules/identity/public.ts";

export interface SyncKeycloakConfig {
  baseUrl: string;
  realm: string;
  adminUsername: string;
  adminPassword: string;
  provisionerClientId: string;
  provisionerClientSecret: string;
}

export function readSyncKeycloakConfig(
  env: Record<string, string | undefined> = process.env,
): SyncKeycloakConfig {
  const loopbackHttp = env.AUTH_ALLOW_LOOPBACK_HTTP === "true";
  const baseUrl = (
    env.KEYCLOAK_ADMIN_BASE_URL ?? "http://127.0.0.1:8080"
  ).replace(/\/+$/, "");
  validateEndpoint(baseUrl, { loopbackHttp });
  const realm = env.KEYCLOAK_REALM ?? "doan2-lab";
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(realm)) {
    throw new Error("Invalid KEYCLOAK_REALM");
  }
  const adminPassword = env.KEYCLOAK_ADMIN_PASSWORD ?? "";
  if (!adminPassword) {
    throw new Error("KEYCLOAK_ADMIN_PASSWORD is required");
  }
  const provisionerClientId =
    env.KEYCLOAK_PROVISIONER_CLIENT_ID ?? "doan2-student-provisioner";
  const provisionerClientSecret = env.KEYCLOAK_PROVISIONER_CLIENT_SECRET ?? "";
  if (!provisionerClientSecret || provisionerClientSecret.length < 32) {
    throw new Error("KEYCLOAK_PROVISIONER_CLIENT_SECRET is required");
  }
  return {
    baseUrl,
    realm,
    adminUsername: env.KEYCLOAK_ADMIN_USERNAME ?? "lab-admin",
    adminPassword,
    provisionerClientId,
    provisionerClientSecret,
  };
}

async function fetchJson<T>(
  url: string,
  init: RequestInit,
  label: string,
): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Keycloak ${label} failed (${response.status}): ${body.slice(0, 300)}`,
    );
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}

export async function syncKeycloakRealm(
  config: SyncKeycloakConfig,
): Promise<void> {
  const tokenRes = await fetchJson<{ access_token: string }>(
    `${config.baseUrl}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: "admin-cli",
        grant_type: "password",
        username: config.adminUsername,
        password: config.adminPassword,
      }),
    },
    "master token",
  );
  const headers = {
    Authorization: `Bearer ${tokenRes.access_token}`,
    "Content-Type": "application/json",
  };

  // 1. Update realm policy & login settings
  const currentRealm = await fetchJson<Record<string, unknown>>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}`,
    { headers },
    "read realm",
  );
  await fetchJson<void>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify({
        ...currentRealm,
        loginWithEmailAllowed: true,
        duplicateEmailsAllowed: false,
        passwordPolicy: "length(8)",
      }),
    },
    "update realm",
  );

  // 2. Ensure VERIFY_PROFILE is disabled and UPDATE_PASSWORD is enabled
  for (const [alias, enabled] of [
    ["VERIFY_PROFILE", false],
    ["UPDATE_PASSWORD", true],
  ] as const) {
    const action = await fetchJson<Record<string, unknown>>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/authentication/required-actions/${alias}`,
      { headers },
      `read required-action ${alias}`,
    );
    await fetchJson<void>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/authentication/required-actions/${alias}`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ ...action, enabled, defaultAction: false }),
      },
      `update required-action ${alias}`,
    );
  }

  // 2b. Ensure T23 reconciliation attributes are declared in User Profile (admin-only)
  const userProfile = await fetchJson<{
    attributes?: Array<Record<string, unknown>>;
    groups?: Array<Record<string, unknown>>;
    unmanagedAttributePolicy?: string;
  }>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/users/profile`,
    { headers },
    "read user profile",
  );
  const existingAttrs = userProfile.attributes ?? [];
  const t23Attrs = [
    {
      name: "doan2_t23_student_id",
      displayName: "T23 Student ID",
      validations: { length: { max: 64 } },
      permissions: { view: ["admin"], edit: ["admin"] },
      multivalued: false,
    },
    {
      name: "doan2_t23_operation_id",
      displayName: "T23 Provisioning Operation ID",
      validations: { length: { max: 64 } },
      permissions: { view: ["admin"], edit: ["admin"] },
      multivalued: false,
    },
  ];
  const mergedAttrs = [
    ...existingAttrs.filter(
      (a) =>
        a.name !== "doan2_t23_student_id" &&
        a.name !== "doan2_t23_operation_id",
    ),
    ...t23Attrs,
  ];
  await fetchJson<unknown>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/users/profile`,
    {
      method: "PUT",
      headers,
      body: JSON.stringify({ ...userProfile, attributes: mergedAttrs }),
    },
    "update user profile",
  );

  // 3. Ensure 'student' realm role exists
  const roleRes = await fetch(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/roles/student`,
    { headers, signal: AbortSignal.timeout(10_000) },
  );
  if (roleRes.status === 404) {
    await fetchJson<void>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/roles`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "student",
          description: "Học sinh THPT trong môi trường lab T23",
        }),
      },
      "create student role",
    );
  } else if (!roleRes.ok) {
    throw new Error(`Keycloak read student role failed (${roleRes.status})`);
  }

  // 4. Upsert confidential service-account client doan2-student-provisioner
  const clients = await fetchJson<Array<{ id: string; clientId: string }>>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients?clientId=${encodeURIComponent(config.provisionerClientId)}`,
    { headers },
    "lookup provisioner client",
  );
  const clientPayload = {
    clientId: config.provisionerClientId,
    enabled: true,
    protocol: "openid-connect",
    publicClient: false,
    standardFlowEnabled: false,
    directAccessGrantsEnabled: false,
    implicitFlowEnabled: false,
    serviceAccountsEnabled: true,
    secret: config.provisionerClientSecret,
  };
  let provisionerId = clients.find(
    (c) => c.clientId === config.provisionerClientId,
  )?.id;
  if (provisionerId) {
    await fetchJson<void>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients/${provisionerId}`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ ...clientPayload, id: provisionerId }),
      },
      "update provisioner client",
    );
  } else {
    await fetchJson<void>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(clientPayload),
      },
      "create provisioner client",
    );
    const created = await fetchJson<Array<{ id: string; clientId: string }>>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients?clientId=${encodeURIComponent(config.provisionerClientId)}`,
      { headers },
      "reload provisioner client",
    );
    provisionerId = created.find(
      (c) => c.clientId === config.provisionerClientId,
    )?.id;
  }
  if (!provisionerId) {
    throw new Error("Unable to resolve provisioner client id");
  }

  // 5. Grant ONLY realm-management:manage-users to service-account user
  const saUser = await fetchJson<{ id: string }>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients/${provisionerId}/service-account-user`,
    { headers },
    "read service account user",
  );
  const realmMgmtClients = await fetchJson<
    Array<{ id: string; clientId: string }>
  >(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients?clientId=realm-management`,
    { headers },
    "lookup realm-management client",
  );
  const realmMgmtId = realmMgmtClients.find(
    (c) => c.clientId === "realm-management",
  )?.id;
  if (!realmMgmtId) {
    throw new Error("Missing realm-management client");
  }
  const availableRoles = await fetchJson<Array<{ id: string; name: string }>>(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/clients/${realmMgmtId}/roles`,
    { headers },
    "list realm-management roles",
  );
  const manageUsersRole = availableRoles.find((r) => r.name === "manage-users");
  if (!manageUsersRole) {
    throw new Error("Missing manage-users role in realm-management");
  }
  const currentClientRoles = await fetchJson<
    Array<{ id: string; name: string }>
  >(
    `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/users/${saUser.id}/role-mappings/clients/${realmMgmtId}`,
    { headers },
    "read service account client roles",
  );
  const extraRoles = currentClientRoles.filter(
    (r) => r.name !== "manage-users",
  );
  if (extraRoles.length) {
    await fetchJson<void>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/users/${saUser.id}/role-mappings/clients/${realmMgmtId}`,
      {
        method: "DELETE",
        headers,
        body: JSON.stringify(extraRoles),
      },
      "remove extra service account roles",
    );
  }
  if (!currentClientRoles.some((r) => r.name === "manage-users")) {
    await fetchJson<void>(
      `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}/users/${saUser.id}/role-mappings/clients/${realmMgmtId}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify([manageUsersRole]),
      },
      "assign manage-users role",
    );
  }
}

if (import.meta.main) {
  try {
    const config = readSyncKeycloakConfig(process.env);
    await syncKeycloakRealm(config);
    console.log(
      `Keycloak realm '${config.realm}' synchronized with T23 password policy and least-privilege provisioner.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Keycloak realm sync failed",
    );
    process.exitCode = 1;
  }
}
