CREATE TABLE translation_cache (
    key TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    anchor TEXT NOT NULL,
    language TEXT NOT NULL CHECK(language IN ('zh','en')),
    translation TEXT NOT NULL,
    edited TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX translation_cache_document ON translation_cache(document_id,language,created_at);
