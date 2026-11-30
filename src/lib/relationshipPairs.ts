export type RelationshipPair = readonly [string, string];

const textEncoder = new TextEncoder();

/**
 * SQLite's default BINARY collation compares UTF-8 byte sequences. Keeping
 * the same ordering here prevents the JS canonical pair from violating the
 * CHECK constraint used by the relationships table for non-ASCII IDs.
 */
function compareSqliteText(first: string, second: string) {
  const firstBytes = textEncoder.encode(first);
  const secondBytes = textEncoder.encode(second);
  const sharedLength = Math.min(firstBytes.length, secondBytes.length);

  for (let index = 0; index < sharedLength; index += 1) {
    if (firstBytes[index] !== secondBytes[index]) {
      return firstBytes[index] - secondBytes[index];
    }
  }

  return firstBytes.length - secondBytes.length;
}

/**
 * Relationships are undirected. Keep their endpoints in a stable order so
 * every layer can compare the same connection regardless of input order.
 */
export function canonicalizeRelationshipPair(
  firstId: string,
  secondId: string
): RelationshipPair {
  return compareSqliteText(firstId, secondId) <= 0
    ? [firstId, secondId]
    : [secondId, firstId];
}

export function relationshipPairKey(
  firstId: string,
  secondId: string
) {
  const [nodeA, nodeB] = canonicalizeRelationshipPair(firstId, secondId);
  return JSON.stringify([nodeA, nodeB]);
}

export function isSelfRelationship(firstId: string, secondId: string) {
  return firstId === secondId;
}

export function dedupeRelationshipPairs<
  T extends { sourceId: string; targetId: string }
>(relationships: T[]) {
  const seen = new Set<string>();

  return relationships.filter((relationship) => {
    const key = relationshipPairKey(
      relationship.sourceId,
      relationship.targetId
    );

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}
