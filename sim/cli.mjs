#!/usr/bin/env node
// Usage:
//   node sim/cli.mjs --enemy "Trebuchet" [--speedup] [--eraser|--no-eraser] [--set attack=1e6 ...]
//   node sim/cli.mjs --plan [--all] [--eraser-whatif]   time to first win for every unbeaten sketch
//   node sim/cli.mjs --scan [--fights 100]              quick win % against every sketch
//   node sim/cli.mjs --list
//   node sim/cli.mjs --selftest                         check the simulator against the installed game + your save
// Paths are found automatically; override with --save <slot-N.json> and --game <app.asar>.
// Common: --threads 8  --seed N  --precision 0.10  --time-limit 60  --horizon-hours 24  --cap-minutes 30  --fights N
import { loadEngine, resolveEnemy, closest, ARTIST_ID } from './engine.mjs';
import { Pool } from './pool.mjs';
import { findGameAsar, findSave, slotFromPath } from './paths.mjs';
import { resolveEngine, shortBuild } from './sync.mjs';
import { runSelftest, formatChecks } from './selftest.mjs';
import { parseDuration } from './brushes.mjs';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';

if (Number(process.versions.node.split('.')[0]) < 20) { console.log(`Node ${process.version} is too old: install Node 20 or newer (see README).`); process.exit(1); }
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const flag = (name) => args.includes('--' + name);

// ---------- check the command line before doing anything ----------
// Every option, with what its value must be. A mistake stops the run with a plain message
// instead of being silently ignored.
const VALUE_OPTIONS = {
  enemy: 'text', brushes: 'duration', save: 'text', game: 'text', set: 'text', 'assume-maxed': 'text',
  threads: 'whole number ≥ 1', width: 'whole number ≥ 1', fights: 'whole number ≥ 1', seed: 'whole number ≥ 0',
  precision: 'number between 0 and 1', 'time-limit': 'number > 0', 'horizon-hours': 'number > 0', 'cap-minutes': 'number > 0',
};
const FLAG_OPTIONS = ['plan', 'scan', 'list', 'selftest', 'all', 'speedup', 'eraser', 'no-eraser', 'eraser-whatif', 'keep-combat-log'];
const valueOk = (kind, v) => {
  const n = Number(v);
  if (kind === 'text') return true;
  if (kind === 'duration') return Number.isFinite(parseDuration(v));
  if (!Number.isFinite(n)) return false;
  if (kind.startsWith('whole number')) return Number.isInteger(n) && n >= (kind.endsWith('0') ? 0 : 1);
  if (kind.startsWith('number between')) return n > 0 && n < 1;
  return n > 0;
};
const usageError = (msg) => { console.log(`${msg}\nSee rd help, or README.md for every option.`); process.exit(1); };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (!a.startsWith('--')) {
    usageError(`Unexpected "${a}". If it's part of a name with spaces, put the name in quotes, e.g. --assume-maxed "patchy ken".`);
  }
  const name = a.slice(2);
  if (FLAG_OPTIONS.includes(name)) continue;
  const kind = VALUE_OPTIONS[name];
  if (!kind) {
    const near = closest(name, [...FLAG_OPTIONS, ...Object.keys(VALUE_OPTIONS)]);
    usageError(`Unknown option --${name}.${near.length ? ` Did you mean --${near[0]}?` : ''}`);
  }
  const v = args[i + 1];
  if (v === undefined || (v.startsWith('--') && kind === 'text')) usageError(`--${name} needs a value.`);
  if (kind === 'duration' && !valueOk(kind, v)) usageError(`Not a duration: "${v}". Use e.g. 2h30m, 90m, 1.5h or 2:30.`);
  if (!valueOk(kind, v)) usageError(`--${name} ${v}: must be a ${kind}.`);
  if (name === 'set' && !/^[^=]+=[^=]+$/.test(v)) usageError(`--set ${v}: write it as stat=value, e.g. --set attack=5e5.`);
  i++;
}
if (!['plan', 'scan', 'list', 'selftest'].some(flag) && !opt('enemy') && !opt('brushes')) usageError('Nothing to simulate: name a sketch, or use plan / brushes / scan / list / selftest.');
// Output piped into something that stops reading early (e.g. `| head`): just exit.
process.stdout.on('error', e => { if (e.code === 'EPIPE') process.exit(0); throw e; });
// Prints with trailing spaces trimmed (padded columns), so a full-width line never wraps.
const rawLog = console.log;
const log = (text = '') => rawLog(String(text).split('\n').map(l => l.trimEnd()).join('\n'));
const fail = (msg) => { log(msg); process.exit(1); };

