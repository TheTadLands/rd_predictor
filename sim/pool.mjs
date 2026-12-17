// Parallel Monte Carlo: a pool of worker threads, each with its own engine copy, running batches of fights.
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const workerUrl = new URL('./worker.mjs', import.meta.url);

// ---------- statistics ----------
const Z = 1.96;
// Wilson score interval: well-behaved at 0 wins (upper bound ≈ 3.84/n) and near 100%.
export function wilson(wins, n) {
  if (!n) return [0, 1];
  const p = wins / n, z2 = Z * Z, d = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / d, h = (Z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / d;
  return [wins === 0 ? 0 : Math.max(0, c - h), wins === n ? 1 : Math.min(1, c + h)];
}

// Enemy HP left at your losses, from the histogram of 0.1% bins (bin i: up to i/1000 left):
// median, the closest 1 in 100 losses, and the single closest. Values round up, so a near miss is
// never shown as 0%. Null when there were no losses to measure.
function hpLeftStats(hist) {
  if (!hist) return null;
  let total = 0; for (const c of hist) total += c;
  if (!total) return null;
  const at = (q) => { const k = Math.ceil(q * total); let run = 0; for (let i = 0; i < hist.length; i++) { run += hist[i]; if (run >= k) return i / (hist.length - 1); } return 1; };
  return { losses: total, min: at(1 / total), p1: at(0.01), median: at(0.5) };
}

// Summary of an aggregate {n, wins, winMs, lossMs, timeouts, cooldown, left}.
export function summarize(a, horizonS) {
  const p = a.n ? a.wins / a.n : 0;
  const [lo, hi] = wilson(a.wins, a.n);
  const W = a.wins ? a.winMs / a.wins / 1000 : 0;          // avg winning fight (s)
  const lossAvg = a.n > a.wins ? a.lossMs / (a.n - a.wins) / 1000 : 0;
  const L = lossAvg + a.cooldown;                            // one failed attempt incl. death cooldown (s)
  // Attempts until first win ~ Geometric(p).
  const expected = pp => pp <= 0 ? Infinity : (1 / pp - 1) * L + W;
  const quantile = (pp, q) => pp >= 1 ? W : pp <= 0 ? Infinity : Math.max(0, Math.ceil(Math.log(1 - q) / Math.log(1 - pp)) - 1) * L + W;
  const E = expected(p), Ebest = expected(hi), Eworst = expected(lo);
  const relErr = a.wins ? (Eworst - Ebest) / 2 / E : Infinity;  // ± half-width of the 95% CI, relative
  return {
    ...a, p, lo, hi, W: a.wins ? W : NaN, lossAvg, L, E, Ebest, Eworst, relErr,
    q50: quantile(p, 0.5), q90: quantile(p, 0.9), q99: quantile(p, 0.99),
    // Same percentiles at the upper bound on p: 95%-confidence lower bounds (used when there were
    // no wins, or the sketch was cut off at the horizon).
    q90best: quantile(hi, 0.9), q99best: quantile(hi, 0.99),
    // Fastest plausible median (using the upper bound on p): if even that exceeds the horizon,
    // a 50% chance of a first win takes longer than the horizon with 95% confidence.
    q50best: quantile(hi, 0.5),
    beyondHorizon: isFinite(horizonS) && quantile(hi, 0.5) > horizonS,
    zero: a.wins === 0,
    hpLeft: hpLeftStats(a.left),
  };
}

// ---------- seeding ----------
const hashStr = (s) => { let h = 2166136261; for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const batchSeed = (seed, enemyId, k) => (Math.imul(hashStr(enemyId) ^ seed, 2654435761) + Math.imul(k + 1, 0x85ebca6b)) >>> 0;
// Batch k's size is fixed by k (small first so easy sketches finish fast), keeping runs reproducible.
const batchSize = (k) => Math.min(250 * 2 ** k, 2000);

// ---------- pool ----------
export class Pool {
  constructor(threads, workerData) {
    this.workers = Array.from({ length: threads }, () => new Worker(workerUrl, { workerData }));
    this.ready = Promise.all(this.workers.map(w => new Promise((res, rej) => {
      const onMsg = (m) => { if (m.ready) { w.off('message', onMsg); res(); } };
      w.on('message', onMsg); w.once('error', rej);
    })));
    this.nextId = 0;
  }

  close() { return Promise.all(this.workers.map(w => w.terminate())); }

  // Runs one simulation (sketch × eraser setting). Stops when the first of these holds, checked in
  // batch order so the result does not depend on thread timing:
  //  - fixedFights given: exactly that many fights
  //  - precision: ±targetRelErr on expected time to first win (after minFights)
  //  - horizon: median time to first win is beyond horizonS with 95% confidence (after minFights)
  //  - time limit: timeLimitS of wall time (non-deterministic; flagged in the result)
  async simulate({ enemyId, erased, speedup = false, overrides = {}, seed = 1, capMs, fixedFights,
    targetRelErr = 0.10, minFights = 400, horizonS = 86400, timeLimitS = 60 }) {
    await this.ready;
    const started = performance.now();
    const agg = { n: 0, wins: 0, winMs: 0, lossMs: 0, timeouts: 0, cooldown: 0, enemyHp: 0, left: null };
    const pending = new Map();   // batch index -> result, waiting for earlier batches
    let issued = 0, issuedFights = 0, merged = 0, inFlight = 0, stop = null, error = null, busyMs = 0;
    const sentAt = new Map();
    // Shared stop flag: once the stopping rule is met, workers abandon their (already
    // unusable) batches between fights instead of finishing them. Batches are merged in
    // order, so every batch still running at that point would have been discarded anyway:
    // results are unchanged, only the wait is removed.
    const abort = new Int32Array(new SharedArrayBuffer(4));
    const setStop = (reason) => { stop = reason; Atomics.store(abort, 0, 1); };

    return new Promise((resolve, reject) => {
      const finishIfDone = () => {
        if ((stop || error) && inFlight === 0) {
          this.workers.forEach(w => w.removeAllListeners('message'));
          if (error) return reject(new Error(error));
          resolve({ ...summarize(agg, horizonS), stop, seconds: (performance.now() - started) / 1000, threads: this.workers.length, issuedFights, workerSeconds: busyMs / 1000 });
        }
      };
      const checkStop = () => {
        if (fixedFights) { if (agg.n >= fixedFights) setStop('fixed'); return; }
        const s = summarize(agg, horizonS);
        if (agg.n >= minFights && s.relErr <= targetRelErr) setStop('precision');
        else if (agg.n >= minFights && s.beyondHorizon) setStop('horizon');
        else if ((performance.now() - started) / 1000 > timeLimitS) setStop('time-limit');
      };
      const dispatch = (w) => {
        if (stop || error) return;
        if (fixedFights && issuedFights >= fixedFights) return;
        const k = issued++;
        const fights = fixedFights ? Math.min(batchSize(k), fixedFights - issuedFights) : batchSize(k);
        issuedFights += fights; inFlight++;
        sentAt.set(k, performance.now());
        w.postMessage({ id: k, enemyId, erased, speedup, overrides, fights, capMs, seed: batchSeed(seed, enemyId, k), abort });
      };
      for (const w of this.workers) {
        w.on('message', (m) => {
          inFlight--; busyMs += performance.now() - (sentAt.get(m.id) ?? performance.now());
          if (!m.ok) { error = m.error; return finishIfDone(); }
          if (!m.aborted) pending.set(m.id, m); // aborted batches only occur after stop: never merged
          while (!stop && pending.has(merged)) {
            const r = pending.get(merged); pending.delete(merged); merged++;
            agg.n += r.n; agg.wins += r.wins; agg.winMs += r.winMs; agg.lossMs += r.lossMs; agg.timeouts += r.timeouts;
            agg.cooldown = r.cooldown; agg.enemyHp = r.enemyHp;
            if (!agg.left) agg.left = new Uint32Array(r.left.length);
            for (let i = 0; i < r.left.length; i++) agg.left[i] += r.left[i];
            checkStop();
          }
          if (!stop && (performance.now() - started) / 1000 > timeLimitS && !fixedFights) setStop('time-limit');
          dispatch(w);
          finishIfDone();
        });
        dispatch(w);
      }
    });
  }
}
