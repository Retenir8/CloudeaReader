CREATE TABLE search_state (
    document_id TEXT PRIMARY KEY REFERENCES parsed_documents(document_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    index_version INTEGER NOT NULL,
    next_ordinal INTEGER NOT NULL DEFAULT 0,
    covered_pages INTEGER NOT NULL DEFAULT 0,
    ready INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE search_records (
    key INTEGER PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    section TEXT NOT NULL CHECK(section IN ('metadata','body','note')),
    item TEXT NOT NULL,
    ordinal INTEGER NOT NULL DEFAULT 0,
    normalized TEXT NOT NULL,
    UNIQUE(document_id,section,item)
);
CREATE INDEX search_document_order ON search_records(document_id,section,ordinal);
CREATE INDEX document_block_order ON document_blocks(document_id,ordinal);
CREATE VIRTUAL TABLE research_search USING fts5(normalized, content='search_records',
    content_rowid='key', tokenize='trigram case_sensitive 1');

CREATE TRIGGER search_record_insert AFTER INSERT ON search_records BEGIN
    INSERT INTO research_search(rowid,normalized) VALUES(new.key,new.normalized);
END;
CREATE TRIGGER search_record_remove AFTER DELETE ON search_records BEGIN
    INSERT INTO research_search(research_search,rowid,normalized) VALUES('delete',old.key,old.normalized);
END;
CREATE TRIGGER search_remove_ir AFTER DELETE ON parsed_documents BEGIN
    DELETE FROM search_records WHERE document_id=old.document_id AND section='body';
END;

INSERT INTO search_records(document_id,section,item,normalized)
SELECT id,'metadata','',cloudea_search_normalized(text) FROM library_search_source;
INSERT INTO search_records(document_id,section,item,normalized)
SELECT document_id,'note',id,cloudea_search_normalized(note) FROM annotations WHERE length(trim(note))>0;

CREATE TRIGGER search_add_note AFTER INSERT ON annotations WHEN length(trim(new.note))>0 BEGIN
    INSERT INTO search_records(document_id,section,item,normalized)
    VALUES(new.document_id,'note',new.id,cloudea_search_normalized(new.note));
END;
CREATE TRIGGER search_update_note AFTER UPDATE OF note ON annotations WHEN old.note<>new.note BEGIN
    DELETE FROM search_records WHERE document_id=old.document_id AND section='note' AND item=old.id;
    INSERT INTO search_records(document_id,section,item,normalized)
    SELECT new.document_id,'note',new.id,cloudea_search_normalized(new.note) WHERE length(trim(new.note))>0;
END;
CREATE TRIGGER search_remove_note AFTER DELETE ON annotations BEGIN
    DELETE FROM search_records WHERE document_id=old.document_id AND section='note' AND item=old.id;
END;
