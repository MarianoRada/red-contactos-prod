import assert from 'node:assert/strict';
import { buildRecordModalPayload } from '../src/lib/recordModal.ts';
import {
  isValidEmail,
  MAX_INPUT_LENGTHS,
} from '../src/lib/inputValidation.ts';

const draft = {
  type: 'person',
  name: 'Nombre',
  description: '',
  email: '',
  location: '',
};

assert.equal(
  buildRecordModalPayload('edit', undefined, draft, 'generated-id'),
  undefined,
  'an edit without its record must not create a new payload'
);

const edited = buildRecordModalPayload(
  'edit',
  {
    id: 'existing-id',
    name: 'Anterior',
    description: '',
    type: 'person',
  },
  draft,
  'generated-id'
);
assert.equal(edited?.id, 'existing-id');

const created = buildRecordModalPayload('new', undefined, draft, 'generated-id');
assert.equal(created?.id, 'generated-id');

assert.equal(isValidEmail('valid@example.com'), true);
assert.equal(isValidEmail('invalid-email'), false);
assert.equal(MAX_INPUT_LENGTHS.name, 300);
assert.equal(MAX_INPUT_LENGTHS.description, 5_000);
assert.equal(MAX_INPUT_LENGTHS.location, 500);
assert.equal(MAX_INPUT_LENGTHS.email, 320);

console.log('Record modal and shared input validation tests passed.');