// Save: --save, else found under your Windows profile (the slot the game last used).
const found = opt('save') ? { path: opt('save'), slot: slotFromPath(opt('save')) } : findSave();
if (!found) fail("Can't find a Rejected Draft save under C:\\Users\\*\\AppData\\Roaming\\Rejected Draft\\saves. Pass --save <path to slot-N.json>.");
const { path: savePath, slot } = found;

// Game code: kept in step with the installed game (see sim/sync.mjs).
let sync;
try {
  sync = resolveEngine({ asarPath: opt('game') ?? findGameAsar(), engineRoot: join(here, '..', 'engine'), savePath, slot, log });
} catch (e) { fail(`${e.message}${e.checks ? '\n' + formatChecks(e.checks) : ''}`); }
const engineDir = sync.engineDir;
if (sync.status === 'synced' && !flag('selftest')) log(`✓ Self-test passed on the new game build; now using it.\n${formatChecks(sync.checks)}\n`);
if (sync.status === 'sync-failed') log(`⚠ The game updated (build ${shortBuild(sync.installed)}) but the simulator doesn't work with it yet:\n${formatChecks(sync.checks)}\n⚠ Still using the previous game build (${shortBuild(sync.build)}): numbers may not match the current game; the simulator needs updating for this game version (see README: When the game updates).\n`);
if (sync.status === 'no-game') log(`⚠ Couldn't find the game install (pass --game <path to app.asar>); using game build ${shortBuild(sync.build)}, which may be out of date.\n`);

if (flag('selftest')) {
  const r = await runSelftest({ engineDir, savePath, slot });
  log(`Self-test · game build ${shortBuild(sync.build)} · save slot ${slot} (${savePath})`);
  log(formatChecks(r));
  log(r.ok ? 'All checks passed.' : 'Some checks failed: the simulator needs updating for this game version (see README: When the game updates).');
  process.exit(r.ok ? 0 : 1);
}
const capMin = Number(opt('cap-minutes', 30));
// Default: half the CPU's hardware threads, leaving room for the game and everything else.
const threads = Number(opt('threads', Math.max(1, Math.floor(availableParallelism() / 2))));
const seed = Number(opt('seed', Math.floor(Math.random() * 2 ** 31)));
const precision = Number(opt('precision', 0.10));
const timeLimitS = Number(opt('time-limit', 60));
const horizonH = Number(opt('horizon-hours', 24));
const fixedFights = opt('fights') ? Number(opt('fights')) : undefined;
const speedup = flag('speedup');
const overrides = {};
args.forEach((a, i) => { if (a === '--set') { const [k, v] = args[i + 1].split('='); overrides[k] = v; } });

