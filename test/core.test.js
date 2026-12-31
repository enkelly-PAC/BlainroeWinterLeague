import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { leagueMovement } from '../core.js';
import { spawnSync } from 'node:child_process';
import { emptyState, canonical, validateState, parseJSON, parseCSV, parseTeams, parseScores, classifyScoreCSV, importRound, weekendDate, league, singles, validateFinal, parseFinal, finalTable, reportHTML, MAX_BYTES, editTeam, replaceTeams, rosterStatus, csvCell } from '../core.js';
import { readDraft, saveDraft, STORAGE_KEY } from '../storage.js';
import { leaderboardPDFModel, leaderboardPDFDocument } from '../leaderboard-pdf.js';
import { weekendCards } from '../leaderboard-layout.js';

test('PDF awaiting-results list keeps all real teams and never asserts zero-score standings', async () => {
  const state = JSON.parse(await readFile(new URL('../data/published.json', import.meta.url), 'utf8'));
  state.rounds = [];
  const model = leaderboardPDFModel(state);
  assert.equal(model.hasResults, false);
  assert.equal(model.through, null);
  const definition = leaderboardPDFDocument(state);
  const summary = definition.content.find(node => node.table).table;
  assert.equal(summary.body.length, state.teams.length + 1);
  assert.deepEqual(summary.body[0].map(node => node.text), ['Team', 'Player 1', 'Player 2', 'Player 3']);
  assert.match(JSON.stringify(summary), /Brian O.Reilly/);
  state.rounds = [{ date: '2026-11-07', name: 'Unmatched only', qualifying: true, canceled: false,
    cards: [{ player: 'Synthetic Visitor', score: 40 }, { player: 'Synthetic Unassigned', score: 30 }] }];
  assert.equal(leaderboardPDFModel(state).hasResults, false);
  assert.equal(leaderboardPDFModel(state).unmatched, 2);
  const awaiting = leaderboardPDFDocument(state).content.find(node => node.table).table;
  assert.equal(awaiting.headerRows, 2);
  assert.equal(awaiting.widths.length, 8);
  assert.doesNotMatch(JSON.stringify(awaiting.body[0]), /Rank|Season/);
  assert.ok(awaiting.body.slice(2).every(row => row.at(-1).text === 'Awaiting\nmatch'));
  state.rounds[0].cards.push({ player: 'Paddy Daly', score: 0 });
  assert.equal(leaderboardPDFModel(state).hasResults, true, 'A submitted zero card is a real result');
});

test('PDF keeps league totals, shared ranks, held cards and every weekend over grouped long seasons', () => {
  const state = emptyState();
  state.settings = { maxRounds: 52, discardCount: 2, complete: true, finalScoring: 'best2' };
  state.teams = teams(45);
  state.teams[0].heldPlayers = [state.teams[0].players[2]];
  state.rounds = Array.from({ length: 54 }, (_, index) => round(index, Array(45).fill(54), state.teams));
  state.rounds[52].canceled = true;
  state.rounds[53].qualifying = false;
  const before = structuredClone(state), expected = league(state);
  const model = leaderboardPDFModel(state, { mode: 'draft', saved: false });
  assert.equal(model.through, dateAt(51), 'Cancelled/excluded uploads cannot advance qualifying results-through');
  assert.equal(model.rounds.length, 54);
  assert.equal(model.result.discardCount, 2);
  assert.match(model.status, /DRAFT: not saved, not published/);
  const definition = leaderboardPDFDocument(state, { mode: 'draft', saved: false });
  const tables = definition.content.filter(node => node.table).map(node => node.table);
  assert.equal(tables.length, 18);
  assert.equal(tables[0].body.length, 47);
  for (const table of tables) {
    assert.deepEqual(table.body.slice(2).map(row => [Number(row[0].text), Number(row.at(-1).text)]),
      expected.rows.map(row => [row.rank, row.retained]));
    assert.deepEqual(table.body.slice(2).map(row => row.slice(2, 5).map(cell => cell.text)),
      expected.rows.map(row => row.team.players));
    assert.deepEqual(table.body[1].slice(0, 5).map(cell => cell.text), ['Rank', 'Team', 'Player 1', 'Player 2', 'Player 3']);
    assert.equal(table.body[1].at(-1).text, 'Season points');
    assert.ok(table.widths.length <= 18);
  }
  assert.equal(tables.reduce((count, item) => count + (item.widths.length - 6) / 4, 0), 54);
  assert.ok(tables.every(item => item.headerRows === 2 && item.dontBreakRows));
  assert.match(JSON.stringify(tables), /0 H/);
  assert.match(JSON.stringify(tables), /54 D/);
  assert.match(JSON.stringify(tables), /CANCELLED/);
  assert.match(JSON.stringify(tables), /EXCLUDED/);
  assert.ok(definition.content.every(node => node.table), 'No committee or scoring commentary above the tables');
  assert.deepEqual(state, before);
  state.settings.complete = false;
  assert.equal(leaderboardPDFModel(state).result.discardCount, 0);
});

test('PDF uses literal Unicode names and safe fixed metadata and filenames instead of HTML interpolation', () => {
  const state = emptyState();
  state.teams = [{ name: '<Team & "one">', players: ['Éamonn O’Reilly', "D'Arcy Ó Briain", '<script>alert(1)</script>'] }];
  state.rounds = [{ date: '2026-11-07', name: '<Weekend & "one">', qualifying: true, canceled: false,
    cards: [{ player: 'Éamonn O’Reilly', score: 29 }] }];
  const definition = leaderboardPDFDocument(state, { mode: 'draft', saved: true });
  const table = definition.content.find(node => node.table).table;
  assert.equal(table.body[2][1].text, '<Team & "one">');
  assert.equal(table.body[2][2].text, 'Éamonn O’Reilly');
  assert.equal(table.body[2][4].text.replace(/\u200b/gu, ''), '<script>alert(1)</script>');
  assert.doesNotMatch(definition.info.title, /<|>|&/);
  assert.equal(leaderboardPDFModel(state, { mode: 'draft' }).filename,
    'blainroe-winter-league-2026-2027-draft-2026-11-07.pdf');
  assert.throws(() => leaderboardPDFModel(emptyState()), /Register a team/);
});

test('integrated PDF emphasises only actual best-two cards and explicitly marks held, vacant and historical scores', () => {
  const state = emptyState();
  state.teams = [
    { name: 'Team A', players: ['One', 'Two', 'Held'], heldPlayers: ['Held'] },
    { name: 'Team B', players: ['Four', 'Five', 'Six'] },
    { name: 'Team 34', players: ['Seven', 'Eight'] }
  ];
  state.rounds = [{ date: '2026-11-07', name: 'First', qualifying: true, canceled: false,
    cards: [{ player: 'One', score: 0 }, { player: 'Two', score: 9 }, { player: 'Held', score: 99 },
      { player: 'Four', score: 20 }, { player: 'Five', score: 20 }, { player: 'Six', score: 20 }] }];
  const before = structuredClone(state);
  const cards = weekendCards(state.teams[0], state.rounds[0]);
  assert.deepEqual(cards.map(card => [card.text, card.counting]), [['0', true], ['9', true], ['99 H', false]]);
  assert.deepEqual(weekendCards(state.teams[1], state.rounds[0]).map(card => card.counting), [true, true, false]);
  assert.deepEqual(weekendCards(state.teams[2], state.rounds[0]).map(card => [card.text, card.counting]),
    [['NA', false], ['NA', false], ['NA', false]]);
  state.rounds.push({ ...structuredClone(state.rounds[0]), date: '2026-11-14', canceled: true },
    { ...structuredClone(state.rounds[0]), date: '2026-11-21', qualifying: false },
    { date: '2026-11-28', name: 'No cards', qualifying: true, canceled: false, cards: [] });
  const tables = leaderboardPDFDocument(state).content.filter(node => node.table).map(node => node.table);
  assert.equal(tables.length, 2, 'A partial final group retains the full named identity and season points');
  const first = tables[0].body.slice(2).find(row => row[1].text.startsWith('Team A'));
  assert.deepEqual(first.slice(5, 8).map(cell => cell.bold), [true, true, false]);
  assert.ok(first.slice(9, 12).every(cell => !cell.bold), 'Cancelled cards are not counting cards');
  assert.equal(first[12].text, 'C');
  assert.ok(first.slice(13, 16).every(cell => !cell.bold), 'Excluded cards are not counting cards');
  assert.equal(first[16].text, 'X');
  const second = tables[1].body.slice(2).find(row => row[1].text.startsWith('Team A'));
  assert.equal(second[7].text, 'NA H', 'A held identity remains explicit even without a raw card');
  assert.equal(second.at(-1).text, '9');
  assert.deepEqual(state.teams, before.teams);
  assert.deepEqual(state.rounds[0], before.rounds[0]);
});

