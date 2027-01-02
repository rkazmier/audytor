// Deklaracja bez eksportów: `import` nie zadziała, a bez odwołania nie widzi jej kompilacja apps/web.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./pdfjs-worker.d.ts" />
/**
 * Tekst z PDF z numerem strony i położeniem (SPEC-001, AC-19). Odczyt: pdf.js w tym samym wątku (ADR-0007),
 * bez sieci i bez czcionek systemowych.
 * Położenie: punkty PDF (1/72 cala), początek w lewym górnym rogu widocznej strony, oś y w dół,
 * z uwzględnieniem obrotu strony. Pliku bez tekstu nie zgadujemy (OCR jest poza zakresem): jest oznaczony jako skan.
 */
import { sha256Hex } from '../core/hash';
import type { FieldPosition, SourceFile } from '../core/types';

/** Wersja odczytu; zmiana składania wierszy albo położeń wymaga jej podbicia (ADR-0002). */
export const PDF_TEXT_VERSION = '1.0.0';

export interface TextFragment {
  readonly text: string;
  readonly position: FieldPosition;
  /** Wysokość czcionki w punktach. */
  readonly fontSize: number;
}

export interface TextLine {
  /** Fragmenty od lewej, rozdzielone spacją tam, gdzie jest między nimi odstęp. */
  readonly text: string;
  readonly position: FieldPosition;
  readonly fragments: readonly TextFragment[];
}

export interface PdfPage {
  /** Numer strony od 1. */
  readonly page: number;
  readonly width: number;
  readonly height: number;
  /** Od góry strony; w jednym wierszu od lewej. */
  readonly lines: readonly TextLine[];
}

/** `text` — ma warstwę tekstową; `scan` — żadna strona nie ma tekstu. */
export type PdfStatus = 'text' | 'scan' | 'wrong-format' | 'malformed' | 'password-protected';

export interface PdfText {
  readonly source: SourceFile;
  readonly version: string;
  readonly status: PdfStatus;
  /** Czy da się z pliku odczytać pola faktury; `true` tylko dla `text`. */
  readonly readable: boolean;
  /** Wyjaśnienie dla biegłego, gdy plik nie ma tekstu albo części stron bez tekstu; inaczej `null`. */
  readonly detail: string | null;
  readonly pageCount: number;
  /** Strony bez tekstu w pliku, który poza nimi tekst ma (np. dołączony skan załącznika). */
  readonly pagesWithoutText: readonly number[];
  readonly pages: readonly PdfPage[];
}

export interface PdfTextOptions {
  readonly fileName: string;
}

const DETAILS: Readonly<Record<Exclude<PdfStatus, 'text'>, string>> = {
  scan: 'Plik nie ma warstwy tekstowej (skan). Pola trzeba wpisać ręcznie; OCR jest poza zakresem.',
  'wrong-format': 'Plik nie jest dokumentem PDF.',
  malformed: 'Plik PDF jest uszkodzony i nie da się go odczytać.',
  'password-protected': 'Plik PDF jest chroniony hasłem. Poproś jednostkę o wersję bez hasła.',
};

/** Największa odległość nagłówka `%PDF-` od początku pliku, którą akceptują przeglądarki PDF. */
const HEADER_WINDOW = 1024;
/** Odstęp większy niż ta część wysokości czcionki rozdziela fragmenty spacją. */
const SPACE_GAP = 0.2;
/** Fragment należy do wiersza, gdy pokrywa się z nim w pionie co najmniej w tej części niższego z nich. */
const LINE_OVERLAP = 0.5;

export async function readPdfText(bytes: Uint8Array, options: PdfTextOptions): Promise<PdfText> {
  const source: SourceFile = { name: options.fileName, sha256: sha256Hex(bytes), kind: 'pdf' };
  const failed = (status: Exclude<PdfStatus, 'text' | 'scan'>): PdfText => ({
    source,
    version: PDF_TEXT_VERSION,
    status,
    readable: false,
    detail: DETAILS[status],
    pageCount: 0,
    pagesWithoutText: [],
    pages: [],
  });
  if (!hasPdfHeader(bytes)) return failed('wrong-format');

  const pdfjs = await loadPdfJs();
  // pdf.js przejmuje bufor (i nie przyjmuje `Buffer` z Node), a plik źródłowy ma zostać nietknięty: dajemy kopię.
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: true,
    verbosity: 0,
  });
  let pages: PdfPage[];
  try {
    const document = await task.promise;
    pages = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const fragments = content.items.flatMap((item) =>
        'str' in item ? toFragment(item, viewport.transform, pdfjs.Util.transform) : [],
      );
      pages.push({ page: number, width: round(viewport.width), height: round(viewport.height), lines: toLines(fragments) });
    }
  } catch (error) {
    return failed(error instanceof Error && error.name === 'PasswordException' ? 'password-protected' : 'malformed');
  } finally {
    await task.destroy();
  }

  const pagesWithoutText = pages.filter((page) => page.lines.length === 0).map((page) => page.page);
  const scan = pagesWithoutText.length === pages.length;
  return {
    source,
    version: PDF_TEXT_VERSION,
    status: scan ? 'scan' : 'text',
    readable: !scan,
    detail: scan
      ? DETAILS.scan
      : pagesWithoutText.length > 0
        ? `Strony bez tekstu: ${pagesWithoutText.join(', ')}. Ich treści nie odczytano.`
        : null,
    pageCount: pages.length,
    pagesWithoutText: scan ? [] : pagesWithoutText,
    pages,
  };
}

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type Matrix = readonly number[];

