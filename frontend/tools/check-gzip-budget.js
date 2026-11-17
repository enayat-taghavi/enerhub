#!/usr/bin/env node
/**
 * سقف حجم فشرده‌ی بسته‌ی اولیه‌ی یک خروجی ساخته‌شده‌ی Angular.
 *
 * بسته‌ی اولیه = index.html و هر js و css که index.html مستقیم بار می‌کند (script، link stylesheet و
 * modulepreload). هر فایل جدا با gzip (سطح ۹) شمرده و جمع با سقف مقایسه می‌شود. سقف‌های Angular
 * (budgets در angular.json) حجم خام را می‌سنجند؛ این ابزار حجمی را که واقعاً از شبکه می‌آید.
 *
 *   node tools/check-gzip-budget.js <پوشه‌ی browser خروجی> <سقف به کیلوبایت>
 *   node tools/check-gzip-budget.js dist/portal/browser 250
 *
 * خروج ۱ اگر جمع از سقف بیشتر باشد یا فایلی پیدا نشود.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function fail(message) {
  console.error(`[gzip-budget] ✖ ${message}`);
  process.exit(1);
}

const [dirArg, limitArg] = process.argv.slice(2);
if (!dirArg || !limitArg) fail('usage: node tools/check-gzip-budget.js <dist/.../browser> <limit-kB>');
const limitKb = Number(limitArg);
if (!Number.isFinite(limitKb) || limitKb <= 0) fail(`invalid limit: ${limitArg}`);

const dir = path.resolve(process.cwd(), dirArg);
const indexFile = path.join(dir, 'index.html');
if (!fs.existsSync(indexFile)) fail(`index.html not found in ${dir}`);
const html = fs.readFileSync(indexFile, 'utf8');

const files = new Set();
for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) files.add(m[1]);
for (const m of html.matchAll(/<link\b[^>]*>/g)) {
  const tag = m[0];
  const rel = (tag.match(/\brel="([^"]+)"/) || [])[1] || '';
  const href = (tag.match(/\bhref="([^"]+)"/) || [])[1];
  if (href && /\b(stylesheet|modulepreload)\b/.test(rel)) files.add(href);
}

const gz = buf => zlib.gzipSync(buf, { level: 9 }).length;
const rows = [['index.html', fs.statSync(indexFile).size, gz(fs.readFileSync(indexFile))]];
for (const ref of files) {
  if (/^(https?:)?\/\//.test(ref)) fail(`external file in initial bundle: ${ref}`);
  const file = path.join(dir, ref.replace(/^\//, '').split(/[?#]/)[0]);
  if (!fs.existsSync(file)) fail(`file referenced by index.html not found: ${ref}`);
  const buf = fs.readFileSync(file);
  rows.push([ref, buf.length, gz(buf)]);
}

const kb = n => (n / 1024).toFixed(1).padStart(8);
let raw = 0;
let packed = 0;
for (const [name, size, zipped] of rows) {
  raw += size;
  packed += zipped;
  console.log(`[gzip-budget] ${kb(size)} kB raw ${kb(zipped)} kB gzip  ${name}`);
}
console.log(`[gzip-budget] total ${kb(raw).trim()} kB raw, ${kb(packed).trim()} kB gzip (limit ${limitKb} kB gzip)`);
if (packed > limitKb * 1024) fail(`initial bundle is ${(packed / 1024).toFixed(1)} kB gzip, over the ${limitKb} kB limit`);
console.log('[gzip-budget] ✔ within limit');
