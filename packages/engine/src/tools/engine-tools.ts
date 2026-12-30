import { controlLedger, type ControlInput } from '../control/ledger-control';
import { ok } from '../core/result';
import { importExcel } from '../import-excel/import-excel';
import { EXCEL_FIELDS, type MappingProfile } from '../import-excel/mapping';
import { importJpkKr, importJpkKrPd } from '../import-jpk/jpk-kr';
import type { JsonSchema } from './json-schema';
import { ToolRegistry, type Tool, type ToolFile, type ToolInput } from './registry';

const NO_PARAMETERS: JsonSchema = { type: 'object', additionalProperties: false, properties: {} };
const LEDGER_FILE = { kind: 'file', description: 'Plik ksiąg' } as const;

const ledgerResult = (extra: Record<string, JsonSchema>): JsonSchema => ({
  type: 'object',
  required: ['source', 'entries', 'lineRecords', ...Object.keys(extra)],
  properties: {
    source: {
      type: 'object',
      required: ['name', 'sha256', 'kind'],
      properties: { name: { type: 'string' }, sha256: { type: 'string', minLength: 64 }, kind: { type: 'string' } },
    },
    entries: { type: 'array', items: { type: 'object', required: ['journalNo', 'documentNo', 'bookingDate', 'lines'] } },
    lineRecords: { type: 'integer', minimum: 0 },
    ...extra,
  },
});

const JPK_RESULT = ledgerResult({
  header: { type: 'object', required: ['periodStart', 'periodEnd', 'currency'] },
  accounts: { type: 'array' },
  unassignedLines: { type: 'array' },
  control: { type: 'object' },
});

const fileOf = (inputs: readonly ToolInput[]): ToolFile => inputs[0] as ToolFile;

function jpkTool(name: string, format: string, read: typeof importJpkKr): Tool {
  return {
    name,
    version: '1.0.0',
    description: `Wczytuje księgi ${format} (dziennik, zapisy na kontach, zestawienie obrotów i sald, sumy kontrolne).`,
    inputs: [LEDGER_FILE],
    parameters: NO_PARAMETERS,
    result: JPK_RESULT,
    run: (_parameters, inputs, context) => {
      const file = fileOf(inputs);
      const totalBytes = file.size === undefined ? {} : { totalBytes: file.size };
      const signal = context.signal === undefined ? {} : { signal: context.signal };
      return read(file.read(), { fileName: file.name, ...totalBytes, ...signal });
    },
  };
}

const COLUMN_SOURCE: JsonSchema = {
  type: 'object',
  required: ['column', 'header'],
  additionalProperties: false,
  properties: {
    column: { type: 'string', minLength: 1, description: 'Litera kolumny, np. C' },
    header: { type: 'string' },
    part: {
      type: 'object',
      required: ['separator', 'index'],
      additionalProperties: false,
      properties: { separator: { type: 'string', minLength: 1 }, index: { type: 'integer', minimum: 0 } },
    },
  },
};

const MAPPING_PROFILE: JsonSchema = {
  type: 'object',
  description: 'Profil mapowania (MappingProfile)',
  required: ['version', 'name', 'sheet', 'headerRow', 'columns'],
  additionalProperties: false,
  properties: {
    version: { enum: [1] },
    name: { type: 'string' },
    sheet: { type: 'string', minLength: 1 },
    headerRow: { type: 'integer', minimum: 1 },
    columns: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(EXCEL_FIELDS.map((field) => [field, COLUMN_SOURCE])),
    },
  },
};

const excelTool: Tool = {
  name: 'import-excel',
  version: '1.0.0',
  description: 'Wczytuje księgi z arkusza Excel według profilu mapowania kolumn; pomija tytuły, nagłówki i sumy.',
  inputs: [{ kind: 'file', description: 'Plik Excel (.xlsx)' }],
  parameters: {
    type: 'object',
    required: ['profile'],
    additionalProperties: false,
    properties: { profile: MAPPING_PROFILE },
  },
  result: ledgerResult({ profile: MAPPING_PROFILE, entryRows: { type: 'array' }, skippedRows: { type: 'array' } }),
  run: async (parameters, inputs) => {
    const file = fileOf(inputs);
    const chunks: Uint8Array[] = [];
    for await (const chunk of file.read()) chunks.push(chunk);
    const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const { profile } = parameters as { profile: MappingProfile };
    return importExcel(bytes, { fileName: file.name, profile });
  },
};

const ledgerControlTool: Tool = {
  name: 'ledger-control',
  version: '1.0.0',
  description: 'Kontrola ksiąg: liczby i sumy kontrolne, bilans zapisów, obroty kont, numeracja zapisów.',
  inputs: [
    {
      kind: 'data',
      description: 'Księgi do kontroli (wynik importu JPK albo dane z Excela z okresem)',
      schema: {
        type: 'object',
        required: ['header', 'entries', 'unassignedLines', 'lineRecords', 'accounts', 'control'],
        properties: {
          header: { type: 'object', required: ['periodStart', 'periodEnd'] },
          entries: { type: 'array', items: { type: 'object', required: ['journalNo', 'lines'] } },
          unassignedLines: { type: 'array' },
          lineRecords: { type: 'integer', minimum: 0 },
          accounts: { type: ['array', 'null'] },
          control: { type: ['object', 'null'] },
        },
      },
    },
  ],
  parameters: NO_PARAMETERS,
  result: {
    type: 'object',
    required: ['checks', 'result', 'journalNos', 'accounts'],
    properties: {
      checks: { type: 'array', items: { type: 'object', required: ['id', 'result', 'notCheckedReason', 'findings'] } },
      result: { enum: ['passed', 'failed', 'not-checked'] },
      journalNos: { type: 'array', items: { type: 'string' } },
      accounts: { type: 'array', items: { type: 'string' } },
    },
  },
  run: (_parameters, inputs) => {
    const input = inputs[0] as { readonly value: ControlInput };
    return Promise.resolve(ok(controlLedger(input.value)));
  },
};

/** Rejestr z narzędziami silnika (AC-36). Następne moduły dopisują tu swoje narzędzia. */
export function createEngineRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(jpkTool('import-jpk-kr', 'JPK_KR (1) 1-0', importJpkKr));
  registry.register(jpkTool('import-jpk-kr-pd', 'JPK_KR_PD (1) 1-1', importJpkKrPd));
  registry.register(excelTool);
  registry.register(ledgerControlTool);
  return registry;
}
