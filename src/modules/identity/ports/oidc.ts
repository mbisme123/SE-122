import type {
  OidcRequest,
  VerifiedIdentity,
} from "../../../contracts/identity.ts";
import type { AuthConfig } from "../domain/rules.ts";

export class OidcDependencyError extends Error {}

export function isOidcDependencyError(error: unknown): boolean {
  return (
    error instanceof OidcDependencyError ||
    (error instanceof Error &&
      error.cause !== undefined &&
      isOidcDependencyError(error.cause))
  );
}

export type OidcProvider = {
  authorizationRequest(
    config: AuthConfig,
  ): Promise<{ request: OidcRequest; url: URL }>;
  verifyCallback(
    config: AuthConfig,
    callback: URL,
    request: OidcRequest,
  ): Promise<VerifiedIdentity>;
};
