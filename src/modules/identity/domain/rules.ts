import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type {
  OidcRequest,
  Permission,
  RequestContext,
  Role,
  VerifiedIdentity,
} from "../../../contracts/identity.ts";

export const PENDING_TTL_MS = 5 * 60_000;
export const SESSION_TTL_MS = 8 * 60 * 60_000;
export const IDLE_TTL_MS = 30 * 60_000;
export const TOUCH_TIMEOUT_MS = 500;

export interface AuthConfig {
  appUrl: URL;
  issuer: URL;
  clientId: string;
  callbackUrl: string;
  loopbackHttp: boolean;
  csrfSecret: string;
}

const loopback = (url: URL) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

export function validateEndpoint(
  value: string,
  config: Pick<AuthConfig, "loopbackHttp">,
): URL {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(config.loopbackHttp && url.protocol === "http:" && loopback(url)))
  ) {
    throw new Error("Unsafe authentication URL");
  }
  return url;
}

export function parseAuthConfig(
  env: Record<string, string | undefined>,
): AuthConfig {
  const loopbackHttp = env.AUTH_ALLOW_LOOPBACK_HTTP === "true";
  const appUrl = validateEndpoint(env.APP_URL ?? "", { loopbackHttp });
  const issuer = validateEndpoint(env.OIDC_ISSUER ?? "", { loopbackHttp });
  if (
    appUrl.pathname !== "/" ||
    appUrl.search ||
    issuer.search ||
    (loopbackHttp && (!loopback(appUrl) || !loopback(issuer)))
  ) {
    throw new Error("Invalid authentication configuration");
  }
  const clientId = env.OIDC_CLIENT_ID;
  const csrfSecret = env.AUTH_CSRF_SECRET;
  if (
    !clientId ||
    !/^[A-Za-z0-9._-]{1,200}$/.test(clientId) ||
    !csrfSecret ||
    csrfSecret.length < 32
  ) {
    throw new Error("Missing authentication configuration");
  }
  return {
    appUrl,
    issuer,
    clientId,
    callbackUrl: new URL("/auth/callback", appUrl).href,
    loopbackHttp,
    csrfSecret,
  };
}

export function csrfToken(binding: string, config: AuthConfig): string {
  return createHmac("sha256", config.csrfSecret)
    .update(`logout:${binding}`)
    .digest("base64url");
}

export function validCsrf(
  binding: string,
  value: string,
  config: AuthConfig,
): boolean {
  const expected = csrfToken(binding, config);
  return (
    /^[A-Za-z0-9_-]{43}$/.test(value) &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(value))
  );
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isValidOpaqueToken(token: string): boolean {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

export function assertValidNow(now: Date): void {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error("Invalid time");
  }
}

export function hasValidText(value: string, max: number): boolean {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    !value.includes("\0")
  );
}

export function assertValidOidcRequest(request: OidcRequest): void {
  if (
    !request ||
    !hasValidText(request.state, 512) ||
    !hasValidText(request.nonce, 512) ||
    typeof request.codeVerifier !== "string" ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(request.codeVerifier)
  ) {
    throw new Error("Invalid OIDC request");
  }
}

export function assertValidVerifiedIdentity(identity: VerifiedIdentity): void {
  if (
    !identity ||
    !hasValidText(identity.issuer, 2048) ||
    !hasValidText(identity.subject, 255) ||
    !hasValidText(identity.displayName, 200)
  ) {
    throw new Error("Invalid identity");
  }
}

export function requireRole(ctx: RequestContext, role: Role): void {
  if (ctx.actor.role !== role) {
    throw new Error("Forbidden");
  }
}

export function hasPermission(
  ctx: RequestContext,
  permission: Permission,
): boolean {
  return Boolean(ctx.actor.permissions?.includes(permission));
}

export function requirePermission(
  ctx: RequestContext,
  permission: Permission,
): void {
  if (!hasPermission(ctx, permission)) {
    throw new Error("Forbidden");
  }
}
