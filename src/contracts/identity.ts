export type Role = "student" | "staff";

export type RequestContext = {
  actor: { id: string; role: Role };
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
