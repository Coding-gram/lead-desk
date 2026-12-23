-- Speed up note lookups/counts per lead and date-range/ordered lead queries.
CREATE INDEX idx_notes_lead_id ON notes(lead_id);
CREATE INDEX idx_leads_created_at ON leads(created_at);
