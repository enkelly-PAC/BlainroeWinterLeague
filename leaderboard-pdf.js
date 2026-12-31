import { canonical, cumulativeSingles, isHeld, league, leagueMovement, playerKey, validateState } from './core.js?v=20261231-1';
import { teamLabel, weekendCards } from './leaderboard-layout.js';

const green = '#1a5e1a', pale = '#edf5ed', ink = '#1a2e1a';
const title = "Men's Winter League 2026/2027";
const groupSize = 3;
// Six compact weekend totals leave room for the team and player names.
const standingsGroupSize = 6;
const singlesGroupSize = 4;
const formats = { standings: 'Member standings', latest: 'Latest weekend results', detail: 'Full detail' };
const text = value => String(value).replace(/[\u2013\u2014]/gu, ':');
const dateLabel = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
});
// Soft breaks prevent a long unspaced name forcing a whole table beyond the page.
const cell = (value, extra = {}) => ({ text: text(value).replace(/(\S{16})(?=\S)/gu, '$1\u200b'), ...extra });
const heading = value => cell(value, { bold: true, color: 'white', fillColor: green });
const pdfPlayerName = player => canonical(player) === canonical("Michael Anthony O'Neill") ? "M.A. O'Neill" : player;
const pdfTeamLabel = team => teamLabel({ ...team, players: team.players.map(pdfPlayerName) });
const layout = {
  hLineWidth: () => 0.4, vLineWidth: () => 0,
  hLineColor: () => '#d8e6d8',
  fillColor: row => row > 0 && row % 2 === 0 ? '#f5f8f5' : null,
  paddingLeft: () => 3, paddingRight: () => 3,
  paddingTop: () => 1, paddingBottom: () => 1
};
function table(headers, rows, widths, headerRows = 1) {
  return {
    table: { headerRows, keepWithHeaderRows: 1, dontBreakRows: true,
      widths, body: [...headers, ...rows] },
    layout
  };
}
// Use the same engine and active-player rule as the visible team leaderboard.
export function leaderboardPDFModel(state, { mode = 'published', saved = true, format = 'detail', audience = 'review', worstTwoPreview = false } = {}) {
  validateState(state);
  if (!state.teams.length) throw new Error('Register a team before exporting the leaderboard.');
  if (!['published', 'draft'].includes(mode)) throw new Error('Unknown leaderboard source.');
  if (!Object.hasOwn(formats, format)) throw new Error('Unknown PDF format.');
  if (!['review', 'members'].includes(audience)) throw new Error('Unknown PDF audience.');
  if (worstTwoPreview) format = 'detail';
  const result = league(state, { worstTwoPreview });
  const active = new Set(state.teams.flatMap(team =>
    team.players.filter(player => !isHeld(team, player)).map(canonical)));
  const hasResults = result.rounds.some(round => round.cards.some(card => active.has(playerKey(card.player, state.identityBindings))));
  if (audience === 'members' && !hasResults) throw new Error('Member PDF needs qualifying results matched to a team.');
  const through = result.rounds.filter(round => round.cards.length).at(-1)?.date || null;
  const rounds = worstTwoPreview ? result.rounds : [...state.rounds].sort((a, b) => a.date.localeCompare(b.date));
  const source = mode === 'published' ? 'PUBLISHED' : saved ? 'DRAFT: saved on this device, not published' : 'DRAFT: not saved, not published';
  const status = `${source} | ${worstTwoPreview ? 'PROVISIONAL worst-two preview: view only, no qualification implied' : state.settings.complete ? 'Qualification complete' : 'Provisional: qualification in progress'}`;
  const unmatched = rounds.reduce((count, round) =>
    count + round.cards.filter(card => !active.has(playerKey(card.player, state.identityBindings))).length, 0);
  const sourceName = mode === 'draft' ? 'draft' : 'published';
  const latest = rounds.at(-1) || null;
  if (audience === 'members' && format === 'latest' && (!latest?.cards.length || latest.canceled || !latest.qualifying))
    throw new Error('Latest weekend has no active results for a member PDF.');
  const filename = `blainroe-winter-league-2026-2027-${sourceName}-${worstTwoPreview ? 'worst-two-preview-' : ''}${format === 'detail' ? '' : `${format}-`}${format === 'latest' ? latest?.date || 'awaiting-results' : hasResults ? through : 'awaiting-results'}.pdf`;
  return { result, rounds, hasResults, through, status, unmatched, filename, format, latest, audience, worstTwoPreview,
    identityBindings: state.identityBindings || [], integrated: audience === 'members' && format === 'detail' };
}

