import type {
  OidcRequest,
  Permission,
  Role,
  VerifiedIdentity,
} from "../../../contracts/identity.ts";

export type IdentitySessionActor = {
  id: string;
  role: Role;
  permissions?: readonly Permission[];
};

export type IdentityUserProfile = {
  id: string;
  displayName: string;
  role: Role;
};

export type CompleteAuthenticationStatus =
  "ok" | "invalid_claim" | "inactive_identity";

export type IdentityStore = {
  purgeExpiredSessions(now: Date): Promise<number>;
  insertPendingSession(params: {
    tokenHash: string;
    request: OidcRequest;
    createdAt: Date;
    expiresAt: Date;
  }): Promise<void>;
  consumePendingSession(
    tokenHash: string,
    now: Date,
  ): Promise<{ oidcRequest: OidcRequest; valid: boolean } | null>;
  completePendingAuthentication(params: {
    pendingHash: string;
    sessionHash: string;
    identity: VerifiedIdentity;
    now: Date;
    expiresAt: Date;
  }): Promise<CompleteAuthenticationStatus>;
  resolveSession(
    sessionBindingHash: string,
    now: Date,
  ): Promise<IdentitySessionActor | null>;
  verifySessionReadOnly(
    sessionBindingHash: string,
    now: Date,
  ): Promise<IdentitySessionActor | null>;
  touchSessionNonBlocking(sessionBindingHash: string, now: Date): Promise<void>;
  getCurrentUser(
    actorId: string,
    sessionBindingHash: string,
    now: Date,
  ): Promise<IdentityUserProfile | null>;
  revokeSessionByHash(tokenHash: string): Promise<void>;
};