let pdfJs: Promise<PdfJs> | undefined;

/**
 * pdf.js ładujemy dopiero przy pierwszym pliku PDF. Moduł przetwarzający podajemy przez `globalThis.pdfjsWorker`,
 * więc pdf.js działa w bieżącym wątku (silnik sam jest już w Web Workerze) i niczego nie pobiera.
 * Wersja `legacy`, bo zwykła wymaga nowszego środowiska niż Node 22.
 */
function loadPdfJs(): Promise<PdfJs> {
  pdfJs ??= (async () => {
    const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return import('pdfjs-dist/legacy/build/pdf.mjs');
  })();
  return pdfJs;
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, HEADER_WINDOW));
  return head.includes('%PDF-');
}

function toFragment(
  item: { readonly str: string; readonly transform: Matrix; readonly width: number },
  viewport: Matrix,
  multiply: (a: number[], b: number[]) => number[],
): TextFragment[] {
  const text = item.str.trim();
  if (text === '') return [];
  // Macierz tekstu w układzie widocznej strony: [kierunek pisma, kierunek w górę, punkt bazowy].
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = multiply([...viewport], [...item.transform]);
  const fontSize = Math.hypot(c, d);
  const scale = Math.hypot(a, b);
  if (fontSize === 0 || scale === 0) return [];
  const along = [(a / scale) * item.width, (b / scale) * item.width];
  const up = [c, d];
  const xs = [e, e + (along[0] ?? 0), e + (up[0] ?? 0), e + (along[0] ?? 0) + (up[0] ?? 0)];
  const ys = [f, f + (along[1] ?? 0), f + (up[1] ?? 0), f + (along[1] ?? 0) + (up[1] ?? 0)];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const position = { x: round(x), y: round(y), width: round(Math.max(...xs) - x), height: round(Math.max(...ys) - y) };
  return [{ text, position, fontSize: round(fontSize) }];
}

interface LineBuilder {
  top: number;
  bottom: number;
  readonly fragments: TextFragment[];
}

/**
 * Składa fragmenty w wiersze po pokryciu w pionie, a nie po równym punkcie bazowym,
 * więc etykieta 9 pt i kwota 10 pt w tym samym wierszu trafiają do jednego wiersza.
 */
function toLines(fragments: readonly TextFragment[]): TextLine[] {
  const sorted = [...fragments].sort((p, q) => p.position.y - q.position.y || p.position.x - q.position.x);
  const builders: LineBuilder[] = [];
  for (const fragment of sorted) {
    const { y, height } = fragment.position;
    let best: LineBuilder | undefined;
    let bestOverlap = 0;
    for (const line of builders) {
      const overlap = Math.min(line.bottom, y + height) - Math.max(line.top, y);
      const needed = LINE_OVERLAP * Math.min(line.bottom - line.top, height);
      if (overlap >= needed && overlap > bestOverlap) {
        best = line;
        bestOverlap = overlap;
      }
    }
    if (best === undefined) {
      builders.push({ top: y, bottom: y + height, fragments: [fragment] });
    } else {
      best.top = Math.min(best.top, y);
      best.bottom = Math.max(best.bottom, y + height);
      best.fragments.push(fragment);
    }
  }
  return builders
    .map((line) => toLine(line.fragments.sort((p, q) => p.position.x - q.position.x)))
    .sort((p, q) => p.position.y - q.position.y || p.position.x - q.position.x);
}

function toLine(fragments: readonly TextFragment[]): TextLine {
  let text = '';
  let right = -Infinity;
  for (const fragment of fragments) {
    const gap = fragment.position.x - right;
    if (text !== '' && gap > SPACE_GAP * fragment.fontSize) text += ' ';
    text += fragment.text;
    right = Math.max(right, fragment.position.x + fragment.position.width);
  }
  const x = Math.min(...fragments.map((fragment) => fragment.position.x));
  const y = Math.min(...fragments.map((fragment) => fragment.position.y));
  const bottom = Math.max(...fragments.map((fragment) => fragment.position.y + fragment.position.height));
  return { text, position: { x, y, width: round(right - x), height: round(bottom - y) }, fragments };
}

/** Setne części punktu: wynik jest stały i czytelny w dzienniku. */
function round(value: number): number {
  return Math.round(value * 100) / 100 + 0;
}
