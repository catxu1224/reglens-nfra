CREATE TABLE regwiki_private_seed_imports (
  sha256 TEXT PRIMARY KEY,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
