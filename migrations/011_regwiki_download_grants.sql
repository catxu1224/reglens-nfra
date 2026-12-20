CREATE TABLE regwiki_download_grants (
  token_hash TEXT PRIMARY KEY,
  file_scope TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX regwiki_download_grants_expiry_idx ON regwiki_download_grants (expires_at);
