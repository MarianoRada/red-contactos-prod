import type { AppData, ContactRecord, Relationship } from '../types/models';
import {
  canonicalizeRelationshipPair,
  dedupeRelationshipPairs,
  relationshipPairKey,
} from './relationshipPairs';

export { canonicalizeRelationshipPair, relationshipPairKey };

export function dedupeRelationships(
  relationships: Relationship[]
): Relationship[] {
  return dedupeRelationshipPairs(relationships);
}

export const getRelationsFor = (
  id: string,
  relationships: Relationship[]
) => dedupeRelationships(
  relationships.filter(
    (relationship) =>
      relationship.sourceId === id || relationship.targetId === id
  )
);

export const getOtherId = (relationship: Relationship, id: string) =>
  relationship.sourceId === id
    ? relationship.targetId
    : relationship.sourceId;

export const getRecord = (
  id: string,
  records: ContactRecord[]
) => records.find((record) => record.id === id);

export function addRecord(
  data: AppData,
  record: ContactRecord
): AppData {
  return { ...data, records: [...data.records, record] };
}

export function updateRecord(
  data: AppData,
  record: ContactRecord
): AppData {
  return {
    ...data,
    records: data.records.map((currentRecord) =>
      currentRecord.id === record.id ? record : currentRecord
    ),
  };
}

export function deleteRecord(data: AppData, id: string): AppData {
  return {
    records: data.records.filter((record) => record.id !== id),
    relationships: data.relationships.filter(
      (relationship) =>
        relationship.sourceId !== id && relationship.targetId !== id
    ),
  };
}

export function addRelationship(
  data: AppData,
  relationship: Relationship
): AppData {
  const [sourceId, targetId] = canonicalizeRelationshipPair(
    relationship.sourceId,
    relationship.targetId
  );

  return {
    ...data,
    relationships: dedupeRelationships([
      ...data.relationships,
      { ...relationship, sourceId, targetId },
    ]),
  };
}

export function deleteRelationship(
  data: AppData,
  id: string
): AppData {
  return {
    ...data,
    relationships: data.relationships.filter(
      (relationship) => relationship.id !== id
    ),
  };
}
