export {
  PENDING_TTL_MS,
  SESSION_TTL_MS,
  IDLE_TTL_MS,
  validateEndpoint,
  parseAuthConfig,
  csrfToken,
  validCsrf,
  hashToken,
  generateOpaqueToken,
  isValidOpaqueToken,
  hasPermission,
  requirePermission,
  requireRole,
  type AuthConfig,
} from "./domain/rules.ts";

export {
  OidcDependencyError,
  isOidcDependencyError,
  type OidcProvider,
} from "./ports/oidc.ts";
export type {
  IdentityStore,
  IdentitySessionActor,
  IdentityUserProfile,
  CompleteAuthenticationStatus,
} from "./ports/store.ts";

export {
  beginAuthentication,
  consumeAuthentication,
  completeAuthentication,
} from "./application/authentication.ts";
export {
  resolveSession,
  verifySessionReadOnly,
  touchSessionNonBlocking,
  getCurrentUser,
  revokeSession,
  purgeExpiredSessions,
} from "./application/sessions.ts";
