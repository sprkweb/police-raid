# Bot laboratory

Run the actual host-authoritative GameEngine locally with 5–8 bot seats, including
the host. No browser, `.env`, signaling service, network, or additional dependencies
are required. This tool observes the existing algorithms and does not tune them.

```sh
npm run bots -- match --bots level1,level0,pands,random,level1 --seed 42 --out artifacts/bots/match42
npm run bots -- inspect artifacts/bots/match42 --seat 1 --events 8:14
npm run bots -- inspect artifacts/bots/match42 --seat 1 --events 8:8 --all
npm run bots -- batch --config src/devtools/bot-lab/example-lineup.json --games 1000 --base-seed 42 --out artifacts/bots/batch42
```

Output directories must be empty or absent. `artifacts/bots/` is ignored by git.
Failures return exit code 1 with a diagnostic; `npm run bots -- --help` lists usage.
All seeds are integers from 0 through 4294967295. A bounded engine-progress check
fails if a match cannot finish normally.

## Configuration

`--bots` is an ordered comma-separated list of `random`, `level0`, `level1`, or
`pands`. Short names resolve through the existing lobby defaults. Seat 1 is the
host and has ID `bot-1`; seats retain their input order.

Use `--config file.json` instead for a JSON object:

```json
{
    "seed": 42,
    "bots": [
        "level1",
        {
            "algorithm": "behavioral",
            "level": 0,
            "precision": 2,
            "expectedOthersPrecision": 1
        },
        { "algorithm": "pands" },
        { "algorithm": "random" },
        "level1"
    ]
}
```

`--seed` overrides the file seed. A batch file can omit `seed`; `--base-seed` owns
batch seed selection. Behavioral precision values must be finite and nonnegative;
only levels 0 and 1 are supported here. Extremely large finite values can overflow
the native model: the lab fails with an actionable numerical error, including when
diagnostic recording is disabled. It does not alter the production arithmetic.

## Artifacts (schema version 1)

Each match writes three files:

- `manifest.json`: `schemaVersion`, `kind: "match"`, resolved `config` (seed and full
  BotConfig for every seat), code revision/dirty status, Node runtime, diagnostics
  flag, and `setup` containing true roles plus the initial proposer. Setup is offline
  ground truth. True mole identities are never extra evidence for police decisions.
- `trace.jsonl`: one JSON object per line. `public-event` rows contain the public
  proposal, resolved ballot, or raid and a contiguous `eventIndex`. `decision` rows
  contain actor/seat, algorithm, selected action, context, history prefix, and optional
  behavioral alternatives/beliefs. `inference` rows contain model ID, event likelihood
  per prior hypothesis, voter contributions for ballots, and before/after distributions.
- `summary.json`: winner, police/mole scores, terminal reason (`score` or
  `rejection-limit`), public event/decision counts, and total gameplay RNG draws.

The public-event stream is separate from bot diagnostics so it can later support
imported human match histories. This version does not import GUI telemetry. Files
are validated when written/read; missing files, unsupported schemas, malformed
JSON/JSONL, inconsistent counts/history prefixes, and malformed distributions fail.
An interrupted batch may leave a partial directory; choose a fresh output path to retry.

The same source/configuration/seed reproduces setup, actions and public history.
Git revision and dirty status do **not** identify uncommitted source exactly: preserve
the source diff when retaining an experiment. Changing model versions can change
the played history. Timestamps and elapsed wall time are deliberately absent from
the trace; a fixed engine clock and the existing seeded RNG make runs comparable.

## Inspection and diagnostic meaning

Seat/event indices are one-based and event ranges include both endpoints.
`--events 8:14` shows those public events, their inference updates, and decisions
leading into them. A decision's `historyIndex` is the number of public events
available before choosing; it leads into event `historyIndex + 1`. Initial proposals
therefore lead into event 1. All alternatives for a decision share that exact prefix.

