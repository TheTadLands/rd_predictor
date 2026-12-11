// Finds the game install and the save file on the Windows side (from WSL), and reads app.asar.
// Everything here is read-only except extractAssets, which writes only into the simulator's own
// engine/ folder.
import { readFileSync, existsSync, readdirSync, statSync, openSync, readSync, closeSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const GAME_FOLDER = 'Rejected Draft';
const ls = (d) => { try { return readdirSync(d); } catch { return []; } };
const drives = () => ls('/mnt').filter(d => /^[a-z]$/.test(d)).map(d => `/mnt/${d}`);
// "C:\\Program Files (x86)\\Steam" (as written in Steam's .vdf) -> /mnt/c/Program Files (x86)/Steam
export const winToWsl = (p) => {
  const m = /^([A-Za-z]):[\\/]+(.*)$/.exec(p.trim());
  return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\+/g, '/')}` : p;
};

// ---------- game install ----------
// Steam roots, then every library listed in their libraryfolders.vdf, then common fallbacks.
export function findGameAsar() {
  const libs = new Set();
  for (const d of drives()) for (const root of [`${d}/Program Files (x86)/Steam`, `${d}/Program Files/Steam`, `${d}/Steam`, `${d}/SteamLibrary`]) {
    if (!existsSync(root)) continue;
    libs.add(root);
    try {
      const vdf = readFileSync(join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(winToWsl(m[1]));
    } catch { /* no vdf here */ }
  }
  for (const lib of libs) {
    const asar = join(lib, 'steamapps', 'common', GAME_FOLDER, 'resources', 'app.asar');
    if (existsSync(asar)) return asar;
  }
  return null;
}

// ---------- save ----------
// %APPDATA%\Rejected Draft\saves\steam under each Windows user; picks the user folder with the most
// recently written slot, then the slot the game last used (last-slot.txt), else the newest slot.
export function findSave() {
  const found = [];
  for (const d of drives()) for (const user of ls(`${d}/Users`)) {
    const dir = `${d}/Users/${user}/AppData/Roaming/${GAME_FOLDER}/saves/steam`;
    const slots = ls(dir).map(f => /^slot-(\d+)\.json$/.exec(f)).filter(Boolean)
      .map(m => ({ slot: Number(m[1]), path: join(dir, m[0]), mtime: statSync(join(dir, m[0])).mtimeMs }));
    if (slots.length) found.push({ dir, slots, newest: Math.max(...slots.map(s => s.mtime)) });
  }
  if (!found.length) return null;
  found.sort((a, b) => b.newest - a.newest);
  const { dir, slots } = found[0];
  let last = null;
  try { last = Number(readFileSync(join(dir, 'last-slot.txt'), 'utf8').trim()); } catch { /* none */ }
  const pick = slots.find(s => s.slot === last) ?? slots.sort((a, b) => b.mtime - a.mtime)[0];
  return { path: pick.path, slot: pick.slot };
}

export const slotFromPath = (p) => Number(/slot-(\d+)\.json$/.exec(p)?.[1] ?? 1);

// ---------- app.asar ----------
// Format: 16-byte prefix (pickle sizes), JSON header of the file tree, then file contents.
function openAsar(asarPath) {
  const fd = openSync(asarPath, 'r');
  const pre = Buffer.alloc(16); readSync(fd, pre, 0, 16, 0);
  const headerPickleSize = pre.readUInt32LE(4), jsonLen = pre.readUInt32LE(12);
  const json = Buffer.alloc(jsonLen); readSync(fd, json, 0, jsonLen, 16);
  return { fd, header: JSON.parse(json.toString('utf8')), base: 8 + headerPickleSize };
}
const entryAt = (header, inner) => inner.split('/').reduce((n, part) => n?.files?.[part], header);
const readEntry = (a, e) => { const b = Buffer.alloc(e.size); readSync(a.fd, b, 0, e.size, a.base + Number(e.offset)); return b; };

export function readAsarFile(asarPath, inner) {
  const a = openAsar(asarPath);
  try { const e = entryAt(a.header, inner); if (!e || e.files || e.unpacked) return null; return readEntry(a, e); }
  finally { closeSync(a.fd); }
}

// The game's build id (changes with every Steam update).
export function readBuildId(asarPath) {
  const b = readAsarFile(asarPath, 'dist/steam-build-renderer.json');
  if (!b) throw new Error('Build info not found inside app.asar');
  return JSON.parse(b.toString('utf8')).buildId;
}
export const buildDirName = (buildId) => buildId.replace(/[^A-Za-z0-9._-]/g, '-');

// Copies the game's renderer scripts (dist/assets/*.js) into destDir — all the simulator needs.
export function extractAssets(asarPath, destDir) {
  const a = openAsar(asarPath);
  try {
    const assets = entryAt(a.header, 'dist/assets');
    if (!assets?.files) throw new Error('dist/assets not found inside app.asar');
    mkdirSync(destDir, { recursive: true });
    let n = 0;
    for (const [name, e] of Object.entries(assets.files)) {
      if (e.files || e.unpacked || !name.endsWith('.js') || name.includes('/') || name.includes('..')) continue;
      writeFileSync(join(destDir, name), readEntry(a, e)); n++;
    }
    writeFileSync(join(destDir, 'package.json'), '{"type":"module"}\n');
    return n;
  } finally { closeSync(a.fd); }
}

export const projectRoot = join(dirname(new URL(import.meta.url).pathname), '..');
