/**
 * Compares a fresh read of a plan against what that plan said when the rundown
 * was built from it.
 *
 * Against the plan, not against the rundown. A rundown drifts from its plan for
 * two quite different reasons -- Planning Center moved, or somebody moved it here
 * -- and only the first is worth offering to apply. Comparing the two directly
 * cannot tell them apart, and would answer an operator's own correction by
 * offering to undo it. So the import keeps what the plan said at the time, and
 * that is what a later read is held against.
 *
 * Entries are matched on `importedFrom`, the key the builder stamps on everything
 * it makes. The key is only unique within a service section -- the same run sheet
 * item is laid out once per service -- so matching is scoped by the service block
 * it sits under, which carries a `pco:service:<planTimeId>` key of its own.
 *
 * Only times are reported. An entry the rundown has made something of -- renamed,
 * coloured, given a trigger -- keeps all of it; an entry somebody added by hand
 * carries no key and is invisible here, which is what leaves it alone.
 */

import {
  isOntimeEvent,
  type OntimeRundown,
  type OntimeRundownEntry,
  type PcoPlanTimes,
  type PcoTimeChange,
} from 'ontime-types';

/** the key a service block carries, which opens a new matching scope */
const sectionPrefix = 'pco:service:';

/** the scope entries above the first service block are matched in */
const preSection = 'pre';

export type PlanDiff = {
  times: PcoTimeChange[];
  /** titles the plan has gained since the rundown was built */
  added: string[];
  /** titles the plan has lost since the rundown was built */
  removed: string[];
};

/**
 * Indexes a rundown by `<section>|<import key>`.
 *
 * A key that turns up twice in one section cannot be told apart -- somebody
 * duplicated the entry -- so neither copy is indexed and both are left alone.
 */
export function keyRundown(rundown: OntimeRundown): Map<string, OntimeRundownEntry> {
  const found = new Map<string, OntimeRundownEntry[]>();
  let section = preSection;

  for (const entry of rundown) {
    const source = entry.importedFrom;
    if (!source) {
      continue;
    }
    if (source.startsWith(sectionPrefix)) {
      section = source;
      continue;
    }
    const key = `${section}|${source}`;
    const existing = found.get(key);
    if (existing) {
      existing.push(entry);
    } else {
      found.set(key, [entry]);
    }
  }

  const unique = new Map<string, OntimeRundownEntry>();
  for (const [key, entries] of found) {
    if (entries.length === 1) {
      unique.set(key, entries[0]);
    }
  }
  return unique;
}

/** What a freshly built rundown says, in the form the project file keeps it */
export function planTimesOf(rundown: OntimeRundown): PcoPlanTimes {
  const times: PcoPlanTimes = {};
  for (const [key, entry] of keyRundown(rundown)) {
    if (isOntimeEvent(entry)) {
      times[key] = { timeStart: entry.timeStart, duration: entry.duration };
    }
  }
  return times;
}

/**
 * Whether an entry's clock start is its own or follows from the entry above it.
 *
 * A linked entry starts where the one before it ends, so its start moves on its
 * own whenever anything upstream changes length. Reporting that would turn one
 * moved item into a change on every entry below it, none of which needs patching:
 * the link carries them.
 */
function startIsAuthored(entry: OntimeRundownEntry): boolean {
  return isOntimeEvent(entry) && entry.linkStart === null;
}

export function diffPlanTimes(current: OntimeRundown, fresh: OntimeRundown, baseline: PcoPlanTimes): PlanDiff {
  const inProject = keyRundown(current);
  const inPlan = keyRundown(fresh);

  const times: PcoTimeChange[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  for (const [key, planned] of inPlan) {
    const was = baseline[key];

    if (!was) {
      if (isOntimeEvent(planned)) {
        added.push(planned.title || 'untitled');
      }
      continue;
    }

    // a block has no times, and neither has an entry the rundown no longer holds
    const existing = inProject.get(key);
    if (!isOntimeEvent(planned) || !existing || !isOntimeEvent(existing)) {
      continue;
    }

    const lengthMoved = was.duration !== planned.duration;
    const startMoved = startIsAuthored(existing) && was.timeStart !== planned.timeStart;
    if (!lengthMoved && !startMoved) {
      continue;
    }

    times.push({
      id: existing.id,
      cue: existing.cue,
      title: existing.title,
      from: { timeStart: existing.timeStart, duration: existing.duration },
      to: { timeStart: planned.timeStart, timeEnd: planned.timeEnd, duration: planned.duration },
    });
  }

  for (const key of Object.keys(baseline)) {
    if (!inPlan.has(key)) {
      const gone = inProject.get(key);
      removed.push((gone && 'title' in gone ? gone.title : '') || 'untitled');
    }
  }

  return { times, added, removed };
}
