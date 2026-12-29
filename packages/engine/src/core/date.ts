import { err, ok, type Result } from './result';

/** Data kalendarzowa `RRRR-MM-DD`, bez godziny i strefy czasowej. */
export type IsoDate = string & { readonly __brand: 'IsoDate' };

/** Miesiąc `RRRR-MM`, np. miesiąc ujęcia (`bookingMonth`). */
export type YearMonth = string & { readonly __brand: 'YearMonth' };

export type DateError = 'empty' | 'invalid';

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Rok na początku z innym separatorem (`2026/01/15`, `2026.01.15`), jak w wydrukach z systemów FK. */
const YEAR_FIRST = /^(\d{4})([./])(\d{2})\2(\d{2})$/;
/** Zapis polski: dzień, miesiąc, rok (`05.02.2026`, `5-2-2026`, `05/02/2026`). */
const DAY_FIRST = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/;

/** Pierwszy dzień 1900 r. w zapisie Excela pomijamy: Excel liczy nieistniejący 29.02.1900 (numer 60). */
const EXCEL_FIRST_RELIABLE_SERIAL = 61;
/** Dzień 1899-12-30 jako numer dnia od 1970-01-01. */
const EXCEL_EPOCH_DAYS = -25569;

/** Odczytuje datę z tekstu (`RRRR-MM-DD`, `RRRR/MM/DD` lub `DD.MM.RRRR`) albo z numeru dnia Excela (system 1900). */
export function parseDate(input: string | number): Result<IsoDate, DateError> {
  if (typeof input === 'number') {
    if (!Number.isSafeInteger(input) || input < EXCEL_FIRST_RELIABLE_SERIAL) return err('invalid');
    return ok(fromDays(input + EXCEL_EPOCH_DAYS));
  }
  const text = input.trim();
  if (text === '') return err('empty');
  const iso = ISO.exec(text);
  if (iso) return build(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const yearFirst = YEAR_FIRST.exec(text);
  if (yearFirst) return build(Number(yearFirst[1]), Number(yearFirst[3]), Number(yearFirst[4]));
  const dayFirst = DAY_FIRST.exec(text);
  if (dayFirst) return build(Number(dayFirst[4]), Number(dayFirst[3]), Number(dayFirst[1]));
  return err('invalid');
}

export function yearMonth(date: IsoDate): YearMonth {
  return date.slice(0, 7) as YearMonth;
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  return month === 2 ? (isLeapYear(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function build(year: number, month: number, day: number): Result<IsoDate, DateError> {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return err('invalid');
  return ok(format(year, month, day));
}

function format(year: number, month: number, day: number): IsoDate {
  const pad = (n: number, width: number): string => String(n).padStart(width, '0');
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` as IsoDate;
}

/** Numer dnia od 1970-01-01 na datę kalendarza gregoriańskiego (algorytm „civil from days”). */
function fromDays(days: number): IsoDate {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return format(yoe + era * 400 + (month <= 2 ? 1 : 0), month, day);
}
