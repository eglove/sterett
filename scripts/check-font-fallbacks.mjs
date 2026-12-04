// Guards the metric-matched fallback faces declared in src/styles/theme.css.
//
// Two things have to stay true or text reflows when the webfonts land:
//
//   1. The fallback faces must reach the built CSS. Astro emits the font stack
//      from astro.config.mjs, so if optimizedFallbacks is switched back on,
//      Astro overwrites the stack with its own generated faces, and those take
//      their size-adjust from a single file per family (the italic one), which
//      is ~8% too narrow for the headings.
//
//   2. No layout measure of ours may be expressed in ch. A ch resolves against
//      whichever face is active, so a ch-based max-width changes width the
//      moment the webfont swaps in, independently of any metric override.
//
// Only our own source is scanned. EmDash ships a Tailwind stylesheet that has
// ch-based utilities in it, but those rules lose to ours on specificity and
// are not ours to change.
//
// Run by `pnpm build`; exits non-zero naming the offending rule.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const problems = [];

const config = readFileSync('astro.config.mjs', 'utf8');
if (!/optimizedFallbacks:\s*false/.test(config)) {
  problems.push('astro.config.mjs: optimizedFallbacks must stay false, or Astro replaces the metric-matched fallback faces with its own generated ones.');
}

const cssDir = join('dist', 'client', '_astro');
const css = readdirSync(cssDir)
  .filter((f) => f.endsWith('.css'))
  .map((f) => readFileSync(join(cssDir, f), 'utf8'))
  .join('\n');

for (const family of ['Village Display Fallback', 'Village Body Fallback']) {
  if (!css.includes(family)) {
    problems.push(`built CSS: the ${family} face is missing, so the first paint would use an unmatched local font.`);
  }
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(css|astro)$/.test(entry)) out.push(full);
  }
  return out;
}

for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/max-width:\s*([^;}]*\dch\b[^;}]*)/g)) {
    const line = text.slice(0, match.index).split('\n').length;
    problems.push(`${file}:${line}: ch-based max-width (${match[1].trim()}); express it in em so the column does not resize when the webfont loads.`);
  }
}

if (problems.length > 0) {
  console.error('Font fallback check failed:');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

console.log('Font fallback check passed.');