console.log = console.info = console.warn = () => {};
const { store, table, blockedWrites, baseline, deathCooldownSeconds, gallery, assumeMaxedNow, saveText, savedAt } = await loadEngine({ savePath, engineDir, slot });
// What-if: --assume-maxed <sketch> (repeatable) = as if you already had all its victories and their stat rewards.
const assumeMaxed = [];
const findSketch = (query, what) => { try { return resolveEnemy(table, query); } catch (e) { fail(`${what}: ${e.message}`); } };
args.forEach((a, i) => { if (a === '--assume-maxed') assumeMaxed.push(findSketch(args[i + 1], '--assume-maxed')); });
// --set: the stat must be one of your combat stats, and the value a number.
const statNames = Object.keys(baseline.playerStats).filter(k => typeof baseline.playerStats[k]?.toNumber === 'function');
for (const [k, v] of Object.entries(overrides)) {
  if (!statNames.includes(k)) {
    const near = closest(k.toLowerCase(), statNames.map(s => s.toLowerCase())).map(l => statNames.find(s => s.toLowerCase() === l));
    fail(`--set ${k}=${v}: there's no stat called "${k}".${near.length ? ` Did you mean ${near[0]}?` : ''} (Names are listed in README.md.)`);
  }
  if (!Number.isFinite(Number(v))) fail(`--set ${k}=${v}: the value must be a number, e.g. ${k}=5e5.`);
}
const maxedAdded = {};
for (const id of assumeMaxed) {
  if (id === ARTIST_ID) fail('--assume-maxed works for sketches, not the Artist.');
  maxedAdded[id] = assumeMaxedNow(id);
}
const baselineErased = new Set(baseline.erasedSketchIds);
// Rarities the game offers the Precise Eraser on (the gallery card's rule): Scrap, Rough and Framed,
// plus Opus / Masterpiece with the Opus Eraser / Masterpiece Eraser skills. Never the Artist.
const eraserRarities = ['scrap', 'rough', 'framed', ...(baseline.fundamentals.opusEraser > 0 ? ['opus'] : []), ...(baseline.fundamentals.masterpieceEraser > 0 ? ['masterpiece'] : [])];
const eraserAllowed = id => id !== ARTIST_ID && eraserRarities.includes(table[id]?.rarity);
const rarityName = id => { const r = table[id]?.rarity ?? 'artist'; return r[0].toUpperCase() + r.slice(1); };
// Apply the simulated speedup setting (--speedup, default off) here too, as the workers do: the
// game treats speedup as active whenever the save has time left on it, which would otherwise make
// the header's death cooldown follow the in-game state instead of the simulation.
store.setState({ activeBattleSpeedupRemainingSeconds: speedup ? 1e9 : 0 });

