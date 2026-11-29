import { validateState } from './core.js?v=20261115-1';

export async function publishedPDFFingerprint(state) {
  const bytes = new TextEncoder().encode(JSON.stringify(validateState(state)));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function publishedTeamPDFURL(state, filename, request = fetch) {
  if (!/^blainroe-winter-league-2026-2027-published-\d{4}-\d{2}-\d{2}\.pdf$/u.test(filename))
    throw new Error('A named published Team PDF requires current qualifying results.');
  const response = await request(new URL('./data/pdfs/manifest.json', import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error('The published Team PDF is unavailable. Refresh the page and try again.');
  const manifest = JSON.parse(await response.text());
  if (manifest.version !== 1 || manifest.team?.filename !== filename ||
    manifest.stateFingerprint !== await publishedPDFFingerprint(state))
    throw new Error('The published Team PDF does not match these results. Refresh the page before downloading.');
  const url = new URL(`./data/pdfs/${filename}`, import.meta.url);
  const file = await request(url, { method: 'HEAD', cache: 'no-store' });
  if (!file.ok || !file.headers.get('content-type')?.toLowerCase().startsWith('application/pdf'))
    throw new Error('The named Team PDF could not load. Refresh the page and try again.');
  return url.href;
}
