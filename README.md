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
    rd brushes 2h30m          when to switch brushes for the most Quintessence by your next redraw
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

**`rd brushes <time>`** is for the end of a redraw, once you're just letting concepts run. Give
it the time until your next redraw, and it works out which brush to have equipped when, to end
with the most pending Quintessence:

    from   to     brush                      preset   timer (min)
    0:00   0:24   Ink ×9.8                   "2"      now
    0:24   0:53   Coffee ×9.2                "3"      24
    0:53   1:27   Charcoal ×50               "4"      53
    1:27   1:58   Wax ×15.4                  "5"      87
    1:58   2:30   QE ×20                     "6"      118

Times count from when you run it (production since the save was written is added, with the
brush you had equipped), in 1-minute steps. "preset" names a brush preset holding that brush.
"timer" is the X for that preset's "Equip in X minutes" (needs the advanced brush settings
perk): load the first preset, then start the other timers straight away, since they count from
when you start them. Below the table, the result is compared with keeping your best single
brush, and your current one, the whole time. The time can be written as `2h30m`, `2h30m30s`,
`90m`, `1.5h`, `1d` or `2:30` (h:mm); a bare number is rejected, since it could mean minutes or
seconds. With two brush slots unlocked it plans pairs.

Only prestige effects count: concept production and Quintessence (`qe`). Currency reward effects
are ignored, and so is currency gained while idle: milestones are assumed to stay where they
are, as they do at the end of a redraw. The plan typically pushes production down the concept
chain (higher rows first) and ends on a Quintessence brush, since a boost to a high row pays off
only once it has trickled down to Graphite. The production maths is the game's, re-implemented;
`rd selftest` checks it against the game's own Time Skip (identical results), so if a game
update changes it, the self-test says so.

Useful options (add after the command, e.g. `rd plan --speedup`):

    --speedup               assume battle speedup is active (default: off, the slower case)
    --eraser / --no-eraser  one sketch with / without the Precise Eraser
    --eraser-whatif         rd plan: compare with/without eraser even if it isn't unlocked yet
    --precision 0.05        tighter estimates (default 0.10 = ±10%); takes up to ~4× longer
    --time-limit 300        seconds of simulation per sketch before stopping (default 60)
    --threads 4             CPU threads to use (default: half of your CPU's threads)
    --width 109             lay out for this many columns (default: your window's width)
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

    sketch          win/fight       50%       90%       99%     fights   secs      HP left
    Drowned Cliche      0.76%  23.4 min  77.7 min     2.6 h    201,750   11.0    48% / 12%
    Loading Bar            0%  > 24.2 h   > 3.3 d   > 6.7 d     29,750    1.0    81% / 64%

- **win/fight**: chance of winning a single fight.
- **50% / 90% / 99%**: grinding back to back (fight, death cooldown, fight, …), the time by
  which you have that chance of having won. 50% is the typical case; 90% and 99% are for when
  you're unlucky. For sketches you've already beaten, it's the time to your next win.
- **> X**: takes at least X, likely longer. A sketch stops being simulated once it's clearly
  over a day even for the 50% chance, since that's longer than a redraw normally lasts.
- **±N%** after a 50% time: that row is less precise than the usual ±10% (it used its whole
  `--time-limit`; raise that for more).
- **⚠ N fights > 30 min**: some fights ran past 30 minutes and were counted as losses.
- **fights / secs**: how many fights were simulated, and how long that took.
- **HP left** (typical / closest 1%): how close you are to a sketch you rarely or never beat
  (under 5% win/fight). It's the sketch's HP left when you lose: at a typical loss, and at
  your best 1 in 100 losses. "81% / 64%" means you're far off; "20% / 3%" means you're
  close, and a little more attack or HP should get you there. In the side-by-side eraser
  view it's in the no-eraser half; the eraser halves the sketch's HP, so a typical loss
  under 50% suggests the eraser would make it winnable. `rd <sketch>` also shows the single
  closest loss. For a sketch you've erased, it's measured against its erased (halved) HP,
  since that's the fight you'd actually be in.

Only the first win matters for unbeaten sketches: after that, Showdown can grant further
victories without fighting.

**Precise Eraser**: while you have eraser uses left this run, `rd plan` shows two tables side
by side, each sketch with and without the eraser, so you can see where it helps most. Sketches
you already beat in every simulated fight show "(already 100%)" on the eraser side instead,
since the eraser can't improve on that. That table needs a window 140 columns wide; in a
narrower one (e.g. a vertical monitor) each sketch gets two lines instead, the second
("with eraser") underneath, with fights and seconds for each, and no second line for sketches
already at 100%. The eraser side is only simulated where the game lets you use it: Scrap,
Rough and Framed sketches, plus Opus / Masterpiece once you have the Opus Eraser /
Masterpiece Eraser skills (never the Artist); other rows show "(eraser not usable on
Opus)", and `rd <sketch> --eraser` refuses them. Notes under the tables wrap to the window. Once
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
- **rd brushes** (`sim/brushes.mjs`): each concept row with a milestone produces the row below at
  count × (milestone multiplier × concept boost × universe/recycling/brush multiplier × …) per
  game-second, and Graphite produces raw Quintessence. With brushes fixed for a step, one step
  is an exact linear map of the row counts (the chain's polynomial solution, as the game
  computes it). Pending Quintessence passes the raw output through the accrual limit, whose
  weight depends only on the pending amount, so the result depends only on the total raw output.
  The plan maximises that exactly: coordinate ascent over the loadout of each step, using
  backward "value of one more of each row" vectors. Fixed multipliers come from the game's own
  formula helpers (found by content, like the rest); the chain and the accrual limit are
  re-implemented and checked against the game's Time Skip in `rd selftest`.