// ---------- formatting ----------
const fmt = s => !isFinite(s) ? '∞' : s < 90 ? `${s.toFixed(1)} s` : s < 5400 ? `${(s / 60).toFixed(1)} min` : s < 86400 * 2 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} d`;
const pct = p => p === 0 ? '0%' : p < 0.0001 ? '<0.01%' : `${(p * 100).toFixed(p < 0.001 ? 3 : p < 0.1 ? 2 : 1)}%`;
const name = id => id === ARTIST_ID ? `The Artist (${baseline.multiverse?.currentUniverseId})` : table[id]?.name ?? id;
const horizonLabel = `${horizonH} h`;
// Time column: a lower bound when beyond the horizon or no wins, else the estimate (± shown if short of target).
const timeCell = r => r.beyondHorizon ? `> ${horizonLabel} (50%)` : r.zero ? `> ${fmt(r.Ebest)}` : fmt(r.E);
// Time by which you have a q chance of a first win. Lower bound ("> X") when there were no wins
// or the sketch was cut off at the horizon.
const bound = r => r.beyondHorizon || r.zero;
const qCell = (r, q) => {
  const v = { 50: bound(r) ? r.q50best : r.q50, 90: bound(r) ? r.q90best : r.q90, 99: bound(r) ? r.q99best : r.q99 }[q];
  return (bound(r) ? '> ' : '') + fmt(v);
};
// Shown when a row's estimate is short of the target: fixed --fights, the time limit, or worse than target.
const precCell = r => r.beyondHorizon || r.zero ? '' : (r.stop === 'fixed' || r.stop === 'time-limit' || r.relErr > precision * 1.05) ? `±${Math.round(r.relErr * 100)}%` : '';
const q50Cell = r => qCell(r, 50) + (precCell(r) ? ` ${precCell(r)}` : '');
// How close your losses came, for sketches you rarely or never beat (below CLOSE_BELOW win/fight):
// enemy HP left at a typical loss (median) / at your closest 1 in 100 losses.
const CLOSE_BELOW = 0.05;
const hpPct = f => f > 0.99 ? '>99%' : f < 0.01 ? `${(f * 100).toFixed(1)}%` : `${Math.round(f * 100)}%`;
const closeCell = r => r.p < CLOSE_BELOW && r.hpLeft ? `${hpPct(r.hpLeft.median)} / ${hpPct(r.hpLeft.p1)}` : '';
// Just the symbols, for narrow windows (explained in the legend).
const shortFlags = r => r.timeouts ? '⚠' : '';
// Only fights cut off at --cap-minutes are flagged; a sketch that used its whole time limit shows ±N% instead.
const flags = r => r.timeouts ? `⚠ ${r.timeouts} fights > ${capMin} min` : '';
// "save from 2026-12-13 21:40:41 (2 min ago)": when the game wrote the save this run is based on.
const savedAtLabel = () => {
  if (!savedAt) return 'save time unknown';
  const t = new Date(savedAt), pad = n => String(n).padStart(2, '0');
  const stamp = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
  const ago = Math.max(0, (Date.now() - savedAt) / 1000);
  const agoText = ago < 60 ? `${Math.round(ago)} s ago` : ago < 5400 ? `${Math.round(ago / 60)} min ago` : ago < 172800 ? `${(ago / 3600).toFixed(1)} h ago` : `${(ago / 86400).toFixed(1)} d ago`;
  return `save from ${stamp} (${agoText})`;
};
const header = () => {
  const syncNote = { 'in-sync': 'matches installed game', synced: 'just updated', 'sync-failed': '⚠ OUT OF DATE', 'no-game': '⚠ install not found' }[sync.status];
  note(`Game build ${shortBuild(sync.build)} (${syncNote}) · save slot ${slot} · ${savedAtLabel()}`);
  const ps = store.getState().playerStats;
  note(`Universe ${baseline.multiverse?.currentUniverseId} · time acceleration ${baseline.fundamentals.timeAcceleration}× · battle speedup ${speedup ? `ON (${baseline.fundamentals.battleSpeedupRate}×)` : 'off'} · death cooldown ${deathCooldownSeconds().toFixed(1)} s (Swift Recovery lv ${Number(baseline.skillLevels?.['fund-3'] ?? 0)})`);
  note(`Your effective stats: HP ${Number(ps.maxHp).toExponential(3)}  ATK ${Number(ps.attack).toExponential(3)}  swing ${Number(ps.attackSpeed).toFixed(0)} ms` + (Object.keys(overrides).length ? `   overrides: ${JSON.stringify(overrides)}` : ''));
  if (assumeMaxed.length) {
    note(`What-if: as if maxed: ${assumeMaxed.map(id => `${name(id)} (+${maxedAdded[id]} victories${maxedAdded[id] ? '' : ', already maxed'})`).join(', ')}`);
    const before = baseline.playerStats, num = v => Number(v);
    const changed = Object.keys(ps).filter(k => typeof ps[k]?.toNumber === 'function' && num(ps[k]) !== num(before[k]));
    const f = v => Math.abs(v) >= 1e4 ? v.toExponential(3) : +v.toFixed(3);
    for (const k of changed) { const a = num(before[k]), b = num(ps[k]); log(`  ${k.padEnd(18)} ${String(f(a)).padStart(10)} → ${String(f(b)).padEnd(10)} ${a ? `(${b >= a ? '+' : ''}${((b / a - 1) * 100).toFixed(1)}%)` : ''}`); }
    if (!changed.length) log('  (no combat stats change)');
  }
  note(`Simulation: ${threads} threads · seed ${seed} · ${fixedFights ? `${fixedFights} fights each` : `target ±${Math.round(precision * 100)}% · stop if 50% time > ${horizonLabel} · ${timeLimitS} s limit per sketch`}`);
  log('');
};
let compareCols = false;
// Window width: --width, else the terminal's (rd watch passes its own on), else unknown (no wrapping).
const termWidth = Number(opt('width')) || process.stdout.columns || Number(process.env.COLUMNS) || Infinity;
// Notes under a table, word-wrapped to the window.
const note = (text) => {
  if (!Number.isFinite(termWidth)) return log(text);
  const out = []; let line = '';
  for (const w of text.split(' ')) { if (line && (line + ' ' + w).length > termWidth) { out.push(line); line = w; } else line = line ? line + ' ' + w : w; }
  log([...out, line].join('\n'));
};
const legend = (rows) => {
  note('50% / 90% / 99%: time by which you have that chance of a win (your next win, for sketches you\'ve already beaten), attempting back to back.');
  if (rows.some(r => bound(r))) note(`"> X": takes at least X, likely longer${rows.some(r => r.beyondHorizon) ? `; simulation stopped early once it was clearly over ${horizonLabel}` : ' (too few wins in the simulation to say more)'}.`);
  if (rows.some(r => precCell(r))) note(`±N% after a 50% time: that row's times are less precise than the ±${Math.round(precision * 100)}% target (time limit or fixed --fights). All other times are within ±${Math.round(precision * 100)}% (95% confidence).`);
  else note(`All times are within ±${Math.round(precision * 100)}% (95% confidence) unless shown as a lower bound.`);
  if (rows.some(r => closeCell(r))) note(`HP left (typical / closest 1%): the sketch's HP left when you lose: at a typical loss, and at your best 1 in 100 losses. Shown below ${Math.round(CLOSE_BELOW * 100)}% win/fight${compareCols ? ', without the eraser' : ''}.`);
  if (rows.some(r => r.timeouts)) note(`⚠ Fights longer than ${capMin} min were counted as losses — rerun with --cap-minutes ${capMin * 4}.`);
};
// Silent unless game code tried to write to the save (blocked; nothing reached the disk).
const footer = () => { if (blockedWrites.length) log(`\n⚠ Game code tried to write to the save: ${[...new Set(blockedWrites)].join(', ')}. Blocked — your save is untouched — but this means the game changed and the simulator needs updating for this game version (see README: When the game updates).`); };

