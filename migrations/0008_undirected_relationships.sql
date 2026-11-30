-- Relationships are undirected. The lexicographically smaller endpoint is
-- stored in source_id and the larger endpoint in target_id.
--
-- The INSERT intentionally includes self-loops. The CHECK constraint on the
-- replacement table makes the migration fail before the old table is dropped
-- if invalid self-loop data exists.

DROP TABLE IF EXISTS relationships_undirected;

CREATE TABLE relationships_undirected (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    CHECK (source_id < target_id),

    FOREIGN KEY (source_id)
        REFERENCES records(id)
        ON DELETE CASCADE,

    FOREIGN KEY (target_id)
        REFERENCES records(id)
        ON DELETE CASCADE
);

INSERT INTO relationships_undirected (id, source_id, target_id)
WITH canonical_relationships AS (
    SELECT
        id,
        CASE
            WHEN source_id < target_id THEN source_id
            ELSE target_id
        END AS source_id,
        CASE
            WHEN source_id < target_id THEN target_id
            ELSE source_id
        END AS target_id
    FROM relationships
)
SELECT
    MIN(id),
    source_id,
    target_id
FROM canonical_relationships
GROUP BY source_id, target_id;

DROP INDEX IF EXISTS idx_relationships_unique_directed;
DROP TABLE relationships;

ALTER TABLE relationships_undirected RENAME TO relationships;

CREATE INDEX IF NOT EXISTS idx_relationships_source
ON relationships(source_id);

CREATE INDEX IF NOT EXISTS idx_relationships_target
ON relationships(target_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_relationships_unique_pair
ON relationships(source_id, target_id);
