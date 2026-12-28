import { err, ok, type Result } from './result';

/** Kwota w groszach: zawsze bezpieczna liczba całkowita. */
export type Gr = number & { readonly __brand: 'Gr' };

/**
 * Powód, dla którego kwoty nie da się odczytać. Wartość nieczytelna nigdy nie staje się zerem.
 * - `empty`: brak wartości,
 * - `invalid`: tekst nie jest kwotą,
 * - `ambiguous`: nie wiadomo, czy separator jest dziesiętny, czy tysięcy (np. `1.234`),
 * - `sub-grosz`: więcej niż dwa miejsca po przecinku,
 * - `unsafe`: kwota poza zakresem bezpiecznych liczb całkowitych.
 */
export type AmountError = 'empty' | 'invalid' | 'ambiguous' | 'sub-grosz' | 'unsafe';

/** Zamienia liczbę całkowitą groszy na `Gr`; poza bezpiecznym zakresem rzuca `RangeError`. */
export function toGr(value: number): Gr {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Kwota w groszach poza bezpiecznym zakresem: ${value}`);
  }
  return value as Gr;
}

/** Suma kwot; przekroczenie bezpiecznej liczby całkowitej jest błędem. */
export function addGr(...values: readonly Gr[]): Gr {
  return values.reduce<Gr>((sum, value) => toGr(sum + value), toGr(0));
}

export function negateGr(value: Gr): Gr {
  return toGr(value === 0 ? 0 : -value);
}

/** Separatory tysięcy: `\s` obejmuje też spacje nierozdzielające (U+00A0, U+202F). */
const SPACES = /[\s']/g;
/** Minus ASCII albo typograficzny (U+2212). */
const MINUS = /^[-−]/;
const PLAIN = /^\d+$/;
const GROUPED = (sep: string): RegExp => new RegExp(`^\\d{1,3}(\\${sep}\\d{3})+$`);

/**
 * Odczytuje kwotę w złotych z tekstu (`1 234,56`, `(1 234,56)`, `-1234.56`, `1.234,56`)
 * albo z liczby z Excela. Nawias i minus oznaczają kwotę ujemną.
 */
export function parseAmount(input: string | number): Result<Gr, AmountError> {
  return typeof input === 'number' ? fromNumber(input) : fromText(input);
}

function fromNumber(value: number): Result<Gr, AmountError> {
  if (!Number.isFinite(value)) return err('invalid');
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  // Liczba z Excela ma błąd zapisu binarnego (np. 0,1 + 0,2); tolerancja to kilka ulp, dużo mniej niż grosz.
  const tolerance = Math.max(1e-9, Math.abs(scaled) * 8 * Number.EPSILON);
  if (Math.abs(scaled - rounded) > tolerance) return err('sub-grosz');
  if (!Number.isSafeInteger(rounded)) return err('unsafe');
  return ok(toGr(rounded === 0 ? 0 : rounded));
}

function fromText(input: string): Result<Gr, AmountError> {
  let text = input.replace(SPACES, '');
  if (text === '') return err('empty');
  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (MINUS.test(text)) {
    if (negative) return err('invalid');
    negative = true;
    text = text.slice(1);
  } else if (text.startsWith('+') && !negative) {
    text = text.slice(1);
  }
  const split = splitDecimal(text);
  if (!split.ok) return split;
  const { whole, fraction } = split.value;
  if (fraction.length > 2) return err('sub-grosz');
  const gr = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (gr > BigInt(Number.MAX_SAFE_INTEGER)) return err('unsafe');
  const value = Number(gr);
  return ok(toGr(negative && value !== 0 ? -value : value));
}

/** Dzieli tekst na część całkowitą (same cyfry) i ułamkową; rozpoznaje separator tysięcy. */
function splitDecimal(text: string): Result<{ whole: string; fraction: string }, AmountError> {
  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  let decimalSep: ',' | '.' | null = null;
  if (lastComma >= 0 && lastDot >= 0) {
    decimalSep = lastComma > lastDot ? ',' : '.';
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? ',' : '.';
    const parts = text.split(sep);
    if (parts.length === 2) {
      // `1,234` i `1.234` mogą znaczyć 1,234 zł albo 1234 zł: nie zgadujemy.
      if (parts[1]?.length === 3 && GROUPED(sep).test(text)) return err('ambiguous');
      decimalSep = sep;
    }
  }
  const [wholeRaw = '', fraction = '', ...rest] = decimalSep === null ? [text] : text.split(decimalSep);
  if (rest.length > 0 || (decimalSep !== null && !/^\d+$/.test(fraction))) return err('invalid');
  const thousandsSep = decimalSep === null ? (lastComma >= 0 ? ',' : '.') : decimalSep === ',' ? '.' : ',';
  let whole = wholeRaw;
  if (whole.includes(thousandsSep)) {
    if (!GROUPED(thousandsSep).test(whole)) return err('invalid');
    whole = whole.split(thousandsSep).join('');
  }
  if (whole === '' && fraction !== '') whole = '0';
  if (!PLAIN.test(whole)) return err('invalid');
  return ok({ whole, fraction });
}
