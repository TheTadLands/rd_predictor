// Brush planner (rd brushes): which brush loadout to have equipped when, over the rest of a redraw,
// to end with the most pending Quintessence.
//
// Production model (the game's, re-implemented; inputs read from the save):
//   - concept rows Graphite ← Wax ← Charcoal ← … ← Gold Leaf: each row with at least one milestone
//     produces the row below at  count × rate  per game-second, where rate = milestone multiplier ×
//     concept boost × universe/recycling/brush multiplier × victory boost × easy-mode bonus;
//   - Graphite produces raw Quintessence output at  count × qeRate;
//   - pending Quintessence takes that output through the accrual limit (each doubling past your total
//     Quintessence counts at a lower weight). The weight depends only on the pending amount, so the
//     final pending Quintessence depends only on the total raw output over the period.
// With rates fixed during a step, one step is an exact linear map of the row counts, so the total
// raw output is linear in the starting counts and the plan is optimised exactly with a
// forward/backward sweep (coordinate ascent on the loadout of each step).
//
// Only prestige effects count here: concept production (concept:<currency>) and Quintessence (qe).
// Currency reward effects (reward:<currency>) don't change production and are ignored.

const isPrestige = k => k === 'qe' || k.startsWith('concept:');

// "2h30m", "2h 30m 30s", "90m", "1.5h", "1d", "2:30" (h:mm) → seconds. Returns NaN if not a duration.
export function parseDuration(text) {
  const t = String(text).trim().toLowerCase();
  let m = /^(\d+):([0-5]\d)$/.exec(t);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60;
  const unit = { d: 86400, h: 3600, m: 60, s: 1 };
  const parts = t.replace(/\s+/g, '');
  if (!/^(\d+(\.\d+)?[dhms])+$/.test(parts)) return NaN;
  let total = 0;
  for (const [, n, , u] of parts.matchAll(/(\d+(\.\d+)?)([dhms])/g)) total += Number(n) * unit[u];
  return total > 0 ? total : NaN;
}
export const formatClock = s => { const m = Math.round(s / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
export const formatDuration = s => { const m = Math.round(s / 60), h = Math.floor(m / 60); return h ? `${h}h${m % 60 ? `${m % 60}m` : ''}` : `${m}m`; };

// Milestone multiplier: ×1 at milestone 1, then ×1e3 (2–4), ×1e6 (5–7), ×1e9 (8–10), ×1e12 (11).
function milestoneMultiplier(D, c) {
  let e = new D(1);
  for (let n = 2; n <= c; n++) e = e.times(n <= 4 ? 1e3 : n <= 7 ? 1e6 : n <= 10 ? 1e9 : n === 11 ? '1e12' : 1);
  return e;
}
// Rarity-victory concept boosts (skills that scale a row with victories of a rarity).
const VICTORY_BOOST = { Wax: ['waxRarityVictoryConceptBoost', 1e-5], Charcoal: ['charcoalRarityVictoryConceptBoost', 3e-5], Coffee: ['coffeeRarityVictoryConceptBoost', 5e-5], Ink: ['inkRarityVictoryConceptBoost', 1e-4] };
const boostKey = r => `${r === 'Gold Leaf' ? 'goldLeaf' : r.toLowerCase()}ConceptBoost`;

// Everything the plan needs from the save, with brush effects factored out.
export function buildModel(g, s) {
  const D = s.pendingQuintessence.constructor;
  const rows = g.conceptRows, mv = s.multiverse, col = mv.collectibles ?? { brushes: [], equipped: [] };
  const noBrushMv = { ...mv, collectibles: { ...col, equippedEffects: {} } };
  const easy = s.gameMode === 'easy' ? 10 : 1;
  // Per-row production rate into the row below, without brushes.
  const rate = rows.map((r, i) => {
    if (i === 0) return new D(0);
    const c = s.conceptMilestones?.[r] || 0;
    if (c <= 0) return new D(0);
    let x = milestoneMultiplier(D, c);
    const boost = Number(s.fundamentals[boostKey(r)] || 0);
    if (boost > 0) x = x.times(1 + boost / 100);
    x = x.times(g.conceptMultiplier(noBrushMv, r));
    const vb = VICTORY_BOOST[r];
    if (vb && Number(s.fundamentals[vb[0]] || 0) > 0) x = x.times(new D(1).plus(new D(s.conceptVictoryBoostCounts?.[r] || 0).times(vb[1])));
    return x.times(easy);
  });
  // Quintessence output per Graphite per game-second, without brushes.
  const gm = s.conceptMilestones?.Graphite || 0;
  const counts = s.availableSketchCountsByRarity || {};
  const galleryEmpty = s.redrawVictories > 0 && ['scrap', 'rough', 'framed', 'opus', 'masterpiece'].every(k => (counts[k] || 0) <= 0);
  const qeRate = gm <= 0 ? new D(0) : milestoneMultiplier(D, gm)
    .times(new D(1).plus(new D(s.fundamentals.quintessenceGain).div(100)))
    .times(new D(s.quintessencePinnacleMultiplier))
    .times(g.qeMultiplier(noBrushMv, s.glossaryMultiplier))
    .times(g.emptyGalleryMultiplier(mv, galleryEmpty))
    .times(easy);
  if (!(s.redrawCount > 0)) throw new Error('rd brushes needs at least one redraw in this save.');
  // Brushes with a prestige effect (concept production or Quintessence); others can't help here.
  const brushes = (col.brushes || []).filter(b => !b.toBeRecycled && Object.keys(b.effects || {}).some(isPrestige));
  const slots = g.hasPerk(s, 'second-brush-slot') ? 2 : 1;
  const presets = (col.presets || []).filter(p => Array.isArray(p.brushIds));
  return {
    D, rows, rate, qeRate, brushes, slots, presets,
    equipped: (col.equipped || []).filter(Boolean),
    locked: g.brushesLocked(mv),
    accel: Number(s.fundamentals.timeAcceleration || 1),
    pending: s.pendingQuintessence,
    softcapBase: s.totalQuintessenceGained,
    counts: rows.map(r => new D(s.concepts?.[r] || 0)),
    weight: tier => g.softcapWeight(tier, mv),
    elapsed: Math.max(0, (s.activeTime || 0) + (s.offlineTime || 0)), // universe time so far (accrual window)
    window(seconds) { return g.qeWindow(mv, this.elapsed, seconds); },
    brushById: new Map((col.brushes || []).map(b => [b.id, b])),
  };
}

// Combined prestige effects of a set of brushes (equipped brushes multiply).
export function loadoutEffects(brushes) {
  const e = {};
  for (const b of brushes) for (const [k, v] of Object.entries(b.effects || {})) if (isPrestige(k) && v) e[k] = (e[k] || 1) * v;
  return e;
}
// Every loadout worth trying: each brush alone with one slot; each pair with two.
export function candidateLoadouts(model) {
  const b = model.brushes, out = [];
  if (model.slots >= 2 && b.length >= 2) { for (let i = 0; i < b.length; i++) for (let j = i + 1; j < b.length; j++) out.push([b[i], b[j]]); }
  else for (const x of b) out.push([x]);
  return out;
}

// One step of `seconds` real time with a loadout: M (row counts after = M · counts before) and
// c (raw Quintessence output during the step = c · counts before). Upper-triangular chain solution:
//   M[j][k] = (rate_{j+1} … rate_k) · n^(k−j)/(k−j)!,   c[k] = qeRate · (rate_1 … rate_k) · n^(k+1)/(k+1)!
function stepMaps(model, effects, seconds) {
  const { D, rows, accel } = model, K = rows.length, n = new D(seconds * accel);
  const r = model.rate.map((x, i) => i === 0 ? x : x.times(effects[`concept:${rows[i]}`] || 1));
  const q = model.qeRate.times(effects.qe || 1);
  const pw = [new D(1)]; for (let i = 1; i <= K + 1; i++) pw.push(pw[i - 1].times(n).div(i)); // n^i / i!
  const M = Array.from({ length: K }, () => Array(K).fill(null));
  for (let j = 0; j < K; j++) { let prod = new D(1); for (let k = j; k < K; k++) { if (k > j) prod = prod.times(r[k]); M[j][k] = prod.times(pw[k - j]); } }
  const c = []; let prod = q;
  for (let k = 0; k < K; k++) { if (k > 0) prod = prod.times(r[k]); c.push(prod.times(pw[k + 1])); }
  return { M, c };
}
const apply = (D, M, x) => M.map((row, j) => { let s = new D(0); for (let k = j; k < x.length; k++) s = s.plus(row[k].times(x[k])); return s; });
const dot = (D, a, x) => { let s = new D(0); for (let k = 0; k < x.length; k++) s = s.plus(a[k].times(x[k])); return s; };

// Softcap tier of a pending Quintessence amount, as the game numbers it in its "Softcap Reached /
// Increased! (Tier N)" notifications: 0 below your total Quintessence, then +1 per doubling.
export function softcapTier(model, k) {
  const m = model.softcapBase;
  if (k.lt(m) || k.lte(0) || m.lte(0)) return 0;
  const r = k.div(m), n = r.toNumber();
  return Math.floor(Number.isFinite(n) ? Math.log2(Math.max(1, n)) : r.log10() / Math.log10(2)) + 1;
}

// Pending Quintessence after `raw` output, through the accrual limit (the game's tiered loop).
export function accrue(model, raw) {
  const { D } = model, m = model.softcapBase;
  let k = model.pending, left = raw;
  for (let guard = 0; left.gt(0) && guard < 100000; guard++) {
    const E = k.div(m), L = E.lt(1) ? -1 : Math.floor(Math.log2(E.toNumber()) + 1e-12);
    const w = L === -1 ? 1 : model.weight(L + 1);
    const next = m.times(Math.pow(2, L + 1)), room = next.minus(k);
    if (room.lte(0)) { k = next.times(1.0000000001); continue; }
    if (!(w > 0)) break;
    const need = room.div(w);
    if (need.gte(left)) { k = k.plus(left.times(w)); break; }
    k = next; left = left.minus(need);
  }
  return k;
}

// Best schedule over `seconds` of real time, in steps of `stepSeconds`.
export function plan(model, seconds, stepSeconds) {
  const { D } = model;
  const qeSeconds = Math.min(seconds, model.window(seconds));
  const horizon = qeSeconds; // output after the accrual window ends can't count
  const N = Math.max(1, Math.round(horizon / stepSeconds)), dt = horizon / N;
  const loadouts = candidateLoadouts(model);
  if (!loadouts.length) return { loadouts, horizon, qeSeconds, N, dt, schedule: [] };
  const maps = loadouts.map(l => stepMaps(model, loadoutEffects(l), dt));
  const zero = model.rows.map(() => new D(0));
  // Total raw output of a schedule (array of loadout indices, one per step).
  const total = sched => { let x = model.counts, raw = new D(0); for (const i of sched) { raw = raw.plus(dot(D, maps[i].c, x)); x = apply(D, maps[i].M, x); } return raw; };
  // Coordinate ascent: b[i] = value (raw output from step i on) of one unit of each row at step i.
  const improve = sched => {
    for (let pass = 0; pass < 50; pass++) {
      const b = Array(N + 1); b[N] = zero;
      for (let i = N - 1; i >= 0; i--) { const { M, c } = maps[sched[i]]; b[i] = c.map((ck, k) => { let s = ck; for (let j = 0; j <= k; j++) s = s.plus(b[i + 1][j].times(M[j][k])); return s; }); }
      let x = model.counts, changed = false;
      for (let i = 0; i < N; i++) {
        // Value of each loadout for this step: its own output plus what the rows it leaves are worth later.
        const value = l => { const { M, c } = maps[l]; return dot(D, c, x).plus(dot(D, b[i + 1], apply(D, M, x))); };
        const cur = value(sched[i]);
        let best = sched[i], bestV = cur;
        for (let l = 0; l < maps.length; l++) { if (l === sched[i]) continue; const v = value(l); if (v.gt(bestV)) { bestV = v; best = l; } }
        // switch only for a real gain (not rounding noise)
        if (best !== sched[i] && bestV.gt(cur.times(1 + 1e-9))) { sched[i] = best; changed = true; }
        x = apply(D, maps[sched[i]].M, x);
      }
      if (!changed) break;
    }
    return sched;
  };
  // Constant loadouts (the baselines), then improve from the best one and from the current one.
  const constant = loadouts.map((_, l) => ({ l, raw: total(Array(N).fill(l)) }));
  constant.sort((a, b) => b.raw.cmp(a.raw));
  const cur = loadouts.findIndex(l => l.length === model.equipped.length && l.every(b => model.equipped.includes(b.id)));
  // One start (the best single loadout) is enough: starting from every other loadout gave the
  // identical plan in testing.
  const sched = improve(Array(N).fill(constant[0].l));
  const best = { sched, raw: total(sched) };
  // Merge steps into phases.
  const schedule = [];
  best.sched.forEach((l, i) => { const last = schedule.at(-1); if (last && last.l === l) last.to = (i + 1) * dt; else schedule.push({ l, from: i * dt, to: (i + 1) * dt }); });
  return { loadouts, horizon, qeSeconds, N, dt, schedule, raw: best.raw, constant, current: cur };
}

// The model `seconds` later with a fixed loadout (e.g. from the save's time to now, with the
// brushes currently equipped).
export function advance(model, effects, seconds) {
  if (!(seconds > 0)) return model;
  const r = simulateFixed(model, effects, seconds);
  return { ...model, counts: r.counts, pending: r.pending, elapsed: model.elapsed + seconds };
}

// Game-equivalent run of a fixed loadout (for checking against the game's own Time Skip).
export function simulateFixed(model, effects, seconds) {
  const { M, c } = stepMaps(model, effects, seconds);
  const counts = apply(model.D, M, model.counts);
  const raw = dot(model.D, c, model.counts);
  return { counts, pending: accrue(model, raw) };
}
