-- Preflight before applying this migration:
-- SELECT source_id, target_id, COUNT(*) AS count
-- FROM relationships
-- GROUP BY source_id, target_id
-- HAVING COUNT(*) > 1;
--
-- This migration intentionally consolidates rows that represent the same
-- directed connection. The lexicographically smallest existing ID is kept.
-- Reverse connections remain independent because source_id and target_id
-- keep their direction.

DROP INDEX IF EXISTS idx_relationships_unique_directed;

CREATE TABLE relationships_without_type (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,

    FOREIGN KEY (source_id)
        REFERENCES records(id)
        ON DELETE CASCADE,

    FOREIGN KEY (target_id)
        REFERENCES records(id)
        ON DELETE CASCADE
);

INSERT INTO relationships_without_type (id, source_id, target_id)
SELECT MIN(id), source_id, target_id
FROM relationships
GROUP BY source_id, target_id;

DROP TABLE relationships;

ALTER TABLE relationships_without_type RENAME TO relationships;

CREATE INDEX IF NOT EXISTS idx_relationships_source
ON relationships(source_id);

CREATE INDEX IF NOT EXISTS idx_relationships_target
ON relationships(target_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_relationships_unique_directed
ON relationships(source_id, target_id);
