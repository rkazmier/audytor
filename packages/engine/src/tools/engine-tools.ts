import { controlLedger, type ControlInput, type DatePeriod } from '../control/ledger-control';
import { parseDate } from '../core/date';
import { reconcileStatement } from '../control/statement-reconciliation';
import { toGr } from '../core/money';
import { err, ok } from '../core/result';
import type { Decision, JournalEntry, SourceFile } from '../core/types';
import { MISSTATEMENTS_VERSION, summarizeMisstatements, type TestedItem, type Thresholds } from '../misstatements/misstatements';
import { importExcel } from '../import-excel/import-excel';
import { EXCEL_FIELDS, type MappingProfile } from '../import-excel/mapping';
import { importJpkKr, importJpkKrPd } from '../import-jpk/jpk-kr';
import { KSEF_XML_VERSION, readKsefInvoice, type KsefInvoiceDocument } from '../ksef/ksef-xml';
import { LINK_DOCUMENTS_VERSION, linkDocuments, type InvoiceRecord } from '../ksef/link-documents';
import { COMPARISON_VERSION, compareDocuments } from '../matching/compare-documents';
import { MATCHING_VERSION, matchDocuments, type ManualAssignment } from '../matching/match-documents';
import { combineSamples } from '../sampling/combine';
import { INVOICE_FIELDS, INVOICE_FIELDS_VERSION, ruleFieldExtractor, type InvoiceDocument } from '../pdf/invoice-fields';
import { PDF_TEXT_VERSION, readPdfText, type PdfText } from '../pdf/pdf-text';
import { buildPopulation } from '../sampling/population';
import { exportWorkpaper, WORKPAPER_VERSION, type WorkpaperInput } from '../workpaper/workpaper';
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
    'Odczytuje pola faktury z tekstu PDF regułami (etykiety): numer, daty, NIP nabywcy i sprzedawcy, walutę, kwoty netto, numer KSeF i numer faktury korygowanej. Pole niepewne zostaje puste z powodem.',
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
    'Czyta fakturę XML FA(3) z pliku (bez połączenia z KSeF): numer, daty, NIP nabywcy i sprzedawcy, walutę, kwoty netto, numer faktury korygowanej; numer KSeF z nazwy pliku.',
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

const DOCUMENT_LIST: JsonSchema = { type: 'array', items: { type: 'object', required: ['file', 'readable', 'fields'] } };

const linkDocumentsTool: Tool = {
  name: 'link-documents',
  version: LINK_DOCUMENTS_VERSION,
  description:
    'Łączy plik XML z KSeF i PDF tej samej faktury: ten sam numer KSeF, a bez niego ten sam numer faktury i NIP sprzedawcy. Wartości z XML; różnice między plikami i duplikaty są pokazane.',
  inputs: [
    { kind: 'data', description: 'Faktury XML (wyniki narzędzia ksef-xml)', schema: DOCUMENT_LIST },
    { kind: 'data', description: 'Faktury PDF (wyniki narzędzia invoice-fields)', schema: DOCUMENT_LIST },
  ],
  parameters: NO_PARAMETERS,
  result: {
    type: 'object',
    required: ['records', 'duplicates'],
    properties: {
      records: {
        type: 'array',
        items: { type: 'object', required: ['file', 'files', 'readable', 'fields', 'linkedBy', 'differences', 'notes'] },
      },
      duplicates: {
        type: 'array',
        items: {
          type: 'object',
          required: ['rule', 'kind', 'value', 'files'],
          properties: { rule: { enum: ['sha256', 'ksef-number', 'number-and-seller'] }, kind: { enum: ['ksef-xml', 'pdf'] } },
        },
      },
    },
  },
  run: (_parameters, inputs) => {
    const [xmls, pdfs] = inputs as unknown as readonly [{ readonly value: KsefInvoiceDocument[] }, { readonly value: InvoiceDocument[] }];
    return Promise.resolve(ok(linkDocuments(xmls.value, pdfs.value)));
  },
};

