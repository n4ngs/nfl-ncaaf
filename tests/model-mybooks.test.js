'use strict';
// The boards' Model column (fair-price math, per-tab numbers) and the per-user "My books" highlight.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { create, BoardFair, KEY } = require('../design/mybooks');

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}

test('fair price: no-vig American from a win probability, blank past ±2500', () => {
  assert.equal(BoardFair.american(0.5), -100);
  assert.equal(BoardFair.american(0.6), -150);
  assert.equal(BoardFair.american(0.4), 150);
  assert.equal(BoardFair.american(0.75), -300);
  assert.equal(BoardFair.american(0.25), 300);
  assert.equal(BoardFair.american(0.96), -2400);
  assert.equal(BoardFair.american(0.97), null, '-3233 is noise, not a number to read');
  assert.equal(BoardFair.american(0.03), null);
  for (const p of [0, 1, -0.1, 1.2, NaN, null, undefined]) assert.equal(BoardFair.american(p), null);
  // no vig: the two sides' implied probabilities add back to exactly one
  const imp = (a) => (a < 0 ? -a / (100 - a) : 100 / (100 + a));
  for (const p of [0.52, 0.61, 0.7, 0.83]) assert.ok(Math.abs(imp(BoardFair.american(p)) + imp(BoardFair.american(1 - p)) - 1) < 0.004);
  assert.equal(BoardFair.fmtAmerican(150), '+150');
  assert.equal(BoardFair.fmtAmerican(-150), '−150');
});

test('fair price: win probability is normal on the fair margin with the model SD', () => {
  assert.ok(Math.abs(BoardFair.ncdf(0) - 0.5) < 1e-9);
  assert.ok(Math.abs(BoardFair.ncdf(1.959964) - 0.975) < 1e-6);
  assert.ok(Math.abs(BoardFair.ncdf(-1) - (1 - BoardFair.ncdf(1))) < 1e-9);
  assert.ok(Math.abs(BoardFair.winFromMargin(0, 13.66) - 0.5) < 1e-8);
  assert.ok(Math.abs(BoardFair.winFromMargin(13.66, 13.66) - 0.841345) < 1e-5);
  assert.equal(BoardFair.winFromMargin(3, 0), null);
  assert.equal(BoardFair.winFromMargin(NaN, 13), null);
  // a 7-point NFL favourite at the model's SD: about 69.5%, fair around -228
  const p = BoardFair.winFromMargin(7, 13.657990892286382);
  assert.ok(p > 0.69 && p < 0.70);
  assert.ok(BoardFair.american(p) <= -225 && BoardFair.american(p) >= -232);
});

test('my books: nothing by default; a toggle adds, saves, repaints and syncs; toggling again removes', () => {
  const storage = memStorage(), events = [];
  const mb = create({ storage, emit: (name, detail) => events.push([name, detail]) });
  assert.equal(mb.size(), 0);
  assert.equal(mb.has('mgm'), false);
  assert.equal(mb.cls('mgm'), '');
  let paints = 0; mb.subscribe(() => paints++);
  assert.equal(mb.toggle('dk'), true);
  assert.equal(mb.toggle('czr'), true);
  assert.deepEqual(mb.list(), ['dk', 'czr']);
  assert.equal(mb.cls('dk'), ' my-bk');
  assert.equal(mb.star('dk'), '★');
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), ['dk', 'czr']);
  assert.equal(paints, 2);
  assert.deepEqual(events.at(-1), ['board:my-books', { books: ['dk', 'czr'] }]);
  assert.equal(mb.toggle('dk'), false, 'changing books takes the formatting away');
  assert.equal(mb.has('dk'), false);
  assert.equal(mb.cls('dk'), '');
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), ['czr']);
  assert.equal(paints, 3);
  assert.equal(mb.toggle('<script>'), false, 'invalid keys are ignored');
  assert.deepEqual(mb.list(), ['czr']);
  // a fresh page on the same device starts from what was saved
  assert.deepEqual(create({ storage }).list(), ['czr']);
});

