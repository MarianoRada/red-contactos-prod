import { useMemo, useState } from 'react';
import Modal from './Modal';
import type { ContactRecord, Relationship } from '../types/models';
import { relationshipPairKey } from '../lib/relationshipPairs';

type RelationshipModalProps = {
  current: ContactRecord;
  records: ContactRecord[];
  relationships: Relationship[];
  onClose: () => void;
  onSave: (relationship: Relationship) => void;
};

export default function RelationshipModal({
  current,
  records,
  relationships,
  onClose,
  onSave,
}: RelationshipModalProps) {
  const options = useMemo(
    () => records.filter((record) => record.id !== current.id),
    [records, current]
  );
  const [target, setTarget] = useState(options[0]?.id ?? '');
  const selectedPairKey = target
    ? relationshipPairKey(current.id, target)
    : undefined;
  const duplicate = relationships.some(
    (relationship) =>
      relationshipPairKey(
        relationship.sourceId,
        relationship.targetId
      ) === selectedPairKey
  );

  return (
    <Modal title="Agregar conexión" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!target || duplicate) {
            return;
          }

          onSave({
            id: crypto.randomUUID(),
            sourceId: current.id,
            targetId: target,
          });
        }}
      >
        <div className="form-grid">
          <label>
            Registro actual
            <input value={current.name} disabled />
          </label>
          <label>
            Conectar con
            <select value={target} onChange={(event) => setTarget(event.target.value)}>
              {options.map((record) => (
                <option key={record.id} value={record.id}>
                  {record.name}
                </option>
              ))}
            </select>
          </label>
          {duplicate && (
            <p className="form-error full">
              Esta conexión ya existe entre esos dos registros.
            </p>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={onClose}>
            Cancelar
          </button>
          <button disabled={!target || duplicate} className="btn primary">
            Crear conexión
          </button>
        </div>
      </form>
    </Modal>
  );
}
