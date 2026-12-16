import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';

import Sidebar from './components/Sidebar';
import DetailsPanel from './components/DetailsPanel';
import NetworkGraph from './graph/NetworkGraph';
import RecordModal from './components/RecordModal';
import RelationshipModal from './components/RelationshipModal';
import BulkImportModal from './components/BulkImportModal';
import LoginModal from './components/LoginModal';
import NodeSearchModal from './components/NodeSearchModal';

import {
  ApiError,
  getAuthSession,
  loadData,
  loadNodePositions,
  createRecord,
  updateRecord as updateRecordApi,
  deleteRecord as deleteRecordApi,
  createRelationship,
  deleteRelationship as deleteRelationshipApi,
  logoutAdmin,
  setAuthFailureHandler,
} from './lib/api';
import type { NodePosition } from './lib/api';
import { MAX_NODES } from './lib/nodeLimits';
import { clampGraphPosition } from './lib/graphBounds';
import { shouldReplayGraphIntro } from './lib/bulkImportAnimation';
import type { BulkImportResult } from './lib/bulkImportTypes';
import type { AuthSession } from './lib/authTypes';

import type {
  AppData,
  ContactRecord,
  RecordType,
  Relationship,
} from './types/models';

const EMPTY_DATA: AppData = {
  records: [],
  relationships: [],
};

type SavedNodePosition = Pick<NodePosition, 'x' | 'y'>;

type RecordModalState =
  | { mode: 'new' }
  | { mode: 'edit'; recordId: string }
  | null;

const isMobilePanelLayout = () =>
  typeof window !== 'undefined' &&
  window.matchMedia(
    '(max-width: 760px), (orientation: landscape) and (pointer: coarse) and (hover: none) and (max-height: 500px)'
  ).matches;

