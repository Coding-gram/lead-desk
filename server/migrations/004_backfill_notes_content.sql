-- Backfill notes.content for rows missed by 003's inverted WHERE clause.
UPDATE notes
SET content = body
WHERE (content IS NULL OR content = '') AND body IS NOT NULL;
