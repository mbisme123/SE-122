import {
  csrfToken,
  parseAuthConfig,
  validateEndpoint,
  validCsrf,
  type AuthConfig,
} from "../domain/rules.ts";

export type { AuthConfig };
export { csrfToken, parseAuthConfig, validateEndpoint, validCsrf };

export function readAuthConfig(
  env: Record<string, string | undefined> = process.env,
): AuthConfig {
  return parseAuthConfig(env);
}
