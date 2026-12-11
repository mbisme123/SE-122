export interface KeycloakUserRecord {
  id: string;
  username: string;
  email: string | null;
  enabled?: boolean;
  attributes: Readonly<Record<string, readonly string[]>>;
}

export interface CreateProvisionedStudentUserInput {
  emailNormalized: string;
  firstName: string;
  lastName: string;
  temporaryPassword: string;
  studentId: string;
  operationId: string;
  role?: "student" | "teacher";
}

export interface KeycloakProvisioner {
  readonly issuer: string;
  findUserById(subject: string): Promise<KeycloakUserRecord | null>;
  findUserByEmailOrUsername(
    emailNormalized: string,
  ): Promise<KeycloakUserRecord | null>;
  createStudentUser(
    input: CreateProvisionedStudentUserInput,
  ): Promise<{ subject: string }>;
  ensureAdmissionRoleAssigned(
    subject: string,
    role?: "student" | "teacher",
  ): Promise<void>;
  disableUser(subject: string): Promise<"disabled" | "not_found">;
  logoutUserSessions(subject: string): Promise<"revoked" | "not_found">;
}