if (opt('brushes')) {
  const { brushPlan } = await import('./brushes-cli.mjs');
  log(`Game build ${shortBuild(sync.build)} · save slot ${slot} · ${savedAtLabel()}`);
  await brushPlan({ engineDir, state: store.getState(), seconds: parseDuration(opt('brushes')), savedAt, log, fail });
  footer();
  process.exit(0);
}

if (flag('list')) {
  log(Object.values(table).map(e => `${e.id.padEnd(28)} ${String(e.name).padEnd(30)} ${e.rarity}`).join('\n'));
  process.exit(0);
}

const pool = new Pool(threads, { savePath, engineDir, slot, keepCombatLog: flag('keep-combat-log'), assumeMaxed, saveText });
const sim = (enemyId, erased, extra = {}) => pool.simulate({
  enemyId, erased, speedup, overrides, seed, capMs: capMin * 60e3, fixedFights,
  targetRelErr: precision, horizonS: horizonH * 3600, timeLimitS, ...extra,
});
const t0 = performance.now();
const done = async () => { log(`[${((performance.now() - t0) / 1000).toFixed(1)} s total]`); footer(); await pool.close(); process.exit(0); };

if (flag('scan')) {
  header();
  const per = fixedFights ?? 100;
  const out = [];
  for (const id of Object.keys(table)) { try { out.push({ id, ...(await sim(id, undefined, { fixedFights: per })) }); } catch { /* sketch can't be challenged */ } }
  out.sort((a, b) => b.p - a.p || a.E - b.E);
  log('win%     avg win   wins-this-run  sketch');
  for (const r of out) log(`${pct(r.p).padStart(7)}  ${isNaN(r.W) ? '      -' : fmt(r.W).padStart(8)}  ${String(baseline.sketchVictories?.[r.id] ?? 0).padStart(8)}       ${name(r.id)}  ${flags(r)}`);
  await done();
}

