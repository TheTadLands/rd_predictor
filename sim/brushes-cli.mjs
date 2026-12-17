// rd brushes <time>: print the brush schedule that ends with the most pending Quintessence.
import { locateProduction } from './locate.mjs';
import { buildModel, plan, accrue, advance, softcapTier, loadoutEffects, formatClock, formatDuration } from './brushes.mjs';

const short = x => x.toExponential(2).replace('e+', 'e');
const effectText = e => Object.entries(e).map(([k, v]) => `${k === 'qe' ? 'QE' : k.slice(8)} ×${+v.toFixed(2)}`).join(', ');
const loadoutText = l => l.map(b => effectText(loadoutEffects([b]))).join(' + ');
const STEP = 60; // whole minutes, like the game's preset timer

export async function brushPlan({ engineDir, state, seconds, savedAt, log, fail }) {
  let g, model;
  try { g = await locateProduction(engineDir); model = buildModel(g, state); } catch (e) { fail(e.message); }
  log(`Brush plan for the next ${formatDuration(seconds)} · ${model.slots} brush slot${model.slots > 1 ? 's' : ''} · time acceleration ${model.accel}×`);
  if (model.locked) { log('\nBrush changes are locked in this universe, so there is nothing to plan.'); return; }
  if (!model.brushes.length) { log('\nNone of your brushes has a concept production or Quintessence effect, so there is nothing to plan.'); return; }

  // Start from now: production since the save was written, with the brushes equipped then.
  const equipped = model.equipped.map(id => model.brushById.get(id)).filter(Boolean);
  const sinceSave = savedAt ? Math.min(3600, Math.max(0, (Date.now() - savedAt) / 1000)) : 0;
  model = advance(model, loadoutEffects(equipped), sinceSave);
  log(`Pending Quintessence now: ${short(model.pending)} · softcap tier ${softcapTier(model, model.pending)}${sinceSave >= 1 ? ` (includes ${Math.round(sinceSave)} s of production since the save)` : ''}`);
  log('');

  const t0 = performance.now();
  const p = plan(model, seconds, STEP);
  if (p.qeSeconds < seconds) log(`Quintessence stops accruing in this universe after ${formatDuration(p.qeSeconds)}, so the plan covers that much.\n`);

  // Preset holding each phase's brushes, and the X for its "Equip in X minutes" timer (the phase's
  // start). Each brush is used once (the plan moves down the concept chain), so one timer per preset suffices.
  const timers = g.hasPerk(state, 'advanced-brush-settings');
  const presetFor = l => model.presets.find(pr => { const ids = pr.brushIds.filter(Boolean); return ids.length === l.length && l.every(b => ids.includes(b.id)); });
  const rows = p.schedule.map((ph, n) => {
    const l = p.loadouts[ph.l], preset = presetFor(l);
    const timer = n === 0 ? 'now' : preset ? String(Math.round(ph.from / 60)) : 'no preset';
    return { from: formatClock(ph.from), to: formatClock(ph.to), what: loadoutText(l), preset: preset ? `"${preset.name}"` : '—', timer };
  });
  const w = Math.max(...rows.map(r => r.what.length), 'brush'.length);
  const head = `${'from'.padEnd(7)}${'to'.padEnd(7)}${(model.slots > 1 ? 'brushes' : 'brush').padEnd(w + 3)}${'preset'.padEnd(9)}${timers ? 'timer (min)' : ''}`;
  log(head); log('─'.repeat(head.length));
  for (const r of rows) log(`${r.from.padEnd(7)}${r.to.padEnd(7)}${r.what.padEnd(w + 3)}${r.preset.padEnd(9)}${timers ? r.timer : ''}`);
  log('');

  const final = accrue(model, p.raw), gain = final.minus(model.pending);
  const vs = (raw) => { const f = accrue(model, raw), gn = f.minus(model.pending); return `${short(f)}  (this plan gains ${gain.div(gn.gt(0) ? gn : 1).toNumber().toFixed(2)}× as much)`; };
  log(`Pending Quintessence at ${formatClock(p.horizon)}: ${short(final)}  (+${short(gain)}, softcap tier ${softcapTier(model, final)})`);
  const best = p.constant[0];
  log(`  best single ${model.slots > 1 ? 'pair' : 'brush'} all along (${loadoutText(p.loadouts[best.l])}): ${vs(best.raw)}`);
  if (p.current >= 0 && p.current !== best.l) log(`  your current ${model.slots > 1 ? 'brushes' : 'brush'} all along (${loadoutText(p.loadouts[p.current])}): ${vs(p.constant.find(c => c.l === p.current).raw)}`);
  log('');
  if (timers) {
    log('timer: the X for that preset\'s "Equip in X minutes" (right-click the preset). Load the first preset now and start the');
    log('other timers right away: they count from when you start them, so any delay shifts every switch by that much.');
    if (rows.some(r => r.timer === 'no preset')) log('"no preset": save that brush in a preset to put it on a timer.');
  }
  log('Times are from now. Only concept production and Quintessence effects count; currency rewards and idle currency gain are ignored, and milestones stay as they are.');
  log(`[${((performance.now() - t0) / 1000).toFixed(1)} s]`);
}