test('my books: picker chips reflect the selection and escape names', () => {
  const mb = create({ storage: memStorage({ [KEY]: '["mgm"]' }) });
  const html = mb.pickerHTML([{ key: 'mgm', name: 'BetMGM', short: 'BetMGM' }, { key: 'boom', name: "Boomer's", short: "Boomer's" }]);
  assert.match(html, /data-mybook="mgm" aria-pressed="true"/);
  assert.match(html, /data-mybook="boom" aria-pressed="false"/);
  assert.match(html, /Boomer&#39;s/);
  assert.ok(!html.includes("Boomer's"));
});

test('my books: Clear un-stars every book, saves, repaints and syncs; disabled when nothing is starred', () => {
  const storage = memStorage({ [KEY]: '["mgm","dk"]' }), ev = [];
  const mb = create({ storage, emit: (n, d) => ev.push([n, d]) });
  let paints = 0; mb.subscribe(() => paints++);
  const books = [{ key: 'mgm', name: 'BetMGM' }, { key: 'dk', name: 'DraftKings' }];
  assert.match(mb.pickerHTML(books), /<button type="button" class="mybk-clear" data-mybook-clear aria-label/);
  assert.equal(mb.clear(), true);
  assert.deepEqual(mb.list(), []);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), []);
  assert.equal(paints, 1);
  assert.deepEqual(ev.at(-1), ['board:my-books', { books: [] }]);
  assert.match(mb.pickerHTML(books), /data-mybook-clear disabled/);
  assert.equal(mb.clear(), false, 'nothing to clear: no repaint, no sync');
  assert.equal(paints, 1); assert.equal(ev.length, 1);
  assert.equal(create({ storage }).size(), 0, 'stays cleared on the next page load');
});

test('my books: a Clear sticks across account sync (before the account loads, and on another device)', () => {
  // cleared before the account answered: the empty list is pushed up, not overwritten by the account's old list
  let s = memStorage({ [KEY]: '["mgm","dk"]' }), ev = [];
  let mb = create({ storage: s, emit: (n, d) => ev.push([n, d]) });
  mb.clear(); mb.adoptAccount(['mgm', 'dk'], { set: true });
  assert.deepEqual(mb.list(), []);
  assert.deepEqual(ev.at(-1), ['board:my-books', { books: [] }]);
  // another device with stars loads an account that was cleared on purpose: it clears too, and pushes nothing back
  s = memStorage({ [KEY]: '["mgm"]' }); ev = [];
  mb = create({ storage: s, emit: (n, d) => ev.push([n, d]) });
  mb.adoptAccount([], { set: true });
  assert.deepEqual(mb.list(), []); assert.deepEqual(JSON.parse(s.getItem(KEY)), []); assert.equal(ev.length, 0);
});

test('my books: account sync adopts the account list, never wipes device picks, and keeps a fresh change', () => {
  // signed in with a saved list, nothing changed on this page yet: the account's list wins
  let s = memStorage({ [KEY]: '["dk"]' }), ev = [];
  let mb = create({ storage: s, emit: (n, d) => ev.push([n, d]) });
  let paints = 0; mb.subscribe(() => paints++);
  mb.adoptAccount(['mgm', 'circa']);
  assert.deepEqual(mb.list(), ['mgm', 'circa']);
  assert.deepEqual(JSON.parse(s.getItem(KEY)), ['mgm', 'circa']);
  assert.equal(paints, 1);
  assert.equal(ev.length, 0);
  // the account has none yet: this device's picks are pushed up, not erased
  s = memStorage({ [KEY]: '["dk"]' }); ev = [];
  mb = create({ storage: s, emit: (n, d) => ev.push([n, d]) });
  mb.adoptAccount([]);
  assert.deepEqual(mb.list(), ['dk']);
  assert.deepEqual(ev, [['board:my-books', { books: ['dk'] }]]);
  // changed on this page before the account loaded: the change stands and is pushed
  s = memStorage(); ev = [];
  mb = create({ storage: s, emit: (n, d) => ev.push([n, d]) });
  mb.toggle('wynn');
  mb.adoptAccount(['mgm']);
  assert.deepEqual(mb.list(), ['wynn']);
  assert.deepEqual(ev.at(-1), ['board:my-books', { books: ['wynn'] }]);
});

