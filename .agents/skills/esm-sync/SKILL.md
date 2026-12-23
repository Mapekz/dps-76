---
name: esm-sync
description: Run a full ESM game-data sync + audit cycle after a new SeventySix.esm snapshot lands (~every 1-2 months). Use when Data/YYYYMMDD gains a new dump, when the user asks to "update the calc to the latest patch/ESM", or when generated/_meta.json's esmDate lags the newest snapshot. Orchestrates extraction, the round-trip auditor, unresolved classification, override revalidation, and the verification tier — delegating to weapon-vetting, esm-walk, verify, and docs-writing for their pieces.
---

# ESM sync + audit cycle

End-to-end procedure distilled from the 2026-08-27/28 pre-release full audit
(commits `4d258f8`…; evidence log in `NOTES.md` beside this file). Run every
command from the repo root. `esm` CLI is on PATH; `FO76_ESM_PATH` resolves
the newest `Data/<YYYYMMDD>/SeventySix.esm` per new shell.

## 0. Scope the patch BEFORE extracting

Read `Data/notes/<old>_to_<new>/diff.json` and census the record types
YOURSELF (don't trust prose): count WEAP/PERK/MGEF/OMOD/SPEL/LGDI/INNR/CURV/
GLOB/GMST/AMMO/ARMO/LVLI/COBJ/KYWD entries. Also diff
`Data/<old|new>/misc/curvetables` (byte-compare) and check the changed text in
`work/text-changes.jsonl` (`work/strings-diff.json` in older folders; with
neither, the `Name` and `Description` changes in `diff.json`). This predicts the
whole extract diff in minutes — a CELL/QUST/RACE-only churn is a re-save, not a
content patch. Read `patch-summary.md` in the same folder: its gear, combat and
"Cut / Vaulted" sections are an independent list to check the extracted values
against after §2. The notes folder covers one dump step. If the last committed
sync is older than `<old>`, read each step in between.

## 1. Baselines, then extract

Regenerate the baseline from HEAD every time. `_meta.json` is gitignored: it can
be missing, belong to another dump, or come from an `--only` run, which keeps the
old `counts` but replaces `unresolved` with that run's entries.

```bash
git log --oneline -3 --grep='extract 20' --grep='sync 20'   # names <old>, the dump HEAD was synced from
(
  set -eu -o pipefail                # stop at the first failure; never clean up a worktree this run didn't make
  repo=$PWD
  esm=$(realpath ../Data/<old>/SeventySix.esm)
  base=$(realpath "$(mktemp -d ../dps-76-baseline.XXXXXX)")
  echo "baseline: $base"
  git worktree add --detach "$base/tree" HEAD
  cd "$base/tree"
  bun install --frozen-lockfile
  bun run extract --mode pts --esm "$esm"
  bun run audit:inert --mode pts > "$base/inert-before.txt"
  cp src/data/pts/generated/_meta.json "$base/meta.json"
  git diff src/data/pts/generated > "$base/esm-build.diff"   # caused by the esm build, not the patch
  git -C "$repo" worktree remove --force "$base/tree"
)
```

Go on only if that block exits 0. The checks below read `meta.json` and
`inert-before.txt` from the printed folder; delete it at the end. Then extract
the new dump (~20 s warm, ~1.5 min on its first `esm` run):

```bash
bun run extract --mode pts
```

A shell opened before the snapshot landed still has the old `FO76_ESM_PATH`;
pass `--esm` there.

## 2. Review checkpoints, in order

| checkpoint | pass condition |
|---|---|
| `_meta.json` | `esmDate` == new snapshot; `counts` deltas explained; `unresolved` **set-diff vs baseline** (see below) |
| `git diff --stat src/data/pts/generated/` | no whole-file churn in `bodyparts`, `npcs`, `healing` or `constants` unless the patch notes explain it — otherwise suspect decoder drift (below) |
| `bun run extract:diff` | weapons/omods roster+visibility churn all explained (covers ONLY those two files — `git diff --stat src/data/pts/generated/` for the rest) |
| `bun run vet:weapons` | exit 0, else adjudicate via the **weapon-vetting** skill |
| `bun run wire-dict:build -- --dry-run`, then `bun run wire-dict:build` | no RENAMED/MISSING in the dry run, else decide. The real run writes the ADDED ids; a second dry run then reports no changes. Removals: delete the id key AND add to `acknowledgedRemovals` (test requires both). MISSING also hides same-FormID edid renames (the builder resolves FormIDs from current data only): map each via HEAD's generated `formId` → `esm get` → new edid, and rename the key in place. A rename that also moves `attachPointEdid` is dropped from old links with a warning (`readWeapon`): check whether the record was repurposed, and add no migration during alpha |
| `bun run audit:records` | tier-1/2 clean; tier-3 findings adjudicated (see §4) |
| `bun run audit:inert --mode pts` diff | badge-count moves explained |

**Decoder drift.** A form-version bump (`header.form_version` in `esm get
--json`) can move fields the `esm` schema does not know about yet; values then
decode from the wrong offset without an error. A field that is right in the §1
baseline and wrong only on the new dump is drift. Fix it in
`FO76-Tools/esm/schema/fo76.overrides.json`, gated by form version, and
rebuild. Never patch it here. 20261217 moved form version 211 → 215 and
widened the body-part flags; `extract-bodyparts.ts` now stops on that
signature. Entry-point and function labels also change when the decoder is
corrected, so an unresolved line that is only a rename needs its rule updated,
not a second rule.

**The unresolved set-diff is the fastest truth** about what a dump or an
extractor change actually did:

```bash
bun -e 'const a=JSON.parse(require("fs").readFileSync("<baseline>/meta.json","utf8")).unresolved;
const b=JSON.parse(require("fs").readFileSync("src/data/pts/generated/_meta.json","utf8")).unresolved;
const sa=new Set(a),sb=new Set(b);
console.log("GONE:",a.filter(x=>!sb.has(x)).length,"NEW:",b.filter(x=>!sa.has(x)).length);
b.filter(x=>!sa.has(x)).slice(0,40).forEach(x=>console.log(" +",x))'
```

## 3. Unresolved classification (the zero gate)

`scripts/extract/unresolved-classification.ts` holds evidence-dated rules
(dispositions: `out-of-scope` / `resolve-pending` / `deferred-with-issue` +
`#issue`). The run report prints classified/unclassified; the checked-in
remainder test (unresolved-classification.test.ts) fails when a NEW gap
appears — that failure is the signal a patch added something unhandled. It
reads the gitignored `_meta.json`, so it passes without checking anything in CI.

- A NEW unclassified entry = walk it (**esm-walk** skill — run its
  "Effect-graph reachability" checklist FIRST: root-refs + consumer check
  before any modeling verdict), then either fix extraction or add a rule
  with the evidence in its comment. Never a blanket
  rule over a live class (e.g. `archetype Script`) — new members must keep
  surfacing. For one record, match the whole entry: a rule that stops at the
  record or perk name also hides the next patch's new effect on it.
- "Zero magnitude, no curve" does not mean the effect does nothing. When the
  effect's own Actor Value is a player counter, the game can read the bonus off
  that counter; compare the item text with the AV pass-through in `mgef.ts`.
- Validate rules with a harness run; a zero-match rule = wrong matcher or
  already-resolved entries — delete it.
- Two backlogs: `_meta.unresolved` = something the extractor could not
  translate; `audit:inert`'s unresolved-condition census = modifier KEPT but
  its condition never fires. They overlap, but neither contains the other
  (Bodyguards' teammate condition is only in the census), so compare both.

## 4. Round-trip auditor

`bun run audit:records [--domain …] [--tier 1,2,3] [--json out] [--out md]`.
Three tiers: identity / re-derivation equality / provenance completeness.
Calibration invariant: right after an extraction from the same dump, ANY
tier-1/2 finding is an auditor bug by construction — tier 2 must compare
against extractor **re-derivation**, never raw ESM fields. Tier-3 crediting
covers notes describing the CHASED mechanism and Include-derived child
output; findings name formid+edid for adjudication.

## 5. Extractor-change hygiene (the recurring trap)

**Fixture-pass/live-fail** bit four separate times: fixture tests exercised
`translateGrantedPerk` while live perks flow through `extract-perks.ts`'s
shared `resolveDirectEntryPointModifiers`, or fixtures pinned a shape the
live records don't have (flat value vs constant curve). Every new EP route or
condition translation MUST be wired through the shared resolver and pinned by
fixtures captured from the LIVE records (`esm get <id> --json`), then proven
by a live re-extract + set-diff. Other standing rules:

- GetRandomPercent proc chances FOLD INTO the value (EP-198/199 pattern);
  `SET 1` + unresolved gate is a landmine.
- Unknown EPs report only the dedup `unknown entry point:` line — never
  per-record condition dumps.
- Curve overrides magnitude when both are present (Tesla: 5, not 20 or 100).
- Walk to the actual Damage-archetype MGEF before trusting any cloak/ability
  wrapper's magnitude (Plague Walker's cloak said 10/12; damage rows said
  5→25 disease-scaled).
- Zero-magnitude script-set effects (Miasma, Rage, Kinetic Servos): never
  hand-author magnitudes — measured-pending notes + assumptions entries
  (wiki-banned wording per legendary-values.ts's header).
- Deliberately-skipped duplicate arms (Brawler/IgnoreArmor lining AV writes)
  need the skip documented at the site AND an assumptions entry.

## 6. Verification tier

CI order: `bun run lint && bun run lint:design && bun run fmt:check &&
bun run typecheck && bun run test`. Test-file isolation is mandatory;
`test` obtains it through `--parallel`, while `test:watch` uses `--isolate`. Then:

- **Goldens**: measured cases must not move; a moved golden after a real
  balance patch means re-measure in game (weapon-vetting skill) — never edit
  the expectation.
- **Browser pass** (**verify** skill) after any engine/UI change: check new
  conditions surface and gate correctly, results lines (aura/proc streams)
  render, share-URL round-trips, zero console errors. a11y `find` refs go
  stale across accordion re-renders — re-find after any section toggle.
- New-mechanic paperwork per **docs-writing**: assumptions entry per
  non-ESM-proven value; ADR only for a new Condition kind or stream concept.

## 7. Landing

One commit per coherent round, in the form `docs/agents/commits.md` gives.
Generated data goes in its own trailing commit whose subject names the dump
(`data(pts): sync 20261217`), which is how the next cycle finds its baseline.
Other sessions may share the working tree and index, so stage only this
round's files and check `git show --stat` after each commit. After a push,
watch the CI run until it is green.

## Known deferred piles (check before re-adjudicating)

- #88 retaliation-on-being-hit family (elemental armor, Reflective,
  Unstable Isotope, Electrically Charged, Retaliator's since 20261026) —
  pending a hits-taken model.
- #89 AP-refund-on-kill (Grim Reaper's Sprint, Combo-Breaker, SlugBuster,
  bulletStormOnKill) — pending enemy TTK.
- Weapon heat (20261217): USER-CONFIRMED working in game, not modeled, so the
  V63 Laser Carbine, Gauss Minigun and Melting Point read low. Needs the rate
  units and overheat behavior measured first — docs/assumptions.md "Deliberate
  non-modeling".
- Fallen Deputy's Pack uniques (20261217): Firestorm (fire-only penetration),
  Crimson Branch (bleed on a critical hit) and Deep Breath (AP leech) are
  `resolve-pending`, each with the missing engine piece in its rule.
- Drifter armor bonuses (`mod_custom_Drifter_*`, 20261217) sit on
  `ap_customName`, which the armor picker does not offer.
- #98 V63-Z Custom slot families (Stormcutter, 20260914+) — pending
  per-hit/crit/VATS proc triggers and cross-slot HasPerk gates.
- P62 resolved in 20261026: the Drifter content shipped as Hideouts (HIDE_).
  Its weapons were renamed in 20261217: Splinter → Foxfire, Tempest → Trencher,
  Chaos Engine → Cauldron. The P62 legendaries (Ruiner's & co) were cut to
  DEL_/zzz_. If a Ruiner's ever reappears, recheck its `wholeDamage ADD 500`
  gates before any forceVisible rescue.
- Eye of Ra toggle: DONE (ADR-0024, ab8f507). Lady Killer/Black Widow:
  USER-CONFIRMED cut FO4 holdovers, permanently out of scope (ae9a6ef).
  Grenade roster: deferred post-release with the per-throw-framing design
  recorded in #91 (Bomb Scientist inert by decision meanwhile). Still open:
  Blitz (explicitly unselected), Hack and Slash splash (needs AOE targeting).
  Pin-Pointers' +50% striking-appendage arm is DEAD CONTENT, not deferred:
  its entire grant chain hangs off ench_LegendaryWeapon_PinPointers
  (0x007ACA02), which nothing references — the shipped OMOD wires only the
  keyword + weakpoint AV. Orphan-grant-chain lesson: an apply-perk's keyword
  gate passing means nothing unless something actually GRANTS the perk —
  walk the chain to its root ENCH/SPEL and refs-check THAT.
