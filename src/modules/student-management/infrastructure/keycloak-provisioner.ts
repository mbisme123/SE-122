import { pbkdf2Sync, randomBytes } from "node:crypto";
import { StudentManagementError } from "../domain/errors.ts";
import type {
  CreateProvisionedStudentUserInput,
  KeycloakProvisioner,
  KeycloakUserRecord,
} from "../ports/keycloak.ts";
import type { KeycloakProvisionerConfig } from "./config.ts";

const PBKDF2_ITERATIONS = 210_000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_DIGEST = "sha256";
const REQUEST_TIMEOUT_MS = 10_000;

type KeycloakRawUser = {
  id?: string;
  username?: string;
  email?: string;
  enabled?: boolean;
  attributes?: Record<string, string[]>;
};

function mapRawUser(raw: KeycloakRawUser): KeycloakUserRecord | null {
  if (!raw.id || !raw.username) return null;
  return {
    id: raw.id,
    username: raw.username,
    email: raw.email ?? null,
    ...(typeof raw.enabled === "boolean" ? { enabled: raw.enabled } : {}),
    attributes: raw.attributes ?? {},
  };
}

export function buildKeycloakPbkdf2PasswordCredential(password: string): {
  type: "password";
  credentialData: string;
  secretData: string;
} {
  const salt = randomBytes(16);
  const derived = pbkdf2Sync(
    password,
    salt,
    PBKDF2_ITERATIONS,
    PBKDF2_KEYLEN,
    PBKDF2_DIGEST,
  );
  return {
    type: "password",
    credentialData: JSON.stringify({
      hashIterations: PBKDF2_ITERATIONS,
      algorithm: "pbkdf2-sha256",
      additionalParameters: {},
    }),
    secretData: JSON.stringify({
      value: derived.toString("base64"),
      salt: salt.toString("base64"),
      additionalParameters: {},
    }),
  };
}

