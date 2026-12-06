CREATE TABLE ai_conversation (
    sequence INTEGER PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL
);
CREATE INDEX ai_conversation_by_document ON ai_conversation(document_id, sequence DESC);
