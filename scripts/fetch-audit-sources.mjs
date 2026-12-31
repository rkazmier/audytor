// Pobiera teksty standardów i ustaw dla Eksperta badania i zapisuje je jako .txt w .audit-sources/.
/* global AbortSignal, Buffer, URL, console, fetch, process, setTimeout */
// Tekstów nie dodajemy do repozytorium. Wymaga pdftotext (poppler-utils).
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const OUT = ".audit-sources";
const KSR_PAGE =
  "https://www.gov.pl/web/finanse/krajowe-standardy-rachunkowosci";
const MIN_TEXT = 500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function download(url) {
  let error;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(encodeURI(url), {
        signal: AbortSignal.timeout(60_000),
        headers: {
          "user-agent": "audytor-audit-sources (github.com/rkazmier/audytor)",
        },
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

// Pliki KSR mają na gov.pl adresy bez nazw, więc bierzemy je ze strony Ministerstwa.
async function ksrFromPage() {
  const html = (await download(KSR_PAGE)).toString("utf8");
  const rows = [];
  for (const [, href, inner] of html.matchAll(
    /<a\b[^>]*href="([^"]*\/attachment\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
  )) {
    const title = inner
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&quot;|&bdquo;|&rdquo;/g, '"')
      .replace(/\s+/g, " ")
      .trim();
    const number = /KSR[\s_]*(?:nr[\s_]*)?(\d{1,2})/i.exec(title)?.[1];
    const id = `KSR-${number ?? "inne"}-${rows.length + 1}`;
    rows.push({ set: "ksr", id, title, url: new URL(href, KSR_PAGE).href });
  }
  if (rows.length === 0) throw new Error("brak plików na stronie");
  return rows;
}

const sources = readFileSync("docs/audit/standards.tsv", "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((line) => {
    const [set, id, title, url] = line.split("\t");
    return { set, id, title, url };
  });
const index = [];
let failed = 0;
try {
  sources.push(...(await ksrFromPage()));
} catch (error) {
  failed++;
  index.push(`| BRAK | ksr | Lista KSR z ${KSR_PAGE} | ${error.message} |`);
}

rmSync(OUT, { recursive: true, force: true });
for (const { set, id, title, url } of sources) {
  const directory = join(OUT, set);
  mkdirSync(directory, { recursive: true });
  const pdf = join(directory, `${id}.pdf`);
  const txt = join(directory, `${id}.txt`);
  try {
    writeFileSync(pdf, await download(url));
    execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", pdf, txt], {
      stdio: "pipe",
    });
    const length = readFileSync(txt, "utf8").trim().length;
    if (length < MIN_TEXT) throw new Error("PDF bez warstwy tekstowej");
    index.push(`| ${txt} | ${set} | ${title} | ${length} znaków |`);
  } catch (error) {
    failed++;
    rmSync(txt, { force: true });
    index.push(
      `| BRAK | ${set} | ${title} | ${String(error.message).split("\n")[0]} |`,
    );
  }
  rmSync(pdf, { force: true });
  await sleep(300);
}
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, "INDEX.md"),
  [
    "# Teksty źródłowe",
    "",
    "| Plik | Zestaw | Tytuł | Stan |",
    "| --- | --- | --- | --- |",
    ...index,
    "",
  ].join("\n"),
);
console.log(index.join("\n"));
console.log(`Pobrano ${index.length - failed} z ${index.length}.`);
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `complete=${failed === 0}\n`);
