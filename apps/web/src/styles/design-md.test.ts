import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const designMd = readFileSync(new URL('../../../../DESIGN.md', import.meta.url), 'utf8');
const tokensCss = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

interface TextStyle {
  size: string;
  line: string;
  weight?: number;
}
interface DesignTokens {
  colors: Record<string, string>;
  typography: { 'font-family': string } & Record<string, TextStyle | string>;
  spacing: Record<string, string>;
  radius: Record<string, string>;
  'focus-ring': string;
}

const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(designMd)?.[1];
if (!frontMatter) throw new Error('DESIGN.md: brak nagłówka YAML');
const design = parse(frontMatter) as DesignTokens;

/** Tokeny, które powinny być w tokens.css, wyprowadzone z YAML w DESIGN.md. */
function expectedTokens(): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const [name, value] of Object.entries(design.colors)) tokens.set(`--color-${name}`, value);
  for (const [name, value] of Object.entries(design.typography)) {
    if (typeof value === 'string') {
      tokens.set(`--${name}`, value);
      continue;
    }
    tokens.set(`--text-${name}-size`, value.size);
    tokens.set(`--text-${name}-line`, value.line);
    if (value.weight !== undefined) tokens.set(`--text-${name}-weight`, String(value.weight));
  }
  for (const [name, value] of Object.entries(design.spacing)) tokens.set(`--space-${name}`, value);
  for (const [name, value] of Object.entries(design.radius)) tokens.set(`--radius-${name}`, value);
  const ring = /^(\S+) solid (#[0-9A-Fa-f]{6}), odstęp (\S+)$/.exec(design['focus-ring']);
  if (!ring) throw new Error(`DESIGN.md: nieczytelny focus-ring „${design['focus-ring']}”`);
  tokens.set('--focus-ring-width', ring[1]!);
  tokens.set('--focus-ring-color', ring[2]!);
  tokens.set('--focus-ring-offset', ring[3]!);
  return tokens;
}

function cssTokens(): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of tokensCss.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens.set(match[1]!, match[2]!.trim());
  return tokens;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('tokens.css mirrors DESIGN.md', () => {
  it('has every DESIGN.md token with the same value and nothing extra', () => {
    const toObject = (m: Map<string, string>) => Object.fromEntries([...m].map(([k, v]) => [k, v.toUpperCase()]));
    expect(toObject(cssTokens())).toEqual(toObject(expectedTokens()));
  });
});

describe('contrast table in DESIGN.md', () => {
  const rows = [...designMd.matchAll(/^\| `([\w-]+)` na `([\w-]+)` \| ([\d.]+):1 \| ([\d.]+):1 \|$/gm)];

  it('lists contrast pairs', () => {
    expect(rows.length).toBeGreaterThan(0);
  });

  it.each(rows.map((r) => [r[1]!, r[2]!, Number(r[3]), Number(r[4])] as const))(
    '%s on %s meets the minimum and the stated ratio',
    (fg, bg, stated, minimum) => {
      const ratio = contrast(design.colors[fg]!, design.colors[bg]!);
      expect(ratio).toBeGreaterThanOrEqual(minimum);
      expect(Math.abs(ratio - stated)).toBeLessThan(0.1);
    },
  );
});
