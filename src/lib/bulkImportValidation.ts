import type { RecordType } from '../types/models';
import type {
  BulkImportFileKind,
  BulkImportValidation,
  CsvRow,
  CsvValues,
  ImportIssue,
  ImportPreviewRow,
  ParsedCsvFile,
} from './bulkImportTypes';
import {
  countValidRecordRows,
  shouldReportEmptyImport,
} from './bulkImportValidationMetrics';
import { hasControlCharacters } from './importReferences';

export const CONTACT_HEADERS = ['name', 'type', 'description', 'email', 'location'] as const;
export const RELATIONSHIP_HEADERS = ['source', 'target'] as const;
export const LEGACY_RECORD_HEADERS = ['record_key', 'id', 'name', 'description', 'email', 'location', 'type'] as const;

// Kept as an alias for callers that used the previous name.
export const RECORD_HEADERS = CONTACT_HEADERS;

const typeAliases: Record<string, RecordType> = {
  person: 'person',
  persona: 'person',
  company: 'company',
  empresa: 'company',
  ecosistema: 'company',
  institution: 'institution',
  institucion: 'institution',
  institución: 'institution',
  entidad: 'institution',
  proyecto: 'institution',
};

function issue(
  severity: ImportIssue['severity'],
  code: ImportIssue['code'],
  message: string,
  details: Omit<ImportIssue, 'severity' | 'code' | 'message'> = {}
): ImportIssue {
  return { severity, code, message, ...details };
}

function normalizedForComparison(value: string) {
  return value.trim().toLocaleLowerCase('es-AR');
}

function normalizeHeaders(headers: string[]) {
  return headers.map((header) => header.replace(/^\uFEFF/, '').trim().toLowerCase());
}

function isLegacyRecordsFile(file: ParsedCsvFile) {
  return file.headers.includes('record_key') || file.headers.includes('id');
}

function expectedSchema(file: ParsedCsvFile, kind: BulkImportFileKind) {
  if (kind === 'records') {
    return isLegacyRecordsFile(file)
      ? { required: LEGACY_RECORD_HEADERS, allowed: LEGACY_RECORD_HEADERS }
      : { required: ['name', 'type'] as const, allowed: CONTACT_HEADERS };
  }

  return {
    required: RELATIONSHIP_HEADERS,
    allowed: RELATIONSHIP_HEADERS,
  };
}

function validateHeaders(file: ParsedCsvFile | undefined, kind: BulkImportFileKind) {
  const issues: ImportIssue[] = [];

  if (!file) {
    return issues;
  }

  if (file.parseIssues.length > 0) {
    issues.push(
      ...file.parseIssues.map((parseIssue) =>
        issue('error', 'invalid-csv', parseIssue.message, {
          rowNumber: parseIssue.rowNumber,
          fileKind: kind,
        })
      )
    );
  }

  if (file.headers.length === 0) {
    issues.push(issue('error', 'empty-file', 'El archivo no contiene encabezados ni filas.', { fileKind: kind }));
    return issues;
  }

  if (file.rows.length === 0) {
    issues.push(issue('error', 'empty-file', 'El archivo solo contiene encabezados y no tiene filas de datos.', { fileKind: kind }));
  }

  const headers = normalizeHeaders(file.headers);
  const schema = expectedSchema({ ...file, headers }, kind);
  const allowed = new Set<string>(schema.allowed);
  const seen = new Set<string>();

  headers.forEach((header) => {
    if (seen.has(header)) {
      issues.push(issue('error', 'duplicate-header', 'El encabezado "' + header + '" está repetido.', { column: header, fileKind: kind }));
    }
    seen.add(header);

    if (!allowed.has(header)) {
      issues.push(issue('error', 'unknown-header', 'El encabezado "' + header + '" no es reconocido.', { column: header, fileKind: kind }));
    }
  });

  schema.required.forEach((header) => {
    if (!seen.has(header)) {
      issues.push(issue('error', 'missing-header', 'Falta la columna obligatoria "' + header + '".', { column: header, fileKind: kind }));
    }
  });

  file.rawHeaders.forEach((header, index) => {
    if (header !== headers[index]) {
      issues.push(issue('warning', 'normalized-value', 'El encabezado "' + header + '" se normalizó como "' + headers[index] + '".', { column: headers[index], fileKind: kind }));
    }
  });

  return issues;
}

function value(row: CsvRow, key: string) {
  return (row.values[key] ?? '').replace(/^\uFEFF/, '').trim();
}