const DOCUMENT_REF: JsonSchema = {
  type: 'object',
  required: ['documentSha256', 'fileName', 'number'],
  properties: { documentSha256: { type: 'string', minLength: 64 }, fileName: { type: 'string' }, number: { type: ['string', 'null'] } },
};

const matchDocumentsTool: Tool = {
  name: 'match-documents',
  version: MATCHING_VERSION,
  description:
    'Dopasowuje zapisy przychodów do faktur: ręczne przypisanie, numer KSeF, potem klucz numeru dokumentu. Kwota, data i kontrahent rozstrzygają tylko niejednoznaczność, poza tym dają podpowiedź. Pokazuje faktury bez zapisu, nieprzypisane skany, inny zapis numeru i zapis podwójny.',
  inputs: [
    {
      kind: 'data',
      description: 'Księgi (wynik importu)',
      schema: { type: 'object', required: ['source', 'entries'], properties: { entries: { type: 'array' } } },
    },
    {
      kind: 'data',
      description: 'Faktury (wynik narzędzia link-documents)',
      schema: { type: 'object', required: ['records'], properties: { records: DOCUMENT_LIST } },
    },
  ],
  parameters: {
    type: 'object',
    required: ['accounts', 'manualAssignments'],
    additionalProperties: false,
    properties: {
      accounts: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      manualAssignments: {
        type: 'array',
        description: 'Ręczne przypisania biegłego; cofnięcie = uruchomienie bez przypisania',
        items: {
          type: 'object',
          required: ['journalNo', 'documentSha256'],
          additionalProperties: false,
          properties: { journalNo: { type: 'string', minLength: 1 }, documentSha256: { type: 'string', minLength: 64 } },
        },
      },
    },
  },
  result: {
    type: 'object',
    required: ['matches', 'documentsWithoutEntry', 'unassignedScans', 'findings'],
    properties: {
      matches: {
        type: 'array',
        items: {
          type: 'object',
          required: ['journalNo', 'documentNo', 'revenueAmount', 'document', 'rule', 'resolvedBy', 'ambiguous', 'hints', 'sameNumber', 'duplicateOf'],
          properties: {
            revenueAmount: { type: 'integer' },
            document: { type: ['object', 'null'] },
            ambiguous: { type: 'array', items: DOCUMENT_REF },
            hints: { type: 'array', items: DOCUMENT_REF },
          },
        },
      },
      documentsWithoutEntry: { type: 'array', items: DOCUMENT_REF },
      unassignedScans: { type: 'array', items: DOCUMENT_REF },
      findings: { type: 'array', items: { type: 'object', required: ['id', 'exceptionKind', 'evidence', 'proposedBy'] } },
    },
  },
  run: (parameters, inputs) => {
    const { accounts, manualAssignments } = parameters as { accounts: string[]; manualAssignments: ManualAssignment[] };
    const [ledger, documents] = inputs as unknown as readonly [
      { readonly value: { readonly source: SourceFile; readonly entries: JournalEntry[] } },
      { readonly value: { readonly records: InvoiceRecord[] } },
    ];
    const { source, entries } = ledger.value;
    return Promise.resolve(matchDocuments({ ledger: source, entries, accounts, documents: documents.value.records, manualAssignments }));
  },
};

const CHECK_RESULT: JsonSchema = { enum: ['passed', 'failed', 'not-checked'] };

