// Drives the game's own combat engine (unpacked from app.asar) headlessly.
// The save is only ever read: see installSaveBridge in env.mjs.
import { installSaveBridge, blockedWrites } from './env.mjs';
import { locateGame } from './locate.mjs';

// The game's combat-log recorder (the in-game combat log UI). It only records history for display,
// never feeds back into combat and draws no random numbers, so the simulator can skip it.
const RECORDER_METHODS = ['beginEncounter', 'setResolutionTime', 'beginAction', 'recordOutcome', 'recordCalculation', 'recordHealthTransition', 'noteVictories', 'finalizeEncounter'];
function disableCombatLog(rec) {
  const missing = RECORDER_METHODS.filter(m => typeof rec[m] !== 'function');
  if (missing.length) throw new Error(`Combat-log recorder changed (missing ${missing.join(', ')}). Run with --keep-combat-log, or update the simulator for this game version.`);
  for (const m of RECORDER_METHODS) rec[m] = () => {};
  rec.batchPublication = (fn) => fn();
}

export async function loadEngine({ savePath, engineDir, slot = 1, keepCombatLog = false, assumeMaxed = [], saveText }) {
  saveText = installSaveBridge(savePath, slot, saveText);
  // When the game wrote this save (its own record; falls back to the in-game save time).
  let savedAt = null;
  try { const env = JSON.parse(saveText.trimStart().startsWith('{') ? saveText : Buffer.from(saveText, 'base64').toString('utf8')); savedAt = env.meta?.savedAt ?? env.state?.lastSaveTime ?? null; } catch { /* unknown */ }
  const g = await locateGame(engineDir); // finds each piece by what it is, not its minified name
  if (!keepCombatLog) disableCombatLog(g.recorder);
  const store = g.store;
  const table = g.sketchTable;  // sketch (enemy) table, keyed by id
  // Select the slot the way the game does at startup: it *reads* the last-slot value from the
  // bridge (ours answers `slot`). Unlike the slot setter, this path never tries to write anything.
  const selected = await g.selectLastSlot();
  if (selected !== slot) throw new Error(`Slot selection failed (got ${selected})`);
  await store.persist.rehydrate();
  const s = store.getState();
  if (!s.playerStats || Number(s.playerStats.maxHp) <= 10) throw new Error('Save did not load (stats are defaults). If the game was saving at that moment, just run again.');
  // Death cooldown exactly as the game computes it on defeat:
  // fundamentals.deathRecovery (10 s − 0.1 s per Swift Recovery level), halved during battle speedup.
  const deathCooldownSeconds = () => { const st = store.getState(); return g.deathCooldown(st, st.fundamentals.deathRecovery); };
  // Gallery exactly as the game builds it in its default order: the master sketch list filtered to
  // this redraw's sketches, cut off at (last beaten sketch + lookahead), hidden sketches removed.
  // Computed from the save as loaded (simulations patch victories in memory later).
  const master = g.masterList;
  const list = g.galleryFilter(master, s.availableSketches ?? []);
  const cut = g.galleryCut(list, s.sketchVictories ?? {}, s.fundamentals.lookahead);
  const hidden = new Set(s.showHiddenSketches ? [] : (s.hiddenSketches ?? []));
  const ids = l => l.filter(x => !hidden.has(x.id)).map(x => x.id);
  const gallery = { visible: ids(list.slice(0, cut)), beyond: ids(list.slice(cut)), masterOrder: master.map(x => x.id), lookahead: s.fundamentals.lookahead };
  // What-if: grant these sketches' remaining victories, as Showdown would (in memory only).
  const assumeMaxedNow = id => grantVictoriesToMax(store, g, id);
  for (const id of assumeMaxed) assumeMaxedNow(id);
  return { store, table, blockedWrites, baseline: s, deathCooldownSeconds, gallery, assumeMaxedNow, saveText, savedAt };
}

// Adds a sketch's remaining victories up to the max, with their stat rewards, through the same
// function the game uses for Showdown: reward decay, boosters and universe multipliers apply, and
// your stats are recomputed as the game does. Currency rewards are left out (spending them is up
// to you). Returns the number of victories added.
export function grantVictoriesToMax(store, g, id) {
  const st = store.getState(), sketch = g.sketchTable[id];
  if (!sketch) throw new Error(`Unknown sketch "${id}"`);
  const have = st.sketchVictories?.[id] || 0, add = st.fundamentals.maxVictories - have;
  if (add <= 0) return 0;
  const rd = st.fundamentals.rewardDecay;
  const decay = typeof rd?.toNumber === 'function' ? rd.toNumber() : rd || 1;
  const immune = name => !!g.statDefs[name]?.isDecayImmune;
  const weight = g.rewardSpan(have, add, decay);
  const immuneWeight = decay !== 1 && sketch.rewards.some(r => immune(r.statName)) ? g.rewardSpan(have, add, 1) : weight;
  const stats = {};
  for (const r of sketch.rewards) {
    const gain = r.amount.times(immune(r.statName) ? immuneWeight : weight);
    stats[r.statName] = stats[r.statName] ? stats[r.statName].plus(gain) : gain;
  }
  st.processCombatRewards(id, add, stats, {}, 0, 'showdown');
  return add;
}

// The Artist isn't in the sketch table until challenged: the game builds it per universe
// (universe artistStats scaled by difficulty) and registers it under this id.
export const ARTIST_ID = 'mv-artist';