if (flag('plan')) {
  header();
  // Gallery order (the game's default sort), including sketches past your lookahead;
  // the Artist last. --all: every sketch in the game, in master-list order.
  // Every sketch you can still win against: unbeaten, or beaten but not yet maxed
  // (for those, the times are time to your next win).
  const maxV = baseline.fundamentals.maxVictories;
  const wins = id => baseline.sketchVictories?.[id] || 0;
  const unbeaten = id => table[id] && wins(id) < maxV && !assumeMaxed.includes(id);
  const sectionOf = {};
  const targets = [];
  const addSection = (list, sec) => { for (const id of list) if (unbeaten(id) && !(id in sectionOf)) { sectionOf[id] = sec; targets.push(id); } };
  if (flag('all')) { addSection(gallery.masterOrder, 'all'); addSection(Object.keys(table), 'all'); }
  else { addSection(gallery.visible, 'gallery'); addSection(gallery.beyond, 'gallery'); }
  // The Artist joins the plan when it's unlocked and not yet defeated in this universe
  // (easy mode: whenever it can be challenged).
  const mv = baseline.multiverse ?? {};
  const easy = baseline.gameMode === 'easy';
  const artistAvailable = easy ? (mv.currentUniverseArtistUnlocked || baseline.easyArtistDefeats > 0) : (mv.currentUniverseArtistUnlocked && !mv.currentUniverseArtistDefeated);
  if (artistAvailable) { targets.push(ARTIST_ID); sectionOf[ARTIST_ID] = 'artist'; }
  const sectionTitle = {};
  const usesAllowed = 1 + (baseline.fundamentals.preciseEraserUses || 0);
  // With eraser uses left: each sketch with and without it, side by side. With none left (or not
  // unlocked): one table of each sketch as it stands, erased sketches with the eraser.
  const unlocked = baseline.preciseEraserUnlocked;
  const usesLeft = Math.max(0, usesAllowed - baselineErased.size);
  const compareEraser = (unlocked && usesLeft > 0) || flag('eraser-whatif');
  const usedNote = `${baselineErased.size}/${usesAllowed} used this run${baselineErased.size ? ` (${[...baselineErased].map(name).join(', ')})` : ''}`;
  if (compareEraser) note(`Precise Eraser: ${unlocked ? 'unlocked' : 'not unlocked (what-if via --eraser-whatif)'} · ${usedNote}`);
  else if (unlocked) note(`Precise Eraser: ${usedNote} · no uses left, so each sketch is shown as it stands (--eraser-whatif to compare anyway).`);
  else note('Precise Eraser not unlocked in this save: eraser comparison skipped (--eraser-whatif to force it).');
  const count = sec => targets.filter(id => sectionOf[id] === sec).length;
  log(flag('all')
    ? `Simulating ${count('all')} sketches not yet maxed (whole game)${artistAvailable ? ' + The Artist' : ''} …\n`
    : `Simulating ${count('gallery')} sketches not yet maxed in your current redraw (gallery order)${artistAvailable ? ' + The Artist' : ''} …\n`);

  // For ordering/"time saved": the estimate, or the lower bound when there were no wins / beyond the horizon.
  const rows = [];
  for (const id of targets) {
    let without, withE = null;
    try {
      without = await sim(id, compareEraser ? false : undefined);
      // Only rarities the game lets you erase (never the Artist) get an eraser run. Skipped when
      // every fight was already won without it: the eraser can't improve on that.
      if (compareEraser) withE = !eraserAllowed(id) ? { na: true } : without.wins === without.n ? { skipped: true } : await sim(id, true);
    } catch { continue; }
    rows.push({ id, section: sectionOf[id], without, withE });
  }
  // Rows stay in gallery order; print each section under its own heading.
  const printSections = (printRow, width) => {
    let last;
    for (const r of rows) {
      if (r.section !== last && sectionTitle[r.section]) { if (last !== undefined) log(''); log(`· ${sectionTitle[r.section]}`); }
      last = r.section;
      printRow(r);
    }
  };

  if (!compareEraser) {
    const c = 'sketch'.padEnd(26) + 'win/fight'.padStart(10) + '50%'.padStart(16) + '90%'.padStart(12) + '99%'.padStart(12) + 'fights'.padStart(11) + 'secs'.padStart(7) + 'HP left'.padStart(15);
    log(c); log('─'.repeat(c.length));
    const narrow = termWidth < c.length + 22; // room for "  ⚠ N fights > 30 min"
    const label = id => baselineErased.has(id) ? `${name(id).slice(0, 16)} (erased)` : name(id).slice(0, 25);
    printSections(r => { const w = r.without; log(label(r.id).padEnd(26) + pct(w.p).padStart(10) + q50Cell(w).padStart(16) + qCell(w, 90).padStart(12) + qCell(w, 99).padStart(12) + w.n.toLocaleString().padStart(11) + w.seconds.toFixed(1).padStart(7) + closeCell(w).padStart(15) + '  ' + (narrow ? shortFlags(w) : flags(w))); });
    log(''); legend(rows.map(r => r.without));
    await done();
  }

  const three = x => q50Cell(x).padStart(16) + qCell(x, 90).padStart(11) + qCell(x, 99).padStart(11);
  compareCols = true;
  // Side by side when it fits the window; otherwise two lines per sketch (with the eraser underneath).
  // Width: --width, else the terminal's (rd watch passes its own on), else assume it fits.
  const width = termWidth;
  const SIDE_BY_SIDE_WIDTH = 26 + 63 + 3 + 48;
  if (width < SIDE_BY_SIDE_WIDTH) {
    const line = (label, x, hp) => log(label.padEnd(25) + pct(x.p).padStart(10) + three(x) + hp.padStart(14) + x.n.toLocaleString().padStart(10) + x.seconds.toFixed(1).padStart(8) + (shortFlags(x) ? `  ${shortFlags(x)}` : ''));
    const c = 'sketch'.padEnd(25) + 'win/fight'.padStart(10) + '50%'.padStart(16) + '90%'.padStart(11) + '99%'.padStart(11) + 'HP left'.padStart(14) + 'fights'.padStart(10) + 'secs'.padStart(8);
    log(c); log('─'.repeat(c.length));
    printSections(r => {
      line(name(r.id).slice(0, 24), r.without, closeCell(r.without));
      if (!r.withE.na && !r.withE.skipped) line('  with eraser', r.withE, '');
    });
    const shown = rows.flatMap(r => [r.without, r.withE]).filter(x => x && !x.na && !x.skipped);
    log(''); legend(shown);
    note('"with eraser": the same sketch with the Precise Eraser. No such line: you already won every simulated fight without it (so it wasn\'t simulated), or the game doesn\'t allow the eraser on it (the Artist, or a rarity it can\'t be used on: it works on ${eraserRarities.join(', ')}).');
    note(`(Two lines per sketch because the window is ${width} columns wide; side by side needs ${SIDE_BY_SIDE_WIDTH}.)`);
    await done();
  }
  log(''.padEnd(26) + '── no eraser '.padEnd(63, '─') + '   ' + '── with eraser '.padEnd(48, '─'));
  const c = 'sketch'.padEnd(26) + 'win/fight'.padStart(10) + '50%'.padStart(16) + '90%'.padStart(11) + '99%'.padStart(11) + 'HP left'.padStart(15) + ' │ ' + 'win/fight'.padStart(10) + '50%'.padStart(16) + '90%'.padStart(11) + '99%'.padStart(11);
  log(c); log('─'.repeat(c.length));
  printSections(r => {
    const left = name(r.id).slice(0, 25).padEnd(26) + pct(r.without.p).padStart(10) + three(r.without) + closeCell(r.without).padStart(15) + ' │ ';
    if (r.withE.na) { log(left + (r.id === ARTIST_ID ? '(eraser not applicable)' : `(eraser not usable on ${rarityName(r.id)})`).padStart(10 + 16) + '  ' + flags(r.without)); return; }
    if (r.withE.skipped) { log(left + '(already 100%)'.padStart(10 + 16) + '  ' + flags(r.without)); return; }
    log(left + pct(r.withE.p).padStart(10) + three(r.withE) + '  ' + [flags(r.without), flags(r.withE)].filter(Boolean).join(' '));
  });
  log(''); legend(rows.flatMap(r => [r.without, r.withE]).filter(x => x && !x.na && !x.skipped));
  if (rows.some(r => r.withE?.skipped)) note('(already 100%): won every simulated fight without the eraser, so the eraser wasn\'t simulated.');
  await done();
}

