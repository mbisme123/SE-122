export const version = "001-identity";
export const sql = `
CREATE TABLE public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'staff')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL,
  UNIQUE (issuer, subject)
);
CREATE TABLE public.auth_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('pending_auth', 'authenticated')),
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  oidc_request jsonb,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (last_seen_at >= created_at AND last_seen_at < expires_at),
  CHECK (expires_at > created_at),
  CHECK (
    (status = 'pending_auth' AND user_id IS NULL AND oidc_request IS NOT NULL
      AND jsonb_typeof(oidc_request) = 'object'
      AND jsonb_typeof(oidc_request->'state') = 'string'
      AND jsonb_typeof(oidc_request->'nonce') = 'string'
      AND jsonb_typeof(oidc_request->'codeVerifier') = 'string'
      AND oidc_request ?& ARRAY['state', 'nonce', 'codeVerifier']
      AND length(oidc_request->>'state') BETWEEN 1 AND 512
      AND length(oidc_request->>'nonce') BETWEEN 1 AND 512
      AND length(oidc_request->>'codeVerifier') BETWEEN 43 AND 128
      AND expires_at <= created_at + interval '5 minutes')
    OR (status = 'authenticated' AND user_id IS NOT NULL AND oidc_request IS NULL
      AND expires_at <= created_at + interval '8 hours')
  )
);
CREATE INDEX auth_sessions_user_id_idx ON public.auth_sessions(user_id);
CREATE INDEX auth_sessions_expires_at_idx ON public.auth_sessions(expires_at);
`;
