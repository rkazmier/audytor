import { controlLedger, type ControlInput } from '../control/ledger-control';
import { err, ok } from '../core/result';
import type { JournalEntry } from '../core/types';
import { importExcel } from '../import-excel/import-excel';
import { EXCEL_FIELDS, type MappingProfile } from '../import-excel/mapping';
import { importJpkKr, importJpkKrPd } from '../import-jpk/jpk-kr';
import { KSEF_XML_VERSION, readKsefInvoice } from '../ksef/ksef-xml';
import { combineSamples } from '../sampling/combine';
import { INVOICE_FIELDS, INVOICE_FIELDS_VERSION, ruleFieldExtractor } from '../pdf/invoice-fields';
import { PDF_TEXT_VERSION, readPdfText, type PdfText } from '../pdf/pdf-text';
import { buildPopulation } from '../sampling/population';
import type { SampleMethod, SampleMethodName } from '../sampling/sampling';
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
    const { profile } = parameters as { profile: MappingProfile };
    return importExcel(await readAll(file), { fileName: file.name, profile });
  },
};

async function readAll(file: ToolFile): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of file.read()) chunks.push(chunk);
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

const POSITION: JsonSchema = {
  type: 'object',
  required: ['x', 'y', 'width', 'height'],
  properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } },
};

const TEXT_LINE: JsonSchema = {
  type: 'object',
  required: ['text', 'position', 'fragments'],
  properties: {
    text: { type: 'string' },
    position: POSITION,
    fragments: {
      type: 'array',
      items: { type: 'object', required: ['text', 'position', 'fontSize'], properties: { position: POSITION } },
    },
  },
};

const pdfTextTool: Tool = {
  name: 'pdf-text',
  version: PDF_TEXT_VERSION,
  description:
    'Czyta tekst z pliku PDF z numerem strony i położeniem, składa go w wiersze i oznacza skany, pliki uszkodzone i chronione hasłem.',
  inputs: [{ kind: 'file', description: 'Plik PDF (faktura)' }],
  parameters: NO_PARAMETERS,
  result: {
    type: 'object',
    required: ['source', 'version', 'status', 'readable', 'detail', 'pageCount', 'pagesWithoutText', 'pages'],
    properties: {
      status: { enum: ['text', 'scan', 'wrong-format', 'malformed', 'password-protected'] },
      readable: { type: 'boolean' },
      detail: { type: ['string', 'null'] },
      pageCount: { type: 'integer', minimum: 0 },
      pagesWithoutText: { type: 'array', items: { type: 'integer', minimum: 1 } },
      pages: {
        type: 'array',
        items: {
          type: 'object',
          required: ['page', 'width', 'height', 'lines'],
          properties: { page: { type: 'integer', minimum: 1 }, lines: { type: 'array', items: TEXT_LINE } },
        },
      },
    },
  },
  run: async (_parameters, inputs) => {
    const file = fileOf(inputs);
    return ok(await readPdfText(await readAll(file), { fileName: file.name }));
  },
};

const DOCUMENT_FIELD: JsonSchema = {
  type: 'object',
  required: ['value', 'rawText', 'page', 'position', 'xmlPath', 'rule', 'computed', 'missingReason', 'manual'],
  properties: {
    rawText: { type: ['string', 'null'] },
    page: { type: ['integer', 'null'], minimum: 1 },
    position: { type: ['object', 'null'] },
    xmlPath: { type: ['string', 'null'] },
    rule: { type: 'string', minLength: 1 },
    computed: { type: 'boolean' },
    missingReason: { type: ['string', 'null'] },
    manual: { type: 'boolean' },
  },
};

const invoiceFieldsTool: Tool = {
  name: 'invoice-fields',
  version: INVOICE_FIELDS_VERSION,
  description:
    'Odczytuje pola faktury z tekstu PDF regułami (etykiety): numer, daty, NIP nabywcy, walutę, kwoty netto, numer KSeF i numer faktury korygowanej. Pole niepewne zostaje puste z powodem.',
  inputs: [
    {
      kind: 'data',
      description: 'Tekst z PDF (wynik narzędzia pdf-text)',
      schema: { type: 'object', required: ['source', 'readable', 'detail', 'pages'], properties: { pages: { type: 'array' } } },
    },
  ],
  parameters: NO_PARAMETERS,
  result: {
    type: 'object',
    required: ['file', 'readable', 'fields', 'extractor'],
    properties: {
      readable: { type: 'boolean' },
      fields: {
        type: 'object',
        required: [...INVOICE_FIELDS],
        additionalProperties: false,
        properties: Object.fromEntries(INVOICE_FIELDS.map((field) => [field, DOCUMENT_FIELD])),
      },
      extractor: { type: 'object', required: ['name', 'version'] },
    },
  },
  run: (_parameters, inputs) => ruleFieldExtractor.extract((inputs[0] as { readonly value: PdfText }).value).then(ok),
};

