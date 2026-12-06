CREATE TABLE ocr_pages (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    page_index INTEGER NOT NULL CHECK(page_index >= 0),
    source_id TEXT NOT NULL REFERENCES document_sources(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    native_blocks TEXT NOT NULL,
    PRIMARY KEY(document_id, page_index)
);
