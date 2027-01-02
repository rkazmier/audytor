import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canonicalSha256,
  createEngineRegistry,
  ENGINE_VERSION,
  proposeMapping,
  readWorkbook,
  RunLog,
  ToolRegistry,
  validate,
  type MappingProfile,
  type Run,
  type RunRequest,
  type ToolFile,
} from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const JPK_KR_PD = testData('1_Ksiegi/JPK_KR_PD_2026.xml');
const LEDGER_XLSX = testData('1_Ksiegi/Ksiegi_2026.xlsx');
const sha256 = (url: URL): string => createHash('sha256').update(readFileSync(url)).digest('hex');
const file = (url: URL, name: string): ToolFile => ({ kind: 'file', name, read: () => createReadStream(url) });
const pd = file(JPK_KR_PD, 'JPK_KR_PD_2026.xml');
const who = { by: 'Biegły A', at: '2026-12-30T10:00:00' };

async function run(log: RunLog, name: string, request: Partial<RunRequest>): Promise<Run> {
  const result = await log.run(createEngineRegistry(), name, { parameters: {}, inputs: [], ...who, ...request });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function excelProfile(): MappingProfile {
  const book = readWorkbook(readFileSync(LEDGER_XLSX));
  if (!book.ok) throw new Error('workbook');
  return proposeMapping(book.value.find((sheet) => sheet.name === 'Zapisy')!, 'Księgi FK')!.profile;
}

describe('tool registry (SPEC-002)', () => {
  it('AC-35: tools have a unique name, version, Polish description and JSON Schema for parameters and result', () => {
    const tools = createEngineRegistry().list();
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z][a-z-]+$/);
      expect(tool.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(tool.description).toMatch(/[ąęłóśżź]/);
      expect(tool.parameters.type).toBe('object');
      expect(tool.result.type).toBe('object');
      expect(JSON.parse(JSON.stringify(tool))).toEqual(tool);
    }
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
  });

  it('AC-35: registering the same name twice is an error', () => {
    const registry = new ToolRegistry();
    const tool = createEngineRegistry().get('ledger-control')!;
    registry.register(tool);
    expect(() => registry.register(tool)).toThrow(/ledger-control/);
    expect(registry.list()).toHaveLength(1);
  });

  it('AC-36: registry contains JPK_KR, JPK_KR_PD and Excel import and the ledger control', () => {
    expect(createEngineRegistry().list().map((tool) => tool.name)).toEqual([
      'import-jpk-kr',
      'import-jpk-kr-pd',
      'import-excel',
      'ledger-control',
      'revenue-sample',
      'statement-reconciliation',
      'pdf-text',
      'invoice-fields',
      'ksef-xml',
      'link-documents',
      'match-documents',
      'compare-documents',
      'misstatements',
      'export-workpaper',
    ]);
  });
});

