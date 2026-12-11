// Keeps the simulator's copy of the game's code in step with the installed game.
// engine/builds/<build>/ holds one copy per game build; engine/CURRENT names the one in use.
// When Steam updates the game, the new build is extracted, self-tested in a separate process, and
// only then made current. If the self-test fails, the previous build stays in use (with a warning).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readBuildId, buildDirName, extractAssets } from './paths.mjs';

const selftestScript = fileURLToPath(new URL('./selftest.mjs', import.meta.url));
export const shortBuild = (dirName) => (dirName ?? '').slice(0, 8) || '?';

export function resolveEngine({ asarPath, engineRoot, savePath, slot, log = () => {} }) {
  const currentFile = join(engineRoot, 'CURRENT');
  const current = existsSync(currentFile) ? readFileSync(currentFile, 'utf8').trim() : null;
  const dirOf = name => join(engineRoot, 'builds', name);
  const usable = name => name && existsSync(dirOf(name));

  if (!asarPath) {
    if (!usable(current)) throw new Error("Can't find the game install, and there's no engine copy to fall back on. Pass --game <path to app.asar>.");
    return { engineDir: dirOf(current), build: current, status: 'no-game' };
  }
  const installed = buildDirName(readBuildId(asarPath));
  if (installed === current && usable(current)) return { engineDir: dirOf(current), build: current, status: 'in-sync' };

  log(current ? `Game build changed (${shortBuild(current)} → ${shortBuild(installed)}): updating the simulator's copy of the game code …`
              : `First run: copying the game's combat code from your install and testing it …`);
  if (!usable(installed)) extractAssets(asarPath, dirOf(installed));
  const run = spawnSync(process.execPath, [selftestScript, '--engine', dirOf(installed), '--save', savePath, '--slot', String(slot), '--json'], { encoding: 'utf8', timeout: 300e3 });
  let result;
  try { result = JSON.parse(run.stdout.trim().split('\n').pop()); }
  catch { result = { ok: false, checks: [{ name: 'Self-test ran', ok: false, detail: (run.stderr || run.error?.message || 'no output').split('\n').slice(0, 4).join(' ') }] }; }

  if (result.ok) {
    writeFileSync(currentFile, installed + '\n');
    return { engineDir: dirOf(installed), build: installed, status: 'synced', checks: result };
  }
  if (!usable(current)) throw Object.assign(new Error('The new game build failed the self-test and there is no older engine copy to fall back on.'), { checks: result });
  return { engineDir: dirOf(current), build: current, installed, status: 'sync-failed', checks: result };
}
