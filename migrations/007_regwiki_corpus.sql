CREATE TABLE regwiki_corpus_text (
  node_id TEXT PRIMARY KEY REFERENCES reg_knowledge_nodes(id),
  body JSONB NOT NULL
);

CREATE TABLE regwiki_corpus_imports (
  checksum TEXT PRIMARY KEY,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX reg_knowledge_regulator_idx ON reg_knowledge_nodes ((data->>'regulator'))
  WHERE kind = 'document' AND publication_status = 'published';
CREATE INDEX reg_knowledge_publish_year_idx ON reg_knowledge_nodes ((data->>'publish_year'))
  WHERE kind = 'document' AND publication_status = 'published';
