import { describe, expect, it } from 'vitest';
import { ENGINE_VERSION, handleRequest } from './index';

describe('handleRequest', () => {
  it('answers ping with pong and the engine version', () => {
    expect(handleRequest({ type: 'ping', id: 7 })).toEqual({ type: 'pong', id: 7, engineVersion: ENGINE_VERSION });
  });

  it('returns an error for an unknown request type', () => {
    expect(handleRequest({ type: 'nope', id: 3 })).toEqual({ type: 'error', id: 3, code: 'invalid-request' });
  });

  it.each([null, 'ping', 42, {}, { type: 'ping' }, { type: 'ping', id: 1.5 }])(
    'returns an error without id for malformed input %j',
    (input) => {
      expect(handleRequest(input)).toEqual({ type: 'error', id: null, code: 'invalid-request' });
    },
  );
});
