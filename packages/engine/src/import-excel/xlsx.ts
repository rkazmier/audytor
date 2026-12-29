/**
 * Odczyt skoroszytu .xlsx (Office Open XML) do wierszy komórek (SPEC-001, AC-6, AC-7).
 * Bierzemy wartości zapisane w pliku: bez stylów i bez przeliczania formuł.
 * Data sformatowana w Excelu jest liczbą (numer dnia); zamienia ją `parseDate` przy mapowaniu pola.
 */
import { strFromU8, unzipSync, type Unzipped } from 'fflate';
import { SaxesParser } from 'saxes';
import { err, ok, type Result } from '../core/result';

export type CellValue = string | number | boolean | null;

export interface SheetRow {
  /** Numer wiersza jak w Excelu (od 1). */
  readonly row: number;
  readonly cells: readonly CellValue[];
}

export interface Sheet {
  readonly name: string;
  /** Wszystkie wiersze od 1 do ostatniego; wiersz nieobecny w pliku ma pustą listę komórek. */
  readonly rows: readonly SheetRow[];
}

export type WorkbookError =
  | { readonly code: 'wrong-format'; readonly detail: string }
  | { readonly code: 'malformed-file'; readonly detail: string };

export function readWorkbook(bytes: Uint8Array): Result<readonly Sheet[], WorkbookError> {
  // Plik ZIP zaczyna się od `PK`; PDF, XML czy stary .xls to zły format.
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return err({ code: 'wrong-format', detail: 'Plik nie jest skoroszytem .xlsx.' });
  }
  let files: Unzipped;
  try {
    files = unzipSync(bytes, { filter: (file) => file.name.endsWith('.xml') || file.name.endsWith('.rels') });
  } catch (error) {
    return err({ code: 'malformed-file', detail: describe(error) });
  }
  const workbook = files['xl/workbook.xml'];
  if (workbook === undefined) return err({ code: 'wrong-format', detail: 'Brak części xl/workbook.xml.' });
  try {
    const targets = relationships(part(files, 'xl/_rels/workbook.xml.rels'));
    const shared = files['xl/sharedStrings.xml'] ? sharedStrings(part(files, 'xl/sharedStrings.xml')) : [];
    return ok(
      sheetList(strFromU8(workbook)).map(({ name, id }) => ({
        name,
        rows: sheetRows(part(files, resolveTarget(targets.get(id))), shared),
      })),
    );
  } catch (error) {
    return err({ code: 'malformed-file', detail: describe(error) });
  }
}

/** `A` → 0, `Z` → 25, `AA` → 26; przyjmuje też adres komórki (`C12`). */
export function columnIndex(reference: string): number {
  const letters = /^([A-Z]{1,3})\d*$/.exec(reference)?.[1];
  if (letters === undefined) throw new Error(`Zły adres komórki: ${reference}`);
  return [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function part(files: Unzipped, path: string): string {
  const data = files[path];
  if (data === undefined) throw new Error(`Brak części ${path}.`);
  return strFromU8(data);
}

function resolveTarget(target: string | undefined): string {
  if (target === undefined) throw new Error('Arkusz bez wskazania pliku.');
  return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
}

type Attributes = Readonly<Record<string, string>>;

/** Przechodzi po XML; `onClose` dostaje tekst od ostatniego otwartego znacznika. Prefiks przestrzeni nazw pomijamy. */
function walk(xml: string, onOpen: (name: string, attributes: Attributes) => void, onClose: (name: string, text: string) => void): void {
  const parser = new SaxesParser();
  const local = (name: string): string => name.slice(name.indexOf(':') + 1);
  let text = '';
  parser.on('error', (error) => {
    throw error;
  });
  parser.on('opentag', (tag) => {
    text = '';
    onOpen(local(tag.name), tag.attributes as Attributes);
  });
  parser.on('text', (chunk) => (text += chunk));
  parser.on('closetag', (tag) => {
    onClose(local(tag.name), text);
    text = '';
  });
  parser.write(xml).close();
}

function relationships(xml: string): Map<string, string> {
  const targets = new Map<string, string>();
  walk(
    xml,
    (name, a) => {
      if (name === 'Relationship' && a['Id'] && a['Target']) targets.set(a['Id'], a['Target']);
    },
    () => undefined,
  );
  return targets;
}

function sheetList(xml: string): { name: string; id: string }[] {
  const sheets: { name: string; id: string }[] = [];
  walk(
    xml,
    (name, a) => {
      if (name === 'sheet') sheets.push({ name: a['name'] ?? '', id: a['r:id'] ?? '' });
    },
    () => undefined,
  );
  return sheets;
}

/** Tekst `<si>` to suma wszystkich `<t>` (także w formatowanych fragmentach), bez transkrypcji `<rPh>`. */
function sharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let current = '';
  let phonetic = 0;
  walk(
    xml,
    (name) => {
      if (name === 'si') current = '';
      else if (name === 'rPh') phonetic += 1;
    },
    (name, text) => {
      if (name === 't' && phonetic === 0) current += text;
      else if (name === 'rPh') phonetic -= 1;
      else if (name === 'si') strings.push(current);
    },
  );
  return strings;
}

function sheetRows(xml: string, shared: readonly string[]): SheetRow[] {
  const rows: SheetRow[] = [];
  let cells: CellValue[] = [];
  let rowNo = 0;
  let column = 0;
  let type = 'n';
  let value: string | null = null;
  let inline = '';
  walk(
    xml,
    (name, a) => {
      if (name === 'row') {
        rowNo = a['r'] === undefined ? rowNo + 1 : Number(a['r']);
        if (!Number.isSafeInteger(rowNo) || rowNo <= (rows.at(-1)?.row ?? 0)) throw new Error(`Zły numer wiersza ${a['r']}.`);
        cells = [];
      } else if (name === 'c') {
        column = a['r'] === undefined ? cells.length : columnIndex(a['r']);
        type = a['t'] ?? 'n';
        value = null;
        inline = '';
      }
    },
    (name, text) => {
      if (name === 'v') value = text;
      else if (name === 't') inline += text;
      else if (name === 'c') cells[column] = cellValue(type, value, inline, shared);
      else if (name === 'row') {
        while (rows.length + 1 < rowNo) rows.push({ row: rows.length + 1, cells: [] });
        rows.push({ row: rowNo, cells: Array.from(cells, (cell) => cell ?? null) });
      }
    },
  );
  return rows;
}

function cellValue(type: string, value: string | null, inline: string, shared: readonly string[]): CellValue {
  switch (type) {
    case 's': {
      const text = shared[Number(value)];
      if (text === undefined) throw new Error(`Brak tekstu współdzielonego ${value}.`);
      return text;
    }
    case 'inlineStr':
      return inline;
    case 'b':
      return value === '1';
    // Tekst formuły (`str`), data ISO (`d`) i błąd (`e`, np. `#N/A`) zostają tekstem: błąd nie staje się liczbą.
    case 'str':
    case 'd':
    case 'e':
      return value ?? '';
    default: {
      if (value === null || value === '') return null;
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error(`Zła liczba w komórce: ${value}.`);
      return number;
    }
  }
}
