// Worker thread: loads its own copy of the game engine + save (read-only) and runs batches of fights.
import { parentPort, workerData } from 'node:worker_threads';
import { loadEngine, makeTemplate, runFight } from './engine.mjs';

console.log = console.info = console.warn = console.debug = () => {};

// Seedable PRNG (sfc32, seeded through splitmix32) replacing Math.random, so a batch's dice rolls
// depend only on (seed, sketch, batch index): runs are reproducible, and with/without-eraser
// comparisons share the same rolls (common random numbers).
const splitmix32 = (a) => () => { a |= 0; a = (a + 0x9e3779b9) | 0; let t = a ^ (a >>> 16); t = Math.imul(t, 0x21f0aaad); t ^= t >>> 15; t = Math.imul(t, 0x735a2d97); return ((t ^= t >>> 15) >>> 0); };
const sfc32 = (a, b, c, d) => () => { a |= 0; b |= 0; c |= 0; d |= 0; const t = (((a + b) | 0) + d) | 0; d = (d + 1) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); c = (c + t) | 0; return (t >>> 0) / 4294967296; };
const seedRandom = (seed) => { const sm = splitmix32(seed); const r = sfc32(sm(), sm(), sm(), sm()); for (let i = 0; i < 12; i++) r(); Math.random = r; };

const LEFT_BINS = 1000;
const { store, deathCooldownSeconds, baseline } = await loadEngine(workerData);
const baselineErased = new Set(baseline.erasedSketchIds);

parentPort.on('message', (job) => {
  try {
    // Cheap: puts the right stats / eraser / speedup state into the store and returns the fight's start state.
    const t = makeTemplate(store, job.enemyId, { battleSpeedup: job.speedup, statOverrides: job.overrides, erased: job.erased, baselineErased });
    seedRandom(job.seed);
    let wins = 0, winMs = 0, lossMs = 0, timeouts = 0;
    // Enemy HP left at each (non-timeout) loss, as a 0.1%-bin histogram: merges across batches exactly.
    const left = new Uint32Array(LEFT_BINS + 1);
    for (let i = 0; i < job.fights; i++) {
      if (Atomics.load(job.abort, 0)) { parentPort.postMessage({ id: job.id, ok: true, aborted: true }); return; }
      const r = runFight(store, t, job.capMs);
      if (r.timeout) timeouts++;
      if (r.win) { wins++; winMs += r.ms; } else lossMs += r.ms;
      if (!r.win && !r.timeout) left[Math.ceil(r.left * LEFT_BINS)]++;
    }
    parentPort.postMessage({ id: job.id, ok: true, n: job.fights, wins, winMs, lossMs, timeouts, left, cooldown: deathCooldownSeconds(), enemyHp: Number(t.enemyMaxHp) });
  } catch (err) {
    parentPort.postMessage({ id: job.id, ok: false, error: String(err?.stack || err) });
  }
});
parentPort.postMessage({ ready: true });
