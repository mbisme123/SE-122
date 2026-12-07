import type {
  OidcRequest,
  VerifiedIdentity,
} from "../../../contracts/identity.ts";
import {
  assertValidNow,
  assertValidOidcRequest,
  assertValidVerifiedIdentity,
  generateOpaqueToken,
  hashToken,
  isValidOpaqueToken,
  PENDING_TTL_MS,
  SESSION_TTL_MS,
} from "../domain/rules.ts";
import type { IdentityStore } from "../ports/store.ts";

export async function beginAuthentication(
  request: OidcRequest,
  now: Date,
  store: IdentityStore,
): Promise<{ token: string; expiresAt: Date }> {
  assertValidNow(now);
  assertValidOidcRequest(request);
  const token = generateOpaqueToken();
  const expiresAt = new Date(now.getTime() + PENDING_TTL_MS);
  await store.purgeExpiredSessions(now);
  await store.insertPendingSession({
    tokenHash: hashToken(token),
    request: {
      state: request.state,
      nonce: request.nonce,
      codeVerifier: request.codeVerifier,
    },
    createdAt: now,
    expiresAt,
  });
  return { token, expiresAt };
}

export async function consumeAuthentication(
  token: string,
  now: Date,
  store: IdentityStore,
): Promise<OidcRequest | null> {
  assertValidNow(now);
  if (!isValidOpaqueToken(token)) return null;
  const row = await store.consumePendingSession(hashToken(token), now);
  return row?.valid ? row.oidcRequest : null;
}

// The OIDC adapter must verify issuer, subject, nonce and PKCE before calling this.
export async function completeAuthentication(
  pendingToken: string,
  identity: VerifiedIdentity,
  now: Date,
  store: IdentityStore,
): Promise<{ token: string; expiresAt: Date }> {
  assertValidNow(now);
  if (!isValidOpaqueToken(pendingToken)) {
    throw new Error("Invalid authentication claim");
  }
  assertValidVerifiedIdentity(identity);
  const token = generateOpaqueToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  const outcome = await store.completePendingAuthentication({
    pendingHash: hashToken(pendingToken),
    sessionHash: hashToken(token),
    identity,
    now,
    expiresAt,
  });
  if (outcome === "invalid_claim") {
    throw new Error("Invalid authentication claim");
  }
  if (outcome === "inactive_identity") {
    throw new Error("Inactive identity");
  }
  return { token, expiresAt };
}
