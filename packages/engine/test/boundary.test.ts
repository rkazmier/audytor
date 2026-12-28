import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const engineFile = `${repoRoot}packages/engine/src/example.ts`;
const webFile = `${repoRoot}apps/web/src/example.ts`;
const eslint = new ESLint({ cwd: repoRoot });

async function ruleIds(code: string, filePath = engineFile): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((message) => message.ruleId ?? 'fatal');
}

describe('engine boundary lint rules (ADR-0002)', () => {
  it.each([
    ["import { Injectable } from '@angular/core';", 'no-restricted-imports'],
    ["import { of } from 'rxjs';", 'no-restricted-imports'],
    ["import http from 'node:http';", 'no-restricted-imports'],
    ["import https from 'https';", 'no-restricted-imports'],
    ["export const el = document.body;", 'no-restricted-globals'],
    ["export const res = fetch('x');", 'no-restricted-globals'],
    ['export const n = Math.random();', 'no-restricted-properties'],
    ['export const t = Date.now();', 'no-restricted-properties'],
    ['export const d = new Date();', 'no-restricted-syntax'],
  ])('rejects %s in the engine', async (code, rule) => {
    expect(await ruleIds(code)).toContain(rule);
  });

  it('accepts plain TypeScript in the engine', async () => {
    expect(await ruleIds("export const d = new Date('2026-01-31');")).toEqual([]);
  });

  it('allows Angular imports in the web app', async () => {
    expect(await ruleIds("import { Injectable } from '@angular/core';\nexport { Injectable };", webFile)).toEqual([]);
  });
});
