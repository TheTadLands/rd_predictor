// Sanity checks that the simulator works with a given copy of the game's code and your save.
// Run by `rd selftest`, and automatically (in a separate process) before switching to a new game build.
//   node sim/selftest.mjs --engine <dir> --save <path> --slot <n> [--json]
import { fileURLToPath } from 'node:url';

export async function runSelftest({ engineDir, savePath, slot }) {
  const checks = [];
  // optional: a failure only affects one feature (shown as ⚠); it doesn't fail the self-test, so
  // the fight simulator can still switch to a new game build.
  const check = async (name, fn, optional = false) => {
    try { const detail = await fn(); checks.push({ name, ok: true, detail: detail ?? '' }); return true; }
    catch (e) { checks.push({ name, ok: false, optional, detail: String(e?.message ?? e).split('\n').slice(0, 6).join(' ') }); return false; }
  };
  const { loadEngine, makeTemplate, runFight, ARTIST_ID } = await import('./engine.mjs');
  let eng;
  const loaded = await check("Game code recognised and save loads", async () => {
    const log = console.log; console.log = () => {};
    try { eng = await loadEngine({ savePath, engineDir, slot }); } finally { console.log = log; }
    const ps = eng.baseline.playerStats;
    if (!(Number(ps.maxHp) > 10 && Number(ps.attack) > 0)) throw new Error('player stats look like defaults');
    return `HP ${Number(ps.maxHp).toExponential(2)}, ATK ${Number(ps.attack).toExponential(2)}`;
  });
  if (!loaded) return { ok: false, checks };
  const { store, table, baseline, deathCooldownSeconds, gallery, blockedWrites } = eng;

  await check('Sketch table', async () => {
    const n = Object.keys(table).length;
    if (n < 100) throw new Error(`only ${n} sketches`);
    return `${n} sketches`;
  });
  await check('Gallery', async () => {
    if (!gallery.visible.length) throw new Error('no visible sketches');
    const bad = [...gallery.visible, ...gallery.beyond].filter(id => !table[id]);
    if (bad.length) throw new Error(`unknown sketch ids: ${bad.slice(0, 5).join(', ')}`);
    return `${gallery.visible.length} visible, lookahead ${gallery.lookahead}`;
  });
  await check('Death cooldown', async () => {
    const cd = deathCooldownSeconds();
    if (!(Number.isFinite(cd) && cd >= 0 && cd <= 10)) throw new Error(`got ${cd}`);
    return `${cd.toFixed(1)} s`;
  });
  await check('Fights run and can be won', async () => {
    // A sketch you've beaten should be winnable; otherwise the weakest sketch must at least finish.
    const beaten = Object.keys(table).filter(id => (baseline.sketchVictories?.[id] || 0) > 0);
    const weakest = id => Number(table[id].stats.maxHp) * Number(table[id].stats.attack ?? 1);
    const id = (beaten.length ? beaten : Object.keys(table)).sort((a, b) => weakest(a) - weakest(b))[0];
    const t = makeTemplate(store, id);
    let wins = 0;
    for (let i = 0; i < 200; i++) if (runFight(store, t, 30 * 60e3).win) wins++;
    if (beaten.length && wins === 0) throw new Error(`0 wins in 200 fights vs ${table[id].name}, which you've beaten`);
    return `${table[id].name}: ${wins}/200 wins`;
  });
  if (baseline.multiverse?.currentUniverseArtistUnlocked) await check('Artist', async () => {
    const t = makeTemplate(store, ARTIST_ID);
    if (!(Number(t.enemyMaxHp) > 0)) throw new Error('Artist has no HP');
    return `HP ${Number(t.enemyMaxHp).toExponential(2)}`;
  });
  await check('Brush planner matches the game (rd brushes)', async () => {
    // The planner's own production model vs the game's Time Skip, with your current brushes, over 1 h.
    const { locateProduction } = await import('./locate.mjs');
    const { buildModel, simulateFixed, loadoutEffects } = await import('./brushes.mjs');
    const s = store.getState();
    const model = buildModel(await locateProduction(engineDir), s);
    const mine = simulateFixed(model, loadoutEffects(model.equipped.map(id => model.brushById.get(id)).filter(Boolean)), 3600);
    store.setState({ ...s, fundamentals: { ...s.fundamentals, timeSkipsUnlocked: 1, timeSkipDurationMinutes: 60 }, timeSkipCharges: 1 });
    store.getState().useTimeSkip(); // in memory only
    const t = store.getState();
    const off = (a, b) => b.eq(0) ? (a.eq(0) ? 0 : 1) : a.minus(b).abs().div(b).toNumber();
    const worst = Math.max(off(mine.pending, t.pendingQuintessence), ...model.rows.map((r, i) => off(mine.counts[i], t.concepts[r])));
    store.setState(s);
    if (!(worst < 1e-6)) throw new Error(`production differs from the game by ${(worst * 100).toPrecision(2)}%`);
    return `1 h of production identical (pending Quintessence ${t.pendingQuintessence.toExponential(2)})`;
  }, true);
  await check('No save writes attempted', async () => {
    if (blockedWrites.length) throw new Error(`blocked: ${[...new Set(blockedWrites)].join(', ')}`);
    return 'none';
  });
  return { ok: checks.every(c => c.ok || c.optional), checks };
}

export const formatChecks = (r) => r.checks.map(c => `  ${c.ok ? '✓' : c.optional ? '⚠' : '✗'} ${c.name}${c.detail ? `: ${c.detail}` : ''}`).join('\n');

// Stand-alone (used by the auto-sync, in its own process so two game builds never share one).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = n => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
  const r = await runSelftest({ engineDir: opt('engine'), savePath: opt('save'), slot: Number(opt('slot') ?? 1) });
  if (args.includes('--json')) process.stdout.write('\n' + JSON.stringify(r) + '\n');
  else console.log(formatChecks(r));
  process.exit(r.ok ? 0 : 1);
}
