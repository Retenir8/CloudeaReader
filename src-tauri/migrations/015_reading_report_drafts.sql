CREATE TABLE reading_report_drafts (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL REFERENCES document_sources(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL
);
CREATE INDEX reading_report_drafts_document ON reading_report_drafts(document_id, created_at DESC);
