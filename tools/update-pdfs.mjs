import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { parseJSON } from '../core.js';
import { createLeaderboardPDF } from '../leaderboard-pdf.js';
import { publishedPDFFingerprint } from '../published-pdf.js';
import { readLimited, atomicPublication } from './publication-io.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
  if (process.argv.slice(2).join(' ') !== '--apply')
    throw new Error('Usage: npm run update:pdfs -- --apply. Generates the named published Team PDF locally; no commit or deployment.');
  const target = resolve(root, 'data', 'published.json'), before = await readLimited(target);
  const state = parseJSON(before);
  const sandbox = { setTimeout, clearTimeout, console, navigator: { userAgent: 'Published PDF builder' } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['pdfmake.min.js', 'vfs_fonts.js'])
    vm.runInContext(await readFile(resolve(root, 'vendor', file), 'utf8'), sandbox);
  globalThis.window = { pdfMake: sandbox.pdfMake };
  globalThis.document = { createElement: () => ({}), head: { append: script => queueMicrotask(() => script.onload()) } };
  const logo = await readFile(resolve(root, 'blainroe-anni-logo.png'));
  globalThis.fetch = async url => {
    if (fileURLToPath(url) !== resolve(root, 'blainroe-anni-logo.png'))
      throw new Error(`Unexpected PDF asset: ${url}`);
    return { ok: true, arrayBuffer: async () => logo.buffer.slice(logo.byteOffset, logo.byteOffset + logo.byteLength) };
  };
  const { filename, buffer } = await createLeaderboardPDF(state, { mode: 'published', audience: 'members', format: 'detail' });
  if (await readLimited(target) !== before) throw new Error('Published results changed during PDF generation. Retry against the latest results.');
  const folder = resolve(root, 'data', 'pdfs');
  await mkdir(folder, { recursive: true });
  const pdf = resolve(folder, filename), pending = `${pdf}.pending`;
  await writeFile(pending, buffer, { flag: 'wx' });
  await rename(pending, pdf);
  const manifestPath = resolve(folder, 'manifest.json');
  const previous = await readFile(manifestPath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  await atomicPublication(manifestPath, {
    version: 1, stateFingerprint: await publishedPDFFingerprint(state), team: { filename }
  }, previous);
  console.log(`Generated ${pdf} and matching manifest. Publish them alongside data/published.json.`);
} catch (error) {
  console.error(`PDF publication refused: ${error.message}`);
  process.exitCode = 1;
}
