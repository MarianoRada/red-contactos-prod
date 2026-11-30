export type ImportReferenceKind = 'existing_id' | 'record_key';

export type ImportReference = {
  kind: ImportReferenceKind;
  value: string;
};

export function existingIdReference(value: string): ImportReference {
  return { kind: 'existing_id', value };
}

export function recordKeyReference(value: string): ImportReference {
  return { kind: 'record_key', value };
}

function importReferenceIdentity(reference: ImportReference) {
  return JSON.stringify([reference.kind, reference.value]);
}

export function importReferencePairKey(
  first: ImportReference,
  second: ImportReference
) {
  return JSON.stringify(
    [importReferenceIdentity(first), importReferenceIdentity(second)].sort()
  );
}

export function isImportReference(value: unknown): value is ImportReference {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    (candidate.kind === 'existing_id' || candidate.kind === 'record_key') &&
    typeof candidate.value === 'string'
  );
}

export function hasControlCharacters(value: string) {
  return /[\u0000-\u001F\u007F]/.test(value);
}