function weekendTotal(row, round, hasResults) {
  const score = row.scores?.find(entry => entry.date === round.date);
  const total = round.canceled ? 'C' : !round.qualifying ? 'X' :
    hasResults && score ? `${score.total}${score.discarded ? ' D' : ''}` : 'Awaiting\nmatch';
  return cell(total, { bold: true, alignment: 'center',
    color: score?.discarded ? '#805500' : green, fillColor: pale });
}
function standingsTables(rows, model) {
  const { rounds, hasResults } = model;
  const members = model.audience === 'members';
  const content = [];
  for (let start = 0; start < Math.max(1, rounds.length); start += standingsGroupSize) {
    const group = rounds.slice(start, start + standingsGroupSize);
    const headers = [...(hasResults ? ['Rank'] : []), ...(members ? ['Team (players)'] : ['Team', 'Player 1', 'Player 2', 'Player 3']),
      ...group.map(round => `${dateLabel(round.date).replace(/ (\d{4})$/u, '\n$1')}\n${round.canceled ? 'CANCELLED' : round.qualifying ? 'Team total' : 'EXCLUDED'}`),
      ...(hasResults ? ['Season\npoints'] : [])];
    content.push({ ...table([headers.map((label, index) => ({
      ...heading(label), ...(hasResults && index === 0 || index >= (members ? hasResults ? 2 : 1 : hasResults ? 5 : 4) ? { alignment: 'center' } : {})
    }))], rows.map(row => [
      ...(hasResults ? [cell(row.rank, { bold: true, alignment: 'center' })] : []),
      ...(members ? [cell(pdfTeamLabel(row.team))] : [cell(row.team.name, { bold: true }),
        ...[0, 1, 2].map(index => cell(pdfPlayerName(row.team.players[index] || 'Vacant')))]),
      ...group.map(round => weekendTotal(row, round, hasResults)),
      ...(hasResults ? [cell(row.retained, { bold: true, alignment: 'center', color: green, fillColor: pale })] : [])
    ]), [...(hasResults ? [22] : []), ...(members ? ['*'] : [44, '*', '*', '*']),
      ...group.map(() => 56), ...(hasResults ? [44] : [])]),
    ...(start ? { pageBreak: 'before' } : {}) });
  }
  return content;
}
function latestTable(rows, model) {
  const round = model.latest;
  const members = model.audience === 'members';
  if (!round) return [{ text: 'No imported weekend is available. Awaiting results.' }];
  return [
    { text: `Latest weekend results: ${dateLabel(round.date)}${round.canceled ? ' (CANCELLED)' :
      round.qualifying ? '' : ' (EXCLUDED)'}`,
    bold: true, color: green, margin: [0, 0, 0, 7] },
    table([[...(members ? ['Team (players)'] : ['Team', 'Player 1', 'Player 2', 'Player 3']), 'P1', 'P2', 'P3', 'Team total'].map((label, index) => ({
      ...heading(label), ...(index >= (members ? 1 : 4) ? { alignment: 'center' } : {})
    }))],
      rows.map(row => [
        ...(members ? [cell(pdfTeamLabel(row.team))] : [cell(row.team.name, { bold: true }),
          ...[0, 1, 2].map(index => cell(pdfPlayerName(row.team.players[index] || 'Vacant')))]),
        ...weekendCards(row.team, round, model.identityBindings).map(card => cell(model.audience === 'members' && card.held ? 'NA' : card.text, {
          alignment: 'center', bold: card.counting, color: card.counting ? green : '#687568',
          ...(card.counting ? { fillColor: pale } : {})
        })),
        weekendTotal(row, round, model.hasResults)
      ]), members ? ['*', 55, 55, 55, 70] : [70, 110, 110, 110, 55, 55, 55, 70])
  ];
}

