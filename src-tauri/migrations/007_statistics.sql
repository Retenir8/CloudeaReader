CREATE TABLE reading_activity(
    session_id TEXT NOT NULL, local_day TEXT NOT NULL,
    document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
    active_ms INTEGER NOT NULL CHECK(active_ms>=0),
    PRIMARY KEY (session_id,local_day)
);
CREATE INDEX reading_activity_by_day ON reading_activity(local_day);
CREATE TABLE reading_pages(
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_index INTEGER NOT NULL,
    active_ms INTEGER NOT NULL CHECK(active_ms>=0),
    PRIMARY KEY (document_id,page_index)
);
