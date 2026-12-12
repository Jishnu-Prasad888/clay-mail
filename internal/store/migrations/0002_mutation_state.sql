-- 'uploading' while a request for the change is in flight, so Undo can't
-- cancel something Google may already have.
ALTER TABLE mutations ADD COLUMN state TEXT NOT NULL DEFAULT 'queued';
