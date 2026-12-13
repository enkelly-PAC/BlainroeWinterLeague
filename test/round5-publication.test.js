import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical, cumulativeSingles, league, leagueMovement, parseJSON, playerKey } from '../core.js';
import { leaderboardPDFDocument, singlesPDFDocument } from '../leaderboard-pdf.js';
import { weekendCards } from '../leaderboard-layout.js';
import { buildUpdate } from '../tools/update-results.mjs';

const publication = async () => {
  const state = parseJSON(await readFile(new URL('../data/published.json', import.meta.url), 'utf8'));
  state.rounds = state.rounds.filter(round => round.date <= '2026-11-28');
  return state;
};
const reportName = 'WL-Rd5-Competition Report (Aggregated Net Result) - Spirit Ford - Mens Winter League Round 5 - Sunday 29 November 2026.csv';

test('Round 5 retains all earlier results, excludes NR and DQ cards, and uses genuine cumulative ranks', async () => {
  const state = await publication(), round = state.rounds.at(-1);
  assert.deepEqual(state.rounds.map(row => [row.date, row.cards.length]),
    [['2026-10-31', 165], ['2026-11-07', 162], ['2026-11-14', 165], ['2026-11-21', 148], ['2026-11-28', 145]]);
  assert.equal(new Set(round.cards.map(card => playerKey(card.player, state.identityBindings))).size, 145);
  for (const player of ['Patrick Kennelly', 'Austin Jennings', 'Nigel McLaughlin', 'Jack Garry',
    'Gareth Delahunt', 'Paul Allen', 'Mark Lester', 'Kevin Loughnane', 'Gerry McGowan'])
    assert.ok(!round.cards.some(card => canonical(card.player) === canonical(player)), player);
  assert.equal(round.cards.reduce((sum, card) => sum + card.score, 0), 2820);
  const table = league(state);
  assert.deepEqual(table.rows.slice(0, 4).map(row => [row.team.name, row.retained, row.rank]),
    [['Team 7', 239, 1], ['Team 17', 236, 2], ['Team 20', 233, 3], ['Team 27', 233, 3]]);
  assert.ok(table.rows.every(row => row.raw === row.retained && row.discarded.length === 0));
  assert.equal(state.settings.complete, false);
  const leader = table.rows[0];
  assert.deepEqual(weekendCards(leader.team, round, state.identityBindings).map(card => [card.score, card.counting]),
    [[27, true], [22, true], [22, false]]);
  const movement = leagueMovement(state).rows;
  assert.deepEqual(movement.find(row => row.team === 'Team 7'), { team: 'Team 7', previousRank: 3, places: 2 });
  assert.deepEqual(movement.find(row => row.team === 'Team 13'), { team: 'Team 13', previousRank: 36, places: 12 });
  const singles = cumulativeSingles(state);
  assert.equal(singles.rows.length, 224);
  assert.deepEqual(singles.rows.slice(0, 3).map(row => [row.player, row.total]),
    [['Eamonn Harrington', 124], ['Colm Lynch', 122], ['Pat Sheehy', 121]]);
});

test('Round 5 member PDF models include all five weekends and every team and singles player', async () => {
  const state = await publication();
  const team = leaderboardPDFDocument(state, { audience: 'members', format: 'detail' });
  const grid = team.content.find(block => block.table).table;
  assert.equal(team.pageSize, 'A3');
  assert.equal(grid.body.length, 48);
  assert.equal(grid.widths.length, 26);
  assert.ok(grid.body.every(row => row.length === 26));
  assert.equal(grid.body[0].filter(cell => cell.colSpan).at(-1).text, 'Round 5\n28 Nov');
  const leader = grid.body.find(row => row[1]?.text === 'Team 7');
  assert.equal(leader[0].text, '1* +2');
  assert.equal(leader[5].text, '239');
  assert.deepEqual(leader.slice(-4).map(cell => cell.text), ['27', '22', '22', '49']);
  const singles = singlesPDFDocument(state, {});
  assert.ok(singles.content.some(block => block.table));
});

test('private Round 5 report imports exactly once without modifying historical data', {
  skip: !process.env.R4_RESULTS_DIR
}, async () => {
  const state = await publication(), before = structuredClone(state);
  before.rounds.pop();
  const files = [{ path: reportName, source: await readFile(join(process.env.R4_RESULTS_DIR, reportName), 'utf8') }];
  const result = buildUpdate(before, files, { confirmNet: true });
  assert.deepEqual(result.reports[0].omitted, { noReturn: 7, disqualified: 2 });
  assert.deepEqual([result.matched, result.unmatched, result.held], [111, 34, 0]);
  assert.deepEqual(result.state, state);
  assert.deepEqual(result.state.rounds.slice(0, 4), before.rounds);
  assert.deepEqual(buildUpdate(state, files, { confirmNet: true }).state, state);
});
