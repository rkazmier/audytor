import { createSha256 } from '../core/hash';
import { err, ok, type Result } from '../core/result';
import { ENGINE_VERSION } from '../version';
import { canonicalJson, canonicalSha256 } from './canonical';
import { validate, type JsonSchema } from './json-schema';
import type { ToolContext, ToolInput, ToolRegistry } from './registry';

export type RunOutcome = 'success' | 'error' | 'aborted';

export interface RunInput {
  readonly kind: 'file' | 'data';
  readonly name: string;
  readonly sha256: string;
}

/**
 * Błąd zapisany w dzienniku. `invalid-parameters` i `invalid-inputs` powstają przed uruchomieniem
 * (AC-39), `tool-error` to błąd zwrócony przez narzędzie, `exception` to nieoczekiwany wyjątek.
 */
export type RunError =
  | { readonly code: 'invalid-parameters' | 'invalid-inputs'; readonly field: string; readonly detail: string }
  | { readonly code: 'tool-error'; readonly error: unknown }
  | { readonly code: 'exception'; readonly detail: string };

/** Wpis dziennika wykonań (AC-37). */
export interface RunRecord {
  readonly seq: number;
  readonly tool: string;
  readonly toolVersion: string;
  readonly engineVersion: string;
  readonly inputs: readonly RunInput[];
  /** Parametry jako JSON; `null`, gdy nie dały się zapisać w JSON. */
  readonly parameters: unknown;
  readonly outcome: RunOutcome;
  /** SHA-256 kanonicznego JSON-u wyniku; przy błędzie — opisu błędu; przy przerwaniu `null`. */
  readonly resultSha256: string | null;
  readonly error: RunError | null;
  /** Kto i kiedy uruchomił; przekazuje wywołujący, silnik ich nie odczytuje. */
  readonly by: string;
  readonly at: string;
}

export interface RunRequest extends ToolContext {
  readonly parameters: unknown;
  readonly inputs: readonly ToolInput[];
  readonly by: string;
  readonly at: string;
}

export interface Run {
  readonly record: RunRecord;
  /** Wynik narzędzia; `null`, gdy narzędzie nie zwróciło wyniku. */
  readonly value: unknown;
}

export type RunLogError =
  | { readonly code: 'unknown-tool'; readonly name: string }
  | { readonly code: 'invalid-log'; readonly field: string; readonly detail: string };

/**
 * Dziennik wykonań (AC-40): wpisy tylko przybywają. Nie ma API zmiany ani usuwania,
 * a każdy wpis jest zamrożony. Wpis dopisuje wyłącznie `run`.
 */
export class RunLog {
  readonly #records: RunRecord[] = [];

  private constructor(records: readonly RunRecord[]) {
    this.#records.push(...records.map((record) => frozenJson(record) as RunRecord));
  }

  static empty(): RunLog {
    return new RunLog([]);
  }

  /** Odczyt z JSON (`toJSON`); zły format albo luka w numeracji to błąd, nie wartość domyślna. */
  static parse(json: string): Result<RunLog, RunLogError> {
    let data: unknown;
    try {
      data = JSON.parse(json);
    } catch {
      return err({ code: 'invalid-log', field: '(całość)', detail: 'To nie jest JSON.' });
    }
    const violation = validate(LOG_SCHEMA, data);
    if (violation !== null) return err({ code: 'invalid-log', ...violation });
    const records = (data as { records: RunRecord[] }).records;
    const gap = records.findIndex((record, index) => record.seq !== index + 1);
    if (gap >= 0) return err({ code: 'invalid-log', field: `records[${gap}].seq`, detail: `Oczekiwany numer ${gap + 1}.` });
    return ok(new RunLog(records));
  }

