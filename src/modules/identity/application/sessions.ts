import { randomUUID } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  assertValidNow,
  hashToken,
  isValidOpaqueToken,
} from "../domain/rules.ts";
import type { IdentityStore, IdentityUserProfile } from "../ports/store.ts";

export async function resolveSession(
  token: string,
  now: Date,
  store: IdentityStore,
): Promise<RequestContext | null> {
  assertValidNow(now);
  if (!isValidOpaqueToken(token)) return null;
  const sessionBindingHash = hashToken(token);
  const actor = await store.resolveSession(sessionBindingHash, now);
  return actor
    ? { actor, sessionBindingHash, requestId: randomUUID(), now }
    : null;
}

export async function verifySessionReadOnly(
  token: string,
  now: Date,
  store: IdentityStore,
): Promise<RequestContext | null> {
  assertValidNow(now);
  if (!isValidOpaqueToken(token)) return null;
  const sessionBindingHash = hashToken(token);
  const actor = await store.verifySessionReadOnly(sessionBindingHash, now);
  return actor
    ? { actor, sessionBindingHash, requestId: randomUUID(), now }
    : null;
}

export async function touchSessionNonBlocking(
  sessionBindingHash: string,
  now: Date,
  store: IdentityStore,
): Promise<void> {
  return store.touchSessionNonBlocking(sessionBindingHash, now);
}

export async function getCurrentUser(
  ctx: RequestContext,
  store: IdentityStore,
): Promise<IdentityUserProfile> {
  const user = await store.getCurrentUser(
    ctx.actor.id,
    ctx.sessionBindingHash,
    ctx.now,
  );
  if (!user) throw new Error("Unauthenticated");
  return user;
}

export async function revokeSession(
  token: string,
  store: IdentityStore,
): Promise<void> {
  if (!isValidOpaqueToken(token)) return;
  await store.revokeSessionByHash(hashToken(token));
}

export async function purgeExpiredSessions(
  now: Date,
  store: IdentityStore,
): Promise<number> {
  assertValidNow(now);
  return store.purgeExpiredSessions(now);
}
