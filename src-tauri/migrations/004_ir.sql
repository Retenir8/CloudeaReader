CREATE TABLE parsed_documents(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,revision TEXT NOT NULL,source_id TEXT NOT NULL,page_count INTEGER NOT NULL);
CREATE TABLE document_blocks(document_id TEXT NOT NULL REFERENCES parsed_documents(document_id) ON DELETE CASCADE,id TEXT NOT NULL,page_index INTEGER NOT NULL,ordinal INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(document_id,id));
CREATE INDEX blocks_by_page ON document_blocks(document_id,page_index,ordinal);
