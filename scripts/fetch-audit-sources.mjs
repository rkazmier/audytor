// Pobiera teksty standardów i ustaw dla Eksperta badania i zapisuje je jako .txt w .audit-sources/.
// Pliki już pobrane pomija. Tekstów nie dodajemy do repozytorium. Wymaga pdftotext (poppler-utils).
/* global AbortSignal, Buffer, URL, console, fetch, process, setTimeout */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = '.audit-sources';
// Strona Ministerstwa, a gdy nie działa, jego archiwum (może mieć starsze wersje).
const KSR_PAGES = [
  'https://www.gov.pl/web/finanse/krajowe-standardy-rachunkowosci',
  'https://mf-arch2.mf.gov.pl/web/bip/ministerstwo-finansow/dzialalnosc/ciala-kolegialne/komitet-standardow-rachunkowosci/krajowe-standardy-rachunkowosci-i-stanowiska-komitetu/-/asset_publisher/0d1Z/content/krajowe-standardy-rachunkowosci/pop_up?_101_INSTANCE_0d1Z_viewMode=print',
];
const MIN_TEXT = 500;
const LINK = /<a\b[^>]*href="([^"]*\/(?:attachment|documents)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
const KSR_NUMBER = /(?:KSR|Standard Rachunkowości)[\s_]*(?:nr[\s_]*)?(\d{1,2})/i;

const index = [];
let failed = 0;
let downloaded = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reason = (error) => String(error.cause?.code ?? error.message).split('\n')[0];

function missing(set, title, error) {
  failed++;
  index.push(`| BRAK | ${set} | ${title} | ${reason(error)} |`);
}

async function download(url) {
  let error;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url.includes('%') ? url : encodeURI(url), {
        signal: AbortSignal.timeout(60_000),
        headers: { 'user-agent': 'audytor-audit-sources (github.com/rkazmier/audytor)' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (caught) {
      error = caught;
      await sleep(attempt * 2000);
    }
  }
  throw error;
}

function readList() {
  const lines = readFileSync('docs/audit/standards.tsv', 'utf8').trim().split('\n').slice(1);
  return lines.map((line) => {
    const [set, id, title, url] = line.split('\t');
    return { set, id, title, url };
  });
}

async function ksrFrom(page) {
  const html = (await download(page)).toString('utf8');
  const rows = [];
  for (const [, href, inner] of html.matchAll(LINK)) {
    const title = inner
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&quot;|&bdquo;|&rdquo;/g, '"')
      .replace(/[|\s]+/g, ' ')
      .trim();
    const number = KSR_NUMBER.exec(title)?.[1];
    if (!number) continue;
    const copy = rows.filter((row) => row.id.startsWith(`KSR-${number}-`)).length + 1;
    const url = new URL(href.replace(/&amp;/g, '&'), page).href;
    rows.push({ set: 'ksr', id: `KSR-${number}-${copy}`, title, url });
  }
  if (rows.length === 0) throw new Error('brak plików na stronie');
  return rows;
}

async function save({ set, id, title, url }) {
  const directory = join(OUT, set);
  const pdf = join(directory, `${id}.pdf`);
  const txt = join(directory, `${id}.txt`);
  mkdirSync(directory, { recursive: true });
  try {
    if (!existsSync(txt)) {
      writeFileSync(pdf, await download(url));
      execFileSync('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, txt], { stdio: 'pipe' });
      const length = readFileSync(txt, 'utf8').trim().length;
      if (length < MIN_TEXT) throw new Error('PDF bez warstwy tekstowej');
      downloaded++;
      await sleep(300);
    }
    index.push(`| ${txt} | ${set} | ${title} | ${readFileSync(txt, 'utf8').trim().length} znaków |`);
  } catch (error) {
    rmSync(txt, { force: true });
    missing(set, title, error);
  }
  rmSync(pdf, { force: true });
}

const sources = readList();
for (const page of KSR_PAGES) {
  try {
    sources.push(...(await ksrFrom(page)));
    break;
  } catch (error) {
    missing('ksr', `Lista KSR: ${new URL(page).host}`, error);
  }
}
for (const source of sources) await save(source);

const header = ['# Teksty źródłowe', '', '| Plik | Zestaw | Tytuł | Stan |', '| --- | --- | --- | --- |'];
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'INDEX.md'), [...header, ...index, ''].join('\n'));
console.log(index.join('\n'));
console.log(`Gotowe: ${index.length - failed} z ${index.length}, pobrane teraz: ${downloaded}.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${downloaded > 0}\n`);
