export interface KeycloakUserRecord {
  id: string;
  username: string;
  email: string | null;
  attributes: Readonly<Record<string, readonly string[]>>;
}

export interface CreateProvisionedStudentUserInput {
  emailNormalized: string;
  firstName: string;
  lastName: string;
  temporaryPassword: string;
  studentId: string;
  operationId: string;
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
  ensureStudentRoleAssigned(subject: string): Promise<void>;
}
