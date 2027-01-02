/**
 * Model danych z `docs/architecture.md`; nazwy według `docs/glossary.md`.
 * Moduły silnika rozbudowują te typy w swoich zadaniach.
 */
import type { IsoDate } from './date';
import type { DocumentNumberKey, Nip } from './identifiers';
import type { Gr } from './money';

export interface Engagement {
  readonly entityName: string;
  readonly periodStart: IsoDate;
  readonly periodEnd: IsoDate;
  /** Wersja KSB, według której prowadzone jest badanie. */
  readonly ksbVersion: string;
  readonly revenueAccounts: readonly string[];
  readonly overallMateriality: Gr;
  readonly performanceMateriality: Gr;
  readonly clearlyTrivialThreshold: Gr;
}

export type SourceFileKind = 'jpk-kr' | 'jpk-kr-pd' | 'excel' | 'pdf' | 'ksef-xml';

export interface SourceFile {
  readonly name: string;
  readonly sha256: string;
  readonly kind: SourceFileKind;
}

export interface EntryLine {
  readonly account: string;
  readonly debit: Gr;
  readonly credit: Gr;
  readonly currency: string | null;
  readonly foreignAmount: Gr | null;
}

export interface JournalEntry {
  readonly journalNo: string;
  readonly documentNo: string;
  readonly documentNoKey: DocumentNumberKey | null;
  readonly documentKind: string | null;
  readonly operationDate: IsoDate | null;
  readonly documentDate: IsoDate | null;
  readonly bookingDate: IsoDate;
  readonly counterparty: string | null;
  /** Polski NIP kontrahenta; `null` dla kontrahenta zagranicznego i numeru, który nie jest NIP-em. */
  readonly counterpartyNip: Nip | null;
  /** Numer podatkowy kontrahenta tak, jak zapisano go w pliku (także zagraniczny). */
  readonly counterpartyTaxId: string | null;
  readonly ksefNumber: string | null;
  readonly description: string;
  /** Kwota operacji z dziennika (`DziennikKwotaOperacji`); `null`, gdy format jej nie podaje. */
  readonly amount: Gr | null;
  readonly lines: readonly EntryLine[];
}

/** Wiersz zapisu na koncie przychodów; jednostka doboru próby. Klucz: `nr zapisu|konto`. */
export interface RevenueLine {
  readonly key: string;
  readonly journalNo: string;
  readonly account: string;
  readonly amount: Gr;
}

export interface AccountBalance {
  readonly account: string;
  readonly openingDebit: Gr;
  readonly openingCredit: Gr;
  readonly turnoverDebit: Gr;
  readonly turnoverCredit: Gr;
  readonly closingDebit: Gr;
  readonly closingCredit: Gr;
}

export interface Sample {
  readonly method: string;
  /** Parametry metody w postaci JSON (np. ziarno, interwał, reguła), zapisane razem z próbą. */
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly algorithmVersion: string;
  readonly selectedKeys: readonly string[];
}

/** Położenie wartości na stronie PDF. */
export interface FieldPosition {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DocumentField<T> {
  /** `null`, gdy pola nie znaleziono albo jest niejednoznaczne; wtedy `missingReason` mówi dlaczego. */
  readonly value: T | null;
  readonly rawText: string | null;
  readonly page: number | null;
  readonly position: FieldPosition | null;
  /** Ścieżka elementu XML (faktura KSeF); kilka ścieżek łączy „ + ”. `null` dla PDF i wartości spoza treści pliku. */
  readonly xmlPath: string | null;
  readonly rule: string;
  /** Wartość wyliczona z innych pól (np. kwota razy kurs), a nie odczytana wprost. */
  readonly computed: boolean;
  readonly missingReason: string | null;
  readonly manual: boolean;
}

export interface Document {
  readonly file: SourceFile;
  readonly readable: boolean;
  readonly fields: Readonly<Record<string, DocumentField<unknown>>>;
}

/** Propozycja statusu (system tylko proponuje): Zgodna / Różnica / Brak dokumentu / Nieczytelna. */
export type ProposedStatus = 'match' | 'difference' | 'missing' | 'unreadable';

export type CheckResult = 'passed' | 'failed' | 'not-checked';

/** Porównywane cechy zapisu i faktury (SPEC-001, AC-23, AC-26, AC-27). */
export type ComparisonCheck = 'amount' | 'currency' | 'month' | 'year' | 'counterparty' | 'ksefNumber';

/**
 * Porównanie zapisu z fakturą. Jednostką jest zapis: wiersze na kontach przychodów są sumowane (AC-24).
 * Rodzaje wyjątków to `Finding.exceptionKind` ustaleń tego zapisu.
 */
export interface Comparison {
  readonly journalNo: string;
  readonly documentSha256: string | null;
  readonly checks: Readonly<Record<ComparisonCheck, CheckResult>>;
  readonly findingIds: readonly string[];
  readonly proposedStatus: ProposedStatus;
}

export type DecisionKind = 'approved' | 'to-clarify' | 'rejected';

/** Plik dowodu procedury alternatywnej (nazwa i SHA-256) albo opis dokumentu (AC-66). */
export type ClosureEvidence =
  | { readonly kind: 'file'; readonly name: string; readonly sha256: string }
  | { readonly kind: 'description'; readonly text: string };

/**
 * Rozstrzygnięcie pozycji bez dowodu (brak dokumentu, nieczytelna) przy zamknięciu testu (AC-66):
 * procedura alternatywna z opisem i dowodem albo zniekształcenie w pełnej kwocie zapisu.
 */
export type Closure =
  | { readonly kind: 'alternative-procedure'; readonly description: string; readonly evidence: ClosureEvidence }
  | { readonly kind: 'full-misstatement' };

/**
 * Decyzja biegłego o pozycji testu; jedyne miejsce zatwierdzenia ustalenia (AC-43). Pozycją jest zapis,
 * jak w porównaniu (AC-24): jeden wiersz arkusza roboczego. Osobę i czas przekazuje interfejs;
 * silnik ich nie odczytuje. Rodzaj zniekształcenia, wyłączenie spod progu, przegląd i wersje (AC-72) dochodzą osobno.
 */
export interface Decision {
  readonly journalNo: string;
  readonly kind: DecisionKind;
  /** Kwota zniekształcenia wpisana przez biegłego (plus = zawyżenie); tylko przy decyzji zatwierdzonej. */
  readonly misstatement: Gr | null;
  /** Rozstrzygnięcie zamknięcia; tylko dla pozycji bez dowodu i decyzji zatwierdzonej. */
  readonly closure: Closure | null;
  readonly by: string;
  readonly at: string;
  readonly comment: string;
}
