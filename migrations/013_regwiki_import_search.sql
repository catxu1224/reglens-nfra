ALTER TABLE regwiki_imports ADD COLUMN search_text TEXT;
CREATE INDEX regwiki_successful_import_by_draft ON regwiki_imports (draft_id, created_at DESC)
  WHERE status = 'succeeded';
