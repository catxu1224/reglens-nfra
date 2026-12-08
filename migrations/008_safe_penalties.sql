CREATE TABLE IF NOT EXISTS safe_penalties (LIKE nfra_penalties INCLUDING ALL);
ALTER TABLE safe_penalties ALTER COLUMN published_date DROP NOT NULL;