// single sketch
const enemyId = findSketch(opt('enemy', ''), 'Sketch');
if (flag('eraser') && !eraserAllowed(enemyId)) fail(enemyId === ARTIST_ID ? "The Precise Eraser can't be used on the Artist." : `The game doesn't let you use the Precise Eraser on ${rarityName(enemyId)} sketches${eraserRarities.length < 5 ? ` (it works on ${eraserRarities.join(', ')}; Opus and Masterpiece need the Opus / Masterpiece Eraser skills)` : ''}.`);
header();
const r = await sim(enemyId, flag('eraser') ? true : flag('no-eraser') ? false : undefined);
const e = { name: name(enemyId), rarity: table[enemyId]?.rarity ?? 'artist' };
const erasedNow = flag('eraser') || (!flag('no-eraser') && baselineErased.has(enemyId));
log(`Sketch: ${e.name} (${enemyId}, ${e.rarity})   Precise Eraser: ${erasedNow ? 'applied' : 'no'}   enemy HP at start: ${Number(r.enemyHp).toExponential(3)}`);
log(`Win chance:            ${pct(r.p)}  (95% CI ${pct(r.lo)}–${pct(r.hi)}, ${r.n.toLocaleString()} fights in ${r.seconds.toFixed(1)} s)`);
log(`Avg winning fight:     ${isNaN(r.W) ? '— (no wins in simulation)' : fmt(r.W)}`);
log(`Avg losing fight:      ${fmt(r.lossAvg)} + ${r.cooldown.toFixed(1)} s death cooldown`);
if (r.hpLeft) log(`Sketch HP left when you lose: typical ${hpPct(r.hpLeft.median)} · closest 1 in 100 ${hpPct(r.hpLeft.p1)} · closest of all ${r.hpLeft.losses.toLocaleString()} losses ${hpPct(r.hpLeft.min)}`);
if (r.beyondHorizon) log(`Time to 1st win:       > ${horizonLabel} even for a 50% chance (95% confident), stopped early. Fastest plausible median: ${fmt(r.q50best)}`);
else if (r.zero) log(`Time to 1st win:       no wins in simulation; 95% lower bounds: 50% > ${fmt(r.q50best)}, 90% > ${fmt(r.q90best)}, 99% > ${fmt(r.q99best)}`);
else {
  log(`Time to first win (attempting back to back), ±${Math.round(r.relErr * 100)}% at 95% confidence:`);
  log(`  50% chance within ${fmt(r.q50)}`);
  log(`  90% chance within ${fmt(r.q90)}`);
  log(`  99% chance within ${fmt(r.q99)}`);
  log(`  (average ${fmt(r.E)})`);
}
if (r.timeouts) log(`\n⚠ ${r.timeouts} of ${r.n} fights ran past ${capMin} min and were counted as losses — estimate is unreliable; rerun with --cap-minutes ${capMin * 4}`);
if (r.stop === 'time-limit') log(`\n⏱ Stopped at the ${timeLimitS} s time limit before reaching ±${Math.round(precision * 100)}%; use --time-limit to run longer.`);
await done();