export function resolveEnemy(table, query) {
  if (/^(the )?artist$|^mv-artist$/i.test(query.trim())) return ARTIST_ID;
  if (table[query]) return query;
  const q = query.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  const hits = Object.values(table).filter(e =>
    e.id.toLowerCase().replace(/[\s_-]+/g, ' ') === q || (e.name || '').toLowerCase() === q);
  if (hits.length === 1) return hits[0].id;
  const fuzzy = q ? Object.values(table).filter(e => e.id.toLowerCase().includes(q) || (e.name || '').toLowerCase().includes(q)) : [];
  if (fuzzy.length === 1) return fuzzy[0].id;
  if (fuzzy.length) throw new Error(`"${query}" matches several sketches: ${fuzzy.slice(0, 10).map(e => e.name).join(', ')}${fuzzy.length > 10 ? ', …' : ''}. Use more of the name.`);
  const close = closest(query.toLowerCase().trim(), Object.values(table).map(e => (e.name || e.id).toLowerCase()), 3);
  throw new Error(`No sketch called "${query}".${close.length ? ` Did you mean: ${close.map(n => Object.values(table).find(e => (e.name || e.id).toLowerCase() === n).name).join(', ')}?` : ''} (rd list shows every name.)`);
}

// Up to `n` candidates closest to `word` by edit distance, if reasonably close.
export function closest(word, candidates, n = 1) {
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  return [...new Set(candidates)].map(c => [c, dist(word, c)]).filter(([c, d]) => d <= Math.max(2, Math.floor(Math.max(word.length, c.length) / 3)))
    .sort((a, b) => a[1] - b[1]).slice(0, n).map(([c]) => c);
}

// Starts a fight the same way the game's Challenge button does and returns its initial combat state.
// erased: true = Precise Eraser applied to this sketch, false = not, undefined = as in the save.
export function makeTemplate(store, enemyId, { battleSpeedup = false, statOverrides = {}, erased, baselineErased } = {}) {
  const st = store.getState();
  const erasedSet = new Set(baselineErased ?? st.erasedSketchIds);
  if (erased === true) erasedSet.add(enemyId);
  if (erased === false) erasedSet.delete(enemyId);
  const patch = {
    // Artist: the Challenge button refuses once it's defeated in this universe; allow a what-if.
    ...(enemyId === ARTIST_ID && st.multiverse.currentUniverseArtistDefeated
      ? { multiverse: { ...st.multiverse, currentUniverseArtistDefeated: false } } : {}),
    erasedSketchIds: erasedSet, // read by challengeSketch (enemy HP) and every combat tick (Varnish)
    sketchVictories: { ...st.sketchVictories, [enemyId]: 0 }, // avoid the max-victories gate
    combatDiscoveryAnimation: null,
    challengeCooldownUntil: 0,
    combatState: { ...st.combatState, isFighting: false, enemyId: null },
    trainingState: { ...st.trainingState, isActive: false },
    activeBattleSpeedupRemainingSeconds: battleSpeedup ? 1e9 : 0,
  };
  if (Object.keys(statOverrides).length) {
    const ps = { ...st.playerStats };
    for (const [k, v] of Object.entries(statOverrides)) ps[k] = ps[k]?.constructor ? new ps[k].constructor(v) : v;
    patch.playerStats = ps;
  }
  store.setState(patch);
  store.getState().challengeSketch(enemyId);
  if (!store.getState().combatState.isFighting) {
    // First encounter plays a discovery animation; skip it like the game's timer does.
    store.setState({ combatDiscoveryAnimation: { type: 'encounter', sketchId: enemyId, blocking: false } });
    store.getState().challengeSketch(enemyId);
    store.setState({ combatDiscoveryAnimation: null });
  }
  const cs = store.getState().combatState;
  if (!cs.isFighting || cs.enemyId !== enemyId) throw new Error(`Could not start a fight against ${enemyId}`);
  return cs;
}

const fresh = (t) => ({
  ...t,
  statuses: { player: { ...t.statuses.player }, enemy: {} },
  pendingCombatEffects: [],
  playerAttackCount: 0,
  featBattleFlags: 0,
  isInFlowState: false,
});

// Computed in the game's big-number type: HP can exceed what a plain number holds.
const hpLeft = (cs, t) => Math.min(1, Math.max(0, cs.currentEnemyHp.div(t.enemyMaxHp).toNumber()));

// Runs one fight to completion in simulated time. Returns { win, ms } (game-time ms, already
// scaled by time acceleration / speedup, i.e. what you would see on screen); losses also carry
// left: the enemy's HP left as a fraction of its starting HP (how close the fight came).
export function runFight(store, template, capMs) {
  const start = template.startTime;
  // Fight state is swapped directly on the live state object rather than via setState: the combat
  // tick only reads store.getState().combatState, and setState would run the save middleware
  // (rebuilding a copy of the whole game state) on every combat step.
  const live = store.getState();
  live.combatState = fresh(template);
  const horizon = start + capMs;
  let guard = 0;
  for (;;) {
    const st = store.getState();
    if (st !== live) throw new Error('Store state was replaced during a fight');
    const cs = st.combatState;
    if (cs.currentEnemyHp.lte(0)) return { win: true, ms: cs.processedCombatTime - start };
    if (cs.currentPlayerHp.lte(0)) return { win: false, ms: cs.processedCombatTime - start, left: hpLeft(cs, template) };
    const r = st.consolidateCombatTick(horizon, false);
    if (!r.combatState || r.combatState.processedCombatTime >= horizon) {
      const c = r.combatState || cs;
      if (c.currentEnemyHp.lte(0)) return { win: true, ms: c.processedCombatTime - start };
      if (c.currentPlayerHp.lte(0)) return { win: false, ms: c.processedCombatTime - start, left: hpLeft(c, template) };
      return { win: false, ms: capMs, timeout: true };
    }
    live.combatState = r.combatState;
    if (++guard > 5e6) throw new Error('Fight did not progress');
  }
}
