// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const networkModules = ['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'child_process', 'worker_threads'];

/** Reguły granicy silnika (ADR-0002): bez Angulara, DOM, sieci i niedeterminizmu. */
export const engineBoundary = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        { group: ['@angular/*', 'zone.js', 'rxjs', 'rxjs/*'], message: 'Silnik nie zależy od Angulara (ADR-0002).' },
        {
          group: [
            ...networkModules.flatMap((name) => [name, `${name}/*`, `node:${name}`, `node:${name}/*`]),
            'undici',
            'axios',
            'node-fetch',
            'ws',
          ],
          message: 'Silnik nie korzysta z sieci (ADR-0002).',
        },
      ],
    },
  ],
  'no-restricted-globals': [
    'error',
    ...['window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'indexedDB', 'self'].map(
      (name) => ({ name, message: 'Silnik nie korzysta z DOM ani przeglądarki (ADR-0002).' }),
    ),
    ...['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'].map((name) => ({
      name,
      message: 'Silnik nie korzysta z sieci (ADR-0002).',
    })),
  ],
  'no-restricted-properties': [
    'error',
    { object: 'Math', property: 'random', message: 'Silnik jest deterministyczny.' },
    { object: 'Date', property: 'now', message: 'Silnik jest deterministyczny.' },
  ],
  'no-restricted-syntax': [
    'error',
    {
      selector: "NewExpression[callee.name='Date'][arguments.length=0]",
      message: 'Silnik jest deterministyczny: datę przekazuje interfejs.',
    },
  ],
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.angular/**', '**/coverage/**', '**/playwright-report/**', '**/test-results/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/engine/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: engineBoundary,
  },
);
