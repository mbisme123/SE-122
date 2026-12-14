export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startStudentImportMaintenance } =
      await import("./server/student-import-maintenance.ts");
    startStudentImportMaintenance();
    const { startKeycloakDeactivationMaintenance } =
      await import("./server/keycloak-deactivation-maintenance.ts");
    startKeycloakDeactivationMaintenance();
  }
}