const teams = count => Array.from({ length: count }, (_, i) => ({ name: `Synthetic Team ${i + 1}`, players: [1, 2, 3].map(n => `Player T${i + 1}P${n}`) }));
test('PDF column headings share a baseline below wrapped weekend titles and align with numeric values', () => {
  const state = fixture([[54], [10]], false);
  state.rounds[0].name = 'A long weekend competition title that wraps across several lines in grouped headers';
  const before = structuredClone(state);
  const tables = leaderboardPDFDocument(state).content.filter(node => node.table).map(node => node.table);
  for (const table of tables) {
    assert.ok(table.body[0].slice(0, 5).every(cell => cell.text === ''));
    const headings = table.body[1];
    assert.deepEqual(headings.slice(0, 5).map(cell => cell.text), ['Rank', 'Team', 'Player 1', 'Player 2', 'Player 3']);
    assert.ok([headings[0], ...headings.slice(5)].every(cell => cell.alignment === 'center'));
    assert.ok(headings.slice(1, 5).every(cell => !cell.alignment));
    assert.equal(headings.at(-1).text, 'Season points');
    assert.equal(headings.at(-1).noWrap, true);
    assert.ok(headings.every(cell => !cell.rowSpan));
  }
  const latest = leaderboardPDFDocument(state, { format: 'latest' }).content.find(node => node.table).table;
  assert.ok(latest.body[0].slice(4).every(cell => cell.alignment === 'center'));
  state.rounds = [];
  const awaiting = leaderboardPDFDocument(state).content.find(node => node.table).table;
  assert.equal(awaiting.headerRows, 1);
  assert.deepEqual(awaiting.body[0].map(cell => cell.text), ['Team', 'Player 1', 'Player 2', 'Player 3']);
  assert.deepEqual(state.teams, before.teams);
});

test('member PDF keeps one-weekend score columns compact and starts with the table beneath the club heading', () => {
  const state = fixture([[54], [10]], false);
  state.rounds = state.rounds.slice(0, 1);
  state.teams[0].notes = 'Committee review pending';
  const definition = leaderboardPDFDocument(state, { format: 'standings' });
  assert.equal(definition.content.length, 1);
  const table = definition.content[0].table;
  assert.deepEqual(table.widths, [22, 44, '*', '*', '*', 56, 44]);
  assert.equal(table.body[1][1].text, state.teams[0].name, 'No unexplained review asterisk in the member table');
  assert.ok(table.body[0].slice(-2).every(cell => cell.alignment === 'center'));
  const header = JSON.stringify(definition.header());
  assert.match(header, /BLAINROE GOLF CLUB/);
  assert.match(header, /Winter League/);
  assert.match(header, /Spirit Ford Wicklow/);
  assert.doesNotMatch(header, /Provisional|Qualifying results|Latest imported/);
  assert.match(JSON.stringify(definition.footer(1, 2)), /PUBLISHED \| Provisional \| Page 1 of 2/);
  const detail = leaderboardPDFDocument(state, { format: 'detail' });
  assert.ok(detail.content.every(node => node.table));
  assert.doesNotMatch(JSON.stringify(detail.header()), /Provisional|Qualifying results|Latest imported/);
  const latest = leaderboardPDFDocument(state, { format: 'latest' });
  assert.equal(latest.content.length, 2);
  assert.equal(latest.content[0].text, 'Latest weekend results: 7 Nov 2026');
  assert.ok(latest.content[1].table);
  assert.equal(latest.content[1].table.body[1][0].text, state.teams[0].name);
  assert.doesNotMatch(JSON.stringify(latest.header()), /Provisional|Qualifying results|Latest imported/);
});

