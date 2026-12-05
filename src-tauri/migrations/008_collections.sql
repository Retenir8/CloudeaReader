CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES folders(id) ON DELETE RESTRICT,
    name TEXT NOT NULL COLLATE NOCASE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX folder_siblings ON folders(COALESCE(parent_id,''), name COLLATE NOCASE);
CREATE INDEX folder_parent ON folders(parent_id);
ALTER TABLE documents ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
ALTER TABLE documents ADD COLUMN publication_year INTEGER;
CREATE INDEX document_folder ON documents(folder_id);

CREATE TABLE library_tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    color TEXT
);
INSERT INTO library_tags SELECT lower(hex(randomblob(16))), tag, NULL FROM document_tags GROUP BY tag;
CREATE INDEX document_tag_name ON document_tags(tag);
CREATE TRIGGER register_library_tag AFTER INSERT ON document_tags BEGIN
    INSERT OR IGNORE INTO library_tags(id,name) VALUES(lower(hex(randomblob(16))),new.tag);
END;

CREATE TABLE library_difficulty (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100)
);
CREATE VIRTUAL TABLE library_search USING fts5(document_id UNINDEXED, text, tokenize='trigram');
CREATE VIEW library_search_source AS SELECT id, title || ' ' || authors || ' ' ||
    COALESCE((SELECT group_concat(value,' ') FROM identifiers WHERE document_id=id),'') || ' ' ||
    COALESCE((SELECT group_concat(tag,' ') FROM document_tags WHERE document_id=id),'') AS text FROM documents;
INSERT INTO library_search SELECT id,text FROM library_search_source;
CREATE TRIGGER drop_library_search AFTER DELETE ON documents BEGIN
    DELETE FROM library_search WHERE document_id=old.id;
END;
