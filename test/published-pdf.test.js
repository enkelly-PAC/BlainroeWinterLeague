import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseJSON } from '../core.js';
import { publishedPDFFingerprint, publishedTeamPDFURL } from '../published-pdf.js';

const publication = () => readFile(new URL('../data/published.json', import.meta.url), 'utf8').then(parseJSON);

test('published PDF uses a real named URL and matches the current results', async () => {
  const state = await publication();
  const manifest = JSON.parse(await readFile(new URL('../data/pdfs/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.stateFingerprint, await publishedPDFFingerprint(state));
  const pdf = await readFile(new URL(`../data/pdfs/${manifest.team.filename}`, import.meta.url));
  assert.match(pdf.subarray(0, 8).toString(), /^%PDF-1\.[3-7]$/);
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length, 1);
  const calls = [];
  const request = async (url, options) => {
    calls.push([url.href, options]);
    return url.pathname.endsWith('manifest.json')
      ? { ok: true, text: async () => JSON.stringify(manifest) }
      : { ok: true, headers: new Headers({ 'content-type': 'application/pdf' }) };
  };
  const url = await publishedTeamPDFURL(state, manifest.team.filename, request);
  assert.ok(url.endsWith(`/data/pdfs/${manifest.team.filename}`));
  assert.ok(!url.startsWith('blob:'));
  assert.equal(calls[1][1].method, 'HEAD');
  const changed = structuredClone(state);
  changed.rounds.at(-1).cards[0].score++;
  await assert.rejects(publishedTeamPDFURL(changed, manifest.team.filename, request), /does not match/);
});

test('published PDF refuses missing files, invalid names and non-PDF responses', async () => {
  const state = await publication();
  const manifest = JSON.parse(await readFile(new URL('../data/pdfs/manifest.json', import.meta.url), 'utf8'));
  await assert.rejects(publishedTeamPDFURL(state, '../private.pdf'), /requires current/);
  await assert.rejects(publishedTeamPDFURL(state, manifest.team.filename, async () => ({ ok: false })), /unavailable/);
  for (const response of [{ ok: false }, { ok: true, headers: new Headers({ 'content-type': 'text/html' }) }]) {
    await assert.rejects(publishedTeamPDFURL(state, manifest.team.filename, async url =>
      url.pathname.endsWith('manifest.json') ? { ok: true, text: async () => JSON.stringify(manifest) } : response), /could not load/);
  }
});
