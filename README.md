# Rejected Draft fight simulator

Estimates your odds of beating each sketch in Rejected Draft (Steam), and how long you should
expect to grind before you get the win: the time by which you have a 50%, 90% and 99% chance
of having won.

It runs the game's own combat code with your save loaded, so fights play out by the game's
exact rules, then simulates thousands of them.

**It never writes to your save.** The save is read once into memory. The game code the
simulator runs has no way to write to it: any attempt is blocked and reported.

## Requirements
- Rejected Draft installed through Steam on Windows, and played at least once (so a save exists).
- WSL (Windows Subsystem for Linux), e.g. Ubuntu.
- Node.js 20 or newer inside WSL. Check with `node -v`. To install it:

      curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
      # close and reopen the terminal, then:
      nvm install --lts

## Setup
1. Put this folder somewhere in WSL, e.g. `~/rd_predictor`.
2. Make the `rd` command available from any folder:

       chmod +x ~/rd_predictor/bin/rd
       mkdir -p ~/.local/bin && ln -sf ~/rd_predictor/bin/rd ~/.local/bin/rd

   If `rd` then says "command not found", open a new terminal. If it still isn't found, add
   `export PATH="$HOME/.local/bin:$PATH"` to the end of `~/.bashrc`.
3. Run `rd selftest`. It finds your game and save on its own. The first run copies the game's
   combat code out of your install (takes a few seconds), then checks that everything works:

       ✓ Game code recognised and save loads: HP 1.60e+6, ATK 3.40e+5
       ✓ Sketch table: 238 sketches
       ...
       All checks passed.

   (Nothing needs to be configured. If your game or save is somewhere unusual, see
   Troubleshooting.)

## Everyday use
    rd plan                   every sketch in your current redraw you haven't maxed (+ the Artist)
    rd soda tab               one sketch, by name (any capitalization; partial names work if unique)
    rd artist                 the Artist
    rd watch                  rd plan that reruns by itself after wins and meditation changes
    rd scan                   quick win % against every sketch in the game
    rd list                   all sketch names
    rd help

Your stats are read fresh from the save on every run. You can leave the game open while you
use it: the game autosaves every ~10 seconds, so the simulator sees your latest stats.

**`rd watch`** is for keeping open in a second terminal while you play. It shows the same
table as `rd plan`, and reruns whenever something that changes your odds happens: a win (in a
fight or from Showdown), meditating on different stats, beating the Artist, or a new redraw.
Runs are at least a minute apart. It stops simulating a sketch once even a 50% chance clearly
takes over an hour (instead of a day); pass `--horizon-hours` to change that. Any `rd plan`
option works.

