import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const wranglerScript = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const node = process.execPath;
const port = 8890 + Math.floor(Math.random() * 100);
const baseUrl = `http://127.0.0.1:${port}`;
const persistDirectory = await mkdtemp(join(tmpdir(), 'red-contactos-import-'));
const bootstrapToken = randomBytes(32).toString('base64url');
const email = `import-${randomBytes(8).toString('hex')}@example.test`;
const password = randomBytes(24).toString('base64url');

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [wranglerScript, ...args], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`wrangler ${args.join(' ')} exited with ${code}\n${output}`));
    });
  });
}

function startWorker() {
  const child = spawn(node, [
    wranglerScript,
    'dev',
    '--local',
    '--persist-to', persistDirectory,
    '--port', String(port),
    '--var', `ADMIN_BOOTSTRAP_TOKEN:${bootstrapToken}`,
    '--var', 'IMPORT_ENABLED:true',
    '--show-interactive-dev-session=false',
    '--log-level', 'error',
  ], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  return { child, getOutput: () => output };
}

async function waitForWorker() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await fetch(`${baseUrl}/api/auth/session`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error('The local Worker did not start in time.');
}

function cookieValue(setCookie, name) {
  const match = setCookie.match(new RegExp(`(?:^|, )${name}=([^;]+)`));
  if (!match) throw new Error(`Cookie ${name} was not returned.`);
  return match[1];
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function jsonResponse(response) {
  const body = await response.json();
  return { status: response.status, body };
}

async function login() {
  const session = await fetch(`${baseUrl}/api/auth/session`);
  const csrfToken = (await session.json()).csrfToken;
  const csrfCookie = cookieValue(session.headers.get('set-cookie') ?? '', 'rc_csrf');
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: `rc_csrf=${csrfCookie}`,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ email, password }),
  });
  assert(response.status === 200, `Login failed with ${response.status}.`);
  const setCookie = response.headers.get('set-cookie') ?? '';
  const sessionCookie = cookieValue(setCookie, 'rc_session');
  const returnedCsrfCookie = cookieValue(setCookie, 'rc_csrf');
  const body = await response.json();
  return {
    cookie: `rc_session=${sessionCookie}; rc_csrf=${returnedCsrfCookie}`,
    csrfToken: body.csrfToken,
  };
}

async function importPayload(auth, payload) {
  const response = await fetch(`${baseUrl}/api/admin/import`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: JSON.stringify(payload),
  });
  return jsonResponse(response);
}

async function createRecord(auth, record) {
  const response = await fetch(`${baseUrl}/api/records`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: JSON.stringify(record),
  });
  return jsonResponse(response);
}

async function updateRecord(auth, id, record) {
  const response = await fetch(`${baseUrl}/api/records/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: JSON.stringify(record),
  });
  return jsonResponse(response);
}

async function deleteRecord(auth, id) {
  const response = await fetch(`${baseUrl}/api/records/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: {
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
  });
  return jsonResponse(response);
}

async function loadNodePositions() {
  const response = await fetch(`${baseUrl}/api/node-positions`);
  assert(response.status === 200, `Loading node positions failed with ${response.status}.`);
  return response.json();
}

async function saveNodePosition(auth, recordId, x, y) {
  const response = await fetch(`${baseUrl}/api/node-positions/${encodeURIComponent(recordId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: JSON.stringify({ x, y }),
  });
  return jsonResponse(response);
}

async function loadRecords() {
  const response = await fetch(`${baseUrl}/api/records`);
  assert(response.status === 200, `Loading records failed with ${response.status}.`);
  return response.json();
}

async function loadRelationships() {
  const response = await fetch(`${baseUrl}/api/relationships`);
  assert(response.status === 200, `Loading relationships failed with ${response.status}.`);
  return response.json();
}

async function createRelationship(auth, relationship) {
  const response = await fetch(`${baseUrl}/api/relationships`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: JSON.stringify(relationship),
  });
  return jsonResponse(response);
}

async function updateRelationship(auth, id, relationship) {
  const response = await fetch(`${baseUrl}/api/relationships/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: JSON.stringify(relationship),
  });
  return jsonResponse(response);
}

async function stopWorker(child) {
  if (child.exitCode !== null) return;
  await new Promise((resolve) => {
    child.once('close', resolve);
    child.kill();
  });
}

