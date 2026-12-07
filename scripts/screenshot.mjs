import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const dashboard = resolve(process.argv[2] ?? resolve(root, 'dashboard/index.html'));
const screenshots = resolve(process.argv[3] ?? resolve(root, 'screenshots'));
const options = process.env.RADAR_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.RADAR_CHROMIUM_EXECUTABLE }
  : {};
const browser = await chromium.launch({ headless: true, ...options });
try {
  await mkdir(screenshots, { recursive: true, mode: 0o755 });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    offline: true
  });
  const errors = [];
  const network = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/i.test(request.url())) network.push(request.url());
  });
  const load = async (params = {}) => {
    const url = pathToFileURL(dashboard);
    url.search = new URLSearchParams(params).toString();
    await page.goto(url.href);
  };
  const capture = name => page.screenshot({ path: resolve(screenshots, name + '.png') });

  await load();
  await page.locator('#rows .protocol').first().waitFor();
  const { slug, filter, filteredCount } = await page.evaluate(() => {
    const { rows } = window.RADAR;
    const counts = new Map();
    for (const row of rows) counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
    const filter = rows.find(row => counts.get(row.category) >= 8 && counts.get(row.category) < rows.length)?.category
      ?? rows[0].category;
    return { slug: rows[0].slug, filter, filteredCount: counts.get(filter) };
  });
  await capture('board');
  await load({ detail: slug });
  const steps = page.locator('#detail-view .plan li');
  await steps.last().waitFor();
  if (await steps.count() !== 7) throw new Error('Detail view does not show seven farm steps');
  await capture('detail');
  await load({ filter });
  await page.locator('#rows .protocol').first().waitFor();
  const filtered = await page.locator('#rows tr').evaluateAll(rows =>
    rows.every(row => row.children[2]?.textContent === document.querySelector('#category').value));
  if (!filtered || await page.locator('#category').inputValue() !== filter) {
    throw new Error('Filtered view does not match its selected category');
  }
  await capture('filtered');
  if (errors.length || network.length) throw new Error(JSON.stringify({ errors, network }));
  console.log(`Captured board, ${slug} detail (7 steps), and ${filter} filter (${filteredCount} rows).`);
} finally {
  await browser.close();
}