Useful options (add after the command, e.g. `rd plan --speedup`):

    --speedup               assume battle speedup is active (default: off, the slower case)
    --eraser / --no-eraser  one sketch with / without the Precise Eraser
    --eraser-whatif         rd plan: compare with/without eraser even if it isn't unlocked yet
    --precision 0.05        tighter estimates (default 0.10 = ±10%); takes up to ~4× longer
    --time-limit 300        seconds of simulation per sketch before stopping (default 60)
    --threads 4             CPU threads to use (default: half of your CPU's threads)
    --assume-maxed <sketch> what-if: as if you already had all of a sketch's victories and their
                            stat rewards (e.g. --assume-maxed "erased face"); can be repeated
    --set attack=5e5        what-if: pretend a stat has this value; can be repeated
    --seed 42               repeat a run exactly (the seed is shown in the header)

All options:

    --horizon-hours 24      stop on a sketch once even a 50% chance clearly takes longer than this
    --fights N              simulate exactly N fights per sketch instead of the stopping rules
    --cap-minutes 30        a fight longer than this counts as a loss (flagged ⚠)
    --all                   rd plan: every unbeaten sketch in the game, not just your redraw
    --save <path>           use a specific save (…/saves/steam/slot-N.json)
    --game <path>           use a specific game install (…/Rejected Draft/resources/app.asar)
    --keep-combat-log       run the game's combat log too (slower; same results)

**Stat names for `--set`** (your effective stats, after all multipliers; chances are in
percent, so 6.9 means 6.9%; attackSpeed is milliseconds per swing, lower is faster):
maxHp, attack, attackSpeed, armor, armorPen, accuracy, regen, lifesteal, dodge, critChance,
critDmg, execute, berserk, parry, parryDmg, glancingBlow, counter, blockChance, blockAmount,
multiStrikeChance, hasteChance, leapChance, energyWaveChance, absorb, minDamage, maxDamage, and
the status chances (bleedChance, burnChance, burnDamage, poisonChance, plagueChance,
hinderChance, slowChance, frailtyChance, freezeChance, hypnotizeChance, woundChance,
paralysisChance, grappleChance, …). A misspelled name is rejected with a suggestion.

**Mistakes are caught before anything runs**: an unknown or misspelled option, a missing or
invalid value, an unknown sketch name (with suggestions), or a name with spaces that isn't in
quotes all stop with a message saying what to fix.

## Reading the output
The header shows what the run is based on: game version, save slot, when the game wrote that
save (e.g. "save from 2026-12-13 21:41:21 (51 s ago)"), universe, time
acceleration, battle speedup, death cooldown (from Swift Recovery), and your effective stats.

    sketch          win/fight       50%       90%       99%     fights   secs
    Drowned Cliche      0.76%  23.4 min  77.7 min     2.6 h    201,750   11.0
    Loading Bar            0%  > 24.2 h   > 3.3 d   > 6.7 d     29,750    1.0

- **win/fight**: chance of winning a single fight.
- **50% / 90% / 99%**: grinding back to back (fight, death cooldown, fight, …), the time by
  which you have that chance of having won. 50% is the typical case; 90% and 99% are for when
  you're unlucky. For sketches you've already beaten, it's the time to your next win.
- **> X**: takes at least X, likely longer. A sketch stops being simulated once it's clearly
  over a day even for the 50% chance, since that's longer than a redraw normally lasts.
- **±N%** after a 50% time: that row is less precise than the usual ±10%.
- **⏱ time limit**: that sketch used its full simulation time; raise `--time-limit` for more.
- **⚠ N fights > 30 min**: some fights ran past 30 minutes and were counted as losses.
- **fights / secs**: how many fights were simulated, and how long that took.

Only the first win matters for unbeaten sketches: after that, Showdown can grant further
victories without fighting.

**Precise Eraser**: while you have eraser uses left this run, `rd plan` shows two tables side
by side, each sketch with and without the eraser, so you can see where it helps most. Once
they're all used, it shows one table of each sketch as it stands: the sketches you erased
(marked "(erased)") with the eraser, the rest without. `--eraser-whatif` brings back the
side-by-side view. The line above the table shows how many uses you've spent and on which sketches.

**The Artist** is included in `rd plan` while it's unlocked and not yet defeated in your
current universe, at the difficulty you chose when entering it.

The estimates assume your stats stay as they are, and that you start the next fight as soon
as the death cooldown ends.

## When the game updates
Nothing to do. Each run checks the installed game's version. After a Steam update, the next
run copies the new combat code, tests it, and switches to it only if every check passes
(the header then says "just updated").

If a check fails, the header says **⚠ OUT OF DATE**: the simulator keeps using the previous
version, so numbers may not match the game. The simulator itself then needs updating for the
new game version. `rd selftest` shows which part failed.

## Troubleshooting
- **"Save did not load"**: the game was probably writing the save at that moment. Run again.
- **Can't find the save or game**: point to them directly, e.g.
  `rd plan --save "/mnt/c/Users/<you>/AppData/Roaming/Rejected Draft/saves/steam/slot-1.json"`
  `rd plan --game "/mnt/d/SteamLibrary/steamapps/common/Rejected Draft/resources/app.asar"`
- **Several save slots**: it uses the slot the game last loaded. Use `--save` for another.
- **Your computer is busy while it runs**: use fewer threads, e.g. `--threads 2`.
- **`rd plan` is slow**: lower `--time-limit`, or raise `--precision` (e.g. 0.2).

---

## How it works (technical)
- **Finding things**: the save is looked up under every Windows user's
  `%APPDATA%\Rejected Draft\saves\steam` (newest one wins; slot from `last-slot.txt`). The game
  is looked up in Steam's install folders and every library in `steamapps/libraryfolders.vdf`.
- **Game code**: the game is an Electron app; its scripts are copied from `resources/app.asar`
  into `engine/builds/<game build>/`, and `engine/CURRENT` names the one in use. The simulator
  finds the functions it needs by what they contain (`sim/locate.mjs`), not by their minified
  names, so most game updates need no changes. A new build is only adopted after `selftest`
  passes on it in a separate process.
- **Read-only save**: `sim/env.mjs` stands in for the game's save storage. It hands the save
  to the game code from memory and blocks every write, delete or achievement unlock.
- **Simulation**: `sim/pool.mjs` runs batches of fights on worker threads (`sim/worker.mjs`),
  each with its own copy of the game. Randomness comes from a seeded generator; batch k always
  gets the same size and seed, so a given `--seed` gives identical results for any `--threads`.
  The game's combat log is switched off (display only; results are identical).
- **Stopping rules**: a sketch stops when its times are within ±10% (95% confidence), when
  even the 50% time is clearly over `--horizon-hours`, or at `--time-limit`.
- **Times**: fight times are on-screen time, with time acceleration and speedup applied by the
  game code. A loss adds the death cooldown as the game computes it: 10 s − 0.1 s per Swift
  Recovery level, halved during battle speedup. Attempts until the first win follow a
  geometric distribution; the percentile times are (losses before the win at that percentile)
  × (average losing fight + cooldown) + average winning fight. For small win chances, 50/90/99%
  ≈ 0.7×, 2.3× and 4.6× the average time.
- **Precision**: win chances use Wilson 95% intervals. ±N% covers simulation noise only, not
  luck in your actual grind.
- **--assume-maxed**: grants the sketch's remaining victories through the game's own Showdown
  reward function, so reward decay, boosters and universe multipliers apply and your stats are
  recomputed as the game does. Currency rewards are left out. The header lists every stat that
  changes, before → after.
- **Enemy stats**: universe modifiers (e.g. ×1.5 enemy offense) are applied by the game code.
- **Precise Eraser**: the enemy starts with HP ÷ (2 × the universe's eraser multiplier), and
  its Varnish revive heals half as much. Uses per run = 1 + bonus uses.
- **The Artist**: built from the universe's Artist stats, scaled by difficulty d:
  HP ×1.03^d, attack ×1.02^d, armor and block amount ×1.025^d, swing ÷1.001^d (min 100 ms),
  block chance ×1.001^d (max 99%). Universe enemy modifiers don't apply to it.
- **Plan order**: the gallery's default order, rebuilt with the game's own functions:
  sketches in this redraw, in master-list order, hidden sketches removed, including those past
  your lookahead; the Artist last.
- **Speed**: about 15k fights per second per thread.
