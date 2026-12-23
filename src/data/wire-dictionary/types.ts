/**
 * Append-only id→integer wire dictionary for build-share URLs.
 *
 * Each category file maps stable game ids to small non-negative integers so
 * encoded URLs carry integers instead of long ESM editor-id strings.
 *
 * ## Why an explicit-integer object, not an array
 *
 * An array whose position implies the index would be ~2× smaller, but its
 * correctness would rest entirely on "nobody ever reorders this file". Someone
 * alphabetising it for readability, or a formatter sorting keys, would
 * **silently** repoint every published URL with no error anywhere. The
 * explicit-integer object is immune to key reordering by construction.
 *
 * ## Rules
 *
 * - Integers are **append-only**: a value is never reused or changed.
 * - `nextIndex` is an explicit monotonic watermark, **not** `max(values) + 1`
 *   computed at read time, so a retired id's integer is never handed to an
 *   unrelated id. Never lower it.
 * - An id whose record is really gone (not renamed) is retired by deleting its
 *   key from `ids` and listing it in `acknowledgedRemovals`. Old links drop it
 *   with a warning.
 * - `acknowledgedRemovals` records those retirements. It has **zero** effect on
 *   encode/decode. No entry here may still be a key in `ids`.
 * - A Bethesda rename is fixed by **editing the key string in place, keeping
 *   the integer** — so the old wire integer keeps resolving to the current
 *   record.
 */
export interface WireDictionary {
  /** Next integer to assign; monotonic watermark, not derived from `ids`. */
  nextIndex: number;
  /** Current id → wire integer. Values are never reused or changed. */
  ids: Record<string, number>;
  /** Ids confirmed gone (not renamed) and deleted from `ids`. No encode/decode effect. */
  acknowledgedRemovals: string[];
}