// ------------------------------------------------------------ NFL: the Model column per tab
function nflModel() {
  const src = fs.readFileSync(path.join(__dirname, '../nfl/public/js/views.js'), 'utf8');
  const body = src.slice(src.indexOf('function modelMargin(g)'), src.indexOf('function boardRow(g, mkt)'));
  const c = { isPre: (g) => g.state === 'pre', isFinal: (g) => g.state === 'post', SIGMA: 13.5, MINUS: '−', BoardFair,
    winFromSpread: (m) => BoardFair.ncdf(m / 11.3),
    fmtOdds: (o) => (o == null ? '—' : o > 0 ? `+${o}` : `−${Math.abs(o)}`), ncdf: BoardFair.ncdf };
  vm.createContext(c); vm.runInContext(body + '\nglobalThis.api = { modelSide, modelFair, modelMargin, MODEL_TIP };', c);
  return c.api;
}
test('NFL Model column: fair spread, own total, fair moneyline and a derived first half, one number per side', () => {
  const m = nflModel();
  const g = { state: 'pre', home: { abbr: 'GB' }, away: { abbr: 'ATL' }, model: { status: 'OK', fairMargin: 8.16, fairTotal: 42.66, sd: 13.658, winHome: 0.761 } };
  assert.equal(m.modelSide(g, 'home', 's'), '−8.2');
  assert.equal(m.modelSide(g, 'away', 's'), '+8.2');
  assert.equal(m.modelFair(g, 's'), 'GB −8.2');
  assert.equal(m.modelSide(g, 'over', 't'), 'o42.7');
  assert.equal(m.modelSide(g, 'under', 't'), 'u42.7');
  assert.equal(m.modelFair(g, 't'), 'o/u 42.7');
  // the moneyline reads the model's key-number win chance, never a normal on its margin SD
  const p = 0.761;
  assert.equal(m.modelSide(g, 'home', 'ml'), `−${Math.abs(BoardFair.american(p))}`);
  // an older read without winHome falls back to the calibrated win-% sigma (11.3), not the margin SD
  const q = BoardFair.ncdf(8.16 / 11.3), old = { ...g, model: { ...g.model, winHome: undefined } };
  assert.equal(m.modelSide(old, 'home', 'ml'), `−${Math.abs(BoardFair.american(q))}`);
  assert.notEqual(m.modelSide(old, 'home', 'ml'), `−${Math.abs(BoardFair.american(BoardFair.winFromMargin(8.16, 13.658)))}`);
  assert.equal(m.modelSide(g, 'away', 'ml'), `+${BoardFair.american(1 - p)}`);
  assert.match(m.modelFair(g, 'ml'), /^GB −\d+$/);
  assert.equal(m.modelSide(g, 'home', 'h1'), '−4.1');
  assert.match(m.MODEL_TIP.h1, /derived/i);
  assert.match(m.MODEL_TIP.s, /not a pick/);
  // no read, a WAIT read, or a game underway: nothing (the column shows a dash)
  assert.equal(m.modelFair({ ...g, state: 'in' }, 's'), '');
  // earlier weeks: a finished game keeps the read the model made before its game day
  assert.equal(m.modelFair({ ...g, state: 'post' }, 's'), 'GB −8.2');
  assert.equal(m.modelFair({ ...g, model: { status: 'WAIT', note: 'x' } }, 's'), '');
  assert.equal(m.modelSide({ ...g, model: null }, 'home', 'ml'), '');
});

