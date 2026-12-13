import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cumulativeSingles, league, leagueMovement, parseJSON } from '../core.js';
import { eclecticFingerprint, eclecticStandings, validateEclectic } from '../eclectic.js';
import { leaderboardPDFDocument } from '../leaderboard-pdf.js';
import { buildUpdate } from '../tools/update-results.mjs';

const publication = async () => {
  const state = parseJSON(await readFile(new URL('../data/published.json', import.meta.url), 'utf8'));
  state.rounds = state.rounds.filter(round => round.date <= '2026-12-12');
  return state;
};
const reportName = 'Competition Report (Aggregated Net Result) - Spirit Ford - Mens Winter League Round 6 - Sunday 13 December 2026.csv';

test('Round 6 standings and member PDF include all six weekends without final discards', async () => {
  const state = await publication(), table = league(state);
  assert.deepEqual(state.rounds.map(round => [round.date, round.cards.length]), [
    ['2026-10-31', 165], ['2026-11-07', 162], ['2026-11-14', 165],
    ['2026-11-21', 148], ['2026-11-28', 145], ['2026-12-12', 130]
  ]);
  assert.deepEqual(table.rows.slice(0, 3).map(row => [row.team.name, row.rank, row.retained]),
    [['Team 17', 1, 287], ['Team 7', 2, 286], ['Team 28', 3, 281]]);
  assert.equal(state.settings.complete, false);
  assert.ok(table.rows.every(row => row.raw === row.retained && row.discarded.length === 0));
  assert.deepEqual(leagueMovement(state).rows.find(row => row.team === 'Team 17'),
    { team: 'Team 17', previousRank: 2, places: 1 });
  const singles = cumulativeSingles(state);
  assert.equal(singles.rows.length, 228);
  assert.deepEqual(singles.rows.slice(0, 3).map(row => [row.player, row.total]),
    [['Eamonn Harrington', 151], ['Pat Sheehy', 146], ['Colm Lynch', 144]]);
  const pdf = leaderboardPDFDocument(state, { audience: 'members', format: 'detail' });
  const grid = pdf.content.find(block => block.table).table;
  assert.equal(pdf.pageSize, 'A3');
  assert.equal(grid.body.length, 48);
  assert.equal(grid.widths.length, 30);
  assert.ok(grid.body.every(row => row.length === 30));
  assert.equal(grid.body[0].filter(cell => cell.colSpan).at(-1).text, 'Round 6\n12 Dec');
  assert.deepEqual(grid.body.find(row => row[1]?.text === 'Team 17').slice(-4).map(cell => cell.text),
    ['27', '22', '24', '51']);
});

test('Round 6 eclectic reconciles both days and the current accepted card pool', async () => {
  const state = await publication();
  const data = JSON.parse(await readFile(new URL('../data/eclectic.json', import.meta.url), 'utf8'));
  validateEclectic(data, state, await eclecticFingerprint(state));
  assert.equal(data.acceptedCards, 915);
  const coverage = data.coverage.at(-1);
  assert.equal(coverage.date, '2026-12-12');
  assert.equal(coverage.acceptedCards, 130);
  assert.deepEqual(coverage.days.map(day => [day.date, day.rawCards]),
    [['2026-12-12', 49], ['2026-12-13', 82]]);
  for (const [field, leader, total] of [['gross', 'Brian Sammon', 41], ['net', 'Timothy Cummins', 35]]) {
    const table = eclecticStandings(state, data, field);
    assert.equal(table.complete, 192);
    assert.equal(table.incomplete, 36);
    assert.deepEqual([table.rows[0].player, table.rows[0].total], [leader, total]);
  }
});

test('private Round 6 report preserves earlier publication and reimports without changes', {
  skip: !process.env.R4_RESULTS_DIR
}, async () => {
  const state = await publication(), before = structuredClone(state);
  before.rounds.pop();
  const files = [{ path: reportName, source: await readFile(join(process.env.R4_RESULTS_DIR, reportName), 'utf8') }];
  const result = buildUpdate(before, files, { confirmNet: true });
  assert.deepEqual(result.reports[0].omitted, { noReturn: 1, disqualified: 0 });
  assert.deepEqual([result.matched, result.unmatched, result.held], [96, 34, 0]);
  assert.deepEqual(result.state, state);
  assert.deepEqual(result.state.rounds.slice(0, 5), before.rounds);
  assert.deepEqual(buildUpdate(state, files, { confirmNet: true }).state, state);
});
