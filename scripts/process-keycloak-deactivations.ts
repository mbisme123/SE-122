import { readKeycloakProvisionerConfig } from "../src/modules/student-management/infrastructure/config.ts";
import { createKeycloakProvisioner } from "../src/modules/student-management/infrastructure/keycloak-provisioner.ts";
import { createPostgresStudentManagementStore } from "../src/modules/student-management/infrastructure/postgres.ts";
import { processPendingKeycloakDeactivations } from "../src/modules/student-management/public.ts";
import { closePool, getPool } from "../src/server/db/pool.ts";

async function main(): Promise<void> {
  const store = createPostgresStudentManagementStore(() => getPool());
  const keycloak = createKeycloakProvisioner(readKeycloakProvisionerConfig());
  try {
    const result = await processPendingKeycloakDeactivations(undefined, {
      store,
      keycloak,
    });
    console.log(JSON.stringify(result));
  } finally {
    await closePool();
  }
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("Failed to sync Keycloak deactivations", err);
    process.exitCode = 1;
  });
}