const compareDocumentsTool: Tool = {
  name: 'compare-documents',
  version: COMPARISON_VERSION,
  description:
    'Porównuje zapisy przychodów z dopasowanymi fakturami: kwota netto (suma wierszy zapisu), waluta, miesiąc i rok (data sprzedaży, a bez niej wystawienia), kontrahent i numer KSeF. Proponuje status i pokazuje każdą różnicę jako ustalenie z dowodem.',
  inputs: matchDocumentsTool.inputs,
  parameters: matchDocumentsTool.parameters,
  result: {
    type: 'object',
    required: ['comparisons', 'statusCounts', 'documentsWithoutEntry', 'unassignedScans', 'findings'],
    properties: {
      comparisons: {
        type: 'array',
        items: {
          type: 'object',
          required: ['journalNo', 'documentNo', 'revenueAmount', 'documentAmount', 'document', 'rule', 'documentSha256', 'checks', 'findingIds', 'exceptionKinds', 'proposedStatus'],
          properties: {
            revenueAmount: { type: 'integer' },
            documentAmount: { type: ['integer', 'null'] },
            checks: {
              type: 'object',
              required: ['amount', 'currency', 'month', 'year', 'counterparty', 'ksefNumber'],
              additionalProperties: false,
              properties: Object.fromEntries(['amount', 'currency', 'month', 'year', 'counterparty', 'ksefNumber'].map((check) => [check, CHECK_RESULT])),
            },
            proposedStatus: { enum: ['match', 'difference', 'missing', 'unreadable'] },
          },
        },
      },
      statusCounts: { type: 'object', required: ['match', 'difference', 'missing', 'unreadable'] },
      documentsWithoutEntry: { type: 'array', items: DOCUMENT_REF },
      unassignedScans: { type: 'array', items: DOCUMENT_REF },
      findings: { type: 'array', items: { type: 'object', required: ['id', 'exceptionKind', 'evidence', 'proposedBy'] } },
    },
  },
  run: (parameters, inputs) => {
    const { accounts, manualAssignments } = parameters as { accounts: string[]; manualAssignments: ManualAssignment[] };
    const [ledger, documents] = inputs as unknown as readonly [
      { readonly value: { readonly source: SourceFile; readonly entries: JournalEntry[] } },
      { readonly value: { readonly records: InvoiceRecord[] } },
    ];
    const { source, entries } = ledger.value;
    return Promise.resolve(compareDocuments({ ledger: source, entries, accounts, documents: documents.value.records, manualAssignments }));
  },
};

/** Tylko postać `RRRR-MM-DD` z poprawną datą: inny zapis dałby złe porównanie dat jako tekstu. */
function isIsoText(value: string): boolean {
  const parsed = parseDate(value);
  return parsed.ok && parsed.value === value;
}