Default inspection shows the first 20 events and the top 5 rows per distribution.
`--all` shows every action, hypothesis, likelihood and voter contribution in the
selected range, including low-probability and eliminated hypotheses. `--seat 1`
filters decisions to that seat and inference updates to its shared behavioral model;
the public timeline stays visible. Raw full-precision numbers remain in JSONL.

Level0/level1 action distributions are the **actual** utilities and logit probabilities
computed for the played decision, captured before its single random selection.
The observer never samples an extra action or consumes RNG. Common beliefs are
shared by bots with the same `level:expectedOthersPrecision` model. Decision precision
does not identify a different common model. The actor-conditioned distribution excludes
that actor as a mole, even when the actor really is one, matching the native policy.
An empty conditioned space is explicitly flagged as fallback to level0. Raid decisions
use the native level0 raid estimator at both levels; they have no identity-conditioned
beliefs or fallback flag because those hypotheses do not determine raid utilities.

Inference is lazy in gameplay. Each update records its individual public event and
the history prefix _before_ that event, even when several events are processed during
one decision. Probabilities include the existing pruning/normalization behavior.
After gameplay the lab flushes any unseen events (including the terminal raid) through
the same model and native lower-level strategy. Those updates have source
`post-match-analysis`; they were not evidence for an actual subsequent decision.

PandS and random always record selected actions and historical context. They have
no fabricated logit utility, probability, or Bayesian hypothesis distribution here.
PandS internal heuristic scores/reason codes are intentionally deferred. No randomized
PandS selector is called again for logging. `--no-diagnostics` on `match` retains public
events and action/context records, while skipping mathematical traces; numerical
validation remains active.

## Batch seeds and summaries

`batch` runs serially with `--games` from 1 through 1000000. For zero-based match
index `i`, its seed is `(baseSeed + imul(i, 0x9e3779b9)) >>> 0`. Odd multiplication
permutes uint32 indices, giving distinct seeds independently of execution order.
The first match uses the base seed. All seeds are stored alongside their zero-based
index and individual summary in batch `summary.json`.

Batch `manifest.json` records schema/kind, resolved lineup, games, base seed,
derivation, trace-storage flag, source identity and runtime. By default only manifest
and summaries persist; rerun any match using its saved seed:

```sh
npm run bots -- match --config src/devtools/bot-lab/example-lineup.json --seed 2654435811 --out artifacts/bots/batch42-game2
```

Add `--traces` to save complete diagnostic match artifacts under
`matches/000001`, `matches/000002`, etc. Those directory numbers are one-based.
Inspect those directories using the same `inspect` command.

`byLineup` includes player count, ordered full profiles, games, and team wins.
`byRoleProfile` groups the full profile and role with separate `seatOutcomes` and
`matchTeamOutcomes`, each exposing `count` (denominator) and `wins`. The latter counts
a role/profile once per match in which it appears, even if several same-team seats
share it. Seat results are correlated within matches; different profile groups in
the same match are also correlated. These counts do not imply independent seat
samples, comparative significance, or a single score of human-like behavior.

Fixed-history comparison, episode mining, optimization/training and a GUI are future
extensions. This CLI supports observation and reproduction of played bot matches.

## Engine speed benchmark

```sh
npm run bench:bots -- --games 200 --warmup 30 --seed 42
npm run bench:bots -- --source /path/to/production-worktree --games 200
```

Runs complete five-player level1 matches using the selected source tree's lobby
profile. Defaults to the current directory; use `--source` to measure a newer bot
implementation than this research branch. Reports mean/median/p95 match time,
throughput, and average raids/ballots. Each game uses a distinct reproducible seed.
Timing includes engine construction, seating, and gameplay, and excludes Vite
startup, module loading, warmup, diagnostics, and output. Discussion and animation
waits are disabled. This measures synchronous engine CPU work without browser UI,
network traffic, or human thinking time; it is not wall time for an interactive match.
