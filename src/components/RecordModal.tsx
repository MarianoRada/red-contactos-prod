import { useState } from 'react';
import Modal from './Modal';
import type { ContactRecord } from '../types/models';
import {
  isValidEmail,
  MAX_INPUT_LENGTHS,
} from '../lib/inputValidation';
import {
  buildRecordModalPayload,
  type RecordModalDraft,
  type RecordModalMode,
} from '../lib/recordModal';

type RecordModalProps = {
  mode: RecordModalMode;
  record?: ContactRecord;
  error?: string;
  onClose: () => void;
  onSave: (record: ContactRecord) => void;
};

export default function RecordModal({
  mode,
  record,
  error,
  onClose,
  onSave,
}: RecordModalProps) {
  const [type, setType] = useState(record?.type || 'person');
  const [name, setName] = useState(record?.name || '');
  const [description, setDescription] = useState(record?.description || '');
  const [email, setEmail] = useState(record?.email || '');
  const [location, setLocation] = useState(record?.location || '');
  const [validationError, setValidationError] = useState<string>();
  const unavailable = mode === 'edit' && !record;

  if (unavailable) {
    return (
      <Modal title="Registro no disponible" onClose={onClose}>
        <div className="form-error full" role="alert">
          El registro que estabas editando ya no está disponible.
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </Modal>
    );
  }

  const formError = validationError || error;

  return (
    <Modal
      title={mode === 'edit' ? 'Editar registro' : 'Nuevo registro'}
      onClose={onClose}
    >
      <form onSubmit={(event) => {
        event.preventDefault();

        const normalizedName = name.trim();
        const normalizedEmail = email.trim();

        if (!normalizedName) {
          setValidationError('El nombre es obligatorio.');
          return;
        }

        if (normalizedEmail && !isValidEmail(normalizedEmail)) {
          setValidationError('El email no tiene un formato válido.');
          return;
        }

        setValidationError(undefined);

        const draft: RecordModalDraft = {
          type,
          name: normalizedName,
          description,
          email: normalizedEmail,
          location,
        };
        const payload = buildRecordModalPayload(
          mode,
          record,
          draft,
          mode === 'new' ? crypto.randomUUID() : ''
        );

        if (payload) {
          onSave(payload);
        }
      }}>
        <div className="form-grid">
          <label>
            Tipo
            <select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
              <option value="person">Persona</option>
              <option value="company">Ecosistema</option>
              <option value="institution">Entidad</option>
            </select>
          </label>
          <label>
            Nombre *
            <input
              autoFocus
              required
              maxLength={MAX_INPUT_LENGTHS.name}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="full">
            Descripción
            <textarea
              rows={4}
              maxLength={MAX_INPUT_LENGTHS.description}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {type !== 'institution' && (
            <label>
              Email
              <input
                type="email"
                maxLength={MAX_INPUT_LENGTHS.email}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
          )}
          <label>
            Ubicación
            <input
              maxLength={MAX_INPUT_LENGTHS.location}
              value={location}
              onChange={(event) => setLocation(event.target.value)}
            />
          </label>
          {formError && (
            <p className="form-error full" role="alert">
              {formError}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={onClose}>Cancelar</button>
          <button className="btn primary">Guardar</button>
        </div>
      </form>
    </Modal>
  );
}
