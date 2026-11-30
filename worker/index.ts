import { handleBulkImport } from './import';
import { handleAuthRequest, requireAdminRequest } from './auth';
import { MAX_NODES } from '../src/lib/nodeLimits';
import {
  findRecordNameConflict,
  isRecordNameUniqueViolation,
} from './recordNames';
import {
  canonicalizeRelationshipPair,
  relationshipPairKey,
} from '../src/lib/relationshipPairs';
import {
  GRAPH_POSITION_BOUNDS,
  isWithinGraphPositionBounds,
} from '../src/lib/graphBounds';
import {
  isValidEmail,
  MAX_INPUT_LENGTHS,
} from '../src/lib/inputValidation';

interface Env {
  DB: D1Database;
  ADMIN_BOOTSTRAP_TOKEN?: string;
  ADMIN_PASSWORD_RESET_TOKEN?: string;
  IMPORT_ENABLED?: string;
}

interface ContactRecord {
  id: string;
  name: string;
  description: string;
  email?: string;
  location?: string;
  type: 'person' | 'company' | 'institution';
}

interface Relationship {
  id: string;
  sourceId: string;
  targetId: string;
}

interface NodePosition {
  recordId: string;
  x: number;
  y: number;
}

const json = (data: unknown, status = 200) =>
  Response.json(data, { status });

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonObject(
  request: Request
): Promise<JsonObject | Response> {
  let value: unknown;

  try {
    value = await request.json();
  } catch {
    return json(
      {
        error: 'invalid_json',
        message: 'El cuerpo de la solicitud debe ser JSON válido.',
      },
      400
    );
  }

  if (!isJsonObject(value)) {
    return json(
      {
        error: 'invalid_payload',
        message: 'El cuerpo de la solicitud debe ser un objeto JSON.',
      },
      400
    );
  }

  return value;
}

function validationError(message: string, details?: unknown) {
  return json(
    {
      error: 'validation_failed',
      message,
      ...(details === undefined ? {} : { details }),
    },
    400
  );
}

function readRequiredString(
  body: JsonObject,
  field: string,
  maxLength: number
) {
  const value = body[field];

  if (typeof value !== 'string') {
    return {
      error: validationError(`El campo "${field}" debe ser texto.`),
    };
  }

  const normalized = value.trim();

  if (!normalized) {
    return {
      error: validationError(`El campo "${field}" es obligatorio.`),
    };
  }

  if (normalized.length > maxLength) {
    return {
      error: validationError(
        `El campo "${field}" supera el máximo de ${maxLength} caracteres.`
      ),
    };
  }

  return { value: normalized };
}

function readOptionalString(
  body: JsonObject,
  field: string,
  maxLength: number
) {
  const value = body[field];

  if (value === undefined || value === null) {
    return { value: undefined };
  }

  if (typeof value !== 'string') {
    return {
      error: validationError(`El campo "${field}" debe ser texto.`),
    };
  }

  const normalized = value.trim();

  if (normalized.length > maxLength) {
    return {
      error: validationError(
        `El campo "${field}" supera el máximo de ${maxLength} caracteres.`
      ),
    };
  }

  return { value: normalized || undefined };
}

function readEmail(body: JsonObject) {
  const result = readOptionalString(
    body,
    'email',
    MAX_INPUT_LENGTHS.email
  );

  if ('error' in result || !result.value) {
    return result;
  }

  if (!isValidEmail(result.value)) {
    return {
      error: validationError('El email no tiene un formato válido.'),
    };
  }

  return result;
}

function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

function validateRecordBody(
  body: JsonObject,
  options: { requireId: boolean }
): { record?: ContactRecord; error?: Response } {
  const id = options.requireId
    ? readRequiredString(body, 'id', MAX_INPUT_LENGTHS.id)
    : { value: undefined };
  const name = readRequiredString(
    body,
    'name',
    MAX_INPUT_LENGTHS.name
  );
  const description = readOptionalString(
    body,
    'description',
    MAX_INPUT_LENGTHS.description
  );
  const email = readEmail(body);
  const location = readOptionalString(
    body,
    'location',
    MAX_INPUT_LENGTHS.location
  );

  if (
    'error' in id ||
    'error' in name ||
    'error' in description ||
    'error' in email ||
    'error' in location
  ) {
    const error = [id, name, description, email, location].find(
      (result) => 'error' in result
    );

    return {
      error: error && 'error' in error ? error.error : undefined,
    };
  }

  if (
    typeof body.type !== 'string' ||
    !['person', 'company', 'institution'].includes(body.type)
  ) {
    return {
      error: validationError('Tipo de registro inválido.'),
    };
  }

  return {
    record: {
      id: id.value ?? '',
      name: name.value,
      description: description.value ?? '',
      email: email.value,
      location: location.value,
      type: body.type as ContactRecord['type'],
    },
  };
}

