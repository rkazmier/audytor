import { defineConfig } from 'vitest/config';

// Testy w Node (pliki *.test.ts), np. zgodność tokens.css z DESIGN.md.
// Testy komponentów (*.spec.ts) uruchamia `ng test`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