function withRowContext(current: ImportIssue[], fileKind: BulkImportFileKind, rowNumber: number) {
  return current.map((currentIssue) => ({
    ...currentIssue,
    fileKind,
    rowNumber: currentIssue.rowNumber ?? rowNumber,
  }));
}

function normalizeRecordType(rawValue: string) {
  const normalized = typeAliases[normalizedForComparison(rawValue)];

  if (!normalized) {
    return {
      value: '' as RecordType | '',
      issues: [issue('error', 'invalid-record-type', 'Tipo de registro inválido: "' + rawValue + '".', { column: 'type' })],
    };
  }

  return {
    value: normalized,
    issues: rawValue.trim() !== normalized
      ? [issue('warning', 'normalized-value', 'El tipo "' + rawValue + '" se normalizó como "' + normalized + '".', { column: 'type' })]
      : [],
  };
}

function validateEmail(rawValue: string) {
  return !rawValue || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawValue)
    ? []
    : [issue('error', 'invalid-email', 'El email no tiene un formato válido.', { column: 'email' })];
}

function validateRecordRows(file: ParsedCsvFile | undefined) {
  const rows: ImportPreviewRow[] = [];
  const issues: ImportIssue[] = [];
  const keys = new Map<string, number>();
  const ids = new Map<string, number>();
  const names = new Map<string, number>();

  if (!file) {
    return { rows, issues, keys };
  }

  const legacy = isLegacyRecordsFile(file);

  file.rows.forEach((row) => {
    const rowIssues: ImportIssue[] = [];
    const inputRecordKey = value(row, 'record_key');
    const recordKey = inputRecordKey || '__import_record_' + row.rowNumber;
    const id = value(row, 'id');
    const name = value(row, 'name');
    const description = value(row, 'description');
    const email = value(row, 'email');
    const location = value(row, 'location');
    const rawType = value(row, 'type');

    if (hasControlCharacters(inputRecordKey)) {
      rowIssues.push(issue('error', 'invalid-value', 'El record_key no puede contener caracteres de control.', { column: 'record_key' }));
    }
    if (hasControlCharacters(id)) {
      rowIssues.push(issue('error', 'invalid-value', 'El ID no puede contener caracteres de control.', { column: 'id' }));
    }

    (legacy ? (['record_key', 'name', 'type'] as const) : (['name', 'type'] as const)).forEach((field) => {
      if (!value(row, field)) {
        rowIssues.push(issue('error', 'required-field', 'El campo "' + field + '" es obligatorio.', { column: field }));
      }
    });

    const previousKey = keys.get(recordKey);
    if (previousKey) {
      rowIssues.push(issue('error', 'duplicate-key', 'La clave interna se repite; también aparece en la fila ' + previousKey + '.', { column: legacy ? 'record_key' : 'name' }));
    } else {
      keys.set(recordKey, row.rowNumber);
    }

    if (id) {
      const previous = ids.get(id);
      if (previous) {
        rowIssues.push(issue('error', 'duplicate-key', 'ID repetido; también aparece en la fila ' + previous + '.', { column: 'id' }));
      } else {
        ids.set(id, row.rowNumber);
      }
    }

    const normalizedName = normalizedForComparison(name);
    if (normalizedName) {
      const previousName = names.get(normalizedName);
      if (previousName) {
        rowIssues.push(issue('error', 'duplicate-name', 'El nombre "' + name + '" está repetido; también aparece en la fila ' + previousName + '.', { column: 'name' }));
      } else {
        names.set(normalizedName, row.rowNumber);
      }
    }

    if (row.fieldCount !== file.headers.length) {
      rowIssues.push(issue('error', 'malformed-row', 'La fila no tiene la misma cantidad de columnas que el encabezado.'));
    }

    const typeResult = normalizeRecordType(rawType);
    rowIssues.push(...typeResult.issues, ...validateEmail(email));

    const normalizedValues: CsvValues = {
      record_key: recordKey,
      id,
      name,
      description,
      email,
      location,
      type: typeResult.value,
      __legacy: legacy ? 'true' : '',
    };
    const hasTrimCorrection = Object.entries(row.values).some(
      ([field, rawValue]) => rawValue !== normalizedValues[field] && field !== 'type'
    );

    if (hasTrimCorrection) {
      rowIssues.push(issue('warning', 'normalized-value', 'Se quitaron espacios al inicio o al final de uno o más valores.'));
    }

    const contextualIssues = withRowContext(rowIssues, 'records', row.rowNumber);
    rows.push({ fileKind: 'records', fileName: file.file.name, rowNumber: row.rowNumber, values: normalizedValues, issues: contextualIssues });
    issues.push(...contextualIssues);
  });

  const rowsByName = new Map<string, ImportPreviewRow[]>();
  rows.forEach((row) => {
    const key = normalizedForComparison(row.values.name);
    if (!key) {
      return;
    }

    const matchingRows = rowsByName.get(key) ?? [];
    matchingRows.push(row);
    rowsByName.set(key, matchingRows);
  });

  rowsByName.forEach((matchingRows) => {
    if (matchingRows.length < 2) {
      return;
    }

    const rowNumbers = matchingRows.map((row) => row.rowNumber).join(', ');
    matchingRows.forEach((row) => {
      if (row.issues.some((currentIssue) => currentIssue.code === 'duplicate-name')) {
        return;
      }

      const duplicateIssue = issue(
        'error',
        'duplicate-name',
        'El nombre "' + row.values.name + '" está repetido en las filas ' + rowNumbers + '.',
        { column: 'name', fileKind: 'records', rowNumber: row.rowNumber }
      );
      row.issues.push(duplicateIssue);
      issues.push(duplicateIssue);
    });
  });

  return { rows, issues, keys };
}

