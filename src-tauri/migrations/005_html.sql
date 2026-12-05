CREATE TABLE html_paragraphs(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,ordinal INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(document_id,ordinal));
