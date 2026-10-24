import { createHmac, timingSafeEqual } from "node:crypto";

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
  )
    throw new Error("Unsafe authentication URL");
  return url;
}

export function readAuthConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig {
  const loopbackHttp = env.AUTH_ALLOW_LOOPBACK_HTTP === "true";
  const appUrl = validateEndpoint(env.APP_URL ?? "", { loopbackHttp });
  const issuer = validateEndpoint(env.OIDC_ISSUER ?? "", { loopbackHttp });
  if (
    appUrl.pathname !== "/" ||
    appUrl.search ||
    issuer.search ||
    (loopbackHttp && (!loopback(appUrl) || !loopback(issuer)))
  )
    throw new Error("Invalid authentication configuration");
  const clientId = env.OIDC_CLIENT_ID;
  const csrfSecret = env.AUTH_CSRF_SECRET;
  if (
    !clientId ||
    !/^[A-Za-z0-9._-]{1,200}$/.test(clientId) ||
    !csrfSecret ||
    csrfSecret.length < 32
  )
    throw new Error("Missing authentication configuration");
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
