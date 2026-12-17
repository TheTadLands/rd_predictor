// Finds the pieces of the game's code the simulator uses by what they are (shape / code content),
// not by their minified export names, which change with every game build. Each lookup must match
// exactly one export; otherwise loading stops with a message naming what couldn't be found.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = (f) => { try { return Function.prototype.toString.call(f); } catch { return ''; } };
const isFn = (v) => typeof v === 'function';
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

// The game's code is split into chunks named <chunk>-<hash>.js; the chunk names are stable.
export function chunkUrl(engineDir, chunk) {
  const f = readdirSync(engineDir).find(n => n.startsWith(chunk + '-') && n.endsWith('.js'));
  if (!f) throw new Error(`Game code chunk "${chunk}" not found in ${engineDir} (game update renamed it?)`);
  return pathToFileURL(join(engineDir, f)).href;
}

const SIGNATURES = {
  // zustand game store
  store: v => isFn(v) && isFn(v.getState) && v.persist && isFn(v.persist.rehydrate),
  // in-game combat log recorder
  recorder: v => isObj(v) && isFn(v.batchPublication) && isFn(v.recordOutcome) && isFn(v.recordHealthTransition),
  // sketch table: id -> sketch definition
  sketchTable: v => isObj(v) && Object.keys(v).length > 100 && Object.values(v).slice(0, 20).every(x => x?.id && x.stats && 'maxHp' in x.stats),
  // master sketch list (defines the gallery's default order)
  masterList: v => Array.isArray(v) && v.length > 100 && v.slice(0, 20).every(x => x?.id && x.stats),
  // startup slot selection: reads the last-used slot from the save bridge (never writes)
  selectLastSlot: v => isFn(v) && src(v).includes('readLastSlot') && !src(v).includes('writeLastSlot'),
  // death cooldown on defeat: (state, deathRecovery) => speedup active ? half : full
  deathCooldown: v => isFn(v) && v.length === 2 && /^\(?\w+,\s*\w+\)?\s*=>\s*\(?\s*\w+\(\w+\)\s*\?\s*\w+\s*\/\s*2\s*:\s*\w+\s*\)?$/.test(src(v)),
  // gallery: master list filtered to this redraw's sketches
  galleryFilter: v => isFn(v) && v.length === 2 && src(v).length < 120 && /new Set\(\w+\)/.test(src(v)) && /\.filter\(\(?\w+\)?=>\w+\.has\(\w+\.id\)\)/.test(src(v)),
  // reward decay: total reward weight of victories from..from+count (Showdown and wins use it)
  rewardSpan: v => isFn(v) && v.length === 3 && src(v).includes('Math.log1p') && /1\s*\/\s*\(1\s*\+\s*\(\w+\s*\+\s*\w+\)\s*\*\s*\w+\)/.test(src(v)),
  // stat definitions (which stats ignore reward decay)
  statDefs: v => isObj(v) && Object.keys(v).length >= 40 && v.attack && v.maxHp && Object.values(v).some(d => d && typeof d === 'object' && 'isDecayImmune' in d),
  // gallery: how many sketches are shown (last beaten + lookahead)
  galleryCut: v => isFn(v) && v.length === 3 && /Math\.min\(\w+\.length,\s*\w+\s*\+\s*1\s*\+\s*\w+\)/.test(src(v)),
};

// Behaviour checks for the small pure helpers, so a look-alike function can't slip through.
const PROBES = {
  galleryFilter: f => JSON.stringify(f([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['c', 'a']).map(x => x.id)) === '["a","c"]',
  rewardSpan: f => Number(f(0, 2, 1)) === 1.5 && Number(f(0, 3, 0)) === 3 && Number(f(5, 0, 1)) === 0,
  galleryCut: f => f([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], { b: 1 }, 1) === 3 && f([{ id: 'a' }], {}, 5) === 1,
};

export const locateGame = (engineDir) => locateBySignature(engineDir, SIGNATURES, PROBES, ['data-skill-tree', 'data-sketches', 'game-store']);

// Pure formula helpers used by the brush planner (rd brushes). Looked up separately so a game
// update that changes them only affects rd brushes, not the fight simulator.
const PRODUCTION_SIGNATURES = {
  // concept rows, bottom (produces Quintessence) to top
  conceptRows: v => Array.isArray(v) && v.length >= 5 && v[0] === 'Graphite' && v.every(x => typeof x === 'string') && v.includes('Wax'),
  // a concept row's production multiplier from universe effects, recycling and equipped brushes: (multiverse, currency)
  conceptMultiplier: v => isFn(v) && v.length === 2 && /^\(\w+,\w+\)=>new \w+\(\w+\(\w+,\w+\)\)$/.test(src(v)),
  // Quintessence multiplier from universe effects, recycling, equipped brushes and the glossary: (multiverse, glossaryMultiplier)
  qeMultiplier: v => isFn(v) && src(v).includes('"quintessenceSquaredMultiplier"') && src(v).includes('"qe"'),
  // bonus once the gallery is empty: (multiverse, isEmpty)
  emptyGalleryMultiplier: v => isFn(v) && src(v).includes('emptyGalleryQuintessenceMultiplier') && src(v).length < 200,
  // Quintessence accrual limit: output weight in softcap tier N: (tier, multiverse)
  softcapWeight: v => isFn(v) && v.length === 2 && src(v).includes('softcapTierPenaltyMultiplier'),
  // seconds of Quintessence accrual allowed in this universe: (multiverse, elapsedSeconds, seconds)
  qeWindow: v => isFn(v) && v.length === 3 && src(v).includes('potentialQuintessenceCapSeconds'),
  // universe forbids brush changes: (multiverse)
  brushesLocked: v => isFn(v) && v.length === 1 && src(v).includes('brushChangesDisabled') && src(v).length < 150,
  // owns a multiverse perk (e.g. second-brush-slot): (state, perkId)
  hasPerk: v => isFn(v) && v.length === 2 && src(v).includes('easyArtistDefeats>0') && src(v).length < 100,
};
const PRODUCTION_PROBES = {
  softcapWeight: f => f(0, {}) === 1 && f(1, {}) === 0.5,
  qeWindow: f => f(null, 0, 30) === 30,
};
export const locateProduction = (engineDir) => locateBySignature(engineDir, PRODUCTION_SIGNATURES, PRODUCTION_PROBES, ['data-skill-tree', 'data-sketches']);

async function locateBySignature(engineDir, signatures, probes, chunks) {
  const modules = {};
  for (const chunk of chunks) modules[chunk] = await import(chunkUrl(engineDir, chunk));
  const found = {}, problems = [];
  for (const [what, test] of Object.entries(signatures)) {
    const hits = [];
    for (const [chunk, mod] of Object.entries(modules)) for (const [name, value] of Object.entries(mod)) {
      let ok = false; try { ok = test(value); } catch { /* not it */ }
      if (ok) hits.push({ chunk, name, value });
    }
    if (hits.length !== 1) { problems.push(`${what}: ${hits.length ? `${hits.length} candidates (${hits.map(h => `${h.chunk}.${h.name}`).join(', ')})` : 'not found'}`); continue; }
    if (probes[what]) { let ok = false; try { ok = probes[what](hits[0].value); } catch { /* fails */ } if (!ok) { problems.push(`${what}: found ${hits[0].chunk}.${hits[0].name} but it doesn't behave as expected`); continue; } }
    found[what] = hits[0].value;
  }
  if (problems.length) throw new Error(`The game's code changed in a way the simulator doesn't recognise:\n  - ${problems.join('\n  - ')}\nThe simulator needs updating for this game version (see README: When the game updates).`);
  return found;
}
