import {
  Building2,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  Link2,
  Mail,
  MapPin,
  Plus,
  Trash2,
  UserRound,
  Pencil,
  X,
} from 'lucide-react';
import { useMemo } from 'react';
import type { ContactRecord, Relationship } from '../types/models';
import {
  dedupeRelationships,
  getOtherId,
} from '../lib/relations';

const icons = {
  person: UserRound,
  company: Building2,
  institution: FolderKanban,
};

const labels = {
  person: 'Persona',
  company: 'Ecosistema',
  institution: 'Entidad',
};

type DetailsPanelProps = {
  open: boolean;
  onToggle: () => void;
  record?: ContactRecord;
  records: ContactRecord[];
  relationships: Relationship[];
  onSelect: (id: string) => void;
  onEdit: () => void;
  onDelete: () => void;
  onAddRelation: () => void;
  onDeleteRelation: (id: string) => void;
  isAdmin: boolean;
};

export default function DetailsPanel({
  open,
  onToggle,
  record,
  records,
  relationships,
  onSelect,
  onEdit,
  onDelete,
  onAddRelation,
  onDeleteRelation,
  isAdmin,
}: DetailsPanelProps) {
  const relationshipsByNode = useMemo(() => {
    if (!open || !record) {
      return new Map<string, Relationship[]>();
    }

    const index = new Map<string, Relationship[]>();

    dedupeRelationships(relationships).forEach((relationship) => {
      const sourceRelations =
        index.get(relationship.sourceId) ?? [];
      const targetRelations =
        index.get(relationship.targetId) ?? [];

      sourceRelations.push(relationship);
      targetRelations.push(relationship);
      index.set(relationship.sourceId, sourceRelations);
      index.set(relationship.targetId, targetRelations);
    });

    return index;
  }, [open, record, relationships]);

  const recordsById = useMemo(
    () =>
      open && record
        ? new Map(records.map((item) => [item.id, item]))
        : new Map<string, ContactRecord>(),
    [open, record, records]
  );

  if (!record) {
    return null;
  }

  if (!open) {
    return (
      <button className="panel-reopen right" onClick={onToggle} aria-label="Mostrar panel de detalles" title="Mostrar detalles">
        <Link2 size={18} />
        <ChevronLeft size={22} />
      </button>
    );
  }

  const rels = relationshipsByNode.get(record.id) ?? [];
  const Icon = icons[record.type];

  return (
    <aside className="details">
      <button className="panel-toggle details-toggle" onClick={onToggle} aria-label="Ocultar panel de detalles" title="Ocultar panel">
        <ChevronRight size={19} />
      </button>
      <div className="detail-head">
        <span className={'hero-icon ' + record.type}><Icon size={21} /></span>
        <span className="type-pill">{labels[record.type]}</span>
        <h2>{record.name}</h2>
        <p>{record.description || 'Sin descripción.'}</p>
      </div>
      <div className="meta">
        {record.email && <div><Mail size={15} /><span>{record.email}</span></div>}
        {record.location && <div><MapPin size={15} /><span>{record.location}</span></div>}
        <div><Link2 size={15} /><span>{rels.length} {rels.length === 1 ? 'conexión' : 'conexiones'}</span></div>
      </div>
      {isAdmin && (
        <div className="detail-actions">
          <button className="btn secondary" onClick={onEdit}><Pencil size={15} /> Editar</button>
          <button className="btn danger-soft" onClick={onDelete}><Trash2 size={15} /> Eliminar</button>
        </div>
      )}
      <div className="relations-head">
        <h3>Conexiones</h3>
        {isAdmin && <button className="btn small primary" onClick={onAddRelation}><Plus size={15} /> Agregar</button>}
      </div>
      <div className="relation-list">
        {rels.map((rel) => {
          const other = recordsById.get(getOtherId(rel, record.id));
          if (!other) return null;
          const OtherIcon = icons[other.type];
          return (
            <div className="relation-card" key={rel.id}>
              <button onClick={() => onSelect(other.id)}>
                <span className={'type-icon ' + other.type}><OtherIcon size={15} /></span>
                <span><strong>{other.name}</strong><small>{labels[other.type]}</small></span>
              </button>
              {isAdmin && <button className="mini-delete" aria-label={`Eliminar relación con ${other.name}`} onClick={() => onDeleteRelation(rel.id)}><X size={15} /></button>}
            </div>
          );
        })}
        {rels.length === 0 && <p className="muted">Este registro todavía no tiene conexiones.</p>}
      </div>
    </aside>
  );
}
