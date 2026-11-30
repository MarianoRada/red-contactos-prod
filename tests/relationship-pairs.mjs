import assert from 'node:assert/strict';
import {
  canonicalizeRelationshipPair,
  dedupeRelationshipPairs,
  isSelfRelationship,
  relationshipPairKey,
} from '../src/lib/relationshipPairs.ts';

assert.deepEqual(
  canonicalizeRelationshipPair('b', 'a'),
  ['a', 'b']
);
assert.deepEqual(
  canonicalizeRelationshipPair(
    '550e8400-e29b-41d4-a716-446655440000',
    '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
  ),
  [
    '550e8400-e29b-41d4-a716-446655440000',
    '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  ]
);
assert.deepEqual(
  canonicalizeRelationshipPair('', '😀'),
  ['', '😀']
);
assert.equal(
  relationshipPairKey('a', 'b'),
  relationshipPairKey('b', 'a')
);
assert.notEqual(
  relationshipPairKey('a', 'b\u0000c'),
  relationshipPairKey('a\u0000b', 'c')
);
assert.notEqual(
  relationshipPairKey('a', 'b'),
  relationshipPairKey('a', 'c')
);
assert.equal(isSelfRelationship('a', 'a'), true);
assert.equal(isSelfRelationship('a', 'b'), false);
assert.deepEqual(
  dedupeRelationshipPairs([
    { id: 'one', sourceId: 'a', targetId: 'b' },
    { id: 'two', sourceId: 'b', targetId: 'a' },
    { id: 'three', sourceId: 'a', targetId: 'c' },
  ]),
  [
    { id: 'one', sourceId: 'a', targetId: 'b' },
    { id: 'three', sourceId: 'a', targetId: 'c' },
  ]
);

console.log('Relationship pair tests passed: canonical ordering, inverse equality, and self-loop detection.');
