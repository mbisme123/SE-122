import { processPendingKeycloakDeactivations } from "./composition/student-management.ts";

const SWEEP_INTERVAL_MS = 30_000;
let started = false;

export function startKeycloakDeactivationMaintenance(): void {
  if (
    started ||
    !process.env.DATABASE_URL ||
    !process.env.KEYCLOAK_PROVISIONER_CLIENT_SECRET
  ) {
    return;
  }
  started = true;

  async function sweep(): Promise<void> {
    try {
      await processPendingKeycloakDeactivations();
    } catch {
      console.error("Keycloak deactivation sweep failed");
    } finally {
      setTimeout(sweep, SWEEP_INTERVAL_MS).unref();
    }
  }

  setTimeout(sweep, SWEEP_INTERVAL_MS).unref();
}
