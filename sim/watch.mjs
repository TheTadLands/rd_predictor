#!/usr/bin/env node
// rd watch: reruns the plan while you play, whenever you win (a fight or Showdown), meditate on
// different stats, beat the Artist, or start a new redraw.
// The save is only read (stat + decode in memory), never written.
//   node sim/watch.mjs [plan options]     default cutoff: 1 h (override with --horizon-hours)
import { readFileSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findSave, slotFromPath } from './paths.mjs';

const POLL_MS = 2000;        // how often to check whether the save file changed
const COOLDOWN_MS = 60000;   // minimum gap between the end of one run and the start of the next (1 min)
const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const args = process.argv.slice(2);
// Your options come first, so they win over the watch defaults (the CLI uses the first occurrence).
const planArgs = ['--plan', ...args, '--horizon-hours', '1'];

const optSave = (() => { const i = args.indexOf('--save'); return i >= 0 ? args[i + 1] : null; })();
const found = optSave ? { path: optSave, slot: slotFromPath(optSave) } : findSave();
if (!found) { console.log("Can't find a Rejected Draft save. Pass --save <path to slot-N.json>."); process.exit(1); }
const savePath = found.path;

// What decides a rerun: victories per sketch, the redraw's sketches, meditation stats, the Artist.
// Returns null if the file can't be read right now (e.g. the game is mid-write), or while the
// meditation window is open (the game clears the buffs until you choose).
function snapshot() {
  try {
    const st = JSON.parse(Buffer.from(readFileSync(savePath, 'utf8'), 'base64').toString('utf8')).state;
    if (st.isMeditationModalOpen) return null;
    return {
      wins: Object.fromEntries(Object.entries(st.sketchVictories ?? {}).map(([k, v]) => [k, Number(v) || 0])),
      meditation: [...new Set((st.activeMeditationBuffs ?? []).map(b => b?.stat).filter(Boolean))].sort().join(', '),
      redraw: JSON.stringify([...(st.availableSketches ?? [])].sort()) + '|' + st.multiverse?.currentUniverseId,
      artist: !!st.multiverse?.currentUniverseArtistDefeated,
    };
  } catch { return null; }
}
function reasonFor(prev, cur) {
  if (!prev) return 'started';
  if (cur.redraw !== prev.redraw) return 'new redraw';
  if (cur.artist && !prev.artist) return 'beat the Artist';
  const won = Object.keys(cur.wins).filter(id => cur.wins[id] > (prev.wins[id] ?? 0));
  if (won.length) return `won vs ${won.join(', ')}`;
  if (cur.meditation !== prev.meditation) return `meditation: ${cur.meditation || 'none'}`;
  return null;
}

const clock = () => new Date().toLocaleTimeString();
let last = null, lastEnd = 0, child = null, lastMtime = 0, pending = null;

function run(reason, snap) {
  process.stdout.write(`\n⟳ ${clock()} · ${reason} · simulating …\n`);
  let out = '';
  // Pass the window's current width on, so rd plan picks a layout that fits (resizing adapts next run).
  child = spawn(process.execPath, [cli, ...planArgs], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, COLUMNS: String(process.stdout.columns || process.env.COLUMNS || '') } });
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  child.on('close', code => {
    child = null; lastEnd = Date.now();
    if (code !== 0 && /Save did not load/.test(out)) {  // caught the game mid-write: try again
      pending = reason; return;
    }
    if (code !== 0 && !last) { process.stdout.write(out); process.exit(1); }  // e.g. a typo in the options
    last = snap;
    process.stdout.write('\x1b[2J\x1b[H');
    process.stdout.write(`rd watch · updated ${clock()} (${reason}) · Ctrl+C to stop\nReruns after a win, a meditation change or a new redraw.\n\n${out}`);
  });
}

function tick() {
  if (child) return;
  let m; try { m = statSync(savePath).mtimeMs; } catch { return; }
  if (m !== lastMtime || pending) {
    const snap = snapshot();
    if (!snap) return;                               // unreadable right now; next poll
    lastMtime = m;
    const reason = pending ?? reasonFor(last, snap);
    if (!reason) { last = snap; return; }             // nothing that affects the results changed
    if (Date.now() - lastEnd < COOLDOWN_MS) { pending = reason; return; }
    pending = null;
    run(reason, snap);
  }
}

process.on('SIGINT', () => { child?.kill(); process.stdout.write('\n'); process.exit(0); });
tick();
setInterval(tick, POLL_MS);
