ALTER TABLE vocabulary ADD COLUMN mastery INTEGER NOT NULL DEFAULT 0 CHECK(mastery BETWEEN 0 AND 2);
ALTER TABLE vocabulary ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE vocabulary ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE vocabulary_sources ADD COLUMN anchor TEXT;
CREATE INDEX IF NOT EXISTS vocabulary_by_word ON vocabulary(word);
CREATE INDEX IF NOT EXISTS vocabulary_sources_by_word ON vocabulary_sources(vocabulary_id);