// ------------------------------------------------------------ MLB: the Model column and My books on the board
function mlbHarness(myBooks) {
  const src = fs.readFileSync(path.join(__dirname, '../mlb/public/js/odds.js'), 'utf8');
  const NOW = Date.parse('2026-09-22T18:00:00Z');
  const saved = new Map();
  const c = { console, Map, Set, Date, AbortController, CSS: { escape: String }, BoardFair, MyBooks: myBooks,
    store: { get: (k, d) => (saved.has(k) ? saved.get(k) : d), set: (k, v) => saved.set(k, v) },
    S: { games: new Map(), date: '2026-09-22', isToday: true, tab: 'games' },
    serverNow: () => NOW, isOff: (g) => !!g.off, isDesk: () => true, chartW: () => 600,
    esc: (v) => String(v ?? '').replace(/[&<>"']/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[x])),
    timeLabel: () => '7:10 PM', gameStatus: (g) => g.state, logo: () => '<img alt="">', ICON: { chev: '<svg></svg>' },
    $: () => null, clamp: (n, a, b) => Math.max(a, Math.min(b, n)),
    document: { addEventListener: () => {}, getElementById: () => null, querySelectorAll: () => [], hidden: false },
    fetch: async () => ({ ok: true, json: async () => ({}) }), requestAnimationFrame: () => 1, setInterval: () => 1, setTimeout: () => 1, clearTimeout: () => {},
  };
  vm.createContext(c);
  vm.runInContext(src + '\nglobalThis.state = ODDS; globalThis.MLBVAS = { reads: [], ready: true, at: 1 }; globalThis.ODDS_MODEL_TIP = ODDS_MODEL_TIP;', c);
  const g = { pk: 7, state: 'Preview', start: '2026-09-23T02:10:00Z', away: { id: 1, name: 'San Diego Padres', abbr: 'SD' }, home: { id: 2, name: 'Los Angeles Dodgers', abbr: 'LAD' } };
  c.S.games.set(7, g);
  c.state.games.set(7, { pk: 7, books: {} });
  return { c, g };
}
test('MLB Model column: fair moneyline, the model total, and a derived run line and first five', () => {
  const { c, g } = mlbHarness(create({ storage: memStorage() }));
  c.MLBVAS.reads = [{ pk: 7, status: 'OK', pHome: 0.6, total: 8.734 }]; c.MLBVAS.at = 2;
  assert.equal(c.oddsModelSide(g, 'ml', 'home'), '−150');
  assert.equal(c.oddsModelSide(g, 'ml', 'away'), '+150');
  assert.equal(c.oddsModelFair(g, 'ml'), 'LAD −150');
  assert.equal(c.oddsModelSide(g, 't', 'over'), 'o8.7');
  assert.equal(c.oddsModelFair(g, 't'), 'o/u 8.7');
  // run line: the model's favourite (home, 60%) lays 1.5 at a fair price; the dog gets +1.5 at the mirror price
  const fav = c.oddsModelSide(g, 'rl', 'home'), dog = c.oddsModelSide(g, 'rl', 'away');
  assert.match(fav, /^−1\.5 \+1[0-9]{2}$/); assert.match(dog, /^\+1\.5 −1[0-9]{2}$/);
  assert.equal(fav.split(' ')[1].slice(1), dog.split(' ')[1].slice(1), 'no vig: the two sides mirror');
  assert.match(c.oddsModelFair(g, 'rl'), /^LAD −1\.5 \+1\d\d$/);
  // first five: a smaller edge than the full game (fewer innings), tie pushes
  const f5 = Number(c.oddsModelSide(g, 'f5', 'home').replace('−', '-'));
  assert.ok(f5 < -100 && f5 > -150, String(f5));
  assert.match(c.ODDS_MODEL_TIP.rl, /Derived/); assert.match(c.ODDS_MODEL_TIP.f5, /Derived/);
  const html = c.oddsBoardTable([g], 'rl');
  assert.match(html, /class="odds-bt has-model"/);
  assert.match(html, /<span class="odds-px mdl"><span class="num">−1\.5 \+1\d\d<\/span>/);
  assert.match(c.oddsBoardTable([g], 'ml'), /<span class="odds-px mdl"><span class="num">−150<\/span>/);
  // a game underway or a WAIT read shows no model number
  assert.equal(c.oddsModelSide({ ...g, state: 'Live' }, 'ml', 'home'), '');
  // an earlier day: a finished game keeps its pregame number
  assert.equal(c.oddsModelSide({ ...g, state: 'Final' }, 'ml', 'home'), '−150');
  c.MLBVAS.reads = [{ pk: 7, status: 'WAIT', note: 'Waiting for both probable starters.' }]; c.MLBVAS.at = 3;
  assert.equal(c.oddsModelFair(g, 'ml'), '');
});
test('MLB My books: no book lane by default; starred books get the lane; un-starring removes it', () => {
  const mb = create({ storage: memStorage() });
  const { c, g } = mlbHarness(mb);
  const lanes = (html) => [...html.matchAll(/<th data-bk="[^"]+" data-bk-move tabindex="0" class="my-bk" title="([^"]+?) · drag, or Alt\+Arrow, to move this column"/g)].map((m) => m[1]);
  let html = c.oddsBoardTable([g], 'ml');
  assert.deepEqual(lanes(html), [], 'nothing highlighted by default, BetMGM included');
  assert.ok(!/<td class="my-bk">/.test(html));
  mb.toggle('dk'); mb.toggle('circa');
  html = c.oddsBoardTable([g], 'ml');
  // starred books come first, in the order they were starred
  assert.deepEqual(lanes(html), ['DraftKings · one of my books', 'Circa Sports · one of my books']);
  assert.equal((html.match(/<td class="my-bk">/g) || []).length, 2);
  mb.toggle('dk');
  html = c.oddsBoardTable([g], 'ml');
  assert.deepEqual(lanes(html), ['Circa Sports · one of my books']);
  assert.match(c.oddsFilterBar([g]), /data-bets-books[^>]*><span class="mybk-star"/);
});

test('every board loads the shared My books layer and no board keeps a fixed BetMGM lane', () => {
  for (const sport of ['nfl', 'ncaaf', 'mlb', 'nhl']) {
    const html = fs.readFileSync(path.join(__dirname, `../${sport}/public/index.html`), 'utf8');
    assert.match(html, /<script src="\/_board\/mybooks\.js"><\/script>/, sport);
    assert.match(html, /<link rel="stylesheet" href="\/_board\/mybooks\.css">/, sport);
  }
  const css = ['design/broadcast.css', 'nfl/public/app.css', 'ncaaf/public/app.css', 'mlb/public/odds.css', 'mlb/public/app.css', 'nhl/public/app.css']
    .map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  assert.ok(!/data-bk="(?:mgm|betmgm)"\]/.test(css), 'no CSS rule singles out the BetMGM column');
  const terminal = fs.readFileSync(path.join(__dirname, '../terminal.js'), 'utf8');
  assert.match(terminal, /'mybooks\.css', 'mybooks\.js'/);
});

// ------------------------------------------------------------ MLB: Odds tab and the Live page odds strip
test('MLB nav: an Odds tab on desktop and in the 5-slot phone bar; Tools moves to the header on phones', () => {
  const html = fs.readFileSync(path.join(__dirname, '../mlb/public/index.html'), 'utf8');
  const bar = html.slice(html.indexOf('<nav class="tabbar"'), html.indexOf('</nav>', html.indexOf('<nav class="tabbar"')));
  assert.deepEqual([...bar.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]), ['live', 'homers', 'odds', 'games', 'following']);
  const nav = html.slice(html.indexOf('<nav class="nav"'), html.indexOf('</nav>', html.indexOf('<nav class="nav"')));
  assert.deepEqual([...nav.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]), ['live', 'homers', 'odds', 'games', 'following', 'tools']);
  assert.match(html, /class="ibtn tools-btn" data-tab="tools"/);
  assert.match(html, /id="view-odds" data-view="odds"[\s\S]*?<div id="oddsHost"><\/div>/);
  assert.ok(html.indexOf('id="oddsStripSec"') < html.indexOf('id="hero"'), 'the odds strip sits above the home-run video');
  assert.match(html, /id="hero" aria-label="Latest home run"/, 'the latest home run hero stays');
  assert.match(fs.readFileSync(path.join(__dirname, '../mlb/public/js/boot.js'), 'utf8'), /const TABS = \['live', 'homers', 'odds', 'games', 'following', 'tools'\]/);
});
test('MLB odds strip: live prices only when fresh, otherwise a labelled close/pregame number; tap opens the game', () => {
  const { c, g } = mlbHarness(create({ storage: memStorage() }));
  const at = new Date(Date.parse('2026-09-22T18:00:00Z') - 1000).toISOString();
  const q = (odds, line = null) => ({ source: 'vsin', source_observed_at: at, received_at: at, market_status: 'active', is_live: true, max_age_ms: 60000, freshness: 'FRESH', actionable: true, american_odds: odds, line_value: line });
  const pre = { ml: [-150, 130], t: { line: 8.5, odds: [-110, -110] } };
  c.state.games.set(7, { pk: 7, books: { cons: pre } });
  let html = c.oddsStripCard(g);
  assert.match(html, /data-odds-open="7"/);
  assert.match(html, /−150/); assert.match(html, /\+130/); assert.match(html, />8\.5</);
  assert.ok(!/ostrip-tag/.test(html), 'a pregame card needs no tag');
  // in play with no fresh live price: the pregame number, labelled, never shown as current
  const live = { ...g, state: 'Live' };
  html = c.oddsStripCard(live);
  assert.match(html, /class="ostrip-tag">Pregame</);
  c.state.games.set(7, { pk: 7, books: { cons: pre }, close: { ml: [-160, 140], t: { line: 9, odds: [-110, -110] } } });
  assert.match(c.oddsStripCard(live), /class="ostrip-tag">Close</);
  // a fresh live price wins
  c.state.games.set(7, { pk: 7, books: { cons: pre }, live: { cons: { is_live: true, quote_meta: { ml: { home: q(-400), away: q(300) }, t: { over: q(-115, 7.5), under: q(-105, 7.5) } } } } });
  html = c.oddsStripCard(live);
  assert.match(html, /class="ostrip-tag on">Live</);
  assert.match(html, /−400/); assert.match(html, />7\.5</);
});

