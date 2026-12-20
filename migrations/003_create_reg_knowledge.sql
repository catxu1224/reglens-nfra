CREATE TABLE IF NOT EXISTS reg_knowledge_nodes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS reg_knowledge_kind_idx ON reg_knowledge_nodes (kind, title);

CREATE TABLE IF NOT EXISTS reg_knowledge_edges (
  source TEXT NOT NULL REFERENCES reg_knowledge_nodes(id) ON DELETE CASCADE,
  target TEXT NOT NULL REFERENCES reg_knowledge_nodes(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,
  PRIMARY KEY (source, target, relation),
  CHECK (source <> target)
);

CREATE INDEX IF NOT EXISTS reg_knowledge_edge_target_idx ON reg_knowledge_edges (target);
