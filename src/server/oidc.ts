import * as oidc from "openid-client";
import type { OidcRequest, VerifiedIdentity } from "../contracts/identity.ts";
import { type AuthConfig, validateEndpoint } from "./auth-config.ts";

export class OidcDependencyError extends Error {}

export function isOidcDependencyError(error: unknown): boolean {
  return (
    error instanceof OidcDependencyError ||
    (error instanceof Error &&
      error.cause !== undefined &&
      isOidcDependencyError(error.cause))
  );
}

async function discover(config: AuthConfig): Promise<oidc.Configuration> {
  const client = await oidc.discovery(
    config.issuer,
    config.clientId,
    { id_token_signed_response_alg: "RS256" },
    oidc.None(),
    {
      execute: config.loopbackHttp
        ? [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks]
        : [oidc.enableNonRepudiationChecks],
      [oidc.customFetch]: async (url, options) => {
        validateEndpoint(String(url), config);
        const body =
          options.body instanceof Uint8Array
            ? new Uint8Array(options.body).buffer
            : options.body;
        const response = await fetch(url, {
          ...options,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        }).catch(() => {
          throw new OidcDependencyError("Identity provider unavailable");
        });
        if (response.status >= 500 || response.status === 429)
          throw new OidcDependencyError("Identity provider unavailable");
        return response;
      },
      timeout: 10,
    },
  );
  const metadata = client.serverMetadata();
  for (const key of [
    "issuer",
    "authorization_endpoint",
    "token_endpoint",
    "jwks_uri",
  ] as const) {
    const value = metadata[key];
    if (typeof value !== "string")
      throw new Error("Incomplete identity provider");
    validateEndpoint(value, config);
  }
  return client;
}

export async function authorizationRequest(
  config: AuthConfig,
): Promise<{ request: OidcRequest; url: URL }> {
  const client = await discover(config);
  const request = {
    state: oidc.randomState(),
    nonce: oidc.randomNonce(),
    codeVerifier: oidc.randomPKCECodeVerifier(),
  };
  const url = oidc.buildAuthorizationUrl(client, {
    redirect_uri: config.callbackUrl,
    scope: "openid profile",
    response_type: "code",
    prompt: "login",
    state: request.state,
    nonce: request.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(request.codeVerifier),
    code_challenge_method: "S256",
  });
  return { request, url };
}

export async function verifyCallback(
  config: AuthConfig,
  callback: URL,
  request: OidcRequest,
): Promise<VerifiedIdentity> {
  if (
    callback.origin + callback.pathname !== config.callbackUrl ||
    callback.searchParams.getAll("state").length !== 1 ||
    callback.searchParams.get("state") !== request.state
  )
    throw new Error("Invalid callback");
  const client = await discover(config);
  const tokens = await oidc.authorizationCodeGrant(client, callback, {
    expectedState: request.state,
    expectedNonce: request.nonce,
    pkceCodeVerifier: request.codeVerifier,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (
    !tokens.id_token ||
    !claims ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    claims.sub.length > 255
  )
    throw new Error("Invalid identity");
  const name =
    typeof claims.name === "string" ? claims.name.trim().slice(0, 200) : "";
  return {
    issuer: claims.iss,
    subject: claims.sub,
    displayName: name || "Tài khoản nghiên cứu",
  };
}