// ------------------------------------------------------------ NHL: board helpers and the page structure
function nhlBoard(connected = true) {
  const src = fs.readFileSync(path.join(__dirname, '../nhl/public/app.js'), 'utf8');
  const pick = (name) => { const m = src.match(new RegExp(`^(?:const|function) ${name}\\b.*$`, 'm')); assert.ok(m, name); return m[0]; };
  const body = [pick('fresh'), pick('american'), pick('SIDES'), pick('dec'), pick('quoteOf'), pick('lineMain'), pick('betterQ'), pick('bestOf')].join('\n');
  const c = { NH: { connected }, Date };
  vm.createContext(c); vm.runInContext(body + '\nglobalThis.api = { quoteOf, lineMain, bestOf };', c);
  return c.api;
}
test('NHL board: in play shows only in-play quotes; Best ignores stale quotes and prefers the better number', () => {
  const at = new Date(Date.now() - 1000).toISOString();
  const q = (o, extra = {}) => ({ market_status: 'active', is_live: false, american_odds: o, source_observed_at: at, freshness: 'FRESH', ...extra });
  const nb = nhlBoard();
  const pre = { state: 'pre', books: { circa: { integrity: { ml: { home: q(-150), away: q(130) } } }, mgm: { integrity: { ml: { home: q(-140), away: q(120) } } }, dk: { integrity: { ml: { home: q(-120, { freshness: 'STALE' }), away: q(100) } } } } };
  assert.equal(nb.bestOf(pre, 'ml', 'home').book, 'mgm', 'a stale -120 is never Best');
  assert.equal(nb.bestOf(pre, 'ml', 'away').book, 'circa');
  const live = { ...pre, state: 'in', books: { circa: { integrity: { ml: { home: q(-180), away: q(155) } } }, mgm: { integrity: { ml: { home: q(-400, { is_live: true }), away: q(300, { is_live: true }) } } } } };
  assert.equal(nb.quoteOf(live, 'circa', 'ml', 'home'), null, 'a pregame number is hidden during the game');
  assert.equal(nb.quoteOf(live, 'mgm', 'ml', 'home').american_odds, -400);
  assert.equal(nb.bestOf(live, 'ml', 'home').book, 'mgm');
  assert.equal(nb.lineMain('s', 'home', { line_value: -1.5, american_odds: 160 }), '−1.5');
  assert.equal(nb.lineMain('t', 'over', { line_value: 6.5, american_odds: -110 }), 'o6.5');
  const pl = { state: 'pre', books: { a: { integrity: { s: { home: q(-200, { line_value: -1.5 }) } } }, b: { integrity: { s: { home: q(-250, { line_value: 1.5 }) } } } } };
  assert.equal(nb.bestOf(pl, 's', 'home').book, 'b', 'getting +1.5 beats laying -1.5');
});
test('NHL page: latest-goal hero first, then the odds board (Model + My books), Goalie Matrix and game room kept', () => {
  const html = fs.readFileSync(path.join(__dirname, '../nhl/public/index.html'), 'utf8');
  const i = (s) => { const k = html.indexOf(s); assert.ok(k >= 0, s); return k; };
  assert.ok(i('id="nh-hero"') < i('data-market="ml"') && i('data-market="ml"') < i('id="game-list"') && i('id="game-list"') < i('id="goalie-matrix"'));
  i('data-market="s"'); i('data-market="t"'); i('id="nh-phbook"'); i('id="nh-mybooks"'); i('id="game-dialog"'); i('id="ticket-dialog"');
  const js = fs.readFileSync(path.join(__dirname, '../nhl/public/app.js'), 'utf8');
  assert.match(js, /<video id="nh-hero-video" muted autoplay loop playsinline/);
  assert.match(js, /data-hero-rate="'\+r\+'"/);
  assert.match(js, /Open on NHL\.com/);
  assert.match(js, /class="nb-table has-model"/);
  assert.match(js, /<th class="mdl-th"/);
});
test('NHL board: in play, a quote past the budget is never a ticket or a best price; seen within 90 s it shows dimmed with its age, older only why', () => {
  const src = fs.readFileSync(path.join(__dirname, '../nhl/public/app.js'), 'utf8');
  const branch = src.slice(src.indexOf("if(g.state==='in'&&!ok){"), src.indexOf("const isBest="));
  assert.ok(branch.length > 0, 'the in-play branch exists');
  assert.ok(!branch.includes('data-ticket'), 'no ticket from a stale in-play quote');
  assert.match(branch, /ageS<=90/);
  assert.match(branch, /class="px num old"/);
  assert.ok(branch.includes("—<small>'+(q.market_status!=='active'?'Paused':'Delayed')"), 'older than 90 s: only why it is missing');
});

