import "server-only";
import type {
  OidcRequest,
  RequestContext,
  VerifiedIdentity,
} from "../../contracts/identity.ts";
import {
  readAuthConfig,
  type AuthConfig,
} from "../../modules/identity/infrastructure/auth-config.ts";
import {
  authorizationRequest,
  isOidcDependencyError,
  OidcDependencyError,
  verifyCallback,
} from "../../modules/identity/infrastructure/oidc.ts";
import { createPostgresIdentityStore } from "../../modules/identity/infrastructure/postgres.ts";
import {
  beginAuthentication as beginAuthenticationUseCase,
  completeAuthentication as completeAuthenticationUseCase,
  consumeAuthentication as consumeAuthenticationUseCase,
  csrfToken,
  getCurrentUser as getCurrentUserUseCase,
  hasPermission,
  purgeExpiredSessions as purgeExpiredSessionsUseCase,
  requirePermission,
  requireRole,
  resolveSession as resolveSessionUseCase,
  revokeSession as revokeSessionUseCase,
  touchSessionNonBlocking as touchSessionNonBlockingUseCase,
  validateEndpoint,
  validCsrf,
  verifySessionReadOnly as verifySessionReadOnlyUseCase,
  type IdentityUserProfile,
} from "../../modules/identity/public.ts";
import { getPool } from "../db/pool.ts";

const defaultStore = createPostgresIdentityStore(() => getPool());

export type { AuthConfig, IdentityUserProfile };
export {
  authorizationRequest,
  csrfToken,
  hasPermission,
  isOidcDependencyError,
  OidcDependencyError,
  readAuthConfig,
  requirePermission,
  requireRole,
  validateEndpoint,
  validCsrf,
  verifyCallback,
};

export async function beginAuthentication(
  request: OidcRequest,
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  return beginAuthenticationUseCase(request, now, defaultStore);
}

export async function consumeAuthentication(
  token: string,
  now: Date,
): Promise<OidcRequest | null> {
  return consumeAuthenticationUseCase(token, now, defaultStore);
}

export async function completeAuthentication(
  pendingToken: string,
  identity: VerifiedIdentity,
  now: Date,
): Promise<{ token: string; expiresAt: Date }> {
  return completeAuthenticationUseCase(
    pendingToken,
    identity,
    now,
    defaultStore,
  );
}

export async function resolveSession(
  token: string,
  now: Date,
): Promise<RequestContext | null> {
  return resolveSessionUseCase(token, now, defaultStore);
}

export async function verifySessionReadOnly(
  token: string,
  now: Date,
): Promise<RequestContext | null> {
  return verifySessionReadOnlyUseCase(token, now, defaultStore);
}

export async function touchSessionNonBlocking(
  sessionBindingHash: string,
  now: Date,
): Promise<void> {
  return touchSessionNonBlockingUseCase(sessionBindingHash, now, defaultStore);
}

export async function getCurrentUser(
  ctx: RequestContext,
): Promise<IdentityUserProfile> {
  return getCurrentUserUseCase(ctx, defaultStore);
}

export async function revokeSession(token: string): Promise<void> {
  return revokeSessionUseCase(token, defaultStore);
}

export async function purgeExpiredSessions(now: Date): Promise<number> {
  return purgeExpiredSessionsUseCase(now, defaultStore);
}
