import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { buildDossier } from '../vendor/makefun-board.ts';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node scripts/check-gate.mjs <snapshot.json> <output-dir>');
const snapshot = JSON.parse(readFileSync(input, 'utf8'));
const boardBytes = readFileSync(join(output, 'board.json'));
const { rows } = JSON.parse(boardBytes.toString('utf8'));
const slugs = new Set(rows.map(row => row.slug));
const protocols = new Set(snapshot.protocols.map(protocol => protocol.slug));
const filename = /^[a-z0-9_][a-z0-9._-]{0,127}$/i;

function check(label, run) {
  try {
    console.log(`PASS ${label} — ${run()}`);
  } catch (error) {
    console.error(`FAIL ${label} — ${error.message}`);
    process.exitCode = 1;
  }
}

function dashboardFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    const label = prefix + entry.name;
    if (entry.isDirectory()) {
      assert(!entry.name.startsWith('.'), label);
      return dashboardFiles(path, label + '/');
    }
    assert(entry.isFile() && filename.test(entry.name), label);
    return [{ label, bytes: readFileSync(path) }];
  });
}

const remote = /https?:\/\//i;
function remoteJsImport(source) {
  return /\b(?:import\s*(?:\(\s*)?|from\s*|require\s*\(\s*)['"`]https?:\/\//i.test(source);
}

check('dashboard_files', () => {
  const files = dashboardFiles(join(output, 'dashboard'));
  const total = files.reduce((bytes, file) => bytes + file.bytes.length, 0);
  assert(files.length <= 400 && total <= 4 * 1024 ** 2);
  assert(files.some(file => file.label === 'index.html'));
  for (const extension of ['.css', '.js']) assert(files.some(file => extname(file.label) === extension));
  for (const { label, bytes } of files) {
    const source = bytes.toString('utf8');
    if (label.endsWith('.css')) assert(!remote.test(source), label);
    if (/\.(?:m?js)$/.test(label)) assert(!remoteJsImport(source), label);
    if (label.endsWith('.html')) {
      assert(!Array.from(source.matchAll(/<[^!/?][^>]*>/g)).some(([tag]) => remote.test(tag)), label);
      assert(!Array.from(source.matchAll(/<style\b[^>]*>([^]*?)<\/style>/gi)).some(([, css]) => remote.test(css)), label);
      assert(!Array.from(source.matchAll(/<script\b[^>]*>([^]*?)<\/script>/gi)).some(([, js]) => remoteJsImport(js)), label);
    }
  }
  const data = readFileSync(join(output, 'data.js'), 'utf8');
  assert(data.startsWith('window.RADAR=') && data.endsWith(';\n'));
  assert(!remoteJsImport(data), 'data.js');
  assert.deepEqual(JSON.parse(data.slice('window.RADAR='.length, -2)).rows, rows);
  assert(total < 65_536, 'dashboard source exceeds the dossier text budget');
  return `${files.length} files, ${total} bytes, zero remote references, data.js matches board`;
});

check('board_file', () => {
  assert(rows.length >= 100 && rows.length <= 4000 && boardBytes.length <= 8 * 1024 ** 2);
  assert.equal(slugs.size, rows.length, 'duplicate slug');
  for (const row of rows) {
    assert(typeof row.slug === 'string' && /^\S{1,128}$/.test(row.slug) && protocols.has(row.slug), row.slug);
    assert(typeof row.name === 'string' && row.name.trim(), row.slug);
    assert(Number.isInteger(row.rank) && row.rank > 0, row.slug);
    assert(Number.isSafeInteger(row.implied_value_usd) && row.implied_value_usd >= 1 && row.implied_value_usd <= 1e14, row.slug);
  }
  return `${rows.length} unique snapshot slugs, ${boardBytes.length} bytes`;
});

check('sorted_by_value', () => {
  const ordered = [...rows].sort((a, b) => a.rank - b.rank);
  for (const [i, row] of ordered.entries()) {
    assert.equal(row.rank, i + 1);
    assert(!i || row.implied_value_usd <= ordered[i - 1].implied_value_usd, row.slug);
    assert.equal(row.implied_value_usd, Math.max(1, Math.round(row.expectedValue)));
  }
  assert(ordered[0].implied_value_usd > ordered.at(-1).implied_value_usd);
  return `ranks 1–${ordered.length}, $${ordered[0].implied_value_usd} to $${ordered.at(-1).implied_value_usd}`;
});

check('coverage', () => {
  const missing = snapshot.watchlist.filter(slug => !slugs.has(slug));
  assert(!missing.length, missing.join(', '));
  return `${snapshot.watchlist.length}/${snapshot.watchlist.length} watchlist slugs`;
});

check('farm_steps', () => {
  const lengths = [];
  for (const row of rows) {
    assert(Array.isArray(row.farm_steps) && row.farm_steps.length === 7, row.slug);
    for (const step of row.farm_steps) {
      assert(typeof step === 'string' && step.trim().length >= 20 && step.trim().length <= 600, row.slug);
      lengths.push(step.trim().length);
    }
  }
  return `${lengths.length} steps, 7 per row, ${Math.min(...lengths)}–${Math.max(...lengths)} characters`;
});

function pngSize(bytes) {
  assert(bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = { 2: 3, 6: 4 }[bytes[25]];
  assert(channels && bytes[24] === 8 && bytes[28] === 0, 'expected a noninterlaced Chromium RGB or RGBA PNG');
  const imageData = [];
  for (let start = 8; start + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(start);
    const end = start + 12 + length;
    assert(end <= bytes.length, 'truncated PNG chunk');
    const type = bytes.toString('ascii', start + 4, start + 8);
    assert.equal(crc32(bytes.subarray(start + 4, end - 4)), bytes.readUInt32BE(end - 4));
    if (type === 'IDAT') imageData.push(bytes.subarray(start + 8, end - 4));
    if (type === 'IEND') {
      assert(end === bytes.length && length === 0);
      const scanline = 1 + width * channels;
      assert.equal(inflateSync(Buffer.concat(imageData), { maxOutputLength: scanline * height }).length, scanline * height);
      return [width, height];
    }
    start = end;
  }
  throw new Error('PNG missing IEND');
}

check('screenshots', () => {
  const folder = join(output, 'screenshots');
  const names = readdirSync(folder).filter(name => !name.startsWith('.')).sort();
  assert.deepEqual(names, ['board.png', 'detail.png', 'filtered.png']);
  return names.map(name => {
    const path = join(folder, name);
    assert(filename.test(name) && lstatSync(path).isFile(), name);
    const bytes = readFileSync(path);
    assert(bytes.length <= 524_288, name);
    const size = pngSize(bytes);
    assert(Math.max(...size) <= 1440 && Math.min(...size) >= 800, name);
    return `${name} ${size.join('×')} ${bytes.length} bytes`;
  }).join(', ');
});

check('dossier_matches', () => {
  const bytes = readFileSync(join(output, 'dossier.json'));
  assert(bytes.length <= 1.5 * 1024 ** 2);
  assert(bytes.equals(buildDossier(output, { text_max_bytes: 65_536 })));
  return `${bytes.length} bytes, identical to fresh buildDossier output`;
});

for (const row of rows.slice(0, 5)) console.log(row.rank, row.slug, row.name, row.implied_value_usd);