test('member PDF has one total per weekend and bounded six-weekend groups with repeated identities and full season points', () => {
  const state = emptyState();
  state.settings = { maxRounds: 52, discardCount: 2, complete: true, finalScoring: 'best2' };
  state.teams = teams(3);
  state.teams[0].heldPlayers = [state.teams[0].players[2]];
  state.teams[2].name = 'Team 34';
  state.teams[2].players.pop();
  state.rounds = Array.from({ length: 14 }, (_, index) => round(index, [54, 54, 40], state.teams));
  // The missing third player has no raw card, not an invented zero submission.
  state.rounds.forEach(round => { round.cards = round.cards.filter(card => card.player); });
  state.rounds[12].canceled = true;
  state.rounds[13].qualifying = false;
  const before = structuredClone(state), expected = league(state);
  const definition = leaderboardPDFDocument(state, { format: 'standings', mode: 'draft', saved: false });
  const tables = definition.content.filter(node => node.table).map(node => node.table);
  assert.deepEqual(tables.map(table => table.widths.length), [12, 12, 8]);
  assert.equal(tables.reduce((count, table) => count + table.widths.length - 6, 0), 14);
  assert.equal(definition.defaultStyle.fontSize, 9);
  assert.ok(tables.every(table => table.headerRows === 1 && table.dontBreakRows));
  for (const table of tables) {
    assert.deepEqual(table.body[0].slice(0, 5).map(cell => cell.text),
      ['Rank', 'Team', 'Player 1', 'Player 2', 'Player 3']);
    assert.equal(table.body[0].at(-1).text, 'Season\npoints');
    assert.doesNotMatch(JSON.stringify(table.body[0]), /"P1"|"P2"|"P3"/);
    assert.deepEqual(table.body.slice(1).map(row => [Number(row[0].text), Number(row.at(-1).text)]),
      expected.rows.map(row => [row.rank, row.retained]));
    assert.deepEqual(table.body.slice(1).map(row => row.slice(2, 5).map(cell => cell.text)),
      expected.rows.map(row => [0, 1, 2].map(index => row.team.players[index] || 'Vacant')));
  }
  const totals = tables.flatMap(table => table.body.slice(1).filter(row => row[1].text.startsWith('Synthetic Team 1')).flatMap(row => row.slice(5, -1).map(cell => cell.text)));
  assert.deepEqual(totals, [...expected.rows.find(row => row.team.name === 'Synthetic Team 1').scores.map(score => `${score.total}${score.discarded ? ' D' : ''}`), 'C', 'X']);
  assert.equal(definition.content.filter(node => node.pageBreak === 'before').length, 2);
  assert.match(definition.info.subject, /DRAFT: not saved, not published/);
  assert.deepEqual(state, before);
  state.settings.complete = false;
  assert.doesNotMatch(JSON.stringify(leaderboardPDFDocument(state, { format: 'standings' }).content.filter(node => node.table)), /\d+ D"/);
});

test('member and latest PDFs keep no-result, zero, held and vacant guards without invented standings', () => {
  const state = emptyState();
  state.teams = [{ name: 'Team 34', players: ['One', 'Held'], heldPlayers: ['Held'] }];
  for (const format of ['standings', 'latest']) {
    const definition = leaderboardPDFDocument(state, { format });
    assert.doesNotMatch(JSON.stringify(definition.content.filter(node => node.table)), /"Rank"|"Season\\npoints"/);
    if (format === 'latest') assert.match(JSON.stringify(definition.content), /No imported weekend/);
  }
  state.rounds = [{ date: '2026-11-07', name: 'Held only', qualifying: true, canceled: false,
    cards: [{ player: 'Held', score: 99 }, { player: 'Visitor', score: 40 }] }];
  for (const format of ['standings', 'latest']) {
    const table = leaderboardPDFDocument(state, { format }).content.find(node => node.table).table;
    assert.equal(table.body[1].at(-1).text, 'Awaiting\nmatch');
    assert.equal(table.body[1][3].text, 'Vacant');
    assert.doesNotMatch(JSON.stringify(table.body[0]), /Rank|Season/);
  }
  state.rounds[0].cards.push({ player: 'One', score: 0 });
  const table = leaderboardPDFDocument(state, { format: 'latest' }).content.find(node => node.table).table;
  assert.deepEqual(table.body[1].slice(4).map(cell => cell.text), ['0', '99 H', 'NA', '0']);
  assert.deepEqual(table.body[1].slice(4, 7).map(cell => cell.bold), [true, false, false]);
  assert.throws(() => leaderboardPDFModel(state, { format: 'unknown' }), /Unknown PDF format/);
  assert.throws(() => leaderboardPDFModel(state, { mode: 'unknown' }), /Unknown leaderboard source/);
});

test('latest PDF uses the latest imported date even cancelled, excluded or empty and highlights actual counting cards only', () => {
  const state = fixture([[54], [10]], true);
  const before = structuredClone(state);
  const definition = leaderboardPDFDocument(state, { format: 'latest' });
  const table = definition.content.find(node => node.table).table;
  assert.deepEqual(table.body[0].map(cell => cell.text), ['Team', 'Player 1', 'Player 2', 'Player 3', 'P1', 'P2', 'P3', 'Team total']);
  assert.deepEqual(table.body[1].slice(4).map(cell => cell.text), ['5', '5', '0', '10 D']);
  assert.deepEqual(table.body[1].slice(4, 7).map(cell => cell.bold), [true, true, false]);
  assert.ok(table.body[1].slice(4, 6).every(cell => cell.fillColor));
  assert.equal(definition.content.filter(node => node.table).length, 1);
  assert.deepEqual(state, before);
  for (const [change, total, status] of [
    [{ canceled: true }, 'C', /Latest weekend results: 14 Nov 2026 \(CANCELLED\)/],
    [{ qualifying: false }, 'X', /Latest weekend results: 14 Nov 2026 \(EXCLUDED\)/],
    [{ cards: [] }, '0 D', /Latest weekend results: 14 Nov 2026/]
  ]) {
    const historical = structuredClone(state);
    Object.assign(historical.rounds[1], change);
    historical.rounds.reverse();
    const model = leaderboardPDFModel(historical, { format: 'latest', mode: 'draft', saved: false });
    const document = leaderboardPDFDocument(historical, { format: 'latest', mode: 'draft', saved: false });
    const row = document.content.find(node => node.table).table.body[1];
    assert.equal(model.latest.date, dateAt(1));
    assert.match(model.filename, /draft-latest-2026-11-14.pdf$/);
    assert.equal(row.at(-1).text, total);
    assert.ok(row.slice(4, 7).every(cell => !cell.bold));
    assert.match(JSON.stringify(document.content), status);
    assert.match(document.info.subject, /DRAFT: not saved, not published/);
  }
  assert.equal(new Set(['standings', 'latest', 'detail'].map(format => leaderboardPDFModel(state, { format }).filename)).size, 3);
});

function dateAt(index) {
  const date = new Date('2026-11-07T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + 7 * index);
  return date.toISOString().slice(0, 10);
}
function round(index, teamTotals, registration) {
  return { date: dateAt(index), name: `Synthetic weekend ${index + 1}`, qualifying: true, canceled: false,
    cards: teamTotals.flatMap((total, i) => total === null ? [] : [
      { player: registration[i].players[0], score: Math.ceil(total / 2) },
      { player: registration[i].players[1], score: Math.floor(total / 2) },
      { player: registration[i].players[2], score: 0 }
    ]) };
}
function fixture(totals = [[70, 60]], complete = false) {
  const state = emptyState(); state.teams = teams(totals[0].length);
  state.rounds = totals.map((values, i) => round(i, values, state.teams));
  state.settings.complete = complete;
  return validateState(state);
}
test('worst-two preview reranks without completing qualification or mutating official settings and cards', () => {
  const state = fixture([[60, 40], [null, 40], [0, 40]]);
  state.settings.discardCount = 0;
  state.rounds.push({ ...round(3, [0, 300], state.teams), canceled: true },
    { ...round(4, [0, 300], state.teams), qualifying: false });
  const before = structuredClone(state), official = league(state);
  assert.equal(official.rows[0].team.name, 'Synthetic Team 2');
  const preview = league(state, { worstTwoPreview: true });
  assert.deepEqual(preview.rows.map(row => [row.team.name, row.rank, row.retained]), [
    ['Synthetic Team 1', 1, 60], ['Synthetic Team 2', 2, 40]
  ]);
  assert.equal(preview.discardCount, 2);
  assert.equal(preview.rounds.length, 3);
  assert.deepEqual(preview.rows[0].scores.map(score => [score.total, score.discarded]),
    [[60, false], [0, true], [0, true]]);
  assert.deepEqual(preview.eligible, [], 'A preview cannot grant final eligibility');
  assert.deepEqual(league(state), official);
  assert.deepEqual(state, before);
});
test('worst-two preview retains one weekend on short schedules and uses existing discard tie-breaks', () => {
  for (const [totals, omitted, retained] of [
    [[], 0, 0], [[[10]], 0, 10], [[[10], [20]], 1, 20], [[[10], [20], [30]], 2, 30]
  ]) {
    const state = totals.length ? fixture(totals) : { ...emptyState(), teams: teams(1) };
    const result = league(state, { worstTwoPreview: true });
    assert.equal(result.discardCount, omitted);
    assert.equal(result.rows[0].retained, retained);
  }
  const state = fixture([[50, 50, 50], [9, 6, 9], [1, 4, 1]]);
  const result = league(state, { worstTwoPreview: true });
  assert.deepEqual(result.rows.map(row => [row.team.name, row.rank]), [
    ['Synthetic Team 1', 1], ['Synthetic Team 3', 1], ['Synthetic Team 2', 3]
  ]);
});
test('preview PDF matches preview ranks and retained totals, labels every page and hides cross-mode movement', () => {
  const state = fixture([[60, 40], [null, 40], [0, 40]]);
  state.rounds.push({ ...round(3, [0, 300], state.teams), canceled: true },
    { ...round(4, [0, 300], state.teams), qualifying: false });
  const before = structuredClone(state), expected = league(state, { worstTwoPreview: true });
  for (const audience of ['members', 'review']) {
    const context = { worstTwoPreview: true, audience, format: 'latest' };
    const model = leaderboardPDFModel(state, context), document = leaderboardPDFDocument(state, context);
    assert.match(model.filename, /published-worst-two-preview-2026-11-21\.pdf$/);
    assert.equal(model.format, 'detail', 'Preview always exports the current standings, not a historical/latest table');
    assert.deepEqual(model.result, expected);
    assert.match(document.info.title, /PROVISIONAL worst-two preview/);
    assert.match(JSON.stringify(document.header()), /PROVISIONAL worst-two preview/);
    assert.match(JSON.stringify(document.footer(1, 1)), /PROVISIONAL worst-two preview/);
    const grid = document.content.find(block => block.table).table;
    assert.deepEqual(grid.body.slice(2).map(row => [row[1].text, Number(row[audience === 'members' ? 5 : row.length - 1].text)]),
      expected.rows.map(row => [row.team.name, row.retained]));
    assert.match(JSON.stringify(document.content), /0 D/);
    assert.doesNotMatch(JSON.stringify(document.content), /CANCELLED|EXCLUDED|300/);
    if (audience === 'members') {
      assert.deepEqual(grid.body.slice(2).map(row => row[0].text), ['1*', '2*']);
      assert.match(JSON.stringify(document.footer(1, 1)), /no qualification implied/);
    }
  }
  assert.deepEqual(state, before);
  assert.doesNotMatch(leaderboardPDFModel(state).filename, /preview/);
  assert.equal(leaderboardPDFModel(state).result.discardCount, 0);
});
function finalCard(team, index, total = 40, back9 = 20) {
  return { team: team.name, player: team.players[index], total, back9, back6: Math.min(12, back9), back3: Math.min(6, back9), back1: Math.min(2, back9) };
}

test('replacement PDF roster preserves numbered teams and unresolved entries alongside Weekend 1 results', async () => {
  const state = parseJSON(await readFile(new URL('../data/published.json', import.meta.url), 'utf8'));
  state.rounds = state.rounds.filter(round => round.date <= '2026-11-07');
  assert.equal(state.teams.length, 46);
  assert.equal(state.teams.flatMap(t => t.players).length, 138);
  assert.equal(new Set(state.teams.flatMap(t => t.players.map(canonical))).size, 138);
  assert.deepEqual(state.teams.map(t => Number(t.name.slice(5))), Array.from({ length: 46 }, (_, i) => i + 1));
  assert.deepEqual(state.teams.find(t => t.name === 'Team 1').players, ['Robert Kiersey', 'Luke Sheridan', 'David Roche']);
  assert.deepEqual(state.teams.find(t => t.name === 'Team 21').players, ['Amory Schwartz', 'Trevor Townsend', 'Declan Moriarty']);
  assert.deepEqual(state.teams.find(t => t.name === 'Team 34').players, ['Patrick Daly', 'Timothy Cummins', 'David Sparling']);
  assert.match(rosterStatus(state.teams.find(t => t.name === 'Team 37')), /Eugene McCrystal \(away member at Bundoran\): eligibility pending confirmation by Niall/);
  assert.equal(state.rounds.length, 2);
  assert.equal(state.rounds[0].date, '2026-10-31');
  assert.equal(state.final, null);
  assert.equal(state.settings.complete, false);
  assert.doesNotMatch(reportHTML(state, 'Local review'), /Player 3 vacant/);
  assert.doesNotMatch(reportHTML(state, 'Local review'), /Score matching held: Colin Owens/);
});
test('Team PDFs abbreviate M.A. O’Neill for display without renaming roster or score identities', async () => {
  const state = parseJSON(await readFile(new URL('../data/published.json', import.meta.url), 'utf8'));
  const before = structuredClone(state);
  const fullName = "Michael Anthony O'Neill", shortName = "M.A. O'Neill";
  assert.equal(state.teams.find(team => team.name === 'Team 41').players[1], fullName);
  for (const audience of ['members', 'review']) for (const format of ['detail', 'standings', 'latest']) {
    const document = leaderboardPDFDocument(state, { audience, format });
    const visible = JSON.stringify(document.content);
    assert.ok(visible.includes(shortName));
    assert.ok(!visible.includes(fullName));
    if (format === 'detail') for (const block of document.content.filter(block => block.table)) {
      const row = block.table.body.slice(block.table.headerRows).find(row => row[1].text === 'Team 41');
      assert.equal(row[3].text, shortName);
    }
  }
  assert.deepEqual(state, before);
  assert.ok(state.rounds.some(round => round.cards.some(card => canonical(card.player) === canonical(fullName))));
});
test('compact member PDF keeps all 46 teams and three complete rounds together with correct Overall and movement', async () => {
  const state = parseJSON(await readFile(new URL('../data/published.json', import.meta.url), 'utf8'));
  state.rounds = state.rounds.filter(round => round.date <= '2026-11-14');
  const before = structuredClone(state), expected = league(state);
  const document = leaderboardPDFDocument(state, { audience: 'members', format: 'detail' });
  assert.equal(document.pageSize, 'A4');
  assert.equal(document.pageOrientation, 'landscape');
  const tables = document.content.filter(block => block.table);
  assert.equal(tables.length, 1);
  const grid = tables[0].table;
  assert.equal(grid.body.length, 48);
  assert.equal(grid.widths.length, 18);
  assert.ok(grid.body.every(row => row.length === 18));
  assert.deepEqual(grid.body.slice(2).map(row => [row[1].text, Number(row[5].text)]),
    expected.rows.map(row => [row.team.name, row.retained]));
  expected.rows.forEach((row, index) => state.rounds.forEach((round, roundIndex) => {
    const offset = 6 + roundIndex * 4;
    assert.deepEqual(grid.body[index + 2].slice(offset, offset + 3).map(cell => cell.text),
      weekendCards(row.team, round, state.identityBindings).map(card => card.held ? 'NA' : card.text));
    assert.equal(Number(grid.body[index + 2][offset + 3].text), row.scores[roundIndex].total);
  }));
  assert.equal(grid.body.slice(2).find(row => row[1].text === 'Team 11')[0].text, '1* +6');
  assert.equal(grid.body.slice(2).find(row => row[1].text === 'Team 27')[0].text, '5* -3');
  assert.ok(grid.body[0].filter(cell => cell.colSpan).every(cell => /^Round \d\n\d+ \w+$/.test(cell.text)));
  assert.match(JSON.stringify(document.footer(1, 1)), /Provisional top 16/);
  assert.deepEqual(state, before);
});
test('long integrated member PDFs fit ten rounds on A3 without dropping rounds or season totals', () => {
  const state = fixture(Array.from({ length: 10 }, () => [54, 40]));
  const document = leaderboardPDFDocument(state, { audience: 'members', format: 'detail' });
  assert.equal(document.pageSize, 'A3');
  const tables = document.content.filter(block => block.table);
  assert.deepEqual(tables.map(block => block.table.widths.length), [46]);
  assert.equal(tables[0].pageBreak, undefined);
  assert.ok(tables.every(block => block.table.body.slice(2)[0][5].text === '540'));
  assert.equal(tables.reduce((count, block) => count + (block.table.widths.length - 6) / 4, 0), 10);
});
test('team movement compares competition ranks with shared ties, rises, falls and unchanged places', () => {
  const state = fixture([[30, 20, 20, 10], [0, 20, 10, 0]]);
  const before = structuredClone(state);
  assert.deepEqual(leagueMovement(state).rows, [
    { team: 'Synthetic Team 2', previousRank: 2, places: 1 },
    { team: 'Synthetic Team 1', previousRank: 1, places: -1 },
    { team: 'Synthetic Team 3', previousRank: 2, places: 0 },
    { team: 'Synthetic Team 4', previousRank: 4, places: 0 }
  ]);
  assert.deepEqual(state, before);
});
test('movement requires actual prior ranked cards, accepts zero and does not count held or unassigned cards', () => {
  const state = fixture([[null, null], [10, 20]]);
  assert.ok(leagueMovement(state).rows.every(row => row.places === null && row.previousRank === null));
  state.rounds[0].cards = [{ player: 'Visitor', score: 99 }];
  assert.ok(leagueMovement(state).rows.every(row => row.places === null));
  state.rounds[0].cards.push({ player: state.teams[0].players[0], score: 0 });
  state.teams[0].heldPlayers = [state.teams[0].players[0]];
  assert.ok(leagueMovement(state).rows.every(row => row.places === null));
  delete state.teams[0].heldPlayers;
  assert.deepEqual(leagueMovement(state).rows.map(row => row.places), [0, -1]);
  state.rounds.shift();
  assert.equal(leagueMovement(state).previousRound, null);
  assert.ok(leagueMovement(state).rows.every(row => row.places === null));
  assert.deepEqual(leagueMovement(emptyState()), { previousRound: null, rows: [] });
});
test('movement uses revised prior points and omits historical discards, cancelled and excluded weekends', () => {
  const state = fixture([[60, 20], [0, 50], [70, 0]], true);
  state.settings.discardCount = 1;
  state.rounds.push({ ...round(3, [0, 300], state.teams), canceled: true },
    { ...round(4, [0, 300], state.teams), qualifying: false });
  const movement = leagueMovement(state);
  assert.equal(movement.previousRound.date, dateAt(1));
  assert.deepEqual(movement.rows, [
    { team: 'Synthetic Team 1', previousRank: 2, places: 1 },
    { team: 'Synthetic Team 2', previousRank: 1, places: -1 }
  ]);
  state.rounds[1].cards.find(card => card.player === state.teams[0].players[0]).score = 30;
  assert.deepEqual(leagueMovement(state).rows, [
    { team: 'Synthetic Team 1', previousRank: 1, places: 0 },
    { team: 'Synthetic Team 2', previousRank: 2, places: 0 }
  ]);
});
test('canonical names match surname-first, punctuation, accents and case', () => {
  assert.equal(canonical("O'Br\u00eden, S\u00e9\u00e1n"), canonical('SEAN OBRIEN'));
  assert.equal(canonical('Anne-Marie Test'), canonical('anne marie test'));
});
test('CSV supports BOM, CRLF, commas, doubled quotes and multiline cells', () => {
  assert.deepEqual(parseCSV('\uFEFFName,Note\r\n"Last, First","A ""quote""\r\nand line"\r\n'), [
    ['Name', 'Note'], ['Last, First', 'A "quote"\r\nand line']
  ]);
});
test('malformed CSV quotes and unclosed fields fail', () => {
  assert.throws(() => parseCSV('a,"unclosed'), /unclosed/);
  assert.throws(() => parseCSV('"name"unexpected,1'), /Malformed/);
  assert.throws(() => parseCSV('na"me,1'), /Malformed/);
});
test('team header variants parse three-player teams', () => {
  assert.deepEqual(parseTeams('Team Name,Player 1,PLAYER2,Player3\r\nSynthetic Alpha,"Surname, Given",Player A2,Player A3'), [
    { name: 'Synthetic Alpha', players: ['Surname, Given', 'Player A2', 'Player A3'] }
  ]);
});
test('registration rejects duplicate teams, globally duplicated members and wrong team sizes', () => {
  assert.throws(() => parseTeams('Team,Player1,Player2,Player3\nAlpha,A1,A2,A3\nALPHA,B1,B2,B3'), /duplicate/);
  assert.throws(() => parseTeams('Team,Player1,Player2,Player3\nAlpha,"Test, Given",A2,A3\nBeta,Given Test,B2,B3'), /globally unique/);
  const state = emptyState(); state.teams = [{ name: 'Alpha', players: ['A1', 'A2'] }];
  assert.throws(() => validateState(state), /exactly 3/);
  assert.throws(() => parseTeams('Team,Player1,Player2,Player3\nAlpha,A1,A2,'), /exactly 3/);
});
test('Team 34 vacancy survives CSV and storage, scores only real cards and can be filled', () => {
  const state = emptyState();
  state.teams = parseTeams('Team,Player1,Player2,Player3\nTeam 34,Synthetic One,Synthetic Two,');
  state.rounds = [{ date: dateAt(0), name: 'Synthetic weekend', qualifying: true, canceled: false,
    cards: [{ player: 'Synthetic One', score: 20 }, { player: 'Synthetic Two', score: 25 }] }];
  const restored = parseJSON(JSON.stringify(state));
  assert.equal(league(restored).rows[0].scores[0].total, 45);
  assert.equal(league(restored).rows[0].scores[0].missed, 1);
  assert.equal(league(editTeam(restored, 'Team 34', { name: 'Team 34', players: ['Synthetic One', 'Synthetic Two', 'Synthetic Three'] })).rows[0].raw, 45);
  assert.throws(() => parseTeams('Team,Player1,Player2,Player3\nTeam 34,Synthetic One,,Synthetic Three'), /Player/);
  assert.throws(() => parseTeams('Team,Player1,Player2,Player3\nTeam 35,Synthetic One,Synthetic Two,'), /exactly 3/);
});
test('ambiguous duplicate roster names require explicit holds on both teams and never score twice', () => {
  const state = fixture([[50, 40]]);
  state.teams[0].players[0] = 'Synthetic Shared';
  state.teams[1].players[0] = 'Shared, Synthetic';
  state.teams.forEach(t => { t.heldPlayers = [t.players[0]]; });
  state.rounds[0].cards.push({ player: 'Synthetic Shared', score: 99 });
  validateState(state);
  assert.deepEqual(league(state).rows.map(r => r.raw), [25, 20]);
  assert.match(singles(state).rows[0].team, /Unassigned.*held/);
  const invalid = structuredClone(state); invalid.teams[1].heldPlayers = [];
  assert.throws(() => validateState(invalid), /duplicate/);
  const corrected = editTeam(state, state.teams[1].name, { ...state.teams[1], players: ['Synthetic Different', ...state.teams[1].players.slice(1)], heldPlayers: [] });
  const released = editTeam(corrected, state.teams[0].name, { ...state.teams[0], heldPlayers: [] });
  assert.equal(league(released).rows.find(r => r.team.name === state.teams[0].name).raw, 124);
  assert.deepEqual(released.rounds, state.rounds);
});
test('roster edits and CSV replacement preserve raw data, metadata and backward-compatible backups', () => {
  const state = fixture([[50]]);
  state.teams[0].notes = 'Eligibility pending committee confirmation';
  state.teams[0].heldPlayers = [state.teams[0].players[2]];
  const basic = parseTeams(`Team,Player1,Player2,Player3\n${state.teams[0].name},${state.teams[0].players.join(',')}`);
  assert.deepEqual(replaceTeams(state, basic), state);
  const columns = ['Team', 'Player1', 'Player2', 'Player3', 'Notes', 'Held Players'];
  const team = state.teams[0];
  const csv = [columns, [team.name, ...team.players, team.notes, team.heldPlayers.join('|')]].map(row => row.map(csvCell).join(',')).join('\n');
  assert.deepEqual(parseTeams(csv), state.teams);
  const edited = editTeam(state, team.name, { ...team, players: ['New Synthetic', ...team.players.slice(1)] });
  assert.deepEqual(edited.rounds, state.rounds);
  assert.deepEqual(edited.settings, state.settings);
  assert.equal(singles(edited).rows.find(r => r.player === team.players[0]).team, 'Unassigned');
  assert.throws(() => editTeam(state, team.name, { ...team, name: 'Renumbered' }), /unchanged/);
  const finalState = fixture([[50]], true);
  finalState.final = { date: null, cards: [finalCard(finalState.teams[0], 0)] };
  assert.throws(() => editTeam(finalState, finalState.teams[0].name, { ...finalState.teams[0], players: ['New Synthetic', ...finalState.teams[0].players.slice(1)] }), /not registered/);
  assert.equal(finalState.final.cards.length, 1);
});
test('team header-only imports are rejected, not treated as registration deletion', () => {
  assert.throws(() => parseTeams('Team Name,Player1,Player2,Player3\n'), /no teams/);
});
test('Handicap Master metadata and pts scores parse without score conversion', () => {
  const result = parseScores('Blainroe synthetic export\nPlayed on,08/11/2026\nPosition,Name,Score (Play H\'cap)\n1,"Test, Given",42 pts (+10)\n2,Player A2,0 pts (-1)');
  assert.equal(result.playedOn, '2026-11-08');
  assert.deepEqual(result.cards, [{ player: 'Test, Given', score: 42, handicap: 10 }, { player: 'Player A2', score: 0, handicap: -1 }]);
});
const aggregatedReport = [
  '"Synthetic Golf Club"',
  '"Printed: 9 November 2026"',
  '"Competition Result"',
  '"Aggregate result of the Competition played on Saturday 31 October 2026 and Sunday 1 November 2026 at Synthetic Club."',
  '"Aggregated Results - Net Scores"',
  '"Overall Position","","","Score (Play H\'cap)","","","Countback","","",""',
  '"Overall Winners",',
  '"1","Alpha, Synthetic ","","29 pts    (07)","","Overall Winner","","","",""',
  '"Division 1",',
  '"(Handicap Indexes up To 10.5)",',
  '"2","Beta, Synthetic ","","24 pts    (-01)","","","Last Nine Holes","","",""',
  '"-","NoReturn, Synthetic ","","No Return","","DQ: Rule 3.3b(2)","","","",""',
  '"Overall Position","","","Score (Play H\'cap)","","","Countback","","",""',
  '"Division 2",',
  '"(Handicap Indexes 10.6 to 15.5)",',
  '"3","Gamma, Synthetic ","","0 pts    (+03)","","","","","",""',
  '"-","DisqualifiedOne, Synthetic ","","21 pts    (12)","","DQ: Rule 3.3b(2)","","","",""',
  '"-","DisqualifiedTwo, Synthetic ","","12 pts    (10)","","DQ: Rule 3.3b(2)","","","",""',
  '"Number of Cards Processed = 6  [Division 1 = 2, Division 2 = 3]"',
  '"Competition Format:"',
  '"Singles, Stableford competition played over 12 holes per round."',
  '"Ties:"',
  '"Countback notes, not results."',
  '"Disqualifications:"',
  '"Rule","Description",""',
  '"3.3b(2)","Synthetic disqualification explanation.",""',
  '"Twos:"',
  '"There was 1 Two recorded:"',
  '"","Division","Hole",""',
  '"Alpha, Synthetic ","Division 1","15",""'
].join('\r\n');
test('aggregated net report handles unnamed player column, repeated sections, DQ and footers', () => {
  const result = parseScores('\uFEFF' + aggregatedReport);
  assert.equal(result.playedOn, '2026-10-31');
  assert.deepEqual(result.cards, [
    { player: 'Alpha, Synthetic', score: 29, handicap: 7 },
    { player: 'Beta, Synthetic', score: 24, handicap: -1 },
    { player: 'Gamma, Synthetic', score: 0, handicap: 3 }
  ]);
  assert.deepEqual(result.omitted, { noReturn: 1, disqualified: 2 });
});
const membershipReport = aggregatedReport.split('\r\n').flatMap(row =>
  /^"(?:\d+|-)","/.test(row) ? [row, `,"${row.startsWith('"2",') ? 'Wicklow' : 'Club Member'}",,,,,,,`] : [row]
).join('\r\n');
test('aggregated net report accepts attached Weekend 6 membership annotations without changing cards or exclusions', () => {
  assert.deepEqual(parseScores(membershipReport), parseScores(aggregatedReport));
  assert.throws(() => parseScores(membershipReport.replace('Processed = 6', 'Processed = 12')), /complete report/);
  assert.throws(() => parseScores(membershipReport.replace('29 pts    (07)', '29 strokes')), /explicit pts/);
  assert.throws(() => parseScores(membershipReport.replace('29 pts    (07)', '')), /explicit pts/);
  assert.throws(() => parseScores(membershipReport.replace('Beta, Synthetic', 'Alpha, Synthetic')), /duplicate/);
  assert.throws(() => parseScores(membershipReport.replace('"2","Beta,', '"-","Beta,')), /no explicit No Return or DQ/);
});
test('aggregated net report rejects unknown or malformed membership annotations', () => {
  const annotation = ',"Club Member",,,,,,,';
  for (const invalid of [
    ',"Unknown Club",,,,,,,',
    '"Club Member",,,,,,,,',
    ',,"Club Member",,,,,,',
    '"1","Club Member",,,,,,,',
    ',"Club Member",,"29 pts (07)",,,,,',
    ',"Club Member",,,,,,,,unexpected'
  ]) {
    assert.throws(() => parseScores(membershipReport.replace(annotation, invalid)), /Unexpected aggregated|explicit pts|complete report/, invalid);
  }
});
test('aggregated net report rejects membership annotations not directly attached to one result', () => {
  const annotation = ',"Club Member",,,,,,,';
  for (const source of [
    aggregatedReport.replace('"Overall Winners",', `${annotation}\r\n"Overall Winners",`),
    aggregatedReport.replace('"Division 1",', `"Division 1",\r\n${annotation}`),
    aggregatedReport.replace('"(Handicap Indexes up To 10.5)",', `"(Handicap Indexes up To 10.5)",\r\n${annotation}`),
    aggregatedReport.replace('"Division 1",', `"Overall Position","","","Score (Play H'cap)","","","Countback","","",""\r\n${annotation}\r\n"Division 1",`),
    membershipReport.replace(annotation, `${annotation}\r\n${annotation}`),
    membershipReport.replace('"Division 2",', `${annotation}\r\n"Division 2",`)
  ]) {
    assert.throws(() => parseScores(source), /Unexpected aggregated/);
  }
});
test('aggregated report refuses truncated records, malformed cards and unknown result rows', () => {
  assert.throws(() => parseScores(aggregatedReport.replace('Processed = 6', 'Processed = 7')), /complete report/);
  assert.throws(() => parseScores(aggregatedReport.replace('29 pts    (07)', '29 strokes')), /explicit pts/);
  assert.throws(() => parseScores(aggregatedReport.replace('29 pts    (07)', '')), /explicit pts/);
  assert.throws(() => parseScores(aggregatedReport.replace('"Overall Winners",', '"Unexpected result data",')), /Unexpected aggregated/);
  assert.throws(() => parseScores(aggregatedReport.replace('Aggregated Results - Net Scores', 'Aggregated Results - Gross Scores')), /Net Scores/);
});
test('aggregated report does not count duplicates or unexplained unranked numeric scores', () => {
  assert.throws(() => parseScores(aggregatedReport.replace('Beta, Synthetic', 'Alpha, Synthetic')), /duplicate/);
  assert.throws(() => parseScores(aggregatedReport.replace('"2","Beta,', '"-","Beta,')), /no explicit No Return or DQ/);
});
test('multiple played dates must be the same weekend and Printed dates never supply play dates', () => {
  assert.throws(() => parseScores(aggregatedReport.replace('Sunday 1 November', 'Sunday 8 November')), /different weekends/);
  assert.equal(parseScores('Printed Date: 2026-11-08\nPlayer,Score\nSynthetic Player,29').playedOn, null);
  assert.equal(parseScores('Played on,31/10/2026 and 01/11/2026\nPlayer,Score\nSynthetic Player,29').playedOn, '2026-10-31');
});
test('gross Competition Scorecards are rejected with the correct net report instruction', () => {
  const summary = ['Player(s)', '', ...Array.from({ length: 18 }, (_, i) => i + 1), 'Total', 'Page'].join(',');
  for (const source of [
    'Competition Scorecards\nHole by Hole scores returned in a synthetic competition\n' + summary + '\nSynthetic Player,,5,PU,-,NR',
    summary + '\nSynthetic Player,,5,PU,-,NR',
    'Competition Scorecard\nPlayer,Score\nSynthetic Player,72',
    'Hole by Hole scores returned\nPlayer,Score\nSynthetic Player,NR'
  ]) assert.throws(() => parseScores(source), /Use Competition Report \(Aggregated Net Result\) instead/);
});
test('mixed-upload classification recognizes gross exports without hiding unknown or malformed net results', () => {
  assert.equal(classifyScoreCSV('Competition Scorecards\nHole by Hole scores returned\nSynthetic Player,PU'), 'scorecards');
  assert.equal(classifyScoreCSV('Player(s),,1,18,Total\nSynthetic Player,,5,4,72'), 'scorecards');
  assert.equal(classifyScoreCSV(aggregatedReport), 'results');
  assert.equal(classifyScoreCSV('Player,Score\nSynthetic Player,strokes'), 'results');
  assert.equal(classifyScoreCSV('Competition Scorecards\nAggregated Results - Net Scores\nOverall Position,,,Score (Play H\'cap)'), 'results');
  assert.throws(() => classifyScoreCSV('Competition Scorecards\n"broken'), /unclosed/);
});
test('score alternatives accept zero and signed handicap metadata', () => {
  assert.deepEqual(parseScores('Player,Score,Handicap\nPlayer A1,0,+3\nPlayer A2,42,-2.5').cards,
    [{ player: 'Player A1', score: 0, handicap: 3 }, { player: 'Player A2', score: 42, handicap: -2.5 }]);
});
test('metadata dates are explicit, with no current-date fallback', () => {
  assert.equal(parseScores('Player,Score\nPlayer A1,42').playedOn, null);
  assert.equal(parseScores('Played on,7 November 2026\nName,Score\nPlayer A1,42').playedOn, '2026-11-07');
  assert.equal(parseScores('Date,2026-11-07\nName,Score\nPlayer A1,42').playedOn, '2026-11-07');
  assert.throws(() => parseScores('Played on,31/02/2026\nName,Score\nPlayer A1,42'), /Invalid date/);
});
test('explicit competition metadata supplies a round name but conflicting names do not', () => {
  const cards = '\nPlayed on,7 November 2026\nPlayer,Score\nSynthetic Player,29';
  assert.equal(parseScores('Competition Name,Synthetic Net Weekend' + cards).name, 'Synthetic Net Weekend');
  assert.equal(parseScores('Competition Result: Synthetic Net Weekend' + cards).name, 'Synthetic Net Weekend');
  assert.equal(parseScores('Competition Name,Synthetic One\nRound Name,Synthetic Two' + cards).name, undefined);
  assert.equal(parseScores('Synthetic Golf Club\nCompetition Result' + cards).name, undefined);
});
test('non-Stableford, missing and invalid scores are rejected', () => {
  for (const score of ['NR', '', '-1', '42 strokes', '42.5', 'Infinity', '301']) {
    assert.throws(() => parseScores(`Player,Score\nPlayer A1,${score}`), /score|Score/);
  }
  assert.throws(() => parseScores('Player,Score,Gross Strokes\nPlayer A1,42,72'), /Only net Stableford/);
  assert.throws(() => parseScores('Player,Medal\nPlayer A1,72'), /header not found/);
});
test('same player cannot have two cards in one parsed score file or saved weekend', () => {
  assert.throws(() => parseScores('Player,Score\n"Test, Given",42\nGiven Test,40'), /duplicate/);
  const state = fixture(); state.rounds[0].cards.push({ ...state.rounds[0].cards[0] });
  assert.throws(() => validateState(state), /duplicate/);
});
test('Sunday and Saturday map to one weekend; weekdays and invalid dates rejected', () => {
  assert.equal(weekendDate('2026-11-08'), '2026-11-07');
  assert.equal(weekendDate('2026-11-07'), '2026-11-07');
  assert.throws(() => weekendDate('2026-11-06'), /Saturday or Sunday/);
  assert.throws(() => weekendDate('2026-02-31'), /Invalid date/);
  assert.throws(() => weekendDate(''), /explicit ISO/);
});
test('scores before teams remain raw; late registrations recalculate standings', () => {
  let state = importRound(emptyState(), { date: dateAt(0), name: 'Synthetic', qualifying: true, canceled: false,
    cards: [{ player: 'Player A1', score: 42 }, { player: 'Player A2', score: 40 }] });
  assert.equal(league(state).rows.length, 0);
  state.teams = [{ name: 'Synthetic Alpha', players: ['Player A1', 'Player A2', 'Player A3'] }];
  validateState(state);
  assert.equal(league(state).rows[0].raw, 82);
  assert.equal(league(state).rows[0].scores[0].missed, 1);
});
test('singles ranks every submitted card before registration, preserves zero and shared competition ranks', () => {
  const state = emptyState();
  state.rounds = [{ date: dateAt(0), name: 'Synthetic singles', qualifying: true, canceled: false, cards: [
    { player: 'Synthetic Zebra', score: 30 }, { player: 'Synthetic Zero', score: 0 },
    { player: 'Synthetic Lower', score: 20 }, { player: 'Synthetic Alpha', score: 30 }
  ] }];
  const before = structuredClone(state);
  assert.deepEqual(singles(state).rows, [
    { player: 'Synthetic Alpha', score: 30, team: 'Unassigned', rank: 1 },
    { player: 'Synthetic Zebra', score: 30, team: 'Unassigned', rank: 1 },
    { player: 'Synthetic Lower', score: 20, team: 'Unassigned', rank: 3 },
    { player: 'Synthetic Zero', score: 0, team: 'Unassigned', rank: 4 }
  ]);
  assert.deepEqual(state, before);
  state.teams = [{ name: 'Synthetic Team', players: ['Alpha, Synthetic', 'Synthetic Zero', 'Synthetic Absent'] }];
  validateState(state);
  const rows = singles(state).rows;
  assert.equal(rows[0].team, 'Synthetic Team');
  assert.equal(rows[3].team, 'Synthetic Team');
  assert.equal(rows[1].team, 'Unassigned');
  assert.equal(rows.length, 4);
});
test('singles defaults to latest active weekend, respects selection and exposes canceled/excluded context', () => {
  const state = fixture([[70], [60], [50], [40]]);
  state.rounds[2].qualifying = false;
  state.rounds[3].canceled = true;
  const before = structuredClone(state);
  assert.equal(singles(state).round.date, dateAt(1));
  assert.equal(singles(state).status, 'Qualifying');
  assert.deepEqual(singles(state, dateAt(0)).rows.map(r => r.score), [35, 35, 0]);
  assert.equal(singles(state, dateAt(2)).status, 'Excluded / nonqualifying');
  const canceled = singles(state, dateAt(3));
  assert.equal(canceled.status, 'Canceled');
  assert.deepEqual(canceled.rows.map(r => r.score), [20, 20, 0]);
  assert.deepEqual(canceled.rounds.map(r => r.date), [dateAt(3), dateAt(2), dateAt(1), dateAt(0)]);
  assert.equal(singles(state, 'missing').round.date, dateAt(1));
  assert.deepEqual(state, before);
  state.rounds.forEach(r => { r.qualifying = false; });
  assert.equal(singles(state).round.date, dateAt(3));
  assert.equal(singles(state).status, 'Canceled');
  state.rounds = state.rounds.filter(r => r.date !== dateAt(3));
  assert.equal(singles(state, dateAt(3)).round.date, dateAt(2));
  assert.equal(singles(state).status, 'Excluded / nonqualifying');
});
test('singles has no invented results for empty imports or a weekend without cards', () => {
  assert.deepEqual(singles(emptyState()), { rounds: [], round: null, status: null, rows: [] });
  const state = fixture(); state.rounds[0].cards = [];
  assert.deepEqual(singles(state).rows, []);
  assert.equal(singles(state).round.date, dateAt(0));
});
test('singles ignores team discards and final scoring settings', () => {
  const state = fixture([[70], [60], [50]], true);
  const expected = singles(state, dateAt(0)).rows;
  assert.equal(league(state).discardCount, 2);
  assert.deepEqual(expected.map(r => r.score), [35, 35, 0]);
  state.settings.finalScoring = 'all3';
  state.settings.discardCount = 0;
  assert.deepEqual(singles(state, dateAt(0)).rows, expected);
});
test('multiple imports merge different players and identical cards only once', () => {
  const base = { date: dateAt(0), name: 'Synthetic', qualifying: true, canceled: false };
  let state = importRound(emptyState(), { ...base, cards: [{ player: 'Player A1', score: 40 }] });
  state = importRound(state, { ...base, date: '2026-11-08', cards: [{ player: 'PLAYER A1', score: 40 }, { player: 'Player A2', score: 41 }] });
  assert.equal(state.rounds.length, 1);
  assert.equal(state.rounds[0].cards.length, 2);
});
test('conflicting repeated cards require explicit full-weekend replacement, never silent duplicate', () => {
  const base = { date: dateAt(0), name: 'Synthetic', qualifying: true, canceled: false };
  const state = importRound(emptyState(), { ...base, cards: [{ player: 'Player A1', score: 40 }, { player: 'Player A2', score: 41 }] });
  const incoming = { ...base, cards: [{ player: 'Player A1', score: 42 }] };
  assert.throws(() => importRound(state, incoming), /Conflicting card/);
  const replaced = importRound(state, incoming, 'replace');
  assert.deepEqual(replaced.rounds[0].cards, incoming.cards);
  assert.equal(state.rounds[0].cards.length, 2);
});
test('merge requires matching metadata and rejects accidental date collisions in saved state', () => {
  const state = fixture();
  assert.throws(() => importRound(state, { ...state.rounds[0], name: 'Changed' }), /metadata differs/);
  assert.throws(() => importRound(state, state.rounds[0], 'append'), /merge or replace/);
  state.rounds.push(structuredClone(state.rounds[0]));
  assert.throws(() => validateState(state), /Duplicate weekend/);
});
test('best two distinct players count; all teams appear with absent weekend zeros', () => {
  const state = fixture([[70, null], [60, 65]]);
  const table = league(state);
  assert.equal(table.rows.length, 2);
  const missed = table.rows.find(r => r.team.name === state.teams[1].name);
  assert.equal(missed.raw, 65);
  assert.equal(missed.scores[0].total, 0);
  assert.equal(missed.scores[0].missed, 3);
  state.rounds[0].cards[2].score = 50;
  assert.equal(league(state).rows.find(r => r.team.name === state.teams[0].name).scores[0].total, 85);
  const cards = state.rounds[0].cards.slice(0, 3);
  [29, 24, 20].forEach((score, index) => { cards[index].score = score; });
  assert.equal(league(state).rows.find(r => r.team.name === state.teams[0].name).scores[0].total, 53);
  assert.deepEqual(state.rounds[0].cards.slice(0, 3).map(card => card.score), [29, 24, 20]);
  assert.equal(state.rounds[0].cards.length, 3);
});
test('ten-round aggregation is live with no discards and final retains best eight', () => {
  const state = fixture(Array.from({ length: 10 }, (_, i) => [50 + i, 40 + i]));
  let table = league(state);
  assert.equal(table.rows[0].raw, 545);
  assert.equal(table.rows[0].retained, 545);
  assert.equal(table.discardCount, 0);
  state.settings.complete = true;
  table = league(state);
  assert.equal(table.rows[0].retained, 444);
  assert.deepEqual(table.rows[0].discarded, [51, 50]);
  assert.equal(table.rows[0].scores.filter(s => s.discarded).length, 2);
});
test('short completed schedule clamps discards, retaining at least one weekend', () => {
  const state = fixture([[70, 60]], true);
  assert.equal(league(state).discardCount, 0);
  assert.equal(league(state).rows[0].retained, 70);
  state.rounds.push(round(1, [75, 65], state.teams));
  assert.equal(league(state).discardCount, 1);
  assert.equal(league(state).rows[0].retained, 75);
});
test('best discarded descending comparison distinguishes incorrect minimum comparison', () => {
  const state = fixture([[1, 4], [9, 6], [50, 50], [50, 50]], true);
  const result = league(state);
  assert.equal(result.rows[0].team.name, state.teams[0].name);
  assert.deepEqual(result.rows[0].discarded, [9, 1]);
  assert.deepEqual(result.rows[1].discarded, [6, 4]);
  assert.equal(result.rows[0].retained, 100);
  assert.equal(result.rows[1].retained, 100);
  assert.equal(result.rows[1].rank, 2);
});
test('discard tie comparison continues to second highest discarded score', () => {
  const state = fixture([[2, 1], [9, 9], [50, 50], [50, 50]], true);
  assert.equal(league(state).rows[0].team.name, state.teams[0].name);
});
test('unresolved equal scores share competition ranks, not false alphabetical winners', () => {
  const state = fixture([[70, 70, 60]]);
  const result = league(state);
  assert.deepEqual(result.rows.map(r => r.rank), [1, 1, 3]);
  assert.equal(result.firstUnresolved, true);
});
test('top 16 crossing tie prevents confirmed eligibility and final acceptance', () => {
  const state = fixture([Array.from({ length: 17 }, () => 70)], true);
  const result = league(state);
  assert.equal(result.cutoffUnresolved, true);
  assert.deepEqual(result.eligible, []);
  assert.throws(() => validateFinal(state, { date: null, cards: [] }), /cutoff/);
});
test('tie entirely within top 16 does not block cutoff; fewer teams all eligible', () => {
  const state = fixture([[70, 70, 60]], true);
  assert.equal(league(state).eligible.length, 3);
  assert.equal(league(state).cutoffUnresolved, false);
  const larger = fixture([Array.from({ length: 17 }, (_, i) => i < 2 ? 100 : 100 - i)], true);
  assert.equal(league(larger).eligible.length, 16);
  assert.equal(league(larger).cutoffUnresolved, false);
});
test('weather canceled and excluded weekends leave the common schedule entirely', () => {
  const state = fixture([[70, 60], [75, 65], [80, 70]]);
  state.rounds[1].canceled = true; state.rounds[2].qualifying = false;
  state.settings.maxRounds = 1; state.settings.discardCount = 0;
  validateState(state);
  assert.equal(league(state).rounds.length, 1);
  assert.deepEqual(league(state).rows.map(r => r.raw), [70, 60]);
  assert.equal(state.rounds[1].cards.length, 6);
});
test('settings reject invalid ranges, booleans, modes, excess qualifiers and empty completion', () => {
  for (const change of [
    { maxRounds: 0 }, { maxRounds: 53 }, { maxRounds: 2.5 }, { discardCount: -1 },
    { discardCount: 10 }, { discardCount: 0.5 }, { complete: 'true' }, { finalScoring: 'unknown' }
  ]) {
    const state = emptyState(); Object.assign(state.settings, change);
    assert.throws(() => validateState(state));
  }
  assert.throws(() => fixture(Array.from({ length: 11 }, () => [70, 60])), /above the configured maximum/);
});
test('excess active qualifiers are rejected instead of silently truncated', () => {
  const state = fixture(Array.from({ length: 10 }, () => [70, 60]));
  assert.throws(() => importRound(state, round(10, [70, 60], state.teams)), /above the configured maximum/);
  const empty = emptyState(); empty.settings.complete = true;
  assert.throws(() => validateState(empty), /at least one active/);
});
test('JSON restore rejects bad JSON, versions, unknown fields and malformed state', () => {
  assert.throws(() => parseJSON('{bad'), /Invalid JSON/);
  assert.throws(() => parseJSON('{"version":2}'), /Unsupported/);
  const state = emptyState(); state.privateEmail = 'not-permitted';
  assert.throws(() => parseJSON(JSON.stringify(state)), /unsupported field/);
  const malformed = emptyState(); delete malformed.final;
  assert.throws(() => validateState(malformed), /Final blocked|Final:/);
  assert.deepEqual(parseJSON('\uFEFF' + JSON.stringify(emptyState())), emptyState());
});
test('CSV and JSON reject oversized input', () => {
  assert.throws(() => parseCSV('a'.repeat(MAX_BYTES + 1)), /2 MB/);
  assert.throws(() => parseJSON(' '.repeat(MAX_BYTES + 1)), /2 MB/);
});
test('combined draft cannot grow beyond its own restorable backup size', () => {
  const state = emptyState();
  const cards = Array.from({ length: 5000 }, (_, i) => ({ player: `Player ${i} ${'x'.repeat(140)}`, score: 40 }));
  state.rounds = [0, 1, 2].map(i => ({ date: dateAt(i), name: 'Synthetic large export', qualifying: false, canceled: false, cards }));
  assert.throws(() => validateState(state), /Combined state exceeds/);
});
test('final blocked before qualification complete; no carryover in final', () => {
  const state = fixture([[70, 60]]);
  assert.throws(() => validateFinal(state, { date: null, cards: [] }), /complete qualification/);
  state.settings.complete = true;
  state.final = { date: null, cards: state.teams[1].players.map((_, i) => finalCard(state.teams[1], i, 40)) };
  validateState(state);
  const result = finalTable(state);
  assert.equal(result[0].team.name, state.teams[1].name);
  assert.equal(result[0].total, 80);
  assert.equal(result[1].rank, null);
});
test('final team total setting changes best2 versus all3, countback always uses all3', () => {
  const state = fixture([[70, 60]], true);
  state.final = { date: null, cards: [
    ...[40, 40, 1].map((n, i) => finalCard(state.teams[0], i, n, Math.min(n, 20))),
    ...[39, 39, 39].map((n, i) => finalCard(state.teams[1], i, n, 20))
  ] };
  validateState(state);
  let result = finalTable(state);
  assert.equal(result[0].team.name, state.teams[0].name);
  assert.equal(result[0].total, 80);
  assert.equal(result[0].countback[0], 41);
  state.settings.finalScoring = 'all3';
  result = finalTable(state);
  assert.equal(result[0].team.name, state.teams[1].name);
  assert.equal(result[0].total, 117);
});
test('final countback includes the third card even if it is not in best2 total', () => {
  const state = fixture([[70, 60]], true);
  state.final = { date: null, cards: [
    ...[40, 40, 10].map((n, i) => finalCard(state.teams[0], i, n, i === 2 ? 10 : 9)),
    ...[40, 40, 9].map((n, i) => finalCard(state.teams[1], i, n, i === 2 ? 0 : 9))
  ] };
  validateState(state);
  const result = finalTable(state);
  assert.equal(result[0].total, result[1].total);
  assert.deepEqual(result.map(r => r.countback[0]), [28, 18]);
  assert.equal(result[0].team.name, state.teams[0].name);
});
test('final countback proceeds through back6, back3 and back1 then shares unresolved rank', () => {
  for (const field of ['back6', 'back3', 'back1']) {
    const state = fixture([[70, 60]], true);
    state.final = { date: null, cards: state.teams.flatMap(t => t.players.map((_, i) => finalCard(t, i))) };
    state.final.cards[3][field] -= 1;
    validateState(state);
    assert.deepEqual(finalTable(state).map(r => r.rank), [1, 2]);
    state.final.cards[3][field] += 1;
    assert.deepEqual(finalTable(state).map(r => r.rank), [1, 1]);
  }
});
test('final requires all3 for ranking and validates membership, eligibility and unique cards', () => {
  const state = fixture([[70, 60]], true);
  const card = finalCard(state.teams[0], 0);
  state.final = { date: null, cards: [card, finalCard(state.teams[0], 1)] };
  validateState(state);
  assert.equal(finalTable(state)[0].rank, null);
  assert.throws(() => validateFinal(state, { date: null, cards: [card, { ...card }] }), /duplicate/);
  assert.throws(() => validateFinal(state, { date: null, cards: [{ ...card, player: state.teams[1].players[0] }] }), /not registered/);
  assert.throws(() => validateFinal(state, { date: null, cards: [{ ...card, team: 'Unknown' }] }), /not an eligible/);
  const larger = fixture([Array.from({ length: 17 }, (_, i) => 100 - i)], true);
  assert.throws(() => validateFinal(larger, { date: null, cards: [finalCard(larger.teams[16], 0)] }), /not an eligible/);
});
test('final validates finite nonnegative monotonic countback, total and explicit dates', () => {
  const state = fixture([[70, 60]], true), card = finalCard(state.teams[0], 0);
  for (const change of [{ back9: 41 }, { back6: 21 }, { back3: 13 }, { back1: 7 }, { back9: -1 }, { back9: Infinity }, { back9: NaN }, { total: 40.5 }]) {
    assert.throws(() => validateFinal(state, { date: null, cards: [{ ...card, ...change }] }));
  }
  assert.throws(() => validateFinal(state, { date: '2026-02-31', cards: [card] }), /Invalid date/);
});
test('final CSV supports registration canonicalization and rejects blank template scores', () => {
  const state = fixture([[70, 60]], true), t = state.teams[0];
  const source = `Team,Player,Total,Back9,Back6,Back3,Back1\n${t.name.toUpperCase()},${t.players[0].toLowerCase()},40,20,12,6,2`;
  assert.equal(parseFinal(source, state).cards[0].total, 40);
  assert.equal(parseFinal(source, state).date, null);
  assert.throws(() => parseFinal(`Team,Player,Total,Back9,Back6,Back3,Back1\n${t.name},${t.players[0]},,,,,`, state), /not a blank/);
});
test('changing qualification cannot retain final cards that become ineligible', () => {
  const state = fixture([[70, 60]], true);
  state.final = { date: null, cards: [finalCard(state.teams[0], 0)] };
  state.settings.complete = false;
  assert.throws(() => validateState(state), /Final blocked/);
});
test('safe HTML report escapes malicious names and never executes imported markup', () => {
  const state = fixture();
  state.teams[0].name = '<img src=x onerror=alert(1)>';
  state.teams[0].players[0] = '<script>alert(1)</script>';
  const report = reportHTML(state, '<script>draft</script>');
  assert.ok(report.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(report.includes('&lt;script&gt;'));
  assert.ok(!report.includes('<script>'));
  assert.ok(report.includes("default-src 'none'"));
  assert.ok(report.includes('Provisional'));
});
test('localStorage round trip persists drafts across reload', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const state = fixture();
  assert.equal(saveDraft(storage, state), null);
  assert.deepEqual(readDraft(storage).state, state);
  assert.ok(values.has(STORAGE_KEY));
});
test('corrupt and denied storage return actionable errors without overwriting data', () => {
  let writes = 0;
  const storage = { getItem: () => '{bad', setItem: () => { writes++; } };
  const result = readDraft(storage);
  assert.equal(result.state, null);
  assert.match(result.error, /not overwritten/);
  assert.equal(writes, 0);
  assert.match(readDraft(null).error, /could not be read/);
});
test('quota handling preserves the in-memory draft and explicitly warns about reload loss', () => {
  const state = fixture();
  const error = saveDraft({ setItem() { throw new Error('QuotaExceededError'); } }, state);
  assert.match(error, /only in memory/);
  assert.match(error, /not survive reload/);
  assert.equal(state.teams.length, 2);
});
test('publication helper requires explicit input and refuses invalid files without changing publication', async () => {
  const publishedURL = new URL('../data/published.json', import.meta.url);
  const before = await readFile(publishedURL, 'utf8');
  const script = new URL('../tools/publish.mjs', import.meta.url);
  const { fileURLToPath } = await import('node:url');
  const noInput = spawnSync(process.execPath, [fileURLToPath(script)], { encoding: 'utf8' });
  assert.equal(noInput.status, 1);
  assert.match(noInput.stderr, /explicit/);
  const invalid = spawnSync(process.execPath, [fileURLToPath(script), fileURLToPath(new URL('../package.json', import.meta.url))], { encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Publication refused/);
  assert.equal(await readFile(publishedURL, 'utf8'), before);
});