function integratedTables(state, rows, model) {
  const a3 = model.rounds.length > 3, capacity = a3 ? 10 : 3;
  const pageWidth = a3 ? 1190.55 : 841.89;
  const movement = new Map((model.worstTwoPreview ? [] : leagueMovement(state, model.result).rows).map(row => [row.team, row.places]));
  const boundaryRank = model.result.cutoffUnresolved ? rows[15].rank : null;
  const zone = row => row.rank === boundaryRank ? 'tied' : row.rank <= 16 ? 'top' : 'outside';
  const content = [];
  for (let start = 0; start < model.rounds.length; start += capacity) {
    const group = model.rounds.slice(start, start + capacity);
    const columns = 6 + group.length * 4;
    const availableWidth = pageWidth - 40 - 40 - 34 - 44 - columns * 2 - (group.length + 1) * 0.8;
    // A3 names stay compact; only dense weekend grids need narrower score columns.
    const nameWidth = a3 ? 100 : (availableWidth - group.length * 87) / 3;
    const scoreScale = a3 ? Math.min(1, (availableWidth - nameWidth * 3) / (group.length * 87)) : 1;
    const scoreWidths = [20, 20, 20, 27].map(width => width * scoreScale);
    const headers = [
      [...Array.from({ length: 6 }, () => heading('')),
        ...group.flatMap((round, index) => [{
          ...heading(`Round ${start + index + 1}\n${dateLabel(round.date).replace(/ \d{4}$/u, '')}${round.canceled ? ' (C)' : round.qualifying ? '' : ' (X)'}`),
          colSpan: 4, alignment: 'center'
        }, {}, {}, {}])],
      [...['Pos.', 'Team', 'Player 1', 'Player 2', 'Player 3', 'Overall'].map(heading),
        ...group.flatMap(() => ['P1', 'P2', 'P3', 'Team'].map(label => ({ ...heading(label), alignment: 'center' })))]
    ];
    const grid = table(headers, rows.map(row => {
      const places = movement.get(row.team.name);
      const marker = zone(row) === 'tied' ? '?' : zone(row) === 'top' ? '*' : '';
      const change = places === null ? 'New' : places === 0 ? '=' : `${places > 0 ? '+' : '-'}${Math.abs(places)}`;
      return [
        cell(`${row.rank}${marker}${model.worstTwoPreview ? '' : ` ${change}`}`, { bold: true, alignment: 'center' }),
        cell(row.team.name, { bold: true }),
        ...[0, 1, 2].map(index => cell(pdfPlayerName(row.team.players[index] || 'Vacant'))),
        cell(row.retained, { bold: true, alignment: 'center', color: green, fillColor: pale }),
        ...group.flatMap(round => [
          ...weekendCards(row.team, round, model.identityBindings).map(card => cell(card.held ? 'NA' : card.text, {
            alignment: 'center', bold: card.counting, color: card.counting ? green : '#687568'
          })),
          weekendTotal(row, round, true)
        ])
      ];
    }), [40, 34, nameWidth, nameWidth, nameWidth, 44, ...group.flatMap(() => scoreWidths)], 2);
    const cutoff = rows.findIndex(row => zone(row) === 'outside');
    grid.layout = {
      ...layout, paddingLeft: () => 1, paddingRight: () => 1, paddingTop: () => 0.2, paddingBottom: () => 0.2,
      hLineWidth: index => cutoff > 0 && index === cutoff + 2 ? 1.2 : 0.3,
      vLineWidth: column => column >= 6 && (column - 6) % 4 === 0 ? 0.8 : 0,
      vLineColor: () => green,
      fillColor: index => index < 2 ? green : zone(rows[index - 2]) === 'tied' ? '#fff5de' :
        zone(rows[index - 2]) === 'top' ? '#f0f7f0' : index % 2 ? '#f5f8f5' : null
    };
    if (start) grid.pageBreak = 'before';
    content.push(grid);
  }
  return content;
}