const ledgerControlTool: Tool = {
  name: 'ledger-control',
  version: '1.1.0',
  description: 'Kontrola ksiąg: sumy kontrolne, bilans zapisów, obroty kont, numeracja, okres pliku a okres zlecenia.',
  inputs: [
    {
      kind: 'data',
      description: 'Księgi do kontroli (wynik importu JPK albo dane z Excela z okresem)',
      schema: {
        type: 'object',
        required: ['header', 'source', 'entries', 'unassignedLines', 'lineRecords', 'accounts', 'control'],
        properties: {
          source: { type: 'object', required: ['name', 'sha256'] },
          header: { type: ['object', 'null'], required: ['periodStart', 'periodEnd'] },
          entries: { type: 'array', items: { type: 'object', required: ['journalNo', 'lines'] } },
          unassignedLines: { type: 'array' },
          lineRecords: { type: 'integer', minimum: 0 },
          accounts: { type: ['array', 'null'] },
          control: { type: ['object', 'null'] },
        },
      },
    },
  ],
  parameters: {
    type: 'object',
    required: ['engagementPeriod'],
    additionalProperties: false,
    properties: {
      engagementPeriod: {
        type: 'object',
        description: 'Okres zlecenia, daty RRRR-MM-DD (AC-73)',
        required: ['start', 'end'],
        additionalProperties: false,
        properties: { start: { type: 'string', minLength: 10 }, end: { type: 'string', minLength: 10 } },
      },
    },
  },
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
  run: (parameters, inputs) => {
    const { engagementPeriod } = parameters as { engagementPeriod: { start: string; end: string } };
    const invalid = (['start', 'end'] as const).find((side) => !isIsoText(engagementPeriod[side]));
    if (invalid !== undefined) {
      return Promise.resolve(err({ code: 'invalid-parameter', field: `engagementPeriod.${invalid}` }));
    }
    const input = inputs[0] as { readonly value: ControlInput };
    return Promise.resolve(ok(controlLedger(input.value, engagementPeriod as DatePeriod)));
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

const statementReconciliationTool: Tool = {
  name: 'statement-reconciliation',
  version: '1.0.0',
  description:
    'Zgodność zbioru ze sprawozdaniem: suma każdego wybranego konta przychodów, suma razem i różnica do kwoty ze sprawozdania wpisanej przez biegłego.',
  inputs: [
    {
      kind: 'data',
      description: 'Księgi (wynik importu)',
      schema: { type: 'object', required: ['entries'], properties: { entries: { type: 'array' } } },
    },
  ],
  parameters: {
    type: 'object',
    required: ['accounts', 'statementAmountGr'],
    additionalProperties: false,
    properties: {
      accounts: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      statementAmountGr: {
        type: ['integer', 'null'],
        description: 'Kwota przychodów ze sprawozdania w groszach; null, gdy biegły jej nie wpisał',
      },
    },
  },
  result: {
    type: 'object',
    required: ['statementAmount', 'accounts', 'accountsSum', 'difference', 'result'],
    properties: {
      statementAmount: { type: ['integer', 'null'] },
      accounts: {
        type: 'array',
        items: {
          type: 'object',
          required: ['account', 'itemCount', 'sum'],
          properties: { account: { type: 'string' }, itemCount: { type: 'integer', minimum: 0 }, sum: { type: 'integer' } },
        },
      },
      accountsSum: { type: 'integer' },
      difference: { type: ['integer', 'null'] },
      result: { enum: ['passed', 'failed', 'not-checked'] },
    },
  },
  run: (parameters, inputs) => {
    const { accounts, statementAmountGr } = parameters as { accounts: string[]; statementAmountGr: number | null };
    if (statementAmountGr !== null && !Number.isSafeInteger(statementAmountGr)) {
      return Promise.resolve(err({ code: 'invalid-parameter', field: 'statementAmountGr' }));
    }
    const { entries } = (inputs[0] as { readonly value: { readonly entries: JournalEntry[] } }).value;
    const amount = statementAmountGr === null ? null : toGr(statementAmountGr);
    return Promise.resolve(ok(reconcileStatement(buildPopulation(entries, accounts), amount)));
  },
};

const GR: JsonSchema = { type: 'integer' };
const SIGNAL: JsonSchema = {
  type: 'object',
  required: ['threshold', 'compared', 'exceeded'],
  properties: { threshold: GR, compared: GR, exceeded: { type: 'boolean' } },
};

const misstatementsTool: Tool = {
  name: 'misstatements',
  version: MISSTATEMENTS_VERSION,
  description:
    'Sumuje decyzje biegłego: zatwierdzone zniekształcenia, sumę od progu błędów jawnie nieistotnych, zniekształcenia poniżej progu i kwoty niewyjaśnione. Porównanie z istotnością wykonawczą i ogólną jest tylko sygnałem; wniosek wpisuje biegły.',
  inputs: [
    {
      kind: 'data',
      description: 'Porównanie zapisów z fakturami (wynik compare-documents)',
      schema: { type: 'object', required: ['comparisons'], properties: { comparisons: { type: 'array' } } },
    },
  ],
  parameters: {
    type: 'object',
    required: ['decisions', 'thresholds'],
    additionalProperties: false,
    properties: {
      decisions: {
        type: 'array',
        items: {
          type: 'object',
          required: ['journalNo', 'kind', 'misstatement', 'closure', 'by', 'at', 'comment'],
          additionalProperties: false,
          properties: {
            journalNo: { type: 'string', minLength: 1 },
            kind: { enum: ['approved', 'to-clarify', 'rejected'] },
            misstatement: { type: ['integer', 'null'] },
            closure: { type: ['object', 'null'], required: ['kind'], properties: { kind: { enum: ['alternative-procedure', 'full-misstatement'] } } },
            by: { type: 'string' },
            at: { type: 'string' },
            comment: { type: 'string' },
          },
        },
      },
      thresholds: {
        type: 'object',
        required: ['overallMateriality', 'performanceMateriality', 'clearlyTrivialThreshold'],
        additionalProperties: false,
        properties: { overallMateriality: GR, performanceMateriality: GR, clearlyTrivialThreshold: GR },
      },
    },
  },
  result: {
    type: 'object',
    required: ['version', 'items', 'undecided', 'awaitingClosure', 'misstatements', 'fromThreshold', 'belowThreshold', 'unexplained', 'performanceMateriality', 'overallMateriality'],
    properties: {
      items: { type: 'array', items: { type: 'object', required: ['journalNo', 'decision', 'misstatement', 'unexplained', 'belowThreshold'] } },
      undecided: { type: 'array', items: { type: 'string' } },
      awaitingClosure: { type: 'array', items: { type: 'string' } },
      misstatements: GR,
      fromThreshold: GR,
      belowThreshold: { type: 'object', required: ['sum', 'count'], properties: { sum: GR, count: { type: 'integer', minimum: 0 } } },
      unexplained: GR,
      performanceMateriality: SIGNAL,
      overallMateriality: SIGNAL,
    },
  },
  run: (parameters, inputs) => {
    const { decisions, thresholds } = parameters as { decisions: Decision[]; thresholds: Thresholds };
    const { comparisons } = (inputs[0] as { readonly value: { readonly comparisons: TestedItem[] } }).value;
    return Promise.resolve(summarizeMisstatements({ items: comparisons, decisions, thresholds }));
  },
};

const WORKPAPER_KEYS = ['engagement', 'sourceFiles', 'ledgerControl', 'population', 'sample', 'items', 'decisions'];

const workpaperTool: Tool = {
  name: 'export-workpaper',
  version: WORKPAPER_VERSION,
  description:
    'Tworzy arkusz roboczy Excel przychodów: zakładki Zlecenie, Test i Zniekształcenia z działającymi formułami jak we wzorze oraz Pliki źródłowe (SHA-256) i Próba (metody, parametry, powód wyboru pozycji).',
  inputs: [
    {
      kind: 'data',
      description: 'Zlecenie, pliki, zbiór, próba, pozycje testu i decyzje biegłego',
      schema: { type: 'object', required: WORKPAPER_KEYS, properties: Object.fromEntries(WORKPAPER_KEYS.map((key) => [key, {}])) },
    },
  ],
  parameters: NO_PARAMETERS,
  result: {
    type: 'object',
    required: ['version', 'sha256', 'size', 'base64'],
    properties: { version: { type: 'string' }, sha256: { type: 'string' }, size: { type: 'integer', minimum: 0 }, base64: { type: 'string' } },
  },
  run: (_parameters, inputs) => {
    const result = exportWorkpaper((inputs[0] as { readonly value: WorkpaperInput }).value);
    if (!result.ok) return Promise.resolve(result);
    const { version, sha256, bytes } = result.value;
    return Promise.resolve(ok({ version, sha256, size: bytes.length, base64: toBase64(bytes) }));
  },
};

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 bez `btoa` i `Buffer`: silnik nie zależy od przeglądarki ani od Node. */
function toBase64(bytes: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1] ?? 0, bytes[i + 2] ?? 0];
    const n = (a << 16) | (b << 8) | c;
    const chars = [n >> 18, (n >> 12) & 63, (n >> 6) & 63, n & 63].map((k) => BASE64[k]!);
    out.push(chars.slice(0, Math.min(4, bytes.length - i + 1)).join('').padEnd(4, '='));
  }
  return out.join('');
}

/** Rejestr z narzędziami silnika (AC-36). Następne moduły dopisują tu swoje narzędzia. */
export function createEngineRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(jpkTool('import-jpk-kr', 'JPK_KR (1) 1-0', importJpkKr));
  registry.register(jpkTool('import-jpk-kr-pd', 'JPK_KR_PD (1) 1-1', importJpkKrPd));
  registry.register(excelTool);
  registry.register(ledgerControlTool);
  registry.register(revenueSampleTool);
  registry.register(statementReconciliationTool);
  registry.register(pdfTextTool);
  registry.register(invoiceFieldsTool);
  registry.register(ksefXmlTool);
  registry.register(linkDocumentsTool);
  registry.register(matchDocumentsTool);
  registry.register(compareDocumentsTool);
  registry.register(misstatementsTool);
  registry.register(workpaperTool);
  return registry;
}