function validateRelationshipBody(
  body: JsonObject,
  options: { requireId: boolean }
): { relationship?: Relationship; error?: Response } {
  const id = options.requireId
    ? readRequiredString(body, 'id', MAX_INPUT_LENGTHS.id)
    : { value: undefined };
  const sourceId = readRequiredString(
    body,
    'sourceId',
    MAX_INPUT_LENGTHS.id
  );
  const targetId = readRequiredString(
    body,
    'targetId',
    MAX_INPUT_LENGTHS.id
  );

  if ('type' in body) {
    return {
      error: validationError(
        'Los tipos de relación ya no son compatibles.'
      ),
    };
  }

  if (
    'error' in id ||
    'error' in sourceId ||
    'error' in targetId
  ) {
    const error = [id, sourceId, targetId].find(
      (result) => 'error' in result
    );

    return {
      error: error && 'error' in error ? error.error : undefined,
    };
  }

  if (sourceId.value === targetId.value) {
    return {
      error: json(
        {
          error: 'self_relationship',
          message:
            'Una relación no puede apuntar al mismo registro en ambos extremos.',
        },
        422
      ),
    };
  }

  const [canonicalSourceId, canonicalTargetId] =
    canonicalizeRelationshipPair(sourceId.value, targetId.value);

  return {
    relationship: {
      id: id.value ?? '',
      sourceId: canonicalSourceId,
      targetId: canonicalTargetId,
    },
  };
}

async function countRecords(db: D1Database) {
  const result = await db
    .prepare('SELECT COUNT(*) AS count FROM records')
    .first<{ count: number }>();

  return Number(result?.count ?? 0);
}

async function missingRelationshipEndpoint(
  db: D1Database,
  sourceId: string,
  targetId: string
) {
  const { results } = await db
    .prepare(`
      SELECT id
      FROM records
      WHERE id IN (?, ?)
    `)
    .bind(sourceId, targetId)
    .all<{ id: string }>();

  const existingIds = new Set(results.map((record) => record.id));

  if (!existingIds.has(sourceId)) {
    return sourceId;
  }

  if (!existingIds.has(targetId)) {
    return targetId;
  }

  return undefined;
}

function isNodeLimitError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /MAX_NODES_EXCEEDED/i.test(message);
}

function isRelationshipUniqueViolation(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /unique constraint failed:.*relationships/i.test(message);
}