export function leaderboardPDFDocument(state, context = {}, logo) {
  const model = leaderboardPDFModel(state, context);
  const { rounds, hasResults, format } = model;
  const content = [];
  const rows = hasResults ? model.result.rows : state.teams.map(team => ({ team }));
  if (model.integrated) content.push(...integratedTables(state, rows, model));
  else if (format === 'standings') content.push(...standingsTables(rows, model));
  else if (format === 'latest') content.push(...latestTable(rows, model));
  // Repeat the full named grid for bounded weekend groups, never anonymous detail.
  else for (let start = 0; start < Math.max(1, rounds.length); start += model.audience === 'members' ? 2 : groupSize) {
    const group = rounds.slice(start, start + (model.audience === 'members' ? 2 : groupSize));
    const members = model.audience === 'members';
    const labels = [...(hasResults ? [members ? 'Pos.' : 'Rank'] : []), 'Team', 'Player 1', 'Player 2', 'Player 3'];
    const identityHeaders = labels.map((label, index) => ({
      ...heading(label), ...(hasResults && index === 0 ? { alignment: 'center' } : {})
    }));
    const seasonHeader = { ...heading(members ? 'Combined' : 'Season points'), alignment: 'center', noWrap: true };
    if (hasResults && members) identityHeaders.push(seasonHeader);
    if (hasResults && members) labels.push('Combined');
    const headers = [group.length ? labels.map(() => heading('')) : identityHeaders];
    if (group.length) {
      for (const round of group) {
        headers[0].push({ ...heading(`${dateLabel(round.date)}\n${text(round.name)}\n${round.canceled ? 'CANCELLED (C)' : round.qualifying ? 'Qualifying' : 'EXCLUDED (X)'}`), colSpan: 4, alignment: 'center' }, {}, {}, {});
      }
    }
    if (hasResults && !members) headers[0].push(group.length ? heading('') : seasonHeader);
    if (group.length) headers.push([
      ...identityHeaders,
      ...group.flatMap(() => ['P1', 'P2', 'P3', 'Team'].map(label => ({ ...heading(label), alignment: 'center' }))),
      ...(hasResults && !members ? [seasonHeader] : [])
    ]);
    const gridRows = rows.map(row => [
      ...(hasResults ? [cell(row.rank, { bold: true, alignment: 'center' })] : []),
      cell(row.team.name, { bold: true }),
      ...[0, 1, 2].map(index => cell(pdfPlayerName(row.team.players[index] || 'Vacant'))),
      ...(hasResults && members ? [cell(row.retained, { bold: true, alignment: 'center', color: green, fillColor: pale })] : []),
      ...group.flatMap(round => {
        return [
          ...weekendCards(row.team, round, model.identityBindings).map(card => cell(model.audience === 'members' && card.held ? 'NA' : card.text, {
            alignment: 'center', bold: card.counting, color: card.counting ? green : '#687568'
          })),
          weekendTotal(row, round, hasResults)
        ];
      }),
      ...(hasResults && !members ? [cell(row.retained, { bold: true, alignment: 'center', color: green, fillColor: pale })] : [])
    ]);
    const nameWidth = group.length <= 1 ? 120 : group.length === 2 ? 92 : 76;
    const grid = table(headers, gridRows, [
      ...(hasResults ? [22] : []), 44, ...[0, 1, 2].map(() => group.length ? nameWidth : '*'),
      ...(hasResults && members ? [52] : []),
      ...group.flatMap(() => ['*', '*', '*', '*']), ...(hasResults && !members ? [64] : [])
    ], group.length ? 2 : 1);
    grid.layout = { ...layout,
      vLineWidth: column => group.length && column >= labels.length &&
        (column - labels.length) % 4 === 0 ? 0.5 : 0,
      vLineColor: () => '#d8e6d8'
    };
    if (start) grid.pageBreak = 'before';
    content.push(grid);
  }
  return pdfDocumentFrame(state, context, logo, model, content);
}
function pdfDocumentFrame(state, context, logo, model, content) {
  const { through, status, format, hasResults } = model;
  const compact = model.integrated === true;
  const throughLabel = through ? `Qualifying results through weekend of ${dateLabel(through)}` : 'Awaiting qualifying results';
  const generated = (context.generatedAt || new Date()).toLocaleString('en-GB', { timeZone: 'Europe/Dublin', hour12: false });
  return {
    info: { title: `Blainroe ${title}: ${model.worstTwoPreview ? 'PROVISIONAL worst-two preview: ' : ''}${formats[format]}: ${hasResults ? 'Team leaderboard' : 'Awaiting results'}`,
      author: 'Blainroe Golf Club', subject: `${model.audience === 'members' ? throughLabel : `${status}. ${throughLabel}`}. Sponsored by Spirit Ford Wicklow.` },
    pageSize: compact && model.rounds.length > 3 ? 'A3' : 'A4', pageOrientation: 'landscape',
    pageMargins: compact ? [20, model.worstTwoPreview ? 72 : 52, 20, model.worstTwoPreview ? 40 : 30] : [30, model.worstTwoPreview ? 110 : 80, 30, 39],
    defaultStyle: { font: 'Roboto', fontSize: compact ? 7.6 : 9, color: ink, lineHeight: compact ? 1 : 1.12 },
    header: () => ({
      margin: compact ? [20, 8, 20, 0] : [30, 16, 30, 0],
      stack: [{
        columnGap: compact ? 14 : 28,
        columns: [
          ...(logo ? [{ image: logo, width: compact ? 56 : 82 }] : []),
          { width: '*', stack: [
            { text: 'BLAINROE GOLF CLUB', fontSize: compact ? 9 : 10, bold: true, color: green },
            { text: title, fontSize: compact ? 14 : 20, bold: true, color: green, margin: compact ? [0, 0, 0, 0] : [0, 2, 0, 2] },
            { text: 'Proudly sponsored by Spirit Ford Wicklow', fontSize: compact ? 8 : 10 },
            ...(model.worstTwoPreview ? [
              { text: status, bold: true, fontSize: 8 },
              { text: `${model.result.discardCount} lowest team weekend total(s) omitted (D); ${model.result.rounds.length - model.result.discardCount} retained. Official results unchanged.`, fontSize: 8 }
            ] : [])
          ] }
        ]
      }]
    }),
    footer: (page, pages) => ({
      ...(compact ? { stack: [
        { text: model.worstTwoPreview
          ? 'PROVISIONAL worst-two preview. Overall: retained points. D: omitted weekend. Weekly rank movement hidden.'
          : `Bold: counting cards. NA: no card/held. 0: submitted zero. Overall: all qualifying rounds. + / -: places gained/lost; = unchanged; New: no prior rank.`,
          fontSize: 6.5 },
        { text: `${model.worstTwoPreview ? '* Provisional preview top 16 only; no qualification implied' : state.settings.complete ? '* Top 16 after qualification' : '* Provisional top 16; qualification not yet complete'}. ? Tied at cutoff: committee resolution required.${model.result.cutoffUnresolved ? ' No confirmed qualifiers.' : ''} C/X: cancelled/excluded. D: discarded.`,
          fontSize: 6.5 },
        { columns: [{ text: 'Blainroe Golf Club | Spirit Ford Wicklow', fontSize: 7, width: '*' },
          { text: `Page ${page} of ${pages}`, fontSize: 7, width: 'auto' }] }
      ], margin: [20, 4, 20, 0] } : {
      columns: [
        { text: model.audience === 'members' ? 'Blainroe Golf Club | Spirit Ford Wicklow' : `Blainroe Golf Club | Generated ${generated} (Ireland)`, width: '*', fontSize: 7.5 },
        { text: `${model.worstTwoPreview ? 'PROVISIONAL worst-two preview | ' : model.audience === 'members' ? '' : `${context.mode === 'draft' ? 'DRAFT' : 'PUBLISHED'} | ${!state.settings.complete ? 'Provisional | ' : ''}`}Page ${page} of ${pages}`, width: 'auto', fontSize: 8, bold: true, color: green }
      ], margin: [30, 12, 30, 0] })
    }),
    content
  };
}
export function singlesPDFModel(state, { mode = 'published', saved = true, selectedDate = null } = {}) {
  validateState(state);
  if (!['published', 'draft'].includes(mode)) throw new Error('Unknown leaderboard source.');
  if (selectedDate) throw new Error('Singles PDF exports cumulative active qualifying results. Historical weekends are review only.');
  const result = cumulativeSingles(state);
  if (!result.rows.length) throw new Error('Singles PDF needs active qualifying cards.');
  const through = result.rounds.filter(round => round.cards.length).at(-1).date;
  return { result, through, hasResults: true, format: 'detail', audience: mode === 'published' ? 'members' : 'review',
    status: mode === 'published' ? 'PUBLISHED' : saved ? 'DRAFT: saved on this device, not published' : 'DRAFT: not saved, not published',
    filename: `blainroe-singles-${mode === 'draft' ? 'draft-' : ''}cumulative-${through}.pdf` };
}
export function singlesPDFDocument(state, context = {}, logo) {
  const model = singlesPDFModel(state, context);
  const { rounds, rows } = model.result;
  const content = [];
  for (let start = 0; start < rounds.length; start += singlesGroupSize) {
    const group = rounds.slice(start, start + singlesGroupSize);
    content.push({ text: 'Cumulative Singles: all accepted active qualifying cards', bold: true, color: green,
      margin: [0, 0, 0, 7], ...(start ? { pageBreak: 'before' } : {}) });
    content.push(table([['Pos.', 'Player', ...group.map(round => dateLabel(round.date)), 'Overall total'].map(heading)],
      rows.map(row => [cell(row.rank), cell(row.player), ...group.map(round => cell(row.scores[round.date] ?? 'NA', { alignment: 'center' })),
        cell(row.total, { alignment: 'center', bold: true, color: green })]),
      [30, '*', ...group.map(() => group.length === 4 ? 65 : 75), 70]));
  }
  const definition = pdfDocumentFrame(state, context, logo, model, content);
  definition.info.title = `Blainroe ${title}: Cumulative Singles`;
  definition.pageOrientation = 'portrait';
  return definition;
}

