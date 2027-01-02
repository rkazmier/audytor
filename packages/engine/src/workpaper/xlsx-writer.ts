/**
 * Zapis skoroszytu .xlsx (Office Open XML) z tekstami w komórkach, liczbami i formułami (SPEC-001, AC-32).
 * Style mają te same numery co w `Arkusz_roboczy_przychody_propozycja.xlsx`. Formuły przelicza Excel przy otwarciu.
 * Zapis jest deterministyczny: stała data plików w archiwum, bez zegara.
 */
import { strToU8, zipSync } from 'fflate';

/** Numery stylów jak we wzorze: 4 — pole żółte (wpisuje biegły lub system), 8 — data, 9 — kwota, 10 — kwota liczona. */
export const STYLE = { title: 1, note: 2, label: 3, input: 4, inputAmount: 5, band: 6, header: 7, date: 8, amount: 9, computed: 10, computedText: 11, count: 12, total: 13, inputTotal: 14, flag: 15, bold: 16, conclusion: 17 } as const;

export interface Cell {
  readonly style: number;
  readonly text?: string;
  /** Liczba zapisana tekstem dziesiętnym, żeby nie tracić groszy. */
  readonly number?: string;
  readonly formula?: string;
}

export interface SheetSpec {
  readonly name: string;
  readonly widths: readonly number[];
  /** `rows[0]` to wiersz 1; `cells[0]` to kolumna A. */
  readonly rows: readonly (readonly (Cell | undefined)[])[];
  readonly heights?: Readonly<Record<number, number>>;
  readonly merges?: readonly string[];
  /** Zamrożone kolumny i wiersze. */
  readonly frozen?: { readonly columns: number; readonly rows: number };
  /** Gotowe elementy `conditionalFormatting` i `dataValidations`. */
  readonly extra?: string;
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MTIME = new Date(1980, 0, 1);

export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

export function escapeXml(value: string): string {
  return value
    .replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function writeWorkbook(sheets: readonly SheetSpec[], printTitles: Readonly<Record<string, string>> = {}): Uint8Array {
  const names = sheets.map((sheet, i) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  const titles = sheets
    .map((sheet, i) => (printTitles[sheet.name] ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${sheet.name}'!${printTitles[sheet.name]}</definedName>` : ''))
    .join('');
  const files: Record<string, string> = {
    '[Content_Types].xml':
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      '</Types>',
    '_rels/.rels': relationships([['officeDocument', 'xl/workbook.xml']]),
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${names}</sheets>${titles ? `<definedNames>${titles}</definedNames>` : ''}<calcPr calcId="124519" fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships([...sheets.map((_, i): [string, string] => ['worksheet', `worksheets/sheet${i + 1}.xml`]), ['styles', 'styles.xml']]),
    'xl/styles.xml': STYLES,
  };
  sheets.forEach((sheet, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sheet)));
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, xml]) => [path, [strToU8(xml), { mtime: MTIME }]])), { level: 6 });
}

function relationships(targets: readonly (readonly [string, string])[]): string {
  const items = targets.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
}

function sheetXml(sheet: SheetSpec): string {
  const { frozen } = sheet;
  const pane = frozen
    ? `<pane xSplit="${frozen.columns}" ySplit="${frozen.rows}" topLeftCell="${columnName(frozen.columns)}${frozen.rows + 1}" activePane="bottomRight" state="frozen"/>`
    : '';
  const cols = sheet.widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join('');
  const rows = sheet.rows
    .map((cells, i) => {
      const height = sheet.heights?.[i + 1];
      const body = cells.map((cell, c) => (cell === undefined ? '' : cellXml(`${columnName(c)}${i + 1}`, cell))).join('');
      return `<row r="${i + 1}"${height ? ` ht="${height}" customHeight="1"` : ''}>${body}</row>`;
    })
    .join('');
  const merges = sheet.merges?.length ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : '';
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${NS}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols>` +
    `<sheetData>${rows}</sheetData>${merges}${sheet.extra ?? ''}` +
    '<pageMargins left="0.75" right="0.75" top="1" bottom="1" header="0.5" footer="0.5"/><pageSetup orientation="landscape" fitToHeight="0" fitToWidth="1"/></worksheet>'
  );
}

function cellXml(ref: string, cell: Cell): string {
  if (cell.formula !== undefined) return `<c r="${ref}" s="${cell.style}"><f>${escapeXml(cell.formula)}</f></c>`;
  if (cell.number !== undefined) return `<c r="${ref}" s="${cell.style}"><v>${cell.number}</v></c>`;
  if (cell.text !== undefined && cell.text !== '') return `<c r="${ref}" s="${cell.style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.text)}</t></is></c>`;
  return `<c r="${ref}" s="${cell.style}"/>`;
}

const FONT = (extra: string) => `<font>${extra}<sz val="10"/><name val="Arial"/></font>`;
const FILL = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="00${rgb}"/></patternFill></fill>`;
const XF = (numFmt: number, font: number, fill: number, border: number, align = '') =>
  `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${align ? ` applyAlignment="1"><alignment ${align}/></xf>` : '/>'}`;
const TOP = 'vertical="top" wrapText="1"';
const DXF = (rgb: string) => `<dxf><fill><patternFill patternType="solid"><bgColor rgb="00${rgb}"/></patternFill></fill></dxf>`;
const EDGE = 'style="thin"><color rgb="00C9D1DA"/>';

/** Style ze wzoru: czcionki, wypełnienia (żółte pole, pasek, nagłówek) i formaty kwot i dat. */
const STYLES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${NS}">` +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00;-#,##0.00;-"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts>' +
  '<fonts count="8"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="14"/><name val="Arial"/></font>' +
  [FONT('<color rgb="00666666"/>'), FONT('<b/><color rgb="00000000"/>'), FONT('<color rgb="000000FF"/>'), FONT('<b/>'), FONT('<b/><color rgb="00FFFFFF"/>'), FONT('<color rgb="00000000"/>')].join('') +
  `</fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${FILL('FFF9DB')}${FILL('E8EDF3')}${FILL('1F3A5F')}</fills>` +
  `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left ${EDGE}</left><right ${EDGE}</right><top ${EDGE}</top><bottom ${EDGE}</bottom><diagonal/></border></borders>` +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="18">' +
  [
    XF(0, 0, 0, 0), XF(0, 1, 0, 0), XF(0, 2, 0, 0), XF(0, 3, 0, 1, TOP), XF(0, 4, 2, 1, TOP), XF(164, 4, 2, 1, 'horizontal="left"'),
    XF(0, 5, 3, 0, 'horizontal="center"'), XF(0, 6, 4, 1, 'vertical="center" wrapText="1"'), XF(165, 4, 2, 1, TOP), XF(164, 4, 2, 1, TOP),
    XF(164, 7, 0, 1, TOP), XF(0, 7, 0, 1, TOP), XF(1, 7, 0, 1, 'horizontal="right" vertical="top"'), XF(164, 7, 0, 1, 'horizontal="right" vertical="top"'),
    XF(164, 4, 2, 1, 'horizontal="right" vertical="top"'), XF(0, 7, 0, 1, 'horizontal="right" vertical="top"'), XF(0, 5, 0, 0), XF(0, 4, 2, 0, TOP),
  ].join('') +
  `</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="3">${DXF('D9EAD3')}${DXF('FCE5CD')}${DXF('F4CCCC')}</dxfs></styleSheet>`;
