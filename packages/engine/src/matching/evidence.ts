/** Wspólne dla dopasowania i porównania: dowody ustaleń i zapis numeru podatkowego. Poza API pakietu. */
import { taxIdKey } from '../core/identifiers';
import type { DocumentField, SourceFile } from '../core/types';
import type { Evidence } from '../findings/finding';
import type { InvoiceRecord } from '../ksef/link-documents';
import type { InvoiceFieldName } from '../pdf/invoice-fields';

export function ledgerEvidence(ledger: Pick<SourceFile, 'name' | 'sha256'>, journalNo: string): Evidence {
  return { kind: 'ledger-entry', file: { name: ledger.name, sha256: ledger.sha256 }, journalNo, account: null };
}

/** Pole dokumentu ze ścieżką XML albo stroną i położeniem; bez położenia (np. numer KSeF z nazwy pliku) dowodu nie ma. */
export function fieldEvidence(document: InvoiceRecord, field: InvoiceFieldName): Evidence[] {
  const value: DocumentField<unknown> = document.fields[field];
  const file = { name: document.file.name, sha256: document.file.sha256 };
  if (value.xmlPath !== null) return [{ kind: 'document-field', file, field, location: { kind: 'xml', path: value.xmlPath } }];
  if (value.page !== null && value.position !== null) {
    return [{ kind: 'document-field', file, field, location: { kind: 'pdf', page: value.page, position: value.position } }];
  }
  return [];
}

/** Numer podatkowy bez prefiksu kraju, do porównania zapisu z fakturą. */
export function withoutCountry(raw: string): string | null {
  return taxIdKey(raw)?.replace(/^[A-Z]{2}(?=\d)/, '') ?? null;
}