describe('run log (SPEC-002)', () => {
  it('AC-37: a run appends a record with tool, versions, input and result hashes, outcome, who and when', async () => {
    const log = RunLog.empty();
    const { record, value } = await run(log, 'import-jpk-kr-pd', { inputs: [pd] });
    expect(record).toEqual({
      seq: 1,
      tool: 'import-jpk-kr-pd',
      toolVersion: '1.0.0',
      engineVersion: ENGINE_VERSION,
      inputs: [{ kind: 'file', name: 'JPK_KR_PD_2026.xml', sha256: sha256(JPK_KR_PD) }],
      parameters: {},
      outcome: 'success',
      resultSha256: canonicalSha256(value),
      error: null,
      ...who,
    });
    expect(validate(createEngineRegistry().get('import-jpk-kr-pd')!.result, value)).toBeNull();

    const engagementPeriod = { start: '2026-01-01', end: '2026-12-31' };
    const control = await run(log, 'ledger-control', {
      inputs: [{ kind: 'data', name: 'księgi', value }],
      parameters: { engagementPeriod },
    });
    expect(control.record.seq).toBe(2);
    expect(control.record.inputs[0]?.sha256).toBe(record.resultSha256);
    expect(control.record).toMatchObject({ outcome: 'success', toolVersion: '1.1.0', parameters: { engagementPeriod } });
    expect(validate(createEngineRegistry().get('ledger-control')!.result, control.value)).toBeNull();

    const parameters = {
      accounts: ['700-1', '730-1'],
      methods: [{ method: 'mus', intervalGr: 10_000_000, startGr: 3_700_000 }],
    };
    const sample = await run(log, 'revenue-sample', { inputs: [{ kind: 'data', name: 'księgi', value }], parameters });
    expect(sample.record).toMatchObject({ seq: 3, outcome: 'success', parameters });
    expect(validate(createEngineRegistry().get('revenue-sample')!.result, sample.value)).toBeNull();
    expect((sample.value as { items: unknown[] }).items).toHaveLength(68);
  });

  it('AC-17: revenue-sample reports a missing method field by name', async () => {
    const log = RunLog.empty();
    const parameters = { accounts: ['700-1'], methods: [{ method: 'threshold' }] };
    const inputs = [{ kind: 'data', name: 'x', value: { entries: [] } }] as const;
    const failed = await run(log, 'revenue-sample', { inputs, parameters });
    expect(failed.record.outcome).toBe('error');
    expect(failed.record.error).toMatchObject({
      code: 'tool-error',
      error: { code: 'invalid-parameter', method: 'threshold', field: 'thresholdGr', methodIndex: 0 },
    });
    const none = await run(log, 'revenue-sample', { inputs, parameters: { accounts: ['700-1'], methods: [] } });
    expect(none.record.error).toMatchObject({ code: 'invalid-parameters', field: 'methods' });
  });

  it('AC-37: tool errors and aborts are recorded too', async () => {
    const log = RunLog.empty();
    const wrong = await run(log, 'import-jpk-kr', { inputs: [pd] });
    expect(wrong.record).toMatchObject({ outcome: 'error', error: { code: 'tool-error', error: { code: 'unsupported-version' } } });
    expect(wrong.record.resultSha256).toBe(canonicalSha256(wrong.record.error));
    const aborted = await run(log, 'import-jpk-kr-pd', { inputs: [pd], signal: { aborted: true } });
    expect(aborted.record).toMatchObject({ seq: 2, outcome: 'aborted', resultSha256: null, error: null });
    expect(aborted.value).toBeNull();
  });

  it('AC-37: Excel import runs with a mapping profile', async () => {
    const log = RunLog.empty();
    const parameters = { profile: excelProfile() };
    const { record } = await run(log, 'import-excel', { parameters, inputs: [file(LEDGER_XLSX, 'Ksiegi_2026.xlsx')] });
    expect(record).toMatchObject({ outcome: 'success', parameters, inputs: [{ sha256: sha256(LEDGER_XLSX) }] });
  });

  it('AC-38: importing JPK_KR_PD_2026.xml twice gives the same result hash; key order does not matter', async () => {
    const log = RunLog.empty();
    const first = await run(log, 'import-jpk-kr-pd', { inputs: [pd] });
    const second = await run(log, 'import-jpk-kr-pd', { inputs: [pd] });
    expect(second.record.resultSha256).toBe(first.record.resultSha256);
    expect(first.record.resultSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalSha256({ a: 1, b: [{ c: 'x', d: null }] })).toBe(canonicalSha256({ b: [{ d: null, c: 'x' }], a: 1 }));
    expect(canonicalSha256({ a: 1 })).not.toBe(canonicalSha256({ a: 2 }));
  });

  it('AC-39: parameters that do not match the schema do not run the tool and name the field', async () => {
    const log = RunLog.empty();
    const profile = { ...excelProfile(), headerRow: 0 };
    const bad = await run(log, 'import-excel', { parameters: { profile }, inputs: [file(LEDGER_XLSX, 'x.xlsx')] });
    expect(bad.record).toMatchObject({
      outcome: 'error',
      error: { code: 'invalid-parameters', field: 'profile.headerRow' },
      parameters: { profile: { headerRow: 0 } },
    });
    expect(bad.value).toBeNull();
    const extra = await run(log, 'import-jpk-kr-pd', { parameters: { strict: true }, inputs: [pd] });
    expect(extra.record.error).toMatchObject({ code: 'invalid-parameters', field: 'strict' });
    const missing = await run(log, 'import-excel', { inputs: [pd] });
    expect(missing.record.error).toMatchObject({ code: 'invalid-parameters', field: 'profile' });
    const parameters = { engagementPeriod: { start: '2026-01-01', end: '2026-12-31' } };
    const noLedger = await run(log, 'ledger-control', { inputs: [{ kind: 'data', name: 'x', value: { entries: [] } }], parameters });
    expect(noLedger.record.error).toMatchObject({ code: 'invalid-inputs', field: 'inputs[0].header' });
    const noPeriod = await run(log, 'ledger-control', { inputs: [{ kind: 'data', name: 'x', value: { entries: [] } }] });
    expect(noPeriod.record.error).toMatchObject({ code: 'invalid-parameters', field: 'engagementPeriod' });
    const ledger = { header: null, source: { name: 'x', sha256: '0'.repeat(64) }, entries: [], unassignedLines: [] };
    const badDate = await run(log, 'ledger-control', {
      inputs: [{ kind: 'data', name: 'x', value: { ...ledger, lineRecords: 0, accounts: null, control: null } }],
      parameters: { engagementPeriod: { start: '2026-01-01', end: '31.12.2026' } },
    });
    expect(badDate.record.error).toMatchObject({
      code: 'tool-error',
      error: { code: 'invalid-parameter', field: 'engagementPeriod.end' },
    });
    expect(log.records.map((record) => record.outcome)).toEqual(['error', 'error', 'error', 'error', 'error', 'error']);
  });

  it('AC-40: records cannot be changed or removed; a rerun appends; JSON round trip is lossless', async () => {
    const log = RunLog.empty();
    await run(log, 'import-jpk-kr-pd', { inputs: [pd] });
    await run(log, 'import-jpk-kr-pd', { inputs: [pd] });
    const records = log.records;
    expect(records.map((record) => record.seq)).toEqual([1, 2]);
    expect(() => (records as unknown as unknown[]).pop()).toThrow(TypeError);
    expect(() => ((records[0] as unknown as { outcome: string }).outcome = 'error')).toThrow(TypeError);
    expect(() => ((records[0]!.inputs[0] as unknown as { sha256: string }).sha256 = '0')).toThrow(TypeError);
    expect(log.records).toHaveLength(2);
    expect(Object.getOwnPropertyNames(RunLog.prototype).sort()).toEqual(['constructor', 'records', 'run', 'toJSON']);

    const json = JSON.stringify(log);
    const parsed = RunLog.parse(json);
    expect(parsed.ok && JSON.stringify(parsed.value)).toBe(json);
    const broken = JSON.parse(json) as { records: { seq: number }[] };
    broken.records[1]!.seq = 3;
    expect(RunLog.parse(JSON.stringify(broken))).toMatchObject({ ok: false, error: { field: 'records[1].seq' } });
    expect(RunLog.parse('{"version":1,"records":[{}]}')).toMatchObject({ ok: false, error: { field: 'records[0].seq' } });
  });

  it('unknown tool name is an error without a record', async () => {
    const log = RunLog.empty();
    const result = await log.run(createEngineRegistry(), 'nope', { parameters: {}, inputs: [], ...who });
    expect(result).toEqual({ ok: false, error: { code: 'unknown-tool', name: 'nope' } });
    expect(log.records).toEqual([]);
  });
});
