import assert from 'node:assert/strict';
import {
  existingIdReference,
  hasControlCharacters,
  importReferencePairKey,
  isImportReference,
  recordKeyReference,
} from '../src/lib/importReferences.ts';

const imported = recordKeyReference('id:abc');
const existing = existingIdReference('abc');
const importedAbc = recordKeyReference('abc');
const importedDef = recordKeyReference('def');
const existingAbc = existingIdReference('abc');
const existingDef = existingIdReference('def');

assert.deepEqual(imported, { kind: 'record_key', value: 'id:abc' });
assert.deepEqual(existing, { kind: 'existing_id', value: 'abc' });
assert.notDeepEqual(imported, existing);
assert.equal(isImportReference(imported), true);
assert.equal(isImportReference(existing), true);
assert.equal(isImportReference({ kind: 'record_key', value: 123 }), false);
assert.equal(isImportReference({ kind: 'unknown', value: 'abc' }), false);
assert.equal(hasControlCharacters('abc'), false);
assert.equal(hasControlCharacters('bad\u0000key'), true);

assert.notEqual(
  importReferencePairKey(importedAbc, existingDef),
  importReferencePairKey(existingAbc, importedDef)
);
assert.equal(
  importReferencePairKey(importedAbc, existingDef),
  importReferencePairKey(existingDef, importedAbc)
);
assert.equal(
  importReferencePairKey(importedAbc, existingDef),
  importReferencePairKey(importedAbc, existingDef)
);
assert.equal(
  importReferencePairKey(importedAbc, importedDef),
  importReferencePairKey(importedDef, importedAbc)
);

const specialReferences = [
  recordKeyReference('clave:uno'),
  existingIdReference('registro-123'),
  recordKeyReference('á/漢字'),
  existingIdReference('a\u0000b'),
];
const specialKeys = new Set(
  specialReferences.map((reference) => importReferencePairKey(reference, imported))
);
assert.equal(specialKeys.size, specialReferences.length);

console.log('Import reference helpers passed: tagged IDs, record keys, Unicode-safe values, and control-character detection.');