  get records(): readonly RunRecord[] {
    return Object.freeze([...this.#records]);
  }

  toJSON(): { readonly version: 1; readonly records: readonly RunRecord[] } {
    return { version: 1, records: this.records };
  }

  /**
   * Liczy SHA-256 wejść, sprawdza parametry i wejścia, uruchamia narzędzie i dopisuje wpis: sukces, błąd
   * albo przerwanie. Wyjątek narzędzia też jest wpisem. Wpisu nie ma tylko przy nieznanej nazwie narzędzia
   * i przy błędzie odczytu pliku wejściowego (wyjątek).
   */
  async run(registry: ToolRegistry, name: string, request: RunRequest): Promise<Result<Run, RunLogError>> {
    const tool = registry.get(name);
    if (tool === undefined) return err({ code: 'unknown-tool', name });
    const inputs: RunInput[] = [];
    for (const input of request.inputs) {
      const sha256 = input.kind === 'file' ? await fileSha256(input.read()) : safeSha256(input.value);
      // Dane, których nie da się zapisać w JSON, nie mają skrótu; `checkInputs` zgłosi je jako błąd wejścia.
      inputs.push({ kind: input.kind, name: input.name, sha256: sha256 ?? '' });
    }
    const parameters = toJson(request.parameters);
    const append = (outcome: RunOutcome, value: unknown, error: RunError | null): Run => {
      const resultSha256 = outcome === 'aborted' ? null : canonicalSha256(error ?? value);
      const record = frozenJson({
        seq: this.#records.length + 1,
        tool: tool.name,
        toolVersion: tool.version,
        engineVersion: ENGINE_VERSION,
        inputs,
        parameters,
        outcome,
        resultSha256,
        error,
        by: request.by,
        at: request.at,
      }) as RunRecord;
      this.#records.push(record);
      return { record, value: outcome === 'success' ? value : null };
    };

    if (parameters === undefined) {
      return ok(append('error', null, { code: 'invalid-parameters', field: '(całość)', detail: 'Parametry to nie JSON.' }));
    }
    const badParameter = validate(tool.parameters, parameters);
    if (badParameter !== null) return ok(append('error', null, { code: 'invalid-parameters', ...badParameter }));
    const badInput = checkInputs(tool.inputs, request.inputs);
    if (badInput !== null) return ok(append('error', null, { code: 'invalid-inputs', ...badInput }));

    try {
      const context = request.signal === undefined ? {} : { signal: request.signal };
      const result = await tool.run(parameters, request.inputs, context);
      if (request.signal?.aborted === true) return ok(append('aborted', null, null));
      if (!result.ok) return ok(append('error', null, { code: 'tool-error', error: toJson(result.error) ?? null }));
      return ok(append('success', result.value, null));
    } catch (thrown) {
      return ok(append('error', null, { code: 'exception', detail: thrown instanceof Error ? thrown.message : String(thrown) }));
    }
  }
}

function checkInputs(
  specs: readonly { readonly kind: string; readonly schema?: JsonSchema }[],
  inputs: readonly ToolInput[],
): { field: string; detail: string } | null {
  if (inputs.length !== specs.length) return { field: 'inputs', detail: `Oczekiwana liczba wejść: ${specs.length}.` };
  for (const [index, spec] of specs.entries()) {
    const input = inputs[index] as ToolInput;
    const field = `inputs[${index}]`;
    if (input.kind !== spec.kind) return { field, detail: `Oczekiwany rodzaj wejścia: ${spec.kind}.` };
    if (input.kind === 'data' && toJson(input.value) === undefined) return { field, detail: 'Dane to nie JSON.' };
    if (input.kind === 'data' && spec.schema !== undefined) {
      const violation = validate(spec.schema, input.value, field);
      if (violation !== null) return violation;
    }
  }
  return null;
}

async function fileSha256(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const hash = createSha256();
  for await (const chunk of chunks) hash.update(chunk);
  return hash.digestHex();
}

function safeSha256(value: unknown): string | null {
  return toJson(value) === undefined ? null : canonicalSha256(value);
}

/** Kopia wartości jako czysty JSON; `undefined`, gdy wartości nie da się zapisać w JSON. */
function toJson(value: unknown): unknown {
  try {
    return JSON.parse(canonicalJson(value)) as unknown;
  } catch {
    return undefined;
  }
}

function frozenJson(value: unknown): unknown {
  const freeze = (item: unknown): unknown => {
    if (typeof item === 'object' && item !== null) Object.values(item).forEach(freeze);
    return Object.freeze(item);
  };
  return freeze(JSON.parse(JSON.stringify(value)));
}

const RECORD_KEYS: readonly (keyof RunRecord)[] = [
  'seq',
  'tool',
  'toolVersion',
  'engineVersion',
  'inputs',
  'parameters',
  'outcome',
  'resultSha256',
  'error',
  'by',
  'at',
];
const LOG_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['version', 'records'],
  additionalProperties: false,
  properties: {
    version: { enum: [1] },
    records: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [...RECORD_KEYS],
        properties: {
          seq: { type: 'integer', minimum: 1 },
          tool: { type: 'string', minLength: 1 },
          toolVersion: { type: 'string', minLength: 1 },
          engineVersion: { type: 'string', minLength: 1 },
          inputs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['kind', 'name', 'sha256'],
              properties: { kind: { enum: ['file', 'data'] }, name: { type: 'string' }, sha256: { type: 'string' } },
            },
          },
          parameters: {},
          outcome: { enum: ['success', 'error', 'aborted'] },
          resultSha256: { type: ['string', 'null'], minLength: 64 },
          error: { type: ['object', 'null'] },
          by: { type: 'string' },
          at: { type: 'string' },
        },
      },
    },
  },
};
