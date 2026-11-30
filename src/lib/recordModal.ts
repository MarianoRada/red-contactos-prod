import type { ContactRecord, RecordType } from '../types/models';

export type RecordModalMode = 'new' | 'edit';

export type RecordModalDraft = {
  type: RecordType;
  name: string;
  description: string;
  email: string;
  location: string;
};

export function buildRecordModalPayload(
  mode: RecordModalMode,
  record: ContactRecord | undefined,
  draft: RecordModalDraft,
  generatedId: string
): ContactRecord | undefined {
  if (mode === 'edit' && !record) {
    return undefined;
  }

  return {
    id: mode === 'edit' ? record!.id : generatedId,
    name: draft.name.trim(),
    description: draft.description.trim(),
    email: draft.email.trim() || undefined,
    location: draft.location.trim() || undefined,
    type: draft.type,
  };
}