test('NHL Model column: kept before puck drop, in play (dimmed pregame number) and on finished games', () => {
  const src = fs.readFileSync(path.join(__dirname, '../nhl/public/app.js'), 'utf8');
  const line = src.match(/^function modelHome\b.*$/m)[0];
  const c = {}; vm.createContext(c); vm.runInContext(line + '\nglobalThis.modelHome = modelHome;', c);
  const vas = { status: 'OK', pHome: 0.58 };
  assert.equal(c.modelHome({ state: 'pre', final: false, vas }), 0.58);
  assert.equal(c.modelHome({ state: 'post', final: true, vas }), 0.58);
  assert.equal(c.modelHome({ state: 'in', final: false, vas }), 0.58);
  assert.equal(c.modelHome({ state: 'in', final: false, vas: { status: 'OFF' } }), null);
});

test('NCAAF Model column: finished games keep the pregame fair line; in play shows nothing', () => {
  const src = fs.readFileSync(path.join(__dirname, '../ncaaf/public/js/views.js'), 'utf8');
  const body = src.slice(src.indexOf('function modelMargin(g)'), src.indexOf('\n}', src.indexOf('function modelMargin(g)')) + 2);
  const c = { isPre: (g) => g.state === 'pre', isFinal: (g) => g.state === 'post' };
  vm.createContext(c); vm.runInContext(body + '\nglobalThis.modelMargin = modelMargin;', c);
  const model = { status: 'OK', past: true, margin: -3.2 };
  assert.equal(c.modelMargin({ state: 'post', model }), -3.2);
  assert.equal(c.modelMargin({ state: 'in', model }), null);
});

