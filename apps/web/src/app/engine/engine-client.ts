import { Injectable, InjectionToken, inject } from '@angular/core';
import type { EngineRequest, EngineResponse } from '@audytor/engine';

/** Tworzy Web Worker z silnikiem. W testach podmieniany na atrapę. */
export const ENGINE_WORKER_FACTORY = new InjectionToken<() => Worker>('ENGINE_WORKER_FACTORY', {
  providedIn: 'root',
  factory: () => () => new Worker(new URL('../../engine.worker', import.meta.url), { type: 'module' }),
});

type RequestBody<T extends EngineRequest = EngineRequest> = T extends EngineRequest ? Omit<T, 'id'> : never;

@Injectable({ providedIn: 'root' })
export class EngineClient {
  private readonly createWorker = inject(ENGINE_WORKER_FACTORY);
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (r: EngineResponse) => void; reject: (e: Error) => void }>();

  request(body: RequestBody): Promise<EngineResponse> {
    const id = this.nextId++;
    const worker = this.getWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...body, id });
    });
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.addEventListener('message', ({ data }: MessageEvent<EngineResponse>) => {
      if (data.id === null) return;
      this.pending.get(data.id)?.resolve(data);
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
