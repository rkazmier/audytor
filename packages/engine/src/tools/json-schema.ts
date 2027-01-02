/**
 * Podzbiór JSON Schema używany przez narzędzia silnika (SPEC-002, bez nowej zależności).
 * Obsługujemy: `type`, `properties`, `required`, `additionalProperties: false`, `items`, `enum`,
 * `minimum`, `minLength`, `minItems`. Opis jest zwykłym JSON-em, więc da się go pokazać i zapisać.
 */
export type JsonType = 'object' | 'array' | 'string' | 'integer' | 'number' | 'boolean' | 'null';

export interface JsonSchema {
  readonly type?: JsonType | readonly JsonType[];
  readonly description?: string;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
  readonly items?: JsonSchema;
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly minimum?: number;
  readonly minLength?: number;
  readonly minItems?: number;
}

/** Pierwsza niezgodność: `field` to ścieżka pola, np. `profile.columns.account.column`, `entries[3]`. */
export interface SchemaViolation {
  readonly field: string;
  readonly detail: string;
}

export function validate(schema: JsonSchema, value: unknown, field = ''): SchemaViolation | null {
  const fail = (detail: string): SchemaViolation => ({ field: field === '' ? '(całość)' : field, detail });
  if (schema.type !== undefined) {
    const types: readonly JsonType[] = typeof schema.type === 'string' ? [schema.type] : schema.type;
    if (!types.some((type) => hasType(value, type))) return fail(`Oczekiwany typ: ${types.join(' | ')}.`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value as string)) {
    return fail(`Dozwolone wartości: ${schema.enum.map((option) => JSON.stringify(option)).join(', ')}.`);
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) {
    return fail(`Najmniejsza wartość: ${schema.minimum}.`);
  }
  if (typeof value === 'string' && schema.minLength !== undefined && value.length < schema.minLength) {
    return fail(schema.minLength === 1 ? 'Pole nie może być puste.' : `Najmniejsza długość: ${schema.minLength}.`);
  }
  if (Array.isArray(value) && schema.minItems !== undefined && value.length < schema.minItems) {
    return fail(`Najmniejsza liczba elementów: ${schema.minItems}.`);
  }
  if (Array.isArray(value) && schema.items !== undefined) {
    for (const [index, item] of value.entries()) {
      const violation = validate(schema.items, item, `${field}[${index}]`);
      if (violation !== null) return violation;
    }
  }
  if (isRecord(value)) {
    const child = (key: string): string => (field === '' ? key : `${field}.${key}`);
    for (const key of schema.required ?? []) {
      if (value[key] === undefined) return { field: child(key), detail: 'Brak wymaganego pola.' };
    }
    for (const [key, item] of Object.entries(value)) {
      const property = schema.properties?.[key];
      if (property === undefined) {
        if (schema.additionalProperties === false) return { field: child(key), detail: 'Nieznane pole.' };
        continue;
      }
      const violation = validate(property, item, child(key));
      if (violation !== null) return violation;
    }
  }
  return null;
}

function hasType(value: unknown, type: JsonType): boolean {
  switch (type) {
    case 'object':
      return isRecord(value);
    case 'array':
      return Array.isArray(value);
    case 'integer':
      return Number.isSafeInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'null':
      return value === null;
    default:
      return typeof value === type;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
