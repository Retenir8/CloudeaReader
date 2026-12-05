CREATE TABLE reading_progress(
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
 page_index INTEGER NOT NULL, top REAL NOT NULL, left_pos REAL NOT NULL,
 zoom TEXT NOT NULL, theme TEXT NOT NULL
);
