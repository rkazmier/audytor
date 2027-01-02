import { Injectable, InjectionToken, inject } from '@angular/core';
import type { EngineRequest, EngineResponse } from '@audytor/engine';
import type { LedgerRequest, LedgerResponse } from './ledger-import';

/** Tworzy Web Worker z silnikiem. W testach podmieniany na atrapę. */
export const ENGINE_WORKER_FACTORY = new InjectionToken<() => Worker>('ENGINE_WORKER_FACTORY', {
  providedIn: 'root',
  factory: () => () => new Worker(new URL('../../engine.worker', import.meta.url), { type: 'module' }),
});

type WorkerRequest = EngineRequest | LedgerRequest;
type WorkerResponse = EngineResponse | LedgerResponse;
type RequestBody<T extends WorkerRequest = WorkerRequest> = T extends WorkerRequest ? Omit<T, 'id'> : never;
type Progress = Extract<LedgerResponse, { type: 'import-progress' }>;

interface Pending {
  readonly resolve: (response: WorkerResponse) => void;
  readonly reject: (error: Error) => void;
  readonly onProgress: ((progress: Progress) => void) | undefined;
}

@Injectable({ providedIn: 'root' })
export class EngineClient {
  private readonly createWorker = inject(ENGINE_WORKER_FACTORY);
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  request(body: RequestBody): Promise<WorkerResponse> {
    return this.send(body).response;
  }

  /** Wczytanie ksiąg (JPK, skoroszyt, import Excela): postęp trafia do `onProgress`, `abort` przerywa odczyt. */
  importLedger(
    body: RequestBody<Exclude<LedgerRequest, { type: 'abort-import' | 'reconcile-revenue' | 'select-sample' }>>,
    onProgress: (progress: Progress) => void,
  ): { response: Promise<WorkerResponse>; abort: () => void } {
    const { id, response } = this.send(body, onProgress);
    return { response, abort: () => this.getWorker().postMessage({ type: 'abort-import', id }) };
  }

  private send(body: RequestBody, onProgress?: (progress: Progress) => void): { id: number; response: Promise<WorkerResponse> } {
    const id = this.nextId++;
    const worker = this.getWorker();
    const response = new Promise<WorkerResponse>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      worker.postMessage({ ...body, id });
    });
    return { id, response };
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.addEventListener('message', ({ data }: MessageEvent<WorkerResponse>) => {
      if (data.id === null) return;
      const pending = this.pending.get(data.id);
      if (data.type === 'import-progress') return pending?.onProgress?.(data);
      pending?.resolve(data);
      this.pending.delete(data.id);
    });
    worker.addEventListener('error', () => {
      for (const { reject } of this.pending.values()) reject(new Error('engine-worker-error'));
      this.pending.clear();
    });
    this.worker = worker;
    return worker;
  }
}