let library;
function loadScript(path) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL(path, import.meta.url).href;
    script.onload = resolve;
    script.onerror = () => { script.remove(); reject(new Error('PDF tools could not load. Refresh the page and try again.')); };
    document.head.append(script);
  });
}
async function pdfTools() {
  if (!library) library = (async () => {
    await loadScript('./vendor/pdfmake.min.js');
    await loadScript('./vendor/vfs_fonts.js');
    return window.pdfMake;
  })().catch(error => { library = null; throw error; });
  return library;
}
export async function createLeaderboardPDF(state, context) {
  const model = leaderboardPDFModel(state, context);
  return createPDF(state, context, model, leaderboardPDFDocument);
}
export async function createSinglesPDF(state, context) {
  const model = singlesPDFModel(state, context);
  return createPDF(state, context, model, singlesPDFDocument);
}
async function createPDF(state, context, model, documentDefinition) {
  const pdfMake = await pdfTools();
  const response = await fetch(new URL('./blainroe-anni-logo.png', import.meta.url));
  if (!response.ok) throw new Error('Club logo could not load. Refresh the page and try again.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  const logo = `data:image/png;base64,${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`;
  const definition = documentDefinition(state, context, logo);
  const buffer = await new Promise((resolve, reject) => {
    // Local embedded assets need no URL resolver. The stream exposes failures
    // that pdfmake's callback-only getBuffer API otherwise leaves unhandled.
    const stream = pdfMake.createPdf(definition).getStream();
    const chunks = [];
    let length = 0;
    stream.on('data', chunk => { chunks.push(chunk); length += chunk.length; });
    stream.on('error', reject);
    stream.on('end', () => {
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      resolve(bytes);
    });
    stream.end();
  });
  return { filename: model.filename, buffer };
}
