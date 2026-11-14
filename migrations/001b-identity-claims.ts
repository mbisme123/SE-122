export const version = "001b-identity-claims";
export const sql = `
ALTER TABLE public.auth_sessions
  ADD COLUMN handshake_hash text CHECK (handshake_hash ~ '^[0-9a-f]{64}$'),
  ADD COLUMN auth_claimed boolean NOT NULL DEFAULT false;
UPDATE public.auth_sessions SET handshake_hash = token_hash WHERE status = 'pending_auth';
ALTER TABLE public.auth_sessions ADD CONSTRAINT auth_sessions_handshake_binding CHECK (
  (status = 'pending_auth' AND handshake_hash IS NOT NULL AND handshake_hash = token_hash)
  OR (status = 'authenticated' AND (
    (handshake_hash IS NULL AND auth_claimed = false)
    OR (handshake_hash IS NOT NULL AND auth_claimed = true AND handshake_hash <> token_hash)
  ))
);
CREATE UNIQUE INDEX auth_sessions_handshake_hash_idx
  ON public.auth_sessions(handshake_hash) WHERE handshake_hash IS NOT NULL;
`;
