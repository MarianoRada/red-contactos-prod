import { Building2, FolderKanban, Search, UserRound } from 'lucide-react';
import Modal from './Modal';
import type { ContactRecord, RecordType } from '../types/models';

const icon = { person: UserRound, company: Building2, institution: FolderKanban };
const label = { person: 'Persona', company: 'Ecosistema', institution: 'Entidad' };

type NodeSearchModalProps = {
  records: ContactRecord[];
  nodeCount: number;
  selectedId?: string;
  query: string;
  setQuery: (value: string) => void;
  filter: 'all' | RecordType;
  setFilter: (value: 'all' | RecordType) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
};

export default function NodeSearchModal({
  records,
  nodeCount,
  selectedId,
  query,
  setQuery,
  filter,
  setFilter,
  onSelect,
  onClose,
}: NodeSearchModalProps) {
  return (
    <Modal title="Buscar nodos" onClose={onClose} className="node-search-modal">
      <div className="search node-search-input">
        <Search size={17} aria-hidden="true" />
        <input
          aria-label="Buscar nodos"
          placeholder="Buscar en la red..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          autoFocus
        />
      </div>

      <div className="filters">
        {([
          ['all', 'Todos'],
          ['person', 'Personas'],
          ['company', 'Ecosistemas'],
          ['institution', 'Entidades'],
        ] as const).map(([value, text]) => (
          <button
            className={filter === value ? 'active' : ''}
            key={value}
            onClick={() => setFilter(value)}
          >
            {text}
          </button>
        ))}
      </div>

      <div className="node-capacity" aria-label="Capacidad de nodos">
        Nodos encontrados: {records.length.toLocaleString('es-AR')} de {nodeCount.toLocaleString('es-AR')}
      </div>

      <div className="record-list">
        {records.map((record) => {
          const Icon = icon[record.type];
          return (
            <button
              key={record.id}
              className={'record-row ' + (selectedId === record.id ? 'selected' : '')}
              onClick={() => onSelect(record.id)}
            >
              <span className={'type-icon ' + record.type}><Icon size={16} /></span>
              <span>
                <strong>{record.name}</strong>
                <small>{label[record.type]}</small>
              </span>
            </button>
          );
        })}
        {records.length === 0 && <div className="empty-list">No encontramos registros.</div>}
      </div>
    </Modal>
  );
}
