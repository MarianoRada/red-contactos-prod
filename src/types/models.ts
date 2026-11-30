export type RecordType = 'person' | 'company' | 'institution';

export interface ContactRecord {
  id: string;
  name: string;
  description: string;
  email?: string;
  location?: string;
  type: RecordType;
}

export interface Relationship {
  id: string;
  sourceId: string;
  targetId: string;
}

export interface AppData {
  records: ContactRecord[];
  relationships: Relationship[];
}
