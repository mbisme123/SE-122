export type Role = "student" | "teacher" | "staff";
export type Permission = "students:manage";

export type RequestContext = {
  actor: { id: string; role: Role; permissions?: readonly Permission[] };
  sessionBindingHash: string;
  requestId: string;
  now: Date;
};

export type OidcRequest = {
  state: string;
  nonce: string;
  codeVerifier: string;
};
export type VerifiedIdentity = {
  issuer: string;
  subject: string;
  displayName: string;
};
