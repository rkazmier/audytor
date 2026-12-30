/**
 * Komunikaty między interfejsem a silnikiem (Web Worker).
 * Silnik odpowiada na każdy komunikat; nieznany komunikat daje błąd, nie wyjątek.
 */

import { ENGINE_VERSION } from './version';

export { ENGINE_VERSION };

export interface PingRequest {
  readonly type: 'ping';
  readonly id: number;
}

export type EngineRequest = PingRequest;

export interface PongResponse {
  readonly type: 'pong';
  readonly id: number;
  readonly engineVersion: string;
}

export interface ErrorResponse {
  readonly type: 'error';
  readonly id: number | null;
  readonly code: 'invalid-request';
}

export type EngineResponse = PongResponse | ErrorResponse;

export function handleRequest(request: unknown): EngineResponse {
  if (!isRecord(request) || !Number.isSafeInteger(request['id'])) {
    return { type: 'error', id: null, code: 'invalid-request' };
  }
  const id = request['id'] as number;
  switch (request['type']) {
    case 'ping':
      return { type: 'pong', id, engineVersion: ENGINE_VERSION };
    default:
      return { type: 'error', id, code: 'invalid-request' };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
