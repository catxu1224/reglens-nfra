ALTER TABLE reg_knowledge_nodes
  ADD COLUMN publication_status TEXT NOT NULL DEFAULT 'published'
  CHECK (publication_status IN ('published', 'offline'));

CREATE TABLE regwiki_drafts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  data JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'reviewing')),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE regwiki_versions (
  node_id TEXT NOT NULL REFERENCES reg_knowledge_nodes(id),
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  data JSONB NOT NULL,
  published_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (node_id, version)
);

CREATE TABLE regwiki_corrections (
  id UUID PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES reg_knowledge_nodes(id),
  resource_title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'resolved', 'rejected')),
  admin_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE TABLE regwiki_audit (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  resource_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