function validateRelationshipRows(file: ParsedCsvFile | undefined) {
  const rows: ImportPreviewRow[] = [];
  const issues: ImportIssue[] = [];

  if (!file) {
    return { rows, issues };
  }

  file.rows.forEach((row) => {
    const rowIssues: ImportIssue[] = [];
    const source = value(row, 'source');
    const target = value(row, 'target');

    (['source', 'target'] as const).forEach((field) => {
      if (!value(row, field)) {
        rowIssues.push(issue('error', 'required-field', 'El campo "' + field + '" es obligatorio.', { column: field }));
      }
    });

    if (row.fieldCount !== file.headers.length) {
      rowIssues.push(issue('error', 'malformed-row', 'La fila no tiene la misma cantidad de columnas que el encabezado.'));
    }

    const normalizedValues: CsvValues = {
      source,
      target,
      // Internal resolution references; they are not public CSV columns.
      source_ref: source,
      target_ref: target,
      __legacy: '',
    };

    const hasTrimCorrection = Object.entries(row.values).some(
      ([field, rawValue]) => rawValue !== normalizedValues[field]
    );
    if (hasTrimCorrection) {
      rowIssues.push(issue('warning', 'normalized-value', 'Se quitaron espacios al inicio o al final de uno o más valores.'));
    }

    const contextualIssues = withRowContext(rowIssues, 'relationships', row.rowNumber);
    rows.push({ fileKind: 'relationships', fileName: file.file.name, rowNumber: row.rowNumber, values: normalizedValues, issues: contextualIssues });
    issues.push(...contextualIssues);
  });

  return { rows, issues };
}

export function validateBulkImport(
  recordsFile: ParsedCsvFile | undefined,
  relationshipsFile: ParsedCsvFile | undefined
): BulkImportValidation {
  const fileIssues = [
    ...validateHeaders(recordsFile, 'records'),
    ...validateHeaders(relationshipsFile, 'relationships'),
  ];
  const records = validateRecordRows(recordsFile);
  const relationships = validateRelationshipRows(relationshipsFile);
  const issues = [...fileIssues, ...records.issues, ...relationships.issues];
  const rows = [...records.rows, ...relationships.rows];
  const rowsWithWarnings = new Set(
    rows
      .filter((row) => row.issues.some((rowIssue) => rowIssue.severity === 'warning'))
      .map((row) => row.fileKind + ':' + row.rowNumber)
  );

  if (shouldReportEmptyImport(Boolean(recordsFile || relationshipsFile), rows.length)) {
    issues.push(issue('error', 'empty-file', 'Seleccioná al menos un archivo CSV con datos.'));
  }

  return {
    rows,
    issues,
    blockingErrorCount: issues.filter((currentIssue) => currentIssue.severity === 'error').length,
    warningCount: issues.filter((currentIssue) => currentIssue.severity === 'warning').length,
    validRowCount: rows.filter((row) => !row.issues.some((currentIssue) => currentIssue.severity === 'error')).length,
    validRecordsCount: countValidRecordRows(records.rows),
    correctedRowCount: rowsWithWarnings.size,
    recordsCount: records.rows.length,
    relationshipsCount: relationships.rows.length,
  };
}
