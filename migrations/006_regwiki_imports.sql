CREATE TABLE regwiki_imports (
  id UUID PRIMARY KEY,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  source BYTEA NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing', 'succeeded', 'failed')),
  draft_id TEXT,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
