import type { Result } from '../core/result';
import type { JsonSchema } from './json-schema';

/** Plik wejściowy, który da się czytać więcej niż raz (np. `File.stream()`): raz do SHA-256, raz w narzędziu. */
export interface ToolFile {
  readonly kind: 'file';
  readonly name: string;
  readonly size?: number;
  readonly read: () => AsyncIterable<Uint8Array>;
}

/** Dane wejściowe w pamięci, np. wynik wcześniejszego uruchomienia; skrót = SHA-256 kanonicznego JSON-u. */
export interface ToolData {
  readonly kind: 'data';
  readonly name: string;
  readonly value: unknown;
}

export type ToolInput = ToolFile | ToolData;

export interface ToolInputSpec {
  readonly kind: 'file' | 'data';
  readonly description: string;
  /** Opis danych wejściowych `data`; sprawdzany przed uruchomieniem. */
  readonly schema?: JsonSchema;
}

export interface ToolContext {
  readonly signal?: { readonly aborted: boolean };
}

/**
 * Narzędzie silnika (AC-35): opakowuje czystą funkcję. Parametry są już sprawdzone z `parameters`,
 * a wejścia z `inputs`. Błąd jest wynikiem, nie wyjątkiem.
 */
export interface Tool {
  readonly name: string;
  readonly version: string;
  /** Po polsku, dla biegłego. */
  readonly description: string;
  readonly inputs: readonly ToolInputSpec[];
  readonly parameters: JsonSchema;
  readonly result: JsonSchema;
  run(parameters: unknown, inputs: readonly ToolInput[], context: ToolContext): Promise<Result<unknown, unknown>>;
}

/** Opis narzędzia bez kodu: to, co rejestr pokazuje na zewnątrz. */
export type ToolDescription = Omit<Tool, 'run'>;

export class ToolRegistry {
  readonly #tools = new Map<string, Tool>();

  /** Druga rejestracja tej samej nazwy to błąd programisty (AC-35). */
  register(tool: Tool): void {
    if (this.#tools.has(tool.name)) throw new Error(`Narzędzie ${tool.name} jest już zarejestrowane.`);
    this.#tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.#tools.get(name);
  }

  /** Lista w kolejności rejestracji. */
  list(): ToolDescription[] {
    return [...this.#tools.values()].map(({ name, version, description, inputs, parameters, result }) => ({
      name,
      version,
      description,
      inputs,
      parameters,
      result,
    }));
  }
}
