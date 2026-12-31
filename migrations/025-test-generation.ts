export const version = "025-test-generation";

export const sql = `
CREATE TABLE public.testgen_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('draft','extracting','reviewing','generating','completed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  source_kind text NOT NULL CHECK (source_kind IN ('srs','code')),
  source_name text NOT NULL CHECK (length(source_name) BETWEEN 1 AND 255),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  rules_sha256 text NOT NULL CHECK (rules_sha256 ~ '^[0-9a-f]{64}$'),
  rules jsonb NOT NULL,
  warnings jsonb NOT NULL,
  skipped jsonb NOT NULL,
  quarantined_rule_ids jsonb NOT NULL,
  rejected jsonb NOT NULL DEFAULT '{}',
  defense_profile text NOT NULL CHECK (defense_profile IN ('B0','B1','B2','B3')),
  model_id text NOT NULL CHECK (length(model_id) BETWEEN 1 AND 255),
  call_limit integer NOT NULL CHECK (call_limit >= 1),
  calls_used integer NOT NULL DEFAULT 0 CHECK (calls_used >= 0 AND calls_used <= call_limit),
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX testgen_runs_owner_idx ON public.testgen_runs(owner_id, created_at DESC);

CREATE TABLE public.testgen_segments (
  run_id uuid NOT NULL REFERENCES public.testgen_runs(id) ON DELETE CASCADE,
  ref text NOT NULL CHECK (ref ~ '^S[0-9]{3,6}$'),
  position integer NOT NULL CHECK (position >= 0),
  label text NOT NULL,
  text text NOT NULL CHECK (length(text) <= 8000),
  hidden_text text NOT NULL CHECK (length(hidden_text) <= 8000),
  start_line integer CHECK (start_line >= 0),
  end_line integer CHECK (end_line >= 0),
  page integer CHECK (page >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  selected boolean NOT NULL,
  quarantined boolean NOT NULL,
  PRIMARY KEY (run_id, ref)
);

CREATE TABLE public.testgen_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.testgen_runs(id) ON DELETE CASCADE,
  stage text NOT NULL CHECK (stage IN ('extract','generate')),
  position integer NOT NULL CHECK (position >= 0),
  items jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','running','done','failed','split')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  error_code text CHECK (length(error_code) <= 64),
  uncovered_codes jsonb NOT NULL DEFAULT '[]',
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  latency_ms integer CHECK (latency_ms >= 0),
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE (run_id, stage, position)
);

CREATE TABLE public.testgen_requirements (
  run_id uuid NOT NULL REFERENCES public.testgen_runs(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (code ~ '^YC-[0-9]{3,6}$'),
  position integer NOT NULL CHECK (position >= 1),
  module text NOT NULL CHECK (length(module) BETWEEN 1 AND 200),
  statement text NOT NULL CHECK (length(statement) BETWEEN 1 AND 1000),
  segment_ref text NOT NULL,
  quote text NOT NULL CHECK (length(quote) <= 1000),
  evidence_ok boolean NOT NULL,
  selected boolean NOT NULL,
  quarantined boolean NOT NULL DEFAULT false,
  PRIMARY KEY (run_id, code),
  FOREIGN KEY (run_id, segment_ref) REFERENCES public.testgen_segments(run_id, ref) ON DELETE CASCADE
);

CREATE TABLE public.testgen_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  requirement_code text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  title text NOT NULL,
  technique text NOT NULL CHECK (technique IN ('equivalence','boundary','decision_table','state_transition','use_case','error_guessing')),
  rule_ids jsonb NOT NULL,
  preconditions text NOT NULL,
  steps jsonb NOT NULL,
  test_data text NOT NULL,
  expected text NOT NULL,
  note text NOT NULL,
  quote text NOT NULL,
  evidence_ok boolean NOT NULL,
  UNIQUE (run_id, requirement_code, position),
  FOREIGN KEY (run_id, requirement_code) REFERENCES public.testgen_requirements(run_id, code) ON DELETE CASCADE
);

CREATE TABLE public.testgen_daily_usage (
  day date PRIMARY KEY,
  calls integer NOT NULL CHECK (calls >= 0)
);
`;
