export const version = "003-chat";
export const sql = `
CREATE TABLE public.chat_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL CHECK (updated_at >= created_at)
);
CREATE INDEX chat_conversations_owner_updated_idx
  ON public.chat_conversations(owner_id, updated_at DESC, id DESC);

CREATE TABLE public.chat_turns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.chat_conversations(id) ON DELETE RESTRICT,
  turn_number integer NOT NULL CHECK (turn_number >= 1),
  status text NOT NULL CHECK (status IN ('pending', 'completed', 'error')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (conversation_id, turn_number),
  UNIQUE (id, conversation_id),
  CHECK ((status = 'pending' AND finished_at IS NULL) OR
         (status IN ('completed', 'error') AND finished_at IS NOT NULL AND finished_at >= started_at))
);
CREATE UNIQUE INDEX chat_turns_one_pending_idx
  ON public.chat_turns(conversation_id) WHERE status = 'pending';

CREATE TABLE public.chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  turn_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  status text CHECK (status IN ('answered', 'needs_clarification', 'insufficient_evidence', 'blocked', 'error')),
  content text NOT NULL CHECK (length(content) > 0),
  model_id text CHECK (length(model_id) BETWEEN 1 AND 255),
  config_key text CHECK (length(config_key) BETWEEN 1 AND 255),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  latency_ms integer CHECK (latency_ms >= 0),
  error_code text CHECK (error_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  created_at timestamptz NOT NULL,
  FOREIGN KEY (turn_id, conversation_id) REFERENCES public.chat_turns(id, conversation_id) ON DELETE RESTRICT,
  UNIQUE (turn_id, role),
  UNIQUE (id, role),
  CHECK (
    (role = 'user' AND status IS NULL AND model_id IS NULL AND config_key IS NULL AND
     input_tokens IS NULL AND output_tokens IS NULL AND latency_ms IS NULL AND error_code IS NULL)
    OR
    (role = 'assistant' AND status IS NOT NULL AND
      ((status IN ('answered', 'needs_clarification') AND
        model_id IS NOT NULL AND config_key IS NOT NULL AND error_code IS NULL)
       OR (status = 'insufficient_evidence' AND error_code IS NULL)
       OR (status IN ('blocked', 'error') AND error_code IS NOT NULL)))
  )
);

CREATE TABLE public.chat_citations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL,
  message_role text GENERATED ALWAYS AS ('assistant') STORED,
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  chunk_id uuid NOT NULL REFERENCES public.chunks(id) ON DELETE RESTRICT,
  FOREIGN KEY (message_id, message_role) REFERENCES public.chat_messages(id, role) ON DELETE RESTRICT,
  UNIQUE (message_id, ordinal),
  UNIQUE (message_id, chunk_id)
);
CREATE INDEX chat_citations_chunk_idx ON public.chat_citations(chunk_id);
`;