const ksefXmlTool: Tool = {
  name: 'ksef-xml',
  version: KSEF_XML_VERSION,
  description:
    'Czyta fakturę XML FA(3) z pliku (bez połączenia z KSeF): numer, daty, NIP nabywcy, walutę, kwoty netto, numer faktury korygowanej; numer KSeF z nazwy pliku.',
  inputs: [{ kind: 'file', description: 'Plik XML faktury FA(3)' }],
  parameters: NO_PARAMETERS,
  result: {
    type: 'object',
    required: ['file', 'readable', 'fields', 'extractor', 'notes'],
    properties: {
      readable: { type: 'boolean' },
      fields: {
        type: 'object',
        required: [...INVOICE_FIELDS],
        additionalProperties: false,
        properties: Object.fromEntries(INVOICE_FIELDS.map((field) => [field, DOCUMENT_FIELD])),
      },
      extractor: { type: 'object', required: ['name', 'version'] },
      notes: {
        type: 'array',
        items: {
          type: 'object',
          required: ['code', 'severity', 'message'],
          properties: { code: { enum: ['ksef-checksum', 'not-confirmed-in-ksef', 'advance-invoice'] }, severity: { enum: ['warning', 'info'] } },
        },
      },
    },
  },
  run: async (_parameters, inputs) => {
    const file = fileOf(inputs);
    return readKsefInvoice(await readAll(file), { fileName: file.name });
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

const SELECTION_RULE: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    accounts: { type: 'array', items: { type: 'string', minLength: 1 } },
    counterparty: { type: 'string' },
    periodFrom: { type: 'string', minLength: 10 },
    periodTo: { type: 'string', minLength: 10 },
    minAmountGr: { type: 'integer' },
    maxAmountGr: { type: 'integer' },
    descriptionContains: { type: 'string' },
    documentKinds: { type: 'array', items: { type: 'string' } },
  },
};

/** Pola wymagane dla każdej metody; podzbiór JSON Schema nie ma `oneOf`, więc sprawdza je narzędzie. */
const METHOD_FIELDS: Readonly<Record<SampleMethodName, readonly string[]>> = {
  random: ['seed', 'size'],
  systematic: ['step', 'start'],
  mus: ['intervalGr', 'startGr'],
  threshold: ['thresholdGr'],
  characteristics: ['rule'],
  custom: ['name', 'justification'],
};

const SAMPLE_METHOD: JsonSchema = {
  type: 'object',
  required: ['method'],
  additionalProperties: false,
  properties: {
    method: { enum: Object.keys(METHOD_FIELDS) },
    seed: { type: 'string', minLength: 1 },
    size: { type: 'integer', minimum: 1 },
    step: { type: 'integer', minimum: 1 },
    start: { type: 'integer', minimum: 1 },
    intervalGr: { type: 'integer', minimum: 1 },
    startGr: { type: 'integer', minimum: 1 },
    thresholdGr: { type: 'integer', minimum: 1 },
    name: { type: 'string', minLength: 1 },
    justification: { type: 'string', minLength: 1 },
    rule: SELECTION_RULE,
    list: { type: 'array', items: { type: 'string' } },
  },
};

const revenueSampleTool: Tool = {
  name: 'revenue-sample',
  version: '1.0.0',
  description:
    'Buduje zbiór przychodów z wybranych kont i dobiera próbę: losowo, systematycznie, MUS, od progu, według cech lub metodą własną.',
  inputs: [
    {
      kind: 'data',
      description: 'Księgi (wynik importu)',
      schema: { type: 'object', required: ['entries'], properties: { entries: { type: 'array' } } },
    },
  ],
  parameters: {
    type: 'object',
    required: ['accounts', 'methods'],
    additionalProperties: false,
    properties: {
      accounts: { type: 'array', items: { type: 'string', minLength: 1 } },
      methods: { type: 'array', minItems: 1, items: SAMPLE_METHOD },
    },
  },
  result: {
    type: 'object',
    required: ['accounts', 'populationCount', 'populationSumGr', 'methods', 'items', 'projectable'],
    properties: {
      methods: { type: 'array', items: { type: 'object', required: ['method', 'parameters', 'algorithmVersion'] } },
      items: { type: 'array', items: { type: 'object', required: ['key', 'reasons'] } },
      projectable: { type: 'boolean' },
    },
  },
  run: (parameters, inputs) => {
    const { accounts, methods } = parameters as { accounts: string[]; methods: SampleMethod[] };
    for (const [methodIndex, method] of methods.entries()) {
      const fields = method as unknown as Record<string, unknown>;
      const missing = METHOD_FIELDS[method.method].find((field) => fields[field] === undefined);
      if (missing !== undefined) {
        return Promise.resolve(err({ code: 'invalid-parameter', method: method.method, field: missing, methodIndex }));
      }
    }
    const { entries } = (inputs[0] as { readonly value: { readonly entries: JournalEntry[] } }).value;
    return Promise.resolve(combineSamples(buildPopulation(entries, accounts), methods));
  },
};

/** Rejestr z narzędziami silnika (AC-36). Następne moduły dopisują tu swoje narzędzia. */
export function createEngineRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(jpkTool('import-jpk-kr', 'JPK_KR (1) 1-0', importJpkKr));
  registry.register(jpkTool('import-jpk-kr-pd', 'JPK_KR_PD (1) 1-1', importJpkKrPd));
  registry.register(excelTool);
  registry.register(ledgerControlTool);
  registry.register(revenueSampleTool);
  registry.register(pdfTextTool);
  registry.register(invoiceFieldsTool);
  registry.register(ksefXmlTool);
  return registry;
}