test('board columns: your books first by default, "My books" filters, your own order wins, moves keep hidden books', () => {
  const { arrange, moveKey } = require('../design/mybooks');
  const books = ['circa', 'pin', 'dk', 'mgm', 'fd', 'czr'].map((key) => ({ key }));
  const keys = (l) => l.map((b) => b.key);
  assert.deepEqual(keys(arrange(books)), ['circa', 'pin', 'dk', 'mgm', 'fd', 'czr'], 'nothing starred: the board order');
  assert.deepEqual(keys(arrange(books, { mine: ['mgm', 'dk'] })), ['mgm', 'dk', 'circa', 'pin', 'fd', 'czr'], 'smart: starred first, in star order');
  assert.deepEqual(keys(arrange(books, { mine: ['mgm', 'dk'], mineOnly: true })), ['mgm', 'dk']);
  assert.deepEqual(keys(arrange(books, { mine: ['zzz'], mineOnly: true })), keys(books), 'filter with none of them on this board shows all');
  assert.deepEqual(keys(arrange(books, { mine: ['mgm'], order: ['fd', 'pin'] })), ['fd', 'pin', 'circa', 'dk', 'mgm', 'czr'], 'own order first, unknown books after in board order');
  assert.deepEqual(moveKey(['a', 'b', 'c', 'd'], 'd', 'b'), ['a', 'd', 'b', 'c']);
  assert.deepEqual(moveKey(['a', 'b', 'c', 'd'], 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveKey(['a', 'b'], 'b', 'a', false, ['a', 'x', 'b', 'y']), ['b', 'a', 'x', 'y'], 'books filtered off keep their place');
});

test('board columns: the view saves on this device, repaints boards, and the bar says what to do', () => {
  const storage = memStorage({ [KEY]: '["mgm"]' });
  const mb = create({ storage });
  let paints = 0; mb.subscribe(() => paints++);
  const books = [{ key: 'dk' }, { key: 'mgm' }, { key: 'fd' }];
  assert.deepEqual(mb.arrange(books).map((b) => b.key), ['mgm', 'dk', 'fd']);
  mb.setMineOnly(true); assert.deepEqual(mb.arrange(books).map((b) => b.key), ['mgm']); assert.equal(paints, 1);
  assert.match(mb.viewBarHTML(books), /data-bkview="mine" aria-pressed="true">My books \(1\)/);
  mb.setMineOnly(false); mb.move(['mgm', 'dk', 'fd'], 'fd', 'mgm');
  assert.deepEqual(mb.arrange(books).map((b) => b.key), ['fd', 'mgm', 'dk']);
  assert.match(mb.viewBarHTML(books), /data-bkorder-reset>Reset order/);
  assert.deepEqual(create({ storage }).arrange(books).map((b) => b.key), ['fd', 'mgm', 'dk'], 'kept for the next visit');
  mb.resetOrder(); assert.deepEqual(mb.arrange(books).map((b) => b.key), ['mgm', 'dk', 'fd']);
  const none = create({ storage: memStorage() });
  assert.match(none.viewBarHTML(books), /data-bkview="mine" aria-pressed="false" disabled/);
});

test('my books: a change the account never confirmed (app closed mid-save) wins over the account on the next launch', () => {
  const storage = memStorage({ [KEY]: '["dk"]' }), ev = [];
  let mb = create({ storage, emit: (n, d) => ev.push([n, d]) });
  mb.toggle('mgm');                       // the save is sent, then the app is force-quit before it lands
  // next launch: a fresh page, the account still holds the old list
  mb = create({ storage, emit: (n, d) => ev.push([n, d]) });
  mb.adoptAccount(['dk'], { set: true });
  assert.deepEqual(mb.list(), ['dk', 'mgm'], 'device keeps the newer list');
  assert.deepEqual(ev.at(-1), ['board:my-books', { books: ['dk', 'mgm'] }], 'and re-sends it');
  // once the account confirms, the account is trusted again on later launches
  mb.saved(['dk', 'mgm']);
  mb = create({ storage });
  mb.adoptAccount(['circa'], { set: true });
  assert.deepEqual(mb.list(), ['circa'], 'a change made on another device still arrives');
});