export function createKeycloakProvisioner(
  config: KeycloakProvisionerConfig,
): KeycloakProvisioner {
  let cachedToken: { token: string; expiresAtMs: number } | null = null;

  async function getAccessToken(): Promise<string> {
    const nowMs = Date.now();
    if (cachedToken && cachedToken.expiresAtMs - 15_000 > nowMs) {
      return cachedToken.token;
    }

    let response: Response;
    try {
      response = await fetch(
        `${config.baseUrl}/realms/${encodeURIComponent(config.realm)}/protocol/openid-connect/token`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: "client_credentials",
          }),
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
    } catch {
      throw new StudentManagementError(
        "KEYCLOAK_UNAVAILABLE",
        "Không thể kết nối máy chủ định danh Keycloak.",
      );
    }

    if (!response.ok) {
      throw new StudentManagementError(
        "KEYCLOAK_UNAVAILABLE",
        "Không thể xác thực dịch vụ cấp tài khoản Keycloak.",
      );
    }

    const payload = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!payload.access_token) {
      throw new StudentManagementError(
        "KEYCLOAK_UNAVAILABLE",
        "Phản hồi token Keycloak không hợp lệ.",
      );
    }
    const expiresInSec =
      typeof payload.expires_in === "number" && payload.expires_in > 30
        ? payload.expires_in
        : 60;
    cachedToken = {
      token: payload.access_token,
      expiresAtMs: nowMs + expiresInSec * 1000,
    };
    return payload.access_token;
  }

  async function adminFetch(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const token = await getAccessToken();
    try {
      const response = await fetch(
        `${config.baseUrl}/admin/realms/${encodeURIComponent(config.realm)}${path}`,
        {
          ...init,
          headers: {
            ...(init.headers ?? {}),
            Authorization: `Bearer ${token}`,
          },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (response.status === 401) {
        cachedToken = null;
      }
      return response;
    } catch {
      throw new StudentManagementError(
        "KEYCLOAK_UNAVAILABLE",
        "Mất kết nối tới Keycloak Admin API.",
      );
    }
  }

  return {
    issuer: config.issuer,

    async findUserById(subject: string): Promise<KeycloakUserRecord | null> {
      const res = await adminFetch(`/users/${encodeURIComponent(subject)}`);
      if (res.status === 404) return null;
      if (!res.ok) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      const raw = (await res.json()) as KeycloakRawUser;
      return mapRawUser(raw);
    },

    async findUserByEmailOrUsername(
      emailNormalized: string,
    ): Promise<KeycloakUserRecord | null> {
      const [byEmailRes, byUsernameRes] = await Promise.all([
        adminFetch(
          `/users?email=${encodeURIComponent(emailNormalized)}&exact=true`,
        ),
        adminFetch(
          `/users?username=${encodeURIComponent(emailNormalized)}&exact=true`,
        ),
      ]);
      if (!byEmailRes.ok || !byUsernameRes.ok) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      const emailRows = (await byEmailRes.json()) as KeycloakRawUser[];
      const usernameRows = (await byUsernameRes.json()) as KeycloakRawUser[];
      const first = emailRows[0] ?? usernameRows[0];
      return first ? mapRawUser(first) : null;
    },

    async createStudentUser(
      input: CreateProvisionedStudentUserInput,
    ): Promise<{ subject: string }> {
      const credential = buildKeycloakPbkdf2PasswordCredential(
        input.temporaryPassword,
      );
      const res = await adminFetch("/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: input.emailNormalized,
          email: input.emailNormalized,
          emailVerified: true,
          enabled: input.role !== "teacher",
          firstName: input.firstName,
          lastName: input.lastName,
          requiredActions: ["UPDATE_PASSWORD"],
          attributes: {
            doan2_t23_student_id: [input.studentId],
            doan2_t23_operation_id: [input.operationId],
          },
          credentials: [credential],
        }),
      });
      if (res.status === 409) {
        throw new StudentManagementError(
          "EMAIL_CONFLICT",
          "Email đã tồn tại trên Keycloak.",
        );
      }
      if (!res.ok) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      const location = res.headers.get("location") ?? "";
      const subject = location.split("/").pop()?.trim() ?? "";
      if (subject) {
        return { subject };
      }
      const lookedUp = await this.findUserByEmailOrUsername(
        input.emailNormalized,
      );
      if (
        !lookedUp ||
        !lookedUp.attributes.doan2_t23_student_id?.includes(input.studentId) ||
        !lookedUp.attributes.doan2_t23_operation_id?.includes(input.operationId)
      ) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      return { subject: lookedUp.id };
    },

    async ensureAdmissionRoleAssigned(
      subject,
      role = "student",
    ): Promise<void> {
      const currentRes = await adminFetch(
        `/users/${encodeURIComponent(subject)}/role-mappings/realm`,
      );
      if (!currentRes.ok) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      const currentRoles = (await currentRes.json()) as Array<{
        id: string;
        name: string;
      }>;
      if (!currentRoles.some((current) => current.name === role)) {
        const availRes = await adminFetch(
          `/users/${encodeURIComponent(subject)}/role-mappings/realm/available`,
        );
        if (!availRes.ok)
          throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
        const availRoles = (await availRes.json()) as Array<{
          id: string;
          name: string;
        }>;
        const assignment = availRoles.find(
          (available) => available.name === role,
        );
        if (!assignment)
          throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
        const assignRes = await adminFetch(
          `/users/${encodeURIComponent(subject)}/role-mappings/realm`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify([assignment]),
          },
        );
        if (!assignRes.ok)
          throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      if (role === "teacher") {
        const enabled = await adminFetch(
          `/users/${encodeURIComponent(subject)}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: true }),
          },
        );
        if (!enabled.ok)
          throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
    },

    async disableUser(subject: string): Promise<"disabled" | "not_found"> {
      const res = await adminFetch(`/users/${encodeURIComponent(subject)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      if (res.status === 404) return "not_found";
      if (!res.ok) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      return "disabled";
    },

    async logoutUserSessions(
      subject: string,
    ): Promise<"revoked" | "not_found"> {
      const res = await adminFetch(
        `/users/${encodeURIComponent(subject)}/logout`,
        { method: "POST" },
      );
      if (res.status === 404) return "not_found";
      if (!res.ok) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
      return "revoked";
    },
  };
}
