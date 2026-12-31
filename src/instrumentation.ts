export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // A wrong spending limit stops the server before it takes requests.
    const { requireTestGenerationLimits } =
      await import("./server/composition/test-generation-limits.ts");
    requireTestGenerationLimits();
    const { startStudentImportMaintenance } =
      await import("./server/student-import-maintenance.ts");
    startStudentImportMaintenance();
    const { startKeycloakDeactivationMaintenance } =
      await import("./server/keycloak-deactivation-maintenance.ts");
    startKeycloakDeactivationMaintenance();
  }
}