async function removePersistDirectory() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(persistDirectory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 9) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

await run(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', persistDirectory]);
const worker = startWorker();

try {
  await waitForWorker();

  const unauthorized = await fetch(`${baseUrl}/api/admin/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ importId: 'unauthorized', records: [], relationships: [] }),
  });
  assert(unauthorized.status === 401, `Expected unauthorized import to return 401, got ${unauthorized.status}.`);

  const bootstrap = await fetch(`${baseUrl}/api/auth/bootstrap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Admin-Bootstrap-Token': bootstrapToken },
    body: JSON.stringify({ email, password }),
  });
  assert(bootstrap.status === 201, `Bootstrap failed with ${bootstrap.status}.`);
  const auth = await login();

  const firstImport = await importPayload(auth, {
    importId: 'friendly-contacts',
    records: [
      { name: 'Ana Pérez', type: 'person', description: '', email: '', location: '' },
      { name: 'Empresa ABC', type: 'company', description: 'Empresa tecnológica', email: '', location: 'Buenos Aires' },
    ],
    relationships: [
      { source: 'Ana Pérez', target: 'Empresa ABC' },
    ],
  });
  assert(firstImport.status === 201, `Friendly import failed with ${firstImport.status}.`);
  assert(firstImport.body.inserted.records === 2 && firstImport.body.inserted.relationships === 1, 'Friendly import counts are incorrect.');

  const initialRelationships = await loadRelationships();
  assert(initialRelationships.length === 1 && !Object.prototype.hasOwnProperty.call(initialRelationships[0], 'type'), 'Relationships must not expose a type.');

  const legacyTypeImport = await importPayload(auth, {
    importId: 'legacy-relationship-type',
    records: [],
    relationships: [{ source: 'Ana Pérez', target: 'Empresa ABC', type: 'trabaja en' }],
  });
  assert(legacyTypeImport.status === 422, 'Legacy relationship types must be rejected.');

  let records = await loadRecords();
  const ana = records.find((record) => record.name === 'Ana Pérez');
  const company = records.find((record) => record.name === 'Empresa ABC');
  assert(ana && company, 'Friendly contacts were not stored.');
  assert(/^[0-9a-f-]{36}$/i.test(ana.id) && /^[0-9a-f-]{36}$/i.test(company.id), 'Contact UUIDs were not generated automatically.');

  const existingAsciiId = await createRecord(auth, {
    id: 'abc',
    name: 'Existing ABC',
    description: '',
    email: '',
    location: '',
    type: 'person',
  });
  assert(existingAsciiId.status === 201, `Existing ASCII ID fixture failed with ${existingAsciiId.status}.`);

  const shortRecordKeysImport = await importPayload(auth, {
    importId: 'short-record-keys',
    records: [
      { record_key: 'abc', name: 'Clave ABC', type: 'person' },
      { record_key: 'def', name: 'Clave DEF', type: 'person' },
      { record_key: 'ghi', name: 'Clave GHI', type: 'person' },
      { record_key: 'jkl', name: 'Clave JKL', type: 'person' },
      { record_key: 'ñ1', id: '编号-1', name: 'Clave Unicode', type: 'person' },
    ],
    relationships: [
      {
        source: 'Clave ABC',
        target: 'Clave DEF',
        source_ref: { kind: 'record_key', value: 'abc' },
        target_ref: { kind: 'record_key', value: 'def' },
      },
      {
        source: 'Clave GHI',
        target: 'Clave JKL',
        source_ref: { kind: 'record_key', value: 'ghi' },
        target_ref: { kind: 'record_key', value: 'jkl' },
      },
      {
        source: 'Clave Unicode',
        target: 'Existing ABC',
        source_ref: { kind: 'record_key', value: 'ñ1' },
        target_ref: { kind: 'existing_id', value: 'abc' },
      },
    ],
  });
  assert(shortRecordKeysImport.status === 201, `Short record_key import failed with ${shortRecordKeysImport.status}.`);
  assert(shortRecordKeysImport.body.inserted.records === 5 && shortRecordKeysImport.body.inserted.relationships === 3, 'Short record_key import counts are incorrect.');

  const ambiguousPrefixImport = await importPayload(auth, {
    importId: 'ambiguous-record-key-prefix',
    records: [{ record_key: 'id:abc', name: 'Ambiguous Prefix', type: 'person' }],
    relationships: [{
      source: 'Ambiguous Prefix',
      target: 'Existing ABC',
      source_ref: 'id:abc',
      target_ref: 'id:abc',
    }],
  });
  assert(ambiguousPrefixImport.status === 422, `Ambiguous legacy reference was not rejected: ${ambiguousPrefixImport.status}.`);
  assert(ambiguousPrefixImport.body.issues.some((issue) => issue.code === 'ambiguous_reference'), 'Ambiguous legacy reference issue was not returned.');
  assert(!(await loadRecords()).some((record) => record.name === 'Ambiguous Prefix'), 'Ambiguous reference import wrote a partial record.');

  const explicitPrefixImport = await importPayload(auth, {
    importId: 'explicit-record-key-prefix',
    records: [{ record_key: 'id:abc', name: 'Explicit Prefix', type: 'person' }],
    relationships: [{
      source: 'Explicit Prefix',
      target: 'Existing ABC',
      source_ref: { kind: 'record_key', value: 'id:abc' },
      target_ref: { kind: 'existing_id', value: 'abc' },
    }],
  });
  assert(explicitPrefixImport.status === 201, `Explicit record_key prefix import failed with ${explicitPrefixImport.status}.`);
  assert(explicitPrefixImport.body.inserted.relationships === 1, 'Explicit record_key prefix relationship was not inserted.');

  const controlCharacterImport = await importPayload(auth, {
    importId: 'control-character-reference',
    records: [{ record_key: 'bad\u0000key', name: 'Control Character', type: 'person' }],
    relationships: [],
  });
  assert(controlCharacterImport.status === 422, `Control-character record_key was not rejected: ${controlCharacterImport.status}.`);
  assert(controlCharacterImport.body.issues.some((issue) => issue.column === 'record_key' && issue.code === 'invalid_value'), 'Control-character validation issue was not returned.');

  const newExistingImport = await importPayload(auth, {
    importId: 'new-to-existing',
    records: [{ name: 'Carlos', type: 'person', description: '', email: '', location: '' }],
    relationships: [{ source: 'Carlos', target: 'Ana Pérez' }],
  });
  assert(newExistingImport.status === 201, `New-to-existing import failed with ${newExistingImport.status}.`);

  records = await loadRecords();
  const carlos = records.find((record) => record.name === 'Carlos');
  assert(carlos, 'The imported Carlos record was not returned.');

  const manualRelationship = await createRelationship(auth, {
    id: `manual-relationship-${randomBytes(8).toString('hex')}`,
    sourceId: company.id,
    targetId: carlos.id,
  });
  assert(manualRelationship.status === 201, `Manual relation creation without type failed with ${manualRelationship.status}.`);
  assert(!Object.prototype.hasOwnProperty.call(manualRelationship.body, 'type'), 'Manual relationships must not expose a type.');

  const inverseRelationship = await createRelationship(auth, {
    id: `manual-relationship-inverse-${randomBytes(8).toString('hex')}`,
    sourceId: carlos.id,
    targetId: company.id,
  });
  assert(inverseRelationship.status === 409, `Inverse relation was not rejected: ${inverseRelationship.status}.`);

  const manualDuplicateRelationship = await createRelationship(auth, {
    id: `manual-relationship-duplicate-${randomBytes(8).toString('hex')}`,
    sourceId: company.id,
    targetId: carlos.id,
  });
  assert(manualDuplicateRelationship.status === 409, `Duplicate undirected relation was not rejected: ${manualDuplicateRelationship.status}.`);

  const incompleteRelationship = await createRelationship(auth, {
    id: `manual-relationship-incomplete-${randomBytes(8).toString('hex')}`,
    sourceId: ana.id,
  });
  assert(incompleteRelationship.status === 400, `Incomplete relation was not rejected: ${incompleteRelationship.status}.`);

  const legacyManualRelationship = await createRelationship(auth, {
    id: `manual-relationship-legacy-${randomBytes(8).toString('hex')}`,
    sourceId: ana.id,
    targetId: carlos.id,
    type: 'trabaja en',
  });
  assert(legacyManualRelationship.status === 400, 'Legacy manual relationship types must be rejected.');

  const missingEndpointRelationship = await createRelationship(auth, {
    id: `manual-relationship-missing-${randomBytes(8).toString('hex')}`,
    sourceId: ana.id,
    targetId: 'missing-record',
  });
  assert(missingEndpointRelationship.status === 404, `Missing relationship endpoint was not rejected with 404: ${missingEndpointRelationship.status}.`);

  const selfRelationship = await createRelationship(auth, {
    id: `manual-relationship-self-${randomBytes(8).toString('hex')}`,
    sourceId: ana.id,
    targetId: ana.id,
  });
  assert(selfRelationship.status === 422, `Self relation was not rejected: ${selfRelationship.status}.`);

  const selfUpdate = await updateRelationship(auth, manualRelationship.body.id, {
    sourceId: company.id,
    targetId: company.id,
  });
  assert(selfUpdate.status === 422, `Self relation update was not rejected: ${selfUpdate.status}.`);

  const existingOnlyImport = await importPayload(auth, {
    importId: 'existing-to-existing',
    records: [],
    relationships: [{ source: 'Empresa ABC', target: 'Ana Pérez' }],
  });
  assert(existingOnlyImport.status === 409, `Inverse existing relation was not rejected with 409: ${existingOnlyImport.status}.`);
  assert(existingOnlyImport.body.issues.some((issue) => issue.code === 'relationship_conflict'), 'Inverse existing relation conflict was not reported.');

  const existingNameConflict = await importPayload(auth, {
    importId: 'existing-name-conflict',
    records: [{ name: ' empresa abc ', type: 'institution' }],
    relationships: [],
  });
  assert(existingNameConflict.status === 409, `Expected existing name conflict to return 409, got ${existingNameConflict.status}.`);
  assert(existingNameConflict.body.issues.some((issue) => issue.code === 'record_name_conflict'), 'Existing name conflict issue was not returned.');
  assert(existingNameConflict.body.issues.some((issue) => issue.message === '"empresa abc" ya existe.' && issue.row === 2 && issue.column === 'name'), 'Existing name conflict details are not clear.');
  records = await loadRecords();
  assert(records.filter((record) => record.name === 'Empresa ABC').length === 1, 'Existing name conflict wrote a duplicate contact.');

  const recordsBeforeCombinedConflict = records.length;
  const relationshipsBeforeCombinedConflict = (await loadRelationships()).length;
  const combinedConflict = await importPayload(auth, {
    importId: 'combined-contact-and-relationship-conflict',
    records: [
      { name: ana.name, type: 'institution' },
      { name: company.name, type: 'person' },
    ],
    relationships: [{ source: ana.name, target: company.name }],
  });
  assert(combinedConflict.status === 409, `Expected combined conflicts to return 409, got ${combinedConflict.status}.`);
  assert(combinedConflict.body.issues.filter((issue) => issue.code === 'record_name_conflict').length === 2, 'Combined conflict did not return both contact errors.');
  assert(combinedConflict.body.issues.some((issue) => issue.code === 'relationship_conflict' && issue.message === 'Esta relación ya existe.' && issue.row === 2), 'Combined conflict did not return the relationship error.');
  assert((await loadRecords()).length === recordsBeforeCombinedConflict, 'Combined conflict wrote contact data.');
  assert((await loadRelationships()).length === relationshipsBeforeCombinedConflict, 'Combined conflict wrote relationship data.');

  const invalidEmailRecord = await createRecord(auth, {
    id: `manual-invalid-email-${randomBytes(8).toString('hex')}`,
    name: 'Manual Invalid Email',
    description: '',
    email: 'not-an-email',
    location: '',
    type: 'person',
  });
  assert(invalidEmailRecord.status === 400, `Invalid manual email was not rejected: ${invalidEmailRecord.status}.`);

  const manualRecordId = `manual-${randomBytes(8).toString('hex')}`;
  const manualCreate = await createRecord(auth, {
    id: manualRecordId,
    name: 'Manual Unico',
    description: '',
    email: '',
    location: '',
    type: 'person',
  });
  assert(manualCreate.status === 201, `Manual record creation failed with ${manualCreate.status}.`);

  const unauthorizedPosition = await fetch(
    `${baseUrl}/api/node-positions/${encodeURIComponent(manualRecordId)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: 321, y: 654 }),
    }
  );
  assert(unauthorizedPosition.status === 401, `Expected unauthorized node position write to return 401, got ${unauthorizedPosition.status}.`);

  const savedPosition = await saveNodePosition(auth, manualRecordId, 321, 654);
  assert(savedPosition.status === 200, `Saving node position failed with ${savedPosition.status}.`);
  assert(savedPosition.body.recordId === manualRecordId && savedPosition.body.x === 321 && savedPosition.body.y === 654, 'Saved node position response is incorrect.');

  const loadedPositions = await loadNodePositions();
  assert(loadedPositions.some((position) => position.recordId === manualRecordId && position.x === 321 && position.y === 654), 'Saved node position was not returned publicly.');

  const outOfBoundsPosition = await saveNodePosition(auth, manualRecordId, 999999, 654);
  assert(outOfBoundsPosition.status === 400, `Out-of-bounds position was not rejected: ${outOfBoundsPosition.status}.`);

  const invalidJsonRelationshipResponse = await fetch(`${baseUrl}/api/relationships`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: auth.cookie,
      'X-CSRF-Token': auth.csrfToken,
    },
    body: '{',
  });
  const invalidJsonRelationship = await jsonResponse(invalidJsonRelationshipResponse);
  assert(invalidJsonRelationship.status === 400 && invalidJsonRelationship.body.error === 'invalid_json', 'Invalid JSON was not reported as a client error.');

  const manualDuplicate = await createRecord(auth, {
    id: `manual-duplicate-${randomBytes(8).toString('hex')}`,
    name: ' manual unico ',
    description: '',
    email: '',
    location: '',
    type: 'company',
  });
  assert(manualDuplicate.status === 409, `Expected manual duplicate creation to return 409, got ${manualDuplicate.status}.`);

  const manualDelete = await deleteRecord(auth, manualRecordId);
  assert(manualDelete.status === 200, `Deleting the positioned record failed with ${manualDelete.status}.`);
  assert(!(await loadRecords()).some((record) => record.id === manualRecordId), 'Positioned record was not deleted.');
  assert(!(await loadNodePositions()).some((position) => position.recordId === manualRecordId), 'Node position was not deleted by the record cascade.');

  const manualEdit = await createRecord(auth, {
    id: `manual-edit-${randomBytes(8).toString('hex')}`,
    name: 'Manual Edit',
    description: '',
    email: '',
    location: '',
    type: 'person',
  });
  assert(manualEdit.status === 201, `Manual edit fixture creation failed with ${manualEdit.status}.`);
  const manualEditConflict = await updateRecord(auth, manualEdit.body.id, {
    ...manualEdit.body,
    name: ' empresa abc ',
  });
  assert(manualEditConflict.status === 409, `Expected manual duplicate edit to return 409, got ${manualEditConflict.status}.`);

  const newDuplicateImport = await importPayload(auth, {
    importId: 'new-duplicate-names',
    records: [
      { name: 'Nuevo Duplicado', type: 'person' },
      { name: 'Nuevo Duplicado', type: 'person' },
    ],
    relationships: [{ source: 'Nuevo Duplicado', target: 'Ana Pérez' }],
  });
  assert(newDuplicateImport.status === 422, `Expected duplicate new name to return 422, got ${newDuplicateImport.status}.`);
  assert(newDuplicateImport.body.issues.some((issue) => issue.code === 'duplicate_record_name'), 'Duplicate new name issue was not returned.');
  records = await loadRecords();
  assert(!records.some((record) => record.name === 'Nuevo Duplicado'), 'Duplicate-name import wrote partial contacts.');

  const missingReference = await importPayload(auth, {
    importId: 'missing-reference',
    records: [],
    relationships: [{ source: 'No Existe', target: 'Ana Pérez' }],
  });
  assert(missingReference.status === 422, `Expected missing reference to return 422, got ${missingReference.status}.`);
  assert(missingReference.body.issues.some((issue) => issue.row === 2 && issue.message.includes('"No Existe"')), 'Missing reference message is not clear.');

  const selfRelation = await importPayload(auth, {
    importId: 'self-relation',
    records: [],
    relationships: [{ source: 'Ana Pérez', target: 'Ana Pérez' }],
  });
  assert(selfRelation.status === 422, `Expected self relation to return 422, got ${selfRelation.status}.`);

  const duplicateRelation = await importPayload(auth, {
    importId: 'duplicate-relations',
    records: [],
    relationships: [
      { source: 'Ana Pérez', target: 'Empresa ABC' },
      { source: 'Ana Pérez', target: 'Empresa ABC' },
    ],
  });
  assert(duplicateRelation.status === 422, `Expected duplicate relation to return 422, got ${duplicateRelation.status}.`);
  assert(duplicateRelation.body.issues.some((issue) => issue.code === 'duplicate_relationship' && issue.row === 3), 'Duplicate relation message is not clear.');

  const inverseDuplicateRelation = await importPayload(auth, {
    importId: 'inverse-duplicate-relations',
    records: [],
    relationships: [
      { source: 'Ana Pérez', target: 'Empresa ABC' },
      { source: 'Empresa ABC', target: 'Ana Pérez' },
    ],
  });
  assert(inverseDuplicateRelation.status === 422, `Inverse duplicate relation was not rejected: ${inverseDuplicateRelation.status}.`);
  assert(inverseDuplicateRelation.body.issues.some((issue) => issue.code === 'duplicate_relationship' && issue.row === 3), 'Inverse duplicate relation was not reported on the second row.');

  const existingRelation = await importPayload(auth, {
    importId: 'existing-relation-conflict',
    records: [],
    relationships: [{ source: 'Ana Pérez', target: 'Empresa ABC' }],
  });
  assert(existingRelation.status === 409, `Expected existing relation conflict to return 409, got ${existingRelation.status}.`);
  assert(existingRelation.body.issues.some((issue) => issue.message === 'Esta relación ya existe.' && issue.row === 2), 'Existing relation conflict message is not clear.');

  const atomicImport = await importPayload(auth, {
    importId: 'atomic-invalid',
    records: [{ name: 'No Debe Persistir', type: 'person' }],
    relationships: [{ source: 'No Debe Persistir', target: 'No Existe' }],
  });
  assert(atomicImport.status === 422, `Expected atomic invalid import to return 422, got ${atomicImport.status}.`);
  records = await loadRecords();
  assert(!records.some((record) => record.name === 'No Debe Persistir'), 'Invalid import wrote a partial contact.');

  const idempotentPayload = {
    importId: 'idempotent-import',
    records: [{ name: 'Idempotente', type: 'institution' }],
    relationships: [],
  };
  const idempotentFirst = await importPayload(auth, idempotentPayload);
  const idempotentSecond = await importPayload(auth, idempotentPayload);
  assert(idempotentFirst.status === 201, `First idempotent import failed with ${idempotentFirst.status}.`);
  assert(idempotentSecond.status === 200 && idempotentSecond.body.idempotent === true, 'Repeated import was not idempotent.');
  records = await loadRecords();
  assert(records.filter((record) => record.name === 'Idempotente').length === 1, 'Idempotent import duplicated data.');

  const invalidFields = await importPayload(auth, {
    importId: 'invalid-fields',
    records: [{ name: '', type: '' }],
    relationships: [],
  });
  assert(invalidFields.status === 422, `Expected invalid fields to return 422, got ${invalidFields.status}.`);

  records = await loadRecords();
  const remainingCapacity = 1000 - records.length;
  const capacityRecords = Array.from({ length: remainingCapacity }, (_, index) => ({
    name: `Capacidad ${index}`,
    type: 'person',
  }));
  const capacityImport = await importPayload(auth, {
    importId: 'fill-capacity',
    records: capacityRecords,
    relationships: [],
  });
  assert(capacityImport.status === 201, `Filling the 1000-node capacity failed with ${capacityImport.status}.`);

  const overCapacity = await importPayload(auth, {
    importId: 'over-capacity',
    records: [{ name: 'Fuera de Capacidad', type: 'person' }],
    relationships: [],
  });
  assert(overCapacity.status === 409, `Expected over-capacity import to return 409, got ${overCapacity.status}.`);
  assert(overCapacity.body.error === 'node_limit_exceeded', 'Over-capacity error code is incorrect.');

  console.log('Import integration passed: friendly CSV, resolutions, duplicates, atomicity, idempotency, authorization, and 1000-node limit.');
} catch (error) {
  const details = error instanceof Error ? error.message : String(error);
  throw new Error(`${details}\nWorker output:\n${worker.getOutput()}`);
} finally {
  await stopWorker(worker.child);
  await removePersistDirectory();
}
