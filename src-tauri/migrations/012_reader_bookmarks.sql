CREATE TABLE reader_bookmarks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    name TEXT NOT NULL,
    page_index INTEGER NOT NULL CHECK(page_index>=0),
    position TEXT NOT NULL,
    anchor TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX reader_bookmarks_document ON reader_bookmarks(document_id,page_index,created_at);

CREATE TABLE reader_navigation_history (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    revision TEXT,
    payload TEXT NOT NULL
);