function nodeLimitResponse(existingNodes: number) {
  return json(
    {
      error: 'node_limit_exceeded',
      message: `La red ya alcanzó el límite de ${MAX_NODES.toLocaleString('es-AR')} nodos.`,
      details: {
        maxNodes: MAX_NODES,
        existingNodes,
        requestedNodes: 1,
        availableNodes: Math.max(MAX_NODES - existingNodes, 0),
      },
    },
    409
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      const authResponse = await handleAuthRequest(request, env);
      if (authResponse) {
        return authResponse;
      }

      const isWriteRequest = !['GET', 'HEAD', 'OPTIONS'].includes(
        request.method.toUpperCase()
      );

      if (isWriteRequest) {
        const authorizationResponse = await requireAdminRequest(request, env);
        if (authorizationResponse) {
          return authorizationResponse;
        }
      }

      if (
        request.method === 'POST' &&
        url.pathname === '/api/admin/import'
      ) {
        return await handleBulkImport(request, env);
      }

      // ==========================================
      // RECORDS
      // ==========================================

      // GET /api/records
      if (
        request.method === 'GET' &&
        url.pathname === '/api/records'
      ) {
        const { results } = await env.DB
          .prepare(`
            SELECT
              id,
              name,
              description,
              email,
              location,
              type
            FROM records
            ORDER BY name ASC
          `)
          .all();

        return json(results);
      }

      // POST /api/records
      if (
        request.method === 'POST' &&
        url.pathname === '/api/records'
      ) {
        const rawBody = await readJsonObject(request);
        if (isResponse(rawBody)) {
          return rawBody;
        }

        const recordValidation = validateRecordBody(rawBody, {
          requireId: true,
        });
        if (recordValidation.error || !recordValidation.record) {
          return recordValidation.error ?? validationError('Registro inválido.');
        }

        const body = recordValidation.record;
        const name = typeof body.name === 'string' ? body.name.trim() : '';

        if (!body.id || !name || !body.type) {
          return json(
            { error: 'id, name y type son obligatorios' },
            400
          );
        }

        if (
          !['person', 'company', 'institution'].includes(body.type)
        ) {
          return json(
            { error: 'Tipo de registro inválido' },
            400
          );
        }

        const nameConflict = await findRecordNameConflict(env.DB, name);
        if (nameConflict) {
          return json(
            {
              error: 'duplicate_record_name',
              message: `Ya existe un registro con el nombre "${nameConflict.name}".`,
              details: { existingId: nameConflict.id },
            },
            409
          );
        }

        const existingNodes = await countRecords(env.DB);
        if (existingNodes >= MAX_NODES) {
          return nodeLimitResponse(existingNodes);
        }

        try {
          await env.DB
            .prepare(`
              INSERT INTO records (
                id,
                name,
                description,
                email,
                location,
                type
              )
              VALUES (?, ?, ?, ?, ?, ?)
            `)
            .bind(
              body.id,
              name,
              body.description ?? '',
              body.email ?? null,
              body.location ?? null,
              body.type
            )
            .run();
        } catch (error) {
          if (isNodeLimitError(error)) {
            return nodeLimitResponse(existingNodes);
          }

          if (isRecordNameUniqueViolation(error)) {
            return json(
              {
                error: 'duplicate_record_name',
                message: `Ya existe un registro con el nombre "${name}".`,
              },
              409
            );
          }

          throw error;
        }

        return json({ ...body, name }, 201);
      }

      const recordMatch = url.pathname.match(
        /^\/api\/records\/([^/]+)$/
      );

      // PUT /api/records/:id
      if (
        request.method === 'PUT' &&
        recordMatch
      ) {
        const id = decodeURIComponent(recordMatch[1]);
        const rawBody = await readJsonObject(request);
        if (isResponse(rawBody)) {
          return rawBody;
        }

        const recordValidation = validateRecordBody(rawBody, {
          requireId: false,
        });
        if (recordValidation.error || !recordValidation.record) {
          return recordValidation.error ?? validationError('Registro inválido.');
        }

        const body = {
          ...recordValidation.record,
          id,
        };
        const name = typeof body.name === 'string' ? body.name.trim() : '';

        if (!name || !body.type) {
          return json(
            { error: 'name y type son obligatorios' },
            400
          );
        }

        if (
          !['person', 'company', 'institution'].includes(body.type)
        ) {
          return json(
            { error: 'Tipo de registro inválido' },
            400
          );
        }

        const nameConflict = await findRecordNameConflict(env.DB, name, id);
        if (nameConflict) {
          return json(
            {
              error: 'duplicate_record_name',
              message: `Ya existe un registro con el nombre "${nameConflict.name}".`,
              details: { existingId: nameConflict.id },
            },
            409
          );
        }

        let result;
        try {
          result = await env.DB
            .prepare(`
              UPDATE records
              SET
                name = ?,
                description = ?,
                email = ?,
                location = ?,
                type = ?,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `)
            .bind(
              name,
              body.description ?? '',
              body.email ?? null,
              body.location ?? null,
              body.type,
              id
            )
            .run();
        } catch (error) {
          if (isRecordNameUniqueViolation(error)) {
            return json(
              {
                error: 'duplicate_record_name',
                message: `Ya existe un registro con el nombre "${name}".`,
              },
              409
            );
          }

          throw error;
        }

        if (result.meta.changes === 0) {
          return json(
            { error: 'Registro no encontrado' },
            404
          );
        }

        return json({
          ...body,
          name,
          id,
        });
      }

      // DELETE /api/records/:id
      if (
        request.method === 'DELETE' &&
        recordMatch
      ) {
        const id = decodeURIComponent(recordMatch[1]);

        const result = await env.DB
          .prepare(`
            DELETE FROM records
            WHERE id = ?
          `)
          .bind(id)
          .run();

        if (result.meta.changes === 0) {
          return json(
            { error: 'Registro no encontrado' },
            404
          );
        }

        return json({
          success: true,
          id,
        });
      }

      // ==========================================
      // RELATIONSHIPS
      // ==========================================

      // GET /api/relationships
      if (
        request.method === 'GET' &&
        url.pathname === '/api/relationships'
      ) {
        const { results } = await env.DB
          .prepare(`
            SELECT
              MIN(id) AS id,
              CASE
                WHEN source_id < target_id THEN source_id
                ELSE target_id
              END AS sourceId,
              CASE
                WHEN source_id < target_id THEN target_id
                ELSE source_id
              END AS targetId
            FROM relationships
            GROUP BY
              CASE
                WHEN source_id < target_id THEN source_id
                ELSE target_id
              END,
              CASE
                WHEN source_id < target_id THEN target_id
                ELSE source_id
              END
          `)
          .all();

        return json(results);
      }

      // POST /api/relationships
      if (
        request.method === 'POST' &&
        url.pathname === '/api/relationships'
      ) {
        const rawBody = await readJsonObject(request);
        if (isResponse(rawBody)) {
          return rawBody;
        }

        const relationshipValidation = validateRelationshipBody(
          rawBody,
          { requireId: true }
        );
        if (
          relationshipValidation.error ||
          !relationshipValidation.relationship
        ) {
          return (
            relationshipValidation.error ??
            validationError('Relación inválida.')
          );
        }

        const body = relationshipValidation.relationship;

        if (
          !body.id ||
          !body.sourceId ||
          !body.targetId
        ) {
          return json(
            {
              error:
                'id, sourceId y targetId son obligatorios',
            },
            400
          );
        }

        if ('type' in body) {
          return json(
            { error: 'Los tipos de relación ya no son compatibles.' },
            400
          );
        }

        const missingEndpointPost = await missingRelationshipEndpoint(
          env.DB,
          body.sourceId,
          body.targetId
        );
        if (missingEndpointPost) {
          return json(
            {
              error: 'relationship_endpoint_not_found',
              message: 'Uno de los registros de la relación no existe.',
              details: { recordId: missingEndpointPost },
            },
            404
          );
        }

        const existing = await env.DB
          .prepare(`
            SELECT id
            FROM relationships
            WHERE (
              (source_id = ? AND target_id = ?) OR
              (source_id = ? AND target_id = ?)
            )
          `)
          .bind(
            body.sourceId,
            body.targetId,
            body.targetId,
            body.sourceId
          )
          .first<{ id: string }>();

        if (existing) {
          return json(
            { error: 'La conexión ya existe.' },
            409
          );
        }

        try {
          await env.DB
            .prepare(`
              INSERT INTO relationships (
                id,
                source_id,
                target_id
              )
              VALUES (?, ?, ?)
            `)
            .bind(
              body.id,
              body.sourceId,
              body.targetId
            )
            .run();
        } catch (error) {
          if (isRelationshipUniqueViolation(error)) {
            return json(
              { error: 'La conexión ya existe.' },
              409
            );
          }
          throw error;
        }

        return json(body, 201);
      }

      const relationshipMatch = url.pathname.match(
        /^\/api\/relationships\/([^/]+)$/
      );

      // PUT /api/relationships/:id
      if (
        request.method === 'PUT' &&
        relationshipMatch
      ) {
        const id = decodeURIComponent(
          relationshipMatch[1]
        );

        const rawBody = await readJsonObject(request);
        if (isResponse(rawBody)) {
          return rawBody;
        }

        const relationshipValidation = validateRelationshipBody(
          rawBody,
          { requireId: false }
        );
        if (
          relationshipValidation.error ||
          !relationshipValidation.relationship
        ) {
          return (
            relationshipValidation.error ??
            validationError('Relación inválida.')
          );
        }

        const body = relationshipValidation.relationship;

        const missingEndpointPut = await missingRelationshipEndpoint(
          env.DB,
          body.sourceId,
          body.targetId
        );
        if (missingEndpointPut) {
          return json(
            {
              error: 'relationship_endpoint_not_found',
              message: 'Uno de los registros de la relación no existe.',
              details: { recordId: missingEndpointPut },
            },
            404
          );
        }

        if (
          !body.sourceId ||
          !body.targetId
        ) {
          return json(
            {
              error:
                'sourceId y targetId son obligatorios',
            },
            400
          );
        }

        if ('type' in body) {
          return json(
            { error: 'Los tipos de relación ya no son compatibles.' },
            400
          );
        }

        const existing = await env.DB
          .prepare(`
            SELECT id
            FROM relationships
            WHERE (
              (source_id = ? AND target_id = ?) OR
              (source_id = ? AND target_id = ?)
            )
              AND id <> ?
          `)
          .bind(
            body.sourceId,
            body.targetId,
            body.targetId,
            body.sourceId,
            id
          )
          .first<{ id: string }>();

        if (existing) {
          return json(
            { error: 'La conexión ya existe.' },
            409
          );
        }

        let result;
        try {
          result = await env.DB
            .prepare(`
              UPDATE relationships
              SET
                source_id = ?,
                target_id = ?
              WHERE id = ?
            `)
            .bind(
              body.sourceId,
              body.targetId,
              id
            )
            .run();
        } catch (error) {
          if (isRelationshipUniqueViolation(error)) {
            return json(
              { error: 'La conexión ya existe.' },
              409
            );
          }
          throw error;
        }

        if (result.meta.changes === 0) {
          return json(
            { error: 'Relación no encontrada' },
            404
          );
        }

        return json({
          ...body,
          id,
        });
      }

      // DELETE /api/relationships/:id
      if (
        request.method === 'DELETE' &&
        relationshipMatch
      ) {
        const id = decodeURIComponent(
          relationshipMatch[1]
        );

        const relationship = await env.DB
          .prepare(`
            SELECT source_id AS sourceId, target_id AS targetId
            FROM relationships
            WHERE id = ?
          `)
          .bind(id)
          .first<{ sourceId: string; targetId: string }>();

        if (!relationship) {
          return json(
            { error: 'Relación no encontrada' },
            404
          );
        }

        const result = await env.DB
          .prepare(`
            DELETE FROM relationships
            WHERE (
              (source_id = ? AND target_id = ?) OR
              (source_id = ? AND target_id = ?)
            )
          `)
          .bind(
            relationship.sourceId,
            relationship.targetId,
            relationship.targetId,
            relationship.sourceId
          )
          .run();

        if (result.meta.changes === 0) {
          return json(
            { error: 'Relación no encontrada' },
            404
          );
        }

        return json({
          success: true,
          id,
        });
      }

      // ==========================================
      // NODE POSITIONS
      // ==========================================

      // GET /api/node-positions
      if (
        request.method === 'GET' &&
        url.pathname === '/api/node-positions'
      ) {
        const { results } = await env.DB
          .prepare(`
            SELECT
              record_id AS recordId,
              x,
              y
            FROM node_positions
          `)
          .all<NodePosition>();

        return json(results);
      }

      const nodePositionMatch = url.pathname.match(
        /^\/api\/node-positions\/([^/]+)$/
      );

      // PUT /api/node-positions/:recordId
      //
      // Hace UPSERT:
      // - si la posición no existe, la crea
      // - si ya existe, la actualiza
      if (
        request.method === 'PUT' &&
        nodePositionMatch
      ) {
        const recordId = decodeURIComponent(
          nodePositionMatch[1]
        );

        const body = await readJsonObject(request);
        if (isResponse(body)) {
          return body;
        }

        const x = body.x;
        const y = body.y;

        if (
          typeof x !== 'number' ||
          typeof y !== 'number' ||
          !Number.isFinite(x) ||
          !Number.isFinite(y)
        ) {
          return json(
            { error: 'x e y deben ser números válidos' },
            400
          );
        }

        if (!isWithinGraphPositionBounds(x, y)) {
          return json(
            {
              error: 'position_out_of_bounds',
              message: 'La posición está fuera del área válida del grafo.',
              details: { bounds: GRAPH_POSITION_BOUNDS },
            },
            400
          );
        }

        const record = await env.DB
          .prepare('SELECT id FROM records WHERE id = ?')
          .bind(recordId)
          .first<{ id: string }>();

        if (!record) {
          return json(
            { error: 'Registro no encontrado' },
            404
          );
        }

        await env.DB
          .prepare(`
            INSERT INTO node_positions (
              record_id,
              x,
              y
            )
            VALUES (?, ?, ?)
            ON CONFLICT(record_id)
            DO UPDATE SET
              x = excluded.x,
              y = excluded.y
          `)
          .bind(
            recordId,
            x,
            y
          )
          .run();

        return json({
          recordId,
          x,
          y,
        });
      }

      // ==========================================
      // NOT FOUND
      // ==========================================

      return json(
        { error: 'Not found' },
        404
      );
    } catch (error) {
      console.error(error);

      return json(
        { error: 'Internal server error' },
        500
      );
    }
  },
};