export default function App() {
  const [data, setData] = useState<AppData>(EMPTY_DATA);
  const [savedPositions, setSavedPositions] = useState<
    Map<string, SavedNodePosition>
  >(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [authLoading, setAuthLoading] = useState(true);
  const [authSession, setAuthSession] = useState<AuthSession>({
    authenticated: false,
    csrfToken: '',
  });
  const [loginOpen, setLoginOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const [selectedId, setSelectedId] = useState<string>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | RecordType>('all');

  const [recordModal, setRecordModal] =
    useState<RecordModalState>(null);
  const [recordModalError, setRecordModalError] =
    useState<string>();

  const [relationModal, setRelationModal] = useState(false);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [graphIntroRequest, setGraphIntroRequest] = useState(0);

  // Los paneles laterales comienzan cerrados
  const [leftOpen, setLeftOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(false);

  const isAdmin = authSession.authenticated;

  // ==========================================
  // CARGA INICIAL DESDE D1
  // ==========================================

  useEffect(() => {
    let cancelled = false;

    const fetchData = async () => {
      try {
        setLoading(true);
        setError(undefined);

        const [dataResult, positionsResult] =
          await Promise.allSettled([
            loadData(),
            loadNodePositions(),
          ]);

        if (dataResult.status === 'rejected') {
          throw dataResult.reason;
        }

        const loadedData = dataResult.value;
        const loadedPositions =
          positionsResult.status === 'fulfilled'
            ? positionsResult.value
            : [];
        const recordIds = new Set(
          loadedData.records.map((record) => record.id)
        );
        const positionsById = new Map<string, SavedNodePosition>();

        loadedPositions.forEach((position) => {
          if (
            recordIds.has(position.recordId) &&
            Number.isFinite(position.x) &&
            Number.isFinite(position.y)
          ) {
            const safePosition = clampGraphPosition(
              position.x,
              position.y
            );
            positionsById.set(position.recordId, {
              x: safePosition.x,
              y: safePosition.y,
            });
          }
        });

        if (!cancelled) {
          setData(loadedData);
          setSavedPositions(positionsById);

          if (positionsResult.status === 'rejected') {
            console.error(positionsResult.reason);
            setError(
              'No se pudieron cargar las posiciones guardadas. Se utilizará la distribución automática.'
            );
          }
        }
      } catch (err) {
        console.error(err);

        if (!cancelled) {
          setError(
            'No se pudieron cargar los datos.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchData();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    setAuthFailureHandler(() => {
      if (!cancelled) {
        setAuthSession({ authenticated: false, csrfToken: '' });
        setError('La sesión expiró. Iniciá sesión nuevamente para continuar.');
      }
    });

    void getAuthSession()
      .then((session) => {
        if (!cancelled) {
          setAuthSession(session);
        }
      })
      .catch((err) => {
        console.error(err);
        if (!cancelled) {
          setAuthSession({ authenticated: false, csrfToken: '' });
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAuthLoading(false);
        }
      });

    return () => {
      cancelled = true;
      setAuthFailureHandler(undefined);
    };
  }, []);

  const selected = data.records.find(
    (record) => record.id === selectedId
  );

  const shown = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const filteredByType = data.records.filter(
      (record) => filter === 'all' || record.type === filter
    );

    if (!normalizedQuery) {
      return filteredByType;
    }

    const nameMatches = filteredByType.filter((record) =>
      record.name.toLocaleLowerCase().includes(normalizedQuery)
    );

    if (nameMatches.length > 0) {
      return nameMatches;
    }

    return filteredByType.filter((record) =>
      `${record.description} ${record.location || ''}`
        .toLocaleLowerCase()
        .includes(normalizedQuery)
    );
  }, [data.records, filter, query]);

  // ==========================================
  // RECORDS
  // ==========================================

  const saveRecord = async (record: ContactRecord) => {
    try {
      setError(undefined);
      setRecordModalError(undefined);

      if (recordModal?.mode === 'edit') {
        const savedRecord = await updateRecordApi(record);

        setData((currentData) => ({
          ...currentData,
          records: currentData.records.map((currentRecord) =>
            currentRecord.id === savedRecord.id
              ? savedRecord
              : currentRecord
          ),
        }));
      } else {
        const savedRecord = await createRecord(record);

        setData((currentData) => ({
          ...currentData,
          records: [
            ...currentData.records,
            savedRecord,
          ],
        }));
      }

      setSelectedId(record.id);
      setRecordModal(null);
      setRecordModalError(undefined);
    } catch (err) {
      console.error(err);

      const apiError = err instanceof ApiError ? err.body : undefined;
      const errorCode =
        typeof apiError === 'object' && apiError !== null && 'error' in apiError
          ? String((apiError as { error: unknown }).error)
          : undefined;
      const apiMessage =
        typeof apiError === 'object' && apiError !== null && 'message' in apiError
          ? String((apiError as { message: unknown }).message)
          : undefined;

      const message =
        apiMessage ||
        (errorCode === 'node_limit_exceeded'
          ? `La red alcanzó el límite de ${MAX_NODES.toLocaleString('es-AR')} nodos. Eliminá un registro antes de crear otro.`
          : recordModal?.mode === 'edit'
            ? 'No se pudo actualizar el registro.'
            : 'No se pudo crear el registro.');

      setRecordModalError(message);
      setError(message);
    }
  };

  const openNewRecord = () => {
    if (!isAdmin) {
      setLoginOpen(true);
      return;
    }

    if (data.records.length >= MAX_NODES) {
      setError(
        `La red alcanzó el límite de ${MAX_NODES.toLocaleString('es-AR')} nodos. Eliminá un registro antes de crear otro.`
      );
      return;
    }

    setRecordModalError(undefined);
    setRecordModal({ mode: 'new' });
  };

  const handleLoginSuccess = (session: AuthSession) => {
    setAuthSession(session);
    setLoginOpen(false);
    setError(undefined);
  };

  const handleLogout = async () => {
    try {
      await logoutAdmin();
    } catch (err) {
      console.error(err);
    } finally {
      setAuthSession({ authenticated: false, csrfToken: '' });
      setLoginOpen(false);
    }
  };

  const handleBulkImportSuccess = async (result: BulkImportResult) => {
    try {
      const loadedData = await loadData();
      setData(loadedData);
      setSelectedId(undefined);
      setError(undefined);

      if (shouldReplayGraphIntro(result)) {
        setGraphIntroRequest((request) => request + 1);
      }

      return true;
    } catch (err) {
      console.error(err);
      setError(
        'La importación se completó, pero no se pudo actualizar la vista. Volvé a intentar la carga de datos.'
      );
      return false;
    }
  };

  const handlePositionChange = useCallback(
    (recordId: string, position: SavedNodePosition) => {
      setSavedPositions((current) => {
        const next = new Map(current);
        next.set(recordId, position);
        return next;
      });
    },
    []
  );

  const handlePositionSaveError = useCallback(
    (recordId: string, reason?: string) => {
      setError(
        `No se pudo guardar la posición de "${recordId}" en D1.${
          reason ? ` ${reason}` : ' Verificá la conexión e intentá nuevamente.'
        }`
      );
    },
    []
  );

  const removeRecord = async () => {
    if (
      !selected ||
      !confirm(
        `¿Eliminar “${selected.name}” y todas sus relaciones?`
      )
    ) {
      return;
    }

    try {
      setError(undefined);

      await deleteRecordApi(selected.id);

      setData((currentData) => ({
        records: currentData.records.filter(
          (record) => record.id !== selected.id
        ),
        relationships: currentData.relationships.filter(
          (relationship) =>
            relationship.sourceId !== selected.id &&
            relationship.targetId !== selected.id
        ),
      }));

      setSavedPositions((current) => {
        if (!current.has(selected.id)) {
          return current;
        }

        const next = new Map(current);
        next.delete(selected.id);
        return next;
      });

      setSelectedId(undefined);
      setRightOpen(false);
    } catch (err) {
      console.error(err);

      setError(
        'No se pudo eliminar el registro.'
      );
    }
  };

  // ==========================================
  // RELATIONSHIPS
  // ==========================================

  const saveRel = async (
    relationship: Relationship
  ) => {
    try {
      setError(undefined);

      const savedRelationship =
        await createRelationship(relationship);

      setData((currentData) => ({
        ...currentData,
        relationships: [
          ...currentData.relationships,
          savedRelationship,
        ],
      }));

      setRelationModal(false);
    } catch (err) {
      console.error(err);

      setError(
        'No se pudo crear la relación.'
      );
    }
  };

  const removeRel = async (id: string) => {
    if (!confirm('¿Eliminar esta relación?')) {
      return;
    }

    try {
      setError(undefined);

      await deleteRelationshipApi(id);

      setData((currentData) => ({
        ...currentData,
        relationships:
          currentData.relationships.filter(
            (relationship) =>
              relationship.id !== id
          ),
      }));
    } catch (err) {
      console.error(err);

      setError(
        'No se pudo eliminar la relación.'
      );
    }
  };

  // ==========================================
  // GRAPH
  // ==========================================

  const handleGraphSelect = useCallback(
    (id: string) => {
      if (selectedId === id) {
        if (isMobilePanelLayout()) {
          setLeftOpen(false);
        }
        setRightOpen(true);
      } else {
        setSelectedId(id);
      }
    },
    [selectedId]
  );

  const toggleLeftPanel = useCallback(() => {
    const nextOpen = !leftOpen;

    if (nextOpen && isMobilePanelLayout()) {
      setRightOpen(false);
    }

    setLeftOpen(nextOpen);
  }, [leftOpen]);

  const toggleRightPanel = useCallback(() => {
    const nextOpen = !rightOpen;

    if (nextOpen && isMobilePanelLayout()) {
      setLeftOpen(false);
    }

    setRightOpen(nextOpen);
  }, [rightOpen]);

  const clearGraphSelection = useCallback(
    () => {
      setSelectedId(undefined);
      setRightOpen(false);
    },
    []
  );

  // ==========================================
  // LOADING
  // ==========================================

  if (loading) {
    return (
      <main className="app-shell">
        <div className="app-loading">
          Cargando red...
        </div>
      </main>
    );
  }

  // ==========================================
  // APP
  // ==========================================

  return (
    <main
      className={`app-shell ${
        leftOpen ? 'left-open' : 'left-closed'
      } ${
        rightOpen ? 'right-open' : 'right-closed'
      }`}
    >
      {error && (
        <div className="app-error" role="alert">
          {error}
        </div>
      )}

      <Sidebar
        open={leftOpen}
        onToggle={toggleLeftPanel}
        records={shown}
        selectedId={selectedId}
        query={query}
        setQuery={setQuery}
        filter={filter}
        setFilter={setFilter}
        onSelect={setSelectedId}
        nodeCount={data.records.length}
        onNew={openNewRecord}
        onBulkImport={() => setBulkImportOpen(true)}

        isAdmin={isAdmin}
        authLoading={authLoading}
        adminEmail={authSession.user?.username ?? undefined}
        onLogin={() => setLoginOpen(true)}
        onLogout={() => void handleLogout()}
      />

      <NetworkGraph
        records={data.records}
        relationships={data.relationships}
        graphIntroRequest={graphIntroRequest}
        selectedId={selectedId}
        onSelect={handleGraphSelect}
        onClear={clearGraphSelection}
        canEdit={isAdmin}
        savedPositions={savedPositions}
        onPositionChange={handlePositionChange}
        onPositionSaveError={handlePositionSaveError}
      />

      <button
        className="floating-search-button"
        type="button"
        aria-label="Buscar nodos"
        title="Buscar nodos"
        onClick={() => setSearchOpen(true)}
      >
        <Search size={24} strokeWidth={2} aria-hidden="true" />
      </button>

      {searchOpen && (
        <NodeSearchModal
          records={shown}
          nodeCount={data.records.length}
          selectedId={selectedId}
          query={query}
          setQuery={setQuery}
          filter={filter}
          setFilter={setFilter}
          onSelect={(id) => {
            setSelectedId(id);
            setSearchOpen(false);
          }}
          onClose={() => setSearchOpen(false)}
        />
      )}

      <DetailsPanel
        open={rightOpen}
        onToggle={toggleRightPanel}
        record={selected}
        records={data.records}
        relationships={data.relationships}
        onSelect={setSelectedId}
        onEdit={() => {
          if (selected) {
            setRecordModalError(undefined);
            setRecordModal({
              mode: 'edit',
              recordId: selected.id,
            });
          }
        }}
        onDelete={removeRecord}
        onAddRelation={() =>
          setRelationModal(true)
        }
        onDeleteRelation={removeRel}
        isAdmin={isAdmin}
      />

      {recordModal && (
        <RecordModal
          key={
            recordModal.mode === 'edit'
              ? `edit:${recordModal.recordId}`
              : 'new'
          }
          mode={recordModal.mode}
          error={recordModalError}
          record={
            recordModal.mode === 'edit'
              ? data.records.find(
                  (record) =>
                    record.id === recordModal.recordId
                )
              : undefined
          }
          onClose={() => {
            setRecordModal(null);
            setRecordModalError(undefined);
          }}
          onSave={saveRecord}
        />
      )}

      {relationModal && selected && (
        <RelationshipModal
          current={selected}
          records={data.records}
          relationships={data.relationships}
          onClose={() =>
            setRelationModal(false)
          }
          onSave={saveRel}
        />
      )}

      {bulkImportOpen && (
        <BulkImportModal
          existingNodeCount={data.records.length}
          existingRecords={data.records}
          existingRelationships={data.relationships}
          onClose={() => setBulkImportOpen(false)}
          onImportSuccess={handleBulkImportSuccess}
        />
      )}

      {loginOpen && (
        <LoginModal
          onClose={() => setLoginOpen(false)}
          onSuccess={handleLoginSuccess}
        />
      )}
    </main>
  );
}
