import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createEngineRegistry, readPdfText, RunLog, validate, type PdfText } from '../src/index';

const testData = (path: string): URL => new URL(`../../../test-data/${path}`, import.meta.url);
const expected = JSON.parse(readFileSync(testData('expected/documents.json'), 'utf8')) as {
  pdf: string;
  readable: boolean;
  number: string;
}[];
const PDF_DIR = '2_Faktury_PDF';
const encoder = new TextEncoder();

async function readTestPdf(name: string): Promise<PdfText> {
  return readPdfText(readFileSync(testData(`${PDF_DIR}/${name}`)), { fileName: name });
}

/** Najmniejszy poprawny PDF z czcionką Helvetica: każda strona to strumień treści; `extra` dopisuje obiekty i wpisy trailera. */
function buildPdf(pages: readonly string[], extra: { objects?: readonly string[]; trailer?: string } = {}): Uint8Array {
  const pageIds = pages.map((_, index) => 4 + index * 2);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    ...pages.flatMap((content, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index]! + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
    ...(extra.objects ?? []),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${extra.trailer ?? ''} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encoder.encode(pdf);
}

const text = (font: number, x: number, y: number, value: string): string => `BT /F1 ${font} Tf ${x} ${y} Td (${value}) Tj ET`;

describe('PDF text (SPEC-001)', () => {
  it('AC-19: 123 of 124 files have text; dok_071.pdf is marked as a scan', async () => {
    const files = readdirSync(testData(PDF_DIR)).filter((name) => name.endsWith('.pdf')).sort();
    expect(files).toHaveLength(124);
    const results = await Promise.all(files.map(readTestPdf));
    const scans = results.filter((result) => result.status === 'scan').map((result) => result.source.name);
    expect(scans).toEqual(['dok_071.pdf']);
    expect(results.filter((result) => result.status === 'text')).toHaveLength(123);
    for (const result of results) {
      const document = expected.find((item) => item.pdf === result.source.name)!;
      expect(result.readable, result.source.name).toBe(document.readable);
    }
    const scan = results.find((result) => result.status === 'scan')!;
    expect(scan).toMatchObject({ readable: false, pageCount: 1, pages: [{ page: 1, lines: [] }] });
    expect(scan.detail).toMatch(/skan/);
  });

  it('AC-19: each readable file has its invoice number on a line with page and position', async () => {
    for (const document of expected.filter((item) => item.readable)) {
      const result = await readTestPdf(document.pdf);
      const hit = result.pages.flatMap((page) => page.lines.map((line) => ({ page: page.page, line }))).find(({ line }) => line.text.includes(document.number));
      expect(hit, document.pdf).toBeDefined();
      expect(hit!.page).toBeGreaterThanOrEqual(1);
      expect(hit!.line.position.width).toBeGreaterThan(0);
      expect(hit!.line.position.y).toBeGreaterThan(0);
    }
  });

  it('AC-19: dok_001.pdf lines join a 9 pt label with a 10 pt amount and keep positions from the top-left corner', async () => {
    const result = await readTestPdf('dok_001.pdf');
    const page = result.pages[0]!;
    expect(page).toMatchObject({ page: 1, width: 595.28, height: 841.89 });
    const total = page.lines.find((line) => line.text.startsWith('Wartość netto ogółem:'))!;
    expect(total.text).toBe('Wartość netto ogółem: 41 927,18 PLN');
    expect(total.fragments.map((fragment) => fragment.fontSize)).toEqual([9, 10]);
    expect(page.lines[0]!.text).toBe('DOKUMENT TESTOWY – DANE FIKCYJNE');
    expect(page.lines.map((line) => line.position.y)).toEqual([...page.lines.map((line) => line.position.y)].sort((a, b) => a - b));
  });

  it('AC-19: words are assembled into lines regardless of font size', async () => {
    const pdf = buildPdf([[text(9, 100, 700, 'Razem:'), text(16, 300, 699, '1 234,56 PLN'), text(9, 100, 680, 'Dalej'), text(9, 130, 680, 'dalej')].join('\n')]);
    const result = await readPdfText(pdf, { fileName: 'wiersze.pdf' });
    expect(result.status).toBe('text');
    const lines = result.pages[0]!.lines;
    expect(lines.map((line) => line.text)).toEqual(['Razem: 1 234,56 PLN', 'Dalej dalej']);
    expect(lines[0]!.fragments[0]!.position).toMatchObject({ x: 100, y: 842 - 700 - 9, height: 9 });
    expect(lines[0]!.fragments[1]!.fontSize).toBe(16);
  });

  it('AC-19: a page without text in a file with text is listed', async () => {
    const result = await readPdfText(buildPdf([text(10, 50, 800, 'Faktura'), '']), { fileName: 'dwie.pdf' });
    expect(result).toMatchObject({ status: 'text', readable: true, pageCount: 2, pagesWithoutText: [2] });
    expect(result.detail).toMatch(/Strony bez tekstu: 2/);
  });

  it('AC-19: a file without any text is a scan, not an empty invoice', async () => {
    const result = await readPdfText(buildPdf(['0 0 m 100 100 l S']), { fileName: 'pusty.pdf' });
    expect(result).toMatchObject({ status: 'scan', readable: false, pagesWithoutText: [] });
  });

  it('AC-19: password-protected, damaged and non-PDF files are marked with a reason', async () => {
    const hex = '00'.repeat(32);
    const locked = buildPdf([text(10, 50, 800, 'Tajne')], {
      objects: [`<< /Filter /Standard /V 1 /R 2 /O <${hex}> /U <${hex}> /P -4 >>`],
      trailer: `/Encrypt 6 0 R /ID [<${'11'.repeat(16)}> <${'11'.repeat(16)}>]`,
    });
    const cases: [Uint8Array, string][] = [
      [locked, 'password-protected'],
      [encoder.encode('%PDF-1.4\n1 0 obj << /Type /Catalog >>\n%%EOF'), 'malformed'],
      [encoder.encode('PK\u0003\u0004 not a pdf'), 'wrong-format'],
    ];
    for (const [bytes, status] of cases) {
      const result = await readPdfText(bytes, { fileName: `${status}.pdf` });
      expect(result, status).toMatchObject({ status, readable: false, pageCount: 0, pages: [] });
      expect(result.detail).not.toBeNull();
    }
  });

  it('AC-19: the source file is unchanged, hashed and read the same way every time', async () => {
    const bytes = new Uint8Array(readFileSync(testData(`${PDF_DIR}/dok_002.pdf`)));
    const copy = bytes.slice();
    const first = await readPdfText(bytes, { fileName: 'dok_002.pdf' });
    const second = await readPdfText(bytes, { fileName: 'dok_002.pdf' });
    expect(bytes).toEqual(copy);
    expect(first.source).toEqual({ name: 'dok_002.pdf', sha256: createHash('sha256').update(bytes).digest('hex'), kind: 'pdf' });
    expect(second).toEqual(first);
  });

  it('AC-19: the pdf-text tool records a run and its result matches the schema', async () => {
    const log = RunLog.empty();
    const url = testData(`${PDF_DIR}/dok_071.pdf`);
    const result = await log.run(createEngineRegistry(), 'pdf-text', {
      parameters: {},
      inputs: [{ kind: 'file', name: 'dok_071.pdf', read: async function* () { yield readFileSync(url); } }],
      by: 'Biegły A',
      at: '2026-12-30T10:00:00',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.value.record).toMatchObject({ seq: 1, outcome: 'success' });
    expect(validate(createEngineRegistry().get('pdf-text')!.result, result.value.value)).toBeNull();
    expect((result.value.value as PdfText).status).toBe('scan');
  });
});
