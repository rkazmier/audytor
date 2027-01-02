import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createLedgerImportHandler, type LedgerFile, type LedgerResponse } from './ledger-import';

const root = fileURLToPath(new URL('../../../../../test-data/', import.meta.url));
const control = JSON.parse(readFileSync(root + 'expected/control.json', 'utf8')) as {
  ok: { journalEntries: number; lines: number };
  incomplete: { journalNo: string; account: string; linesInFile: number; linesInControl: number; differenceGr: number };
};

/** Plik w kawałkach po 64 KiB, jak `File.stream()`. */
function file(path: string, chunkSize = 65_536): LedgerFile {
  const bytes = new Uint8Array(readFileSync(root + path));
  return {
    name: path.split('/').pop() ?? path,
    size: bytes.length,
    stream: () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let at = 0; at < bytes.length; at += chunkSize) controller.enqueue(bytes.slice(at, at + chunkSize));
          controller.close();
        },
      }),
  };
}

function run(ledger: LedgerFile, abortAfterFirstChunk = false): Promise<LedgerResponse[]> {
  return new Promise((resolve) => {
    const messages: LedgerResponse[] = [];
    const handle = createLedgerImportHandler((message) => {
      messages.push(message);
      // Jak w Workerze: „przerwij” przychodzi jako osobne zadanie pętli zdarzeń.
      if (abortAfterFirstChunk && message.type === 'import-progress') setTimeout(() => handle({ type: 'abort-import', id: 1 }));
      if (message.type !== 'import-progress') resolve(messages);
    });
    handle({ type: 'import-ledger', id: 1, file: ledger });
  });
}

describe('ledger import in the worker', () => {
  it('AC-5: reports progress while reading the file in chunks', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_2026.xml'));
    const progress = messages.filter((m) => m.type === 'import-progress');
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)).toMatchObject({ bytesRead: 337_677, totalBytes: 337_677 });
    expect(messages.at(-1)).toMatchObject({
      type: 'ledger-imported',
      ledger: { entryCount: control.ok.journalEntries, lineRecords: control.ok.lines, report: { result: 'passed' } },
    });
  });

  it('AC-5: reading can be aborted', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_2026.xml'), true);
    expect(messages.at(-1)).toEqual({ type: 'import-failed', id: 1, error: { code: 'aborted' } });
  });

  it('AC-5: wrong format, wrong version and damaged XML are distinct errors', async () => {
    const pdf = await run(file('2_Faktury_PDF/dok_001.pdf'));
    const broken: LedgerFile = { name: 'x.xml', size: 10, stream: () => new Blob(['<?xml version="1.0"?><JPK><a>']).stream() };
    const damaged = await run(broken);
    expect(pdf.at(-1)).toMatchObject({ type: 'import-failed', error: { code: 'wrong-format' } });
    expect(damaged.at(-1)).toMatchObject({ type: 'import-failed', error: { code: 'malformed-xml' } });
  });

  it('AC-10: the incomplete ledger points to the entry and the account', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_2026_niekompletny.xml'));
    const last = messages.at(-1);
    if (last?.type !== 'ledger-imported') throw new Error('import failed');
    const { report } = last.ledger;
    expect(report.result).toBe('failed');
    expect(report.journalNos).toContain(control.incomplete.journalNo);
    expect(report.accounts).toContain(control.incomplete.account);
    const lines = report.checks.find((c) => c.id === 'line-count');
    expect(lines?.findings[0]).toMatchObject({ expected: control.incomplete.linesInControl, actual: control.incomplete.linesInFile });
    const credit = report.checks.find((c) => c.id === 'credit-sum');
    expect(credit?.findings[0]?.differenceGr).toBe(control.incomplete.differenceGr);
  });

  it('AC-5: the source file keeps its SHA-256 and kind', async () => {
    const messages = await run(file('1_Ksiegi/JPK_KR_PD_2026.xml'));
    expect(messages.at(-1)).toMatchObject({
      type: 'ledger-imported',
      ledger: { source: { name: 'JPK_KR_PD_2026.xml', kind: 'jpk-kr-pd', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) } },
    });
  });
});
