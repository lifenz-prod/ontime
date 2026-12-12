/**
 * Turns a Planning Center plan into an Ontime rundown.
 *
 * Shape of the output:
 *
 *   [ PRE entries ... ]         <- the production morning, run once
 *   [ block "9AM Service" ]     <- serviceProfiles.boundaryBlockId
 *   [ 9am entries ... ]
 *   [ block "11AM Service" ]
 *   [ 11am entries ... ]
 *
 * Every service the plan states is written here, each laid out against its own
 * plan time and its own exclusions. Nothing is copied forward from the first:
 * PCO knows when the 11am starts and what it leaves out, so asking it is both
 * simpler and truer than shifting the 9am by two hours. The rundown comes back
 * with `mirrored: false` so that `regenerateInstances` leaves it alone rather
 * than appending a second copy of the first service.
 *
 * PCO items carry durations but no absolute start times, so times are accumulated
 * forward from a plan time's starts_at.
 *
 * A plan is more than one morning. Alongside the Sunday it carries the midweek
 * rehearsal it is for, as plan times of its own, and that is a run somebody wants
 * to call. A day holding no service is built by `buildRehearsalDay` instead: the
 * plan's times and nothing else, since the run sheet is the service.
 */

import {
  isOntimeEvent,
  type PcoCollapseRule,
  type PcoInferredEntry,
  type PcoRuleEffect,
  type PcoRuleMatch,
  type PcoRules,
  OntimeBlock,
  OntimeEvent,
  OntimeRundown,
  OntimeRundownEntry,
  ServiceProfiles,
  SupportedEvent,
  TimeStrategy,
  TimerType,
} from 'ontime-types';
import { dayInMs, generateId, MILLIS_PER_MINUTE } from 'ontime-utils';

import { event as eventDef } from '../../models/eventsDefinition.js';

import { compileMatcher, followOnFor, matchesRule, respellWords, splitIncludedParts, stripTitle } from './pcoRules.js';
import { localDateKey, localDayLabel, localTimeOfDayMs } from './pcoTime.js';
import type { PcoItem, PcoItemTime, PcoItemType, PcoPlan, PcoPlanTime, PcoServicePosition } from './pcoTypes.js';

/** one calendar day of a plan, in the configured timezone */
export type PcoPlanDay = {
  /** YYYY-MM-DD in the configured timezone */
  dateKey: string;
  /** human readable, eg "Sunday, 23 August" */
  label: string;
  times: PcoPlanTime[];
  serviceTimes: PcoPlanTime[];
  /**
   * The production run: soundchecks, rehearsals, production checks. Named and
   * timed by the plan, which is what the PRE section is built from.
   */
  rehearsalTimes: PcoPlanTime[];
  /**
   * Every non-service time, rehearsals included, which is what anchors a run under
   * `preAnchor: 'plan-time'`.
   *
   * What is in here and not in `rehearsalTimes` is staffing call times -- the
   * kitchen, the carpark, the producer's whole morning -- which overlap each other
   * and both services, so they never become entries.
   */
  otherTimes: PcoPlanTime[];
};

export type PcoBuildResult = {
  rundown: OntimeRundown;
  serviceProfiles: ServiceProfiles;
  warnings: string[];
  /** the day the rundown was built for */
  day: PcoPlanDay;
  /** every day the plan has times on, so a caller can offer a choice */
  availableDays: PcoPlanDay[];
};

export type PcoBuildInput = {
  plan: PcoPlan;
  planTimes: PcoPlanTime[];
  items: PcoItem[];
  itemTimes?: PcoItemTime[];
  rules: PcoRules;
  /** YYYY-MM-DD in the configured timezone; defaults to the first day holding a service time */
  targetDate?: string;
  /** which service type the plan belongs to, so its own rules are applied */
  serviceTypeId?: string;
};

/**
 * The rules as they apply to one service type: its own rules first, since first
 * match wins and the narrower scope should beat the organisation-wide one.
 *
 * Exported because the import page has to resolve an item the same way the build
 * will, or the row would show one thing and the import do another.
 */
export function scopeRulesToServiceType(rules: PcoRules, serviceTypeId?: string): PcoRules {
  const scoped = serviceTypeId ? rules.serviceTypeRules?.[serviceTypeId] : undefined;
  if (!scoped || scoped.length === 0) {
    return rules;
  }
  return { ...rules, timerRules: [...scoped, ...rules.timerRules] };
}

/* -------------------------------------------------------------------------- */
/* timezone helpers                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Keeps a time of day inside a single day.
 *
 * Exported because the import page lays the same run sheet on the same clock, and a
 * morning that starts before midnight has to wrap there too.
 */
export function wrapTimeOfDay(ms: number): number {
  return ((ms % dayInMs) + dayInMs) % dayInMs;
}

/* -------------------------------------------------------------------------- */
/* day grouping                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Plans often carry times on more than one date: a midweek rehearsal alongside
 * the Sunday services. An Ontime rundown is a single day, so the caller picks one.
 */
export function groupPlanTimesByDay(planTimes: PcoPlanTime[], timezone: string): PcoPlanDay[] {
  const byDay = new Map<string, PcoPlanDay>();

  const sorted = [...planTimes].sort(
    (a, b) => new Date(a.attributes.starts_at).valueOf() - new Date(b.attributes.starts_at).valueOf(),
  );

  for (const planTime of sorted) {
    if (!planTime.attributes.starts_at) {
      continue;
    }
    const dateKey = localDateKey(planTime.attributes.starts_at, timezone);
    if (!byDay.has(dateKey)) {
      byDay.set(dateKey, {
        dateKey,
        label: localDayLabel(planTime.attributes.starts_at, timezone),
        times: [],
        serviceTimes: [],
        rehearsalTimes: [],
        otherTimes: [],
      });
    }
    const day = byDay.get(dateKey)!;
    day.times.push(planTime);
    if (planTime.attributes.time_type === 'service') {
      day.serviceTimes.push(planTime);
    } else {
      if (planTime.attributes.time_type === 'rehearsal') {
        day.rehearsalTimes.push(planTime);
      }
      day.otherTimes.push(planTime);
    }
  }

  return [...byDay.values()].sort((a, b) => a.dateKey.localeCompare(b.dateKey));
}

/* -------------------------------------------------------------------------- */
/* the production run                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The clock time a title states, as milliseconds since local midnight.
 *
 * Two moments in the morning are recorded nowhere but in the text of a heading --
 * "SERVICE BRIEFING 8:05AM", "BROADCAST BRIEF 8:10am" -- so the title is the only
 * place left to read them from. Returns null when the title states no time, which
 * is the normal case for a heading.
 *
 * Deliberately strict about the meridiem: a bare "8:05" in a title is far more
 * likely to be a duration or a date than a time of day, and reading it as one
 * would place an entry at eight in the morning on the strength of a guess.
 */
export function parseTitleTime(title: string): number | null {
  const match = /(\d{1,2})[:.](\d{2})\s*(am|pm)\b/i.exec(title);
  if (!match) {
    return null;
  }
  const minutes = Number(match[2]);
  let hours = Number(match[1]);
  if (hours > 12 || minutes > 59) {
    return null;
  }
  const isPm = match[3].toLowerCase() === 'pm';
  // 12am is midnight and 12pm is noon, so the 12 is the exception in both directions
  if (hours === 12) {
    hours = 0;
  }
  return ((hours + (isPm ? 12 : 0)) * 60 + minutes) * 60 * 1000;
}

/**
 * The title with the clock time taken out of it, which is what a derived entry is
 * called: "SERVICE BRIEFING 8:05AM" becomes "SERVICE BRIEFING", because the entry
 * now sits at 8:05 and the title repeating it is noise.
 *
 * Exported so the import page names the row the same way. A rule written from a row
 * has to match the entry the build makes, and the entry is named by this.
 */
export function titleWithoutTime(title: string): string {
  return title.replace(/(\d{1,2})[:.](\d{2})\s*(am|pm)\b/i, '').trim() || title.trim();
}

/**
 * A title the run sheet SHOUTS, given leading capitals.
 *
 * A run sheet is printed and scanned across a page; a rundown is read at a glance
 * off a timer screen, and the two do not want the same typography. Planning Center
 * headings are written in caps and the rundown does not have to be.
 *
 * Only a title that is **entirely** upper case is recased. A single lower case
 * letter anywhere means somebody cased it deliberately, and recasing that would
 * turn "EOS Announcements" into "Eos Announcements". A word glued to a digit is
 * left alone for the same reason, so "8:05AM" does not become "8:05Am".
 */
export function toLeadingCapitals(title: string): string {
  if (/\p{Ll}/u.test(title)) {
    return title;
  }
  return title.replace(/(?<![\p{L}\p{N}])\p{L}[\p{L}']*/gu, (word) => word[0] + word.slice(1).toLowerCase());
}

/** a step of the production run, before it is given a duration */
export type DerivedStep = {
  /** the plan time it came from, so the import page can key a row by it */
  id: string;
  /** what in the plan it came from; see `OntimeBaseEvent.importedFrom` */
  source: string;
  title: string;
  note: string;
  start: number;
  /** null where only a start is known, as with a timed header */
  end: number | null;
};

/** a plan time reduced to the clock, before it is decided whether it takes a row */
type TimeSpan = { id: string; title: string; start: number; end: number | null };

/**
 * Whether one span holds another inside it.
 *
 * Strictly: a span that starts and ends at exactly the same moments as another is
 * running alongside it, not holding it. The band and the vocalists rehearse from
 * 18:35 to 18:55 in different rooms, and neither of them is the session.
 */
function spanHolds(outer: TimeSpan, inner: TimeSpan): boolean {
  if (outer === inner || outer.end === null) {
    return false;
  }
  const innerEnd = inner.end ?? inner.start;
  return outer.start <= inner.start && innerEnd <= outer.end && (outer.start < inner.start || innerEnd < outer.end);
}

/**
 * The rehearsal times of a day, as steps in clock order.
 *
 * A rundown is linear and a morning is not: the band and the vocalists rehearse in
 * different rooms at the same time. Times that start together are running
 * alongside each other: the first keeps the row and the rest are recorded in its
 * note, so the clock stays true and nothing is silently lost.
 *
 * Only a shared start makes two times parallel. A time that starts while another is
 * still running by its stated length is the next step, not a second room: the team
 * keeps the start times right and types the lengths separately, and the lengths
 * routinely miss. "CHOIR - Call Time" at 19:00 inside a 18:55-19:05 song is a cue of
 * its own, and the song is cut short to meet it (see `runEnds`).
 *
 * A time holding two or more others inside it is the session rather than a step of
 * it -- a plan routinely opens the evening with "*REHEARSAL REMINDER* 18:30-20:00"
 * across the whole of it -- and taking it at face value would have it swallow every
 * real step as an overlap and leave the rehearsal as one 90 minute entry under the
 * reminder's name. It takes no row; its name is noted on the first step inside it.
 *
 * The stated ends are kept on the steps, but only the last step of a rehearsal day
 * reads its own: every other step ends where the next one starts.
 */
export function rehearsalSteps(times: PcoPlanTime[], timezone: string): DerivedStep[] {
  const spans: TimeSpan[] = [...times]
    .sort((a, b) => a.attributes.starts_at.localeCompare(b.attributes.starts_at))
    .map((time) => ({
      id: time.id,
      title: time.attributes.name?.trim() || 'Rehearsal',
      start: localTimeOfDayMs(time.attributes.starts_at, timezone),
      end: time.attributes.ends_at ? localTimeOfDayMs(time.attributes.ends_at, timezone) : null,
    }));

  const containers = spans.filter((span) => spans.filter((other) => spanHolds(span, other)).length >= 2);
  const isContainer = new Set(containers.map((span) => span.id));

  const steps: DerivedStep[] = [];

  for (const span of spans) {
    if (isContainer.has(span.id)) {
      continue;
    }

    // a step that started at the same moment is running alongside this one
    const running = steps.at(-1);
    if (running && span.start === running.start) {
      running.note = running.note ? `${running.note}\n${span.title}` : span.title;
      continue;
    }

    steps.push({
      id: span.id,
      source: `pco:time:${span.id}`,
      title: span.title,
      note: '',
      start: span.start,
      end: span.end,
    });
  }

  // what the session was called belongs on the first step of it
  for (const container of containers) {
    const first = steps.find((step) => spanHolds(container, step));
    if (first) {
      first.note = first.note ? `${container.title}\n${first.note}` : container.title;
    }
  }

  return steps;
}

/**
 * Where each step of a production run ends: where the next step that takes a row
 * starts.
 *
 * The start is the time that matters. The team keeps the start times right, and the
 * lengths are typed separately and routinely miss the next start -- the sync booked
 * for ten minutes at 06:15 with the call time at 06:30 -- which left gaps in the
 * rundown, and an entry booked past the next start overlapped it. So a step's own
 * length is not read: it runs until the next one starts, and the run has no gaps.
 *
 * A step left out of the rundown, or made a block, takes no time, and the step above
 * runs over where it was. The last step ends at `handOver`, the run sheet's first
 * item on a Sunday; a rehearsal day has nothing after it, so there the last step
 * keeps the end the plan gave it, which is `null` when it gave none.
 */
export function runEnds(
  steps: { start: number; end: number | null; takesTime: boolean }[],
  handOver: number | null,
): (number | null)[] {
  const ends: (number | null)[] = steps.map(() => null);
  let next = handOver;
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index];
    ends[index] = next ?? step.end;
    if (step.takesTime) {
      next = step.start;
    }
  }
  return ends;
}

/** whether a step with this effect becomes a timed entry, rather than a block or nothing */
export function takesTime(effect: PcoRuleEffect): boolean {
  return effect.importAs !== 'omit' && effect.importAs !== 'block';
}

/* -------------------------------------------------------------------------- */
/* folding a section                                                           */
/* -------------------------------------------------------------------------- */

/** one fold: the item that opens it, and everything it swallows */
export type SectionFold = {
  title: string;
  rule: PcoCollapseRule;
  /** in run sheet order, the opening item first */
  members: PcoItem[];
};

export type SectionFolds = {
  /** item id -> the fold it opens */
  opens: Map<string, SectionFold>;
  /** item ids a fold swallows, which never become entries of their own */
  swallowed: Set<string>;
};

/**
 * Which items each fold takes, for one `service_position` group in sequence order.
 *
 * Shared by the builder and the import page, because a row that says "folded in
 * with its section" has to be one the build will actually fold. The two used to
 * disagree: nothing knew the section's shape but the builder.
 *
 * A section runs from the matched item to the item before the next heading, which
 * is how Planning Center delimits one. `membersMatch` then decides how much of it
 * folds -- and only **consecutive** matches fold together, so a set that goes
 * songs, MC moment, songs stays in that order instead of becoming one block and a
 * moment that has moved. A second run is named "... (cont.)".
 */
export function planSectionFolds(sectionItems: PcoItem[], rules: PcoRules): SectionFolds {
  const opens = new Map<string, SectionFold>();
  const swallowed = new Set<string>();
  const titleOf = (item: PcoItem): string => {
    const stripped = stripTitle(item.attributes.title ?? '', rules.titleStrip);
    return respellWords(rules.normaliseTitleCase ? toLeadingCapitals(stripped) : stripped, rules.titleWords);
  };

  for (let index = 0; index < sectionItems.length; index++) {
    const opener = sectionItems[index];
    const rule = rules.collapseSections.find((candidate) => matchesRule(candidate.match, itemCandidate(opener)));
    if (!rule) {
      continue;
    }

    const members: PcoItem[] = [];
    while (index + 1 < sectionItems.length && sectionItems[index + 1].attributes.item_type !== 'header') {
      index += 1;
      members.push(sectionItems[index]);
    }

    // a fold whose opening heading was asked to be left out takes nothing with it
    if (resolveEffectFor(itemCandidate(opener), rules).effect.importAs === 'omit') {
      continue;
    }

    const base = rule.title?.trim() || titleOf(opener);

    if (!rule.membersMatch) {
      opens.set(opener.id, { title: base, rule, members: [opener, ...members] });
      members.forEach((member) => swallowed.add(member.id));
      continue;
    }

    let run: PcoItem[] = [];
    let ordinal = 0;
    const flush = () => {
      // a run holding nothing but the opening heading folded nothing, so it is not a
      // fold at all -- the heading goes back to following `headersBecome`
      if (run.filter((entry) => entry !== opener).length === 0) {
        run = [];
        return;
      }
      opens.set(run[0].id, { title: ordinal === 0 ? base : `${base} (cont.)`, rule, members: run });
      run.slice(1).forEach((member) => swallowed.add(member.id));
      ordinal += 1;
      run = [];
    };

    for (const entry of [opener, ...members]) {
      /**
       * A row asked for explicitly is never folded away. That is what makes the
       * import page's "Import as" mean something on a member of a section: choosing
       * "Timed event" on a song has to take it out of the block and give it a cue.
       */
      const chosen = entry !== opener && resolveEffectFor(itemCandidate(entry), rules).effect.importAs !== undefined;

      if (!chosen && (entry === opener || matchesRule(rule.membersMatch, itemCandidate(entry)))) {
        run.push(entry);
      } else {
        flush();
      }
    }
    flush();
  }

  return { opens, swallowed };
}

/* -------------------------------------------------------------------------- */
/* item -> event                                                               */
/* -------------------------------------------------------------------------- */

function itemCandidate(item: PcoItem) {
  return {
    title: item.attributes.title ?? '',
    itemType: item.attributes.item_type,
    servicePosition: item.attributes.service_position,
  };
}

/**
 * The default effect, without a rename.
 *
 * A rename says something about one item. Left in `defaultEffect` it would retitle
 * every event in the rundown, so it is dropped here rather than trusted.
 */
function baseEffect(rules: PcoRules): PcoRuleEffect {
  const { title: _renamesEverything, ...rest } = rules.defaultEffect;
  return rest;
}

/**
 * Default effect, then the first matching rule on top.
 *
 * Exported because the import page has to resolve a row exactly as the build will,
 * or a control would show one thing and the import do another.
 */
export function resolveEffectFor(
  candidate: { title: string; itemType: PcoItemType; servicePosition: PcoServicePosition },
  rules: PcoRules,
): { effect: PcoRuleEffect; ruleName: string | null } {
  for (const rule of rules.timerRules) {
    if (matchesRule(rule.match, candidate)) {
      return { effect: { ...baseEffect(rules), ...rule.effect }, ruleName: rule.name };
    }
  }
  return { effect: baseEffect(rules), ruleName: null };
}

function resolveEffect(item: PcoItem, rules: PcoRules): { effect: PcoRuleEffect; ruleName: string | null } {
  return resolveEffectFor(itemCandidate(item), rules);
}

/**
 * A derived step has no PCO item behind it, but a rule should still be able to
 * reach it: the settings panel writes rules by title, and the production run is
 * where hide-timer and aux-timer are most likely to be wanted.
 */
function resolveDerivedEffect(title: string, rules: PcoRules): PcoRuleEffect {
  return resolveEffectFor({ title, itemType: 'item', servicePosition: 'pre' }, rules).effect;
}

function applyEffect(event: OntimeEvent, effect: PcoRuleEffect): OntimeEvent {
  const next = { ...event };
  if (effect.title !== undefined) next.title = effect.title;
  if (effect.timerType !== undefined) next.timerType = effect.timerType as TimerType;
  if (effect.countToEnd !== undefined) next.countToEnd = effect.countToEnd;
  // `effect.timeStrategy` is not read: every imported event locks its duration, see `makeEvent`
  if (effect.endAction !== undefined) next.endAction = effect.endAction;
  if (effect.colour !== undefined) next.colour = effect.colour;
  if (effect.isPublic !== undefined) next.isPublic = effect.isPublic;
  if (effect.skip !== undefined) next.skip = effect.skip;
  if (effect.hideTimer !== undefined) next.hideTimer = effect.hideTimer;
  if (effect.showAsAuxTimer !== undefined) next.showAsAuxTimer = effect.showAsAuxTimer;
  return next;
}

/** an entry with the time of day it was placed at, which is what orders a section */
type Positioned = { sortKey: number; entry: OntimeRundownEntry };

/**
 * Every event an import makes locks its duration, whatever a rule says.
 *
 * The rundown is a chain of links, so when somebody lengthens one cue the cue after
 * it starts later. Locking the end would have that cue absorb the change -- shorter
 * by the same amount, and once the change is longer than the cue, a start past its
 * own end that wraps it round to the next day. Locking the duration moves the rest
 * of the chain instead, each cue keeping the length the plan gave it, which is also
 * how Planning Center itself lays out a run sheet when an item's length changes.
 *
 * Whether a cue counts down to a wall clock time is `countToEnd`, which is separate
 * and still follows the rules.
 */
function makeEvent(args: {
  title: string;
  note: string;
  timeStart: number;
  duration: number;
  effect: PcoRuleEffect;
  /** what in the plan this entry was made from; see `OntimeBaseEvent.importedFrom` */
  source: string;
}): OntimeEvent {
  const timeStart = wrapTimeOfDay(args.timeStart);
  const base: OntimeEvent = {
    ...eventDef,
    id: generateId(),
    cue: '',
    title: args.title,
    note: args.note,
    timeStart,
    duration: args.duration,
    timeEnd: wrapTimeOfDay(timeStart + args.duration),
    importedFrom: args.source,
  };
  return { ...applyEffect(base, args.effect), timeStrategy: TimeStrategy.LockDuration };
}

/* -------------------------------------------------------------------------- */
/* per-service exclusions                                                     */
/* -------------------------------------------------------------------------- */

/**
 * PCO expresses "this item is only in the 9am" with an ItemTime carrying
 * `exclude: true` for the other service time. Plans lean on this: a single
 * "Doors Open" is often two items, one per service, each excluded from the other.
 */
export type ExclusionLookup = {
  isExcludedFrom: (itemId: string, planTimeId: string) => boolean;
  lengthOverride: (itemId: string, planTimeId: string) => number | null;
  lengthOffset: (itemId: string, planTimeId: string) => number;
};

export function buildExclusionLookup(itemTimes: PcoItemTime[]): ExclusionLookup {
  const byPair = new Map<string, PcoItemTime>();
  for (const itemTime of itemTimes) {
    const itemId = (itemTime.relationships?.item?.data as { id: string } | undefined)?.id;
    const planTimeId = (itemTime.relationships?.plan_time?.data as { id: string } | undefined)?.id;
    if (itemId && planTimeId) {
      byPair.set(`${itemId}:${planTimeId}`, itemTime);
    }
  }

  return {
    isExcludedFrom: (itemId, planTimeId) => byPair.get(`${itemId}:${planTimeId}`)?.attributes.exclude === true,
    /**
     * The length this service gives the item, where it gives one.
     *
     * PCO writes 0 for "no length of my own" rather than leaving it null: every
     * ItemTime on these plans reads 0, including the ones against items that are
     * plainly not zero seconds. So a zero is read as silence, not as an
     * instruction to collapse the item.
     */
    lengthOverride: (itemId, planTimeId) => {
      const length = byPair.get(`${itemId}:${planTimeId}`)?.attributes.length;
      return typeof length === 'number' && length > 0 ? length : null;
    },
    /** seconds this service adds to the item's length, which PCO keeps apart from it */
    lengthOffset: (itemId, planTimeId) => byPair.get(`${itemId}:${planTimeId}`)?.attributes.length_offset ?? 0,
  };
}

/* -------------------------------------------------------------------------- */
/* naming a service                                                           */
/* -------------------------------------------------------------------------- */

/** a time of day as a person says it: "9am", "7:30pm" */
function clockLabel(msOfDay: number): string {
  const totalMinutes = Math.floor(msOfDay / MILLIS_PER_MINUTE);
  const hours24 = Math.floor(totalMinutes / 60) % 24;
  const minutes = totalMinutes % 60;
  const meridiem = hours24 < 12 ? 'am' : 'pm';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return minutes === 0 ? `${hours12}${meridiem}` : `${hours12}:${String(minutes).padStart(2, '0')}${meridiem}`;
}

/**
 * The clock time a service's name states, if it states one.
 *
 * Looser than `parseTitleTime`, which guards against reading a duration in a
 * heading as a time of day. A service is named for when it happens, so "9AM
 * SERVICE" and "11:00 AM" both state one and the minutes are optional.
 */
function statedTime(name: string): number | null {
  const match = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i.exec(name);
  if (!match) {
    return null;
  }
  const minutes = Number(match[2] ?? 0);
  let hours = Number(match[1]);
  if (hours > 12 || minutes > 59) {
    return null;
  }
  // 12am is midnight and 12pm is noon, so the 12 is the exception in both directions
  if (hours === 12) {
    hours = 0;
  }
  return ((hours + (match[3].toLowerCase() === 'pm' ? 12 : 0)) * 60 + minutes) * 60 * 1000;
}

/**
 * What to call a service.
 *
 * The configured names come first: PCO calls the Sunday services "9:00 AM" and
 * "11:00 AM", and the house calls them "9AM SERVICE" and "11AM SERVICE", which is
 * what belongs on a rundown a volunteer reads.
 *
 * But that list describes one kind of morning, and it is indexed by position, so
 * on a plan that is not that morning the second name lands on whatever happens to
 * be second. A configured name that states a time is therefore only taken for a
 * service starting at that time: the Christmas Spectacular's four performances
 * are unnamed service times across three days, and the Saturday matinee takes the
 * clock rather than being called the 11am.
 */
export function serviceName(planTime: PcoPlanTime, index: number, rules: PcoRules): string {
  const startOfDay = localTimeOfDayMs(planTime.attributes.starts_at, rules.timezone);

  const configured = rules.serviceNames[index]?.trim();
  if (configured) {
    const claims = statedTime(configured);
    if (claims === null || claims === startOfDay) {
      return configured;
    }
  }

  return planTime.attributes.name?.trim() || `${clockLabel(startOfDay)} Service`;
}

/* -------------------------------------------------------------------------- */
/* carrying one service into the next                                         */
/* -------------------------------------------------------------------------- */

/**
 * The blank cue between one service and the next.
 *
 * Between the end of the 9am and the doors opening on the 11am there is a real
 * interval -- the plan states both ends of it -- and nothing on the run sheet to
 * fill it. A cue with no title holds it, so the 9am's last cue hands over rather
 * than stopping, and there is something to count down to doors on.
 *
 * It takes its timer setup from the cue it leads into and its end action from the
 * cue handing over, which is what the generated section did before the services
 * were read from the plan.
 */
function makeHandover(into: OntimeEvent, from: OntimeEvent | undefined, timeStart: number): OntimeEvent {
  return {
    ...structuredClone(into),
    id: generateId(),
    cue: '',
    title: '',
    note: '',
    colour: '',
    custom: {},
    triggers: [],
    linkStart: null,
    endAction: from?.endAction ?? into.endAction,
    timeStart,
    timeEnd: into.timeStart,
    duration: (into.timeStart - timeStart + dayInMs) % dayInMs,
    revision: 0,
    // a clone of the opening entry would otherwise answer to its import key as well
    importedFrom: into.importedFrom ? `pco:handover:${into.importedFrom}` : undefined,
  };
}

/* -------------------------------------------------------------------------- */
/* a rehearsal day                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A day of the plan that holds no service, built from the plan's own times.
 *
 * A plan carries the midweek rehearsal alongside the Sunday it is for, and that
 * rehearsal is a run somebody wants to call: call time, band and vocals apart,
 * circle time, soundcheck, mix changes, the worship rehearsal. All of it is in the
 * plan times, named and timed.
 *
 * Nothing is read from the run sheet here. The run sheet is the service, and
 * laying it out on a Wednesday would invent a service that is not happening. For
 * the same reason the entries the rules add to a Sunday are left out: the lead-in
 * and the inferred entries are anchored to a service start this day does not have.
 *
 * One service, and nothing generated from it -- a rehearsal happens once.
 */
function buildRehearsalDay(args: {
  plan: PcoPlan;
  day: PcoPlanDay;
  availableDays: PcoPlanDay[];
  rules: PcoRules;
  warnings: string[];
}): PcoBuildResult {
  const { plan, day, availableDays, rules } = args;
  const warnings = [...args.warnings];

  const steps = rehearsalSteps(day.rehearsalTimes, rules.timezone);

  if (steps.length === 0) {
    throw new Error(
      `${day.dateKey} holds no service and no rehearsal on this plan, so there is nothing to build a rundown from. ` +
        `Its ${day.otherTimes.length} other time(s) are staffing call times rather than a run.`,
    );
  }

  const entries: OntimeRundownEntry[] = [];

  // a rehearsal step takes the same per-row choices as a run sheet item
  const effects = steps.map((step) => resolveDerivedEffect(step.title, rules));
  /**
   * Each step runs until the next one starts. The last has nothing after it -- no
   * run sheet to hand over to, as there is on a Sunday -- so it keeps the end the
   * plan gave it, and one the plan gave no end is reported rather than guessed at.
   */
  const ends = runEnds(
    steps.map((step, index) => ({ start: step.start, end: step.end, takesTime: takesTime(effects[index]) })),
    null,
  );

  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const end = ends[index];
    const duration = end === null ? 0 : Math.max(0, end - step.start);

    const effect = effects[index];
    if (effect.importAs === 'omit') {
      continue;
    }
    if (effect.importAs === 'block') {
      entries.push({ type: SupportedEvent.Block, id: generateId(), title: step.title, importedFrom: step.source });
      continue;
    }

    if (duration === 0) {
      warnings.push(`Nothing follows "${step.title}" in the plan, so it was imported as 0:00.`);
    }

    entries.push(
      makeEvent({ title: step.title, note: step.note, timeStart: step.start, duration, effect, source: step.source }),
    );
  }

  /**
   * Once something can overrun, what follows keeps its own length and moves rather
   * than absorbing the overrun. The same rule as a service section, for the same
   * reason: a rehearsal runs long far more often than a service does.
   */
  if (rules.fixedDurationCarriesForward) {
    let holding = false;
    for (const entry of entries) {
      if (!isOntimeEvent(entry)) {
        continue;
      }
      if (holding) {
        entry.timerType = TimerType.CountDown;
        entry.countToEnd = false;
      } else if (entry.countToEnd === false) {
        holding = true;
      }
    }
  }

  const boundaryBlock: OntimeBlock = { type: SupportedEvent.Block, id: generateId(), title: 'Rehearsal' };
  const rundown: OntimeRundown = [boundaryBlock, ...entries];

  let cueNumber = 1;
  let previousEvent: OntimeEvent | null = null;
  for (const entry of rundown) {
    if (!isOntimeEvent(entry)) {
      continue;
    }
    entry.cue = String(cueNumber++);
    entry.linkStart = previousEvent && previousEvent.timeEnd === entry.timeStart ? previousEvent.id : null;
    previousEvent = entry;
  }

  const planLabel = plan.attributes.title || plan.attributes.dates || plan.id;
  warnings.unshift(
    `Built ${entries.length} entries from the rehearsal on ${day.dateKey} in plan "${planLabel}". ` +
      'The run sheet belongs to the service, so it was not imported.',
  );

  return {
    rundown,
    serviceProfiles: {
      boundaryBlockId: boundaryBlock.id,
      services: [{ id: generateId(), name: 'Rehearsal', offset: 0 }],
      mirrored: false,
    },
    warnings,
    day,
    availableDays,
  };
}

/* -------------------------------------------------------------------------- */
/* the build                                                                   */
/* -------------------------------------------------------------------------- */

export function buildRundownFromPlan(input: PcoBuildInput): PcoBuildResult {
  const { plan, planTimes, items, itemTimes = [], targetDate } = input;
  const rules = scopeRulesToServiceType(input.rules, input.serviceTypeId);
  const warnings: string[] = [];

  const availableDays = groupPlanTimesByDay(planTimes, rules.timezone);
  if (availableDays.length === 0) {
    throw new Error('This Planning Center plan has no times, so there is nothing to build a rundown from.');
  }

  // pick the day: the requested one, else the first that actually holds a service
  let day = targetDate ? availableDays.find((candidate) => candidate.dateKey === targetDate) : undefined;
  if (targetDate && !day) {
    throw new Error(
      `The plan has no times on ${targetDate}. Available days: ${availableDays.map((d) => d.dateKey).join(', ')}`,
    );
  }
  if (!day) {
    day = availableDays.find((candidate) => candidate.serviceTimes.length > 0) ?? availableDays[0];
  }

  if (availableDays.length > 1) {
    warnings.push(
      `This plan has times on ${availableDays.length} days (${availableDays
        .map((d) => d.dateKey)
        .join(', ')}). Building for ${day.dateKey}.`,
    );
  }

  if (day.serviceTimes.length === 0) {
    return buildRehearsalDay({ plan, day, availableDays, rules, warnings });
  }

  /* --- services ------------------------------------------------------------ */

  const firstStartAbs = new Date(day.serviceTimes[0].attributes.starts_at).valueOf();

  const services: ServiceProfiles['services'] = day.serviceTimes.map((planTime, index) => ({
    id: generateId(),
    name: serviceName(planTime, index, rules),
    // nothing is shifted by this any more; it records the gap the plan states
    offset: new Date(planTime.attributes.starts_at).valueOf() - firstStartAbs,
  }));

  const exclusions = buildExclusionLookup(itemTimes);
  const ordered = [...items].sort((a, b) => (a.attributes.sequence ?? 0) - (b.attributes.sequence ?? 0));

  /* --- one service, laid out against its own plan time ----------------------
   * Everything from here to the end of the section happens once per service.
   * The run sheet is shared, but when a service starts and what it leaves out
   * are not, so each one is laid out against its own plan time rather than
   * copied forward from the first.
   *
   * Only the first service carries the morning above it: the production run and
   * the items up to the PRE boundary happen once, whatever follows them.
   */

  type ServiceLayout = { preSection: Positioned[]; serviceSection: Positioned[]; notes: string[] };

  const layOutService = (serviceTime: PcoPlanTime, label: string, isFirst: boolean): ServiceLayout => {
    /** what this service alone has to say; the plan says most of it N times over */
    const notes: string[] = [];
    const serviceStartOfDay = localTimeOfDayMs(serviceTime.attributes.starts_at, rules.timezone);

    /* --- filter items ------------------------------------------------------ */

    // an item PCO excludes from this service is not in this service; plans lean
    // on this, a single "Doors Open" often being two items, one per service
    const dropped: string[] = [];
    const kept = ordered.filter((item) => {
      if (rules.respectMasterExclusions && exclusions.isExcludedFrom(item.id, serviceTime.id)) {
        dropped.push(item.attributes.title ?? item.id);
        return false;
      }
      return true;
    });

    if (dropped.length > 0) {
      notes.push(
        `Excluded from ${label} in Planning Center, so left out of it: ` +
          `${dropped.map((title) => `"${title}"`).join(', ')}.`,
      );
    }

    /* --- items -> entries-to-be ----------------------------------------------
     * Not one entry per item. A section can be folded into a single event, an item
     * can hand its length to the one above it, and a heading can be dropped. All of
     * that is resolved here, while the run sheet's own structure is still visible,
     * so that laying out the times is only ever "take each length in turn".
     *
     * An item is claimed by the first of these that matches it: a section fold, a
     * merge into the entry above, then the ignore list.
     */

    type BuildUnit = {
      title: string;
      note: string;
      duration: number;
      effect: PcoRuleEffect;
      /** a divider rather than a timed entry */
      isBlock: boolean;
      /** what in the plan it was made from; see `OntimeBaseEvent.importedFrom` */
      source: string;
      /**
       * Generated from the entry above rather than from a row of its own: a part an
       * item lists as included, or the entry a follow-on rule adds after it. Where the
       * one it came from goes, it goes -- which is what keeps the PRE boundary from
       * landing between them.
       */
      attached?: boolean;
    };

    /**
     * What this service makes the item. PCO keeps a length and a length offset per
     * service alongside the item's own, which is how a segment runs longer in the
     * 11am than in the 9am without the run sheet saying so twice.
     */
    const durationOf = (item: PcoItem): number => {
      const own = exclusions.lengthOverride(item.id, serviceTime.id) ?? item.attributes.length ?? 0;
      return Math.max(0, (own + exclusions.lengthOffset(item.id, serviceTime.id)) * 1000);
    };
    const titleOf = (item: PcoItem): string => {
      const stripped = stripTitle(item.attributes.title ?? '', rules.titleStrip);
      return respellWords(rules.normaliseTitleCase ? toLeadingCapitals(stripped) : stripped, rules.titleWords);
    };
    const matchesAny = (matches: PcoRuleMatch[], item: PcoItem): boolean =>
      matches.some((match) => matchesRule(match, itemCandidate(item)));

    const zeroLength: string[] = [];
    const strandedMerges: string[] = [];
    /** items the plan makes shorter than the length a follow-on rule holds them to */
    const shortHolds: string[] = [];

    const toUnits = (sectionItems: PcoItem[]): BuildUnit[] => {
      const units: BuildUnit[] = [];
      const folds = planSectionFolds(sectionItems, rules);

      for (let index = 0; index < sectionItems.length; index++) {
        const item = sectionItems[index];

        const fold = folds.opens.get(item.id);
        if (fold) {
          units.push({
            title: fold.title,
            // the set list is the entire content of the fold, and folding it away
            // silently is the one thing the person calling the show cannot undo
            note:
              fold.rule.listContents === false
                ? ''
                : fold.members
                    .filter((member) => member.attributes.item_type !== 'header')
                    .map(titleOf)
                    .filter(Boolean)
                    .join('\n'),
            duration: fold.members.reduce((total, member) => total + durationOf(member), 0),
            effect: { ...resolveEffect(item, rules).effect, ...fold.rule.effect },
            isBlock: false,
            // the item the fold opens on, which is the one a later read finds again
            source: `pco:item:${item.id}`,
          });
          continue;
        }

        // swallowed by a fold above, so it never takes a row of its own
        if (folds.swallowed.has(item.id)) {
          continue;
        }

        /**
         * Resolved before the merge and ignore lists are consulted, because a choice
         * made on the import page's row beats them: nothing on a run sheet should be
         * out of reach of its own row.
         */
        const effect = resolveEffect(item, rules).effect;
        const chosen = effect.importAs !== undefined;

        if (!chosen && matchesAny(rules.mergeIntoPrevious, item)) {
          const previous = units.at(-1);
          if (previous && !previous.isBlock) {
            previous.duration += durationOf(item);
            continue;
          }
          // nothing above it to give the time to, so it keeps a row of its own
          strandedMerges.push(titleOf(item) || 'untitled');
        } else if (!chosen && matchesAny(rules.ignoreItems, item)) {
          continue;
        }

        const isHeader = item.attributes.item_type === 'header';
        const servicePosition = item.attributes.service_position;

        if (effect.importAs === 'omit') {
          continue;
        }
        if (!effect.importAs && isHeader && rules.headersBecome === 'nothing') {
          continue;
        }

        /**
         * An item listing what it includes becomes one entry per thing. The first
         * keeps the whole length; the rest are placeholders at nothing, for whoever is
         * calling the show to give a time to on the day or delete when the week does
         * not need them.
         */
        const split = splitIncludedParts(titleOf(item), rules.splitIncluded);
        const isBlockUnit = effect.importAs ? effect.importAs === 'block' : isHeader && rules.headersBecome === 'block';

        /**
         * An item held to a length the sheet does not give it hands what is left to the
         * entry that follows it, so the run's total is unchanged and nothing after it
         * moves. A block takes no follow-on: there would be no time to hand over.
         */
        const follow = isBlockUnit ? null : followOnFor(itemCandidate(item), rules);
        const full = durationOf(item);
        const held = follow?.hold ?? full;
        if (follow?.hold !== undefined && full < follow.hold) {
          shortHolds.push(titleOf(item) || 'untitled');
        }

        units.push({
          title: split.title,
          note: item.attributes.description ?? '',
          duration: held,
          effect,
          isBlock: isBlockUnit,
          source: `pco:item:${item.id}`,
        });

        for (const [partIndex, part] of split.parts.entries()) {
          units.push({
            title: part,
            note: '',
            duration: 0,
            // resolved by title like any entry, so a rule can reach "Altar Call"
            effect: resolveEffectFor({ title: part, itemType: 'item', servicePosition }, rules).effect,
            isBlock: false,
            // no item of its own, so it is keyed by the row it was listed on
            source: `pco:part:${item.id}:${partIndex}`,
            attached: true,
          });
        }

        if (follow) {
          const followEffect = {
            ...resolveEffectFor({ title: follow.title, itemType: 'item', servicePosition }, rules).effect,
            ...follow.effect,
          };
          if (followEffect.importAs !== 'omit') {
            units.push({
              title: follow.title,
              note: '',
              duration: Math.max(0, full - held),
              effect: followEffect,
              isBlock: false,
              // the time it takes is the remainder of that item's, so it is keyed by it
              source: `pco:follow:${item.id}`,
              attached: true,
            });
          }
        }
      }

      return units;
    };

    /* --- times ---------------------------------------------------------------
     * Planning Center places items by service_position, not by one running total:
     *   'pre'    back-times as a contiguous run ENDING at the service start
     *   'during' accumulates forward FROM the service start
     *   'post'   continues after the last `during` item
     * Sequence order already groups them this way, so laying each group out and
     * concatenating preserves the run sheet's order.
     */

    /** entries generated from the one above them, which travel with it */
    const attachedEntryIds = new Set<string>();

    const layOutUnits = (units: BuildUnit[], start: number): { entries: Positioned[]; end: number } => {
      const entries: Positioned[] = [];
      let cursor = start;

      for (const unit of units) {
        if (unit.isBlock) {
          // a divider, not a timed entry -- but its length still shifts what follows
          const block: OntimeBlock = {
            type: SupportedEvent.Block,
            id: generateId(),
            title: unit.title,
            importedFrom: unit.source,
          };
          entries.push({ sortKey: cursor, entry: block });
          cursor += unit.duration;
          continue;
        }

        // an attached entry is zero because we made it zero; only the plan's own
        // lengthless rows are worth reporting
        if (unit.duration === 0 && !unit.attached) {
          zeroLength.push(unit.title || 'untitled');
        }
        const event = makeEvent({
          title: unit.title,
          note: unit.note,
          timeStart: cursor,
          duration: unit.duration,
          effect: unit.effect,
          source: unit.source,
        });
        if (unit.attached) {
          attachedEntryIds.add(event.id);
        }
        entries.push({ sortKey: cursor, entry: event });
        cursor += unit.duration;
      }

      return { entries, end: cursor };
    };

    /* --- the production run, read off the plan -------------------------------
     * The morning above the run sheet is in the plan twice removed: as `rehearsal`
     * times carrying their own names and clock times, and as headers that state a
     * time in their title and nowhere else.
     *
     * The headers have to be taken out of the item pipeline as well as read here.
     * They sit in `during`, so left where they are they would lay out forward from
     * the service start and land at 9:00 announcing a briefing that happened at 8:05.
     */

    const derivedSteps: DerivedStep[] = rules.deriveRehearsalTimes
      ? rehearsalSteps(day.rehearsalTimes, rules.timezone)
      : [];

    const timedHeaderIds = new Set<string>();
    if (rules.deriveTimedHeaders) {
      for (const item of kept) {
        // a header carrying length would shift the service if it were pulled out of
        // the run, so only the lengthless ones -- which is all of them in practice
        if (item.attributes.item_type !== 'header' || item.attributes.length) {
          continue;
        }
        const stated = parseTitleTime(item.attributes.title ?? '');
        if (stated === null || stated >= serviceStartOfDay) {
          continue;
        }
        timedHeaderIds.add(item.id);
        // the time was the title's only reason for carrying it; the entry sits there now
        /**
         * Cased again after the time comes off. "BROADCAST BRIEF 8:10am" is not an
         * all-caps title while it still carries a lower case meridiem, so the first
         * pass leaves it alone and only this one sees it for what it is.
         */
        const withoutTime = titleWithoutTime(titleOf(item));
        const title = respellWords(
          rules.normaliseTitleCase ? toLeadingCapitals(withoutTime) : withoutTime,
          rules.titleWords,
        );
        // a header is an item, and that is what a later read of the plan looks it up by
        derivedSteps.push({ id: item.id, source: `pco:item:${item.id}`, title, note: '', start: stated, end: null });
      }
    }

    derivedSteps.sort((a, b) => a.start - b.start);

    const unitsInPosition = (position: PcoItem['attributes']['service_position']): BuildUnit[] =>
      toUnits(kept.filter((item) => item.attributes.service_position === position && !timedHeaderIds.has(item.id)));

    const preUnits = unitsInPosition('pre');
    const duringUnits = unitsInPosition('during');
    const postUnits = unitsInPosition('post');

    if (preUnits.length + duringUnits.length + postUnits.length === 0) {
      notes.push('No items survived the filters; the rundown will only contain inferred entries.');
    }

    // where the pre-service run begins
    const preTotal = preUnits.reduce((total, unit) => total + unit.duration, 0);
    /**
     * A rehearsal time that has become an entry of its own cannot also be what the
     * run sheet hangs off: anchoring doors to the 06:15 sync would drag the morning
     * on top of the production run it sits after.
     */
    const preAnchorTime = day.otherTimes.find(
      (time) => !(rules.deriveRehearsalTimes && time.attributes.time_type === 'rehearsal'),
    );
    let preStartOfDay: number;

    if (rules.preAnchor === 'plan-time' && preAnchorTime) {
      preStartOfDay = localTimeOfDayMs(preAnchorTime.attributes.starts_at, rules.timezone);
    } else {
      preStartOfDay = serviceStartOfDay - preTotal;
    }

    const pre = layOutUnits(preUnits, preStartOfDay);
    const during = layOutUnits(duringUnits, serviceStartOfDay);
    const post = layOutUnits(postUnits, during.end);
    const serviceEndOfDay = post.end;

    if (rules.preAnchor === 'plan-time' && preUnits.length > 0 && pre.end !== serviceStartOfDay) {
      // back-timing makes this true by construction; anchoring to a plan time does not
      notes.push('The pre-service items do not add up to the service start; check the lengths in Planning Center.');
    }
    if (strandedMerges.length > 0) {
      notes.push(
        `Nothing above them to merge into, so imported on their own: ` +
          `${strandedMerges.map((title) => `"${title}"`).join(', ')}.`,
      );
    }
    if (zeroLength.length > 0) {
      notes.push(`No length in Planning Center, imported as 0:00: ${zeroLength.map((t) => `"${t}"`).join(', ')}.`);
    }
    if (shortHolds.length > 0) {
      // holding an item to more than the plan gives it lengthens the run, and a
      // back-timed pre-service run lengthens at its start
      notes.push(
        `Shorter in Planning Center than the length they are held to, so the run starts earlier: ` +
          `${shortHolds.map((title) => `"${title}"`).join(', ')}.`,
      );
    }

    /* --- split PRE from the master section ----------------------------------- */

    const allPositioned = [...pre.entries, ...during.entries, ...post.entries];

    // PRE runs from the top of the plan up to and including the boundary entry
    const boundaryMatcher = compileMatcher(rules.preBoundaryTitleMatch);
    let preEndIndex = -1;
    if (boundaryMatcher) {
      for (let i = allPositioned.length - 1; i >= 0; i--) {
        const entry = allPositioned[i].entry;
        const title = 'title' in entry ? entry.title : '';
        if (boundaryMatcher.test(title)) {
          preEndIndex = i;
          break;
        }
      }
    }
    /**
     * An entry generated from the boundary item goes where the boundary item goes: a
     * part it lists as included, or the entry a follow-on rule adds after it.
     *
     * The shipped pair get there anyway, since "End Of Prayer Meeting" matches
     * /prayer meeting/i and the search takes the last match. This is what stops that
     * being load-bearing: rename the follow-on and it still belongs to PRE, rather
     * than crossing the boundary and being run again at the start of every service.
     */
    while (preEndIndex !== -1 && attachedEntryIds.has(allPositioned[preEndIndex + 1]?.entry.id ?? '')) {
      preEndIndex += 1;
    }

    // only the first service has a morning above it to be split off from
    if (isFirst && preEndIndex === -1 && rules.preBoundaryTitleMatch) {
      notes.push(
        `No item matched the PRE boundary /${rules.preBoundaryTitleMatch}/i, so every item was treated as part of the service section.`,
      );
    }

    const preSection = allPositioned.slice(0, preEndIndex + 1);
    const serviceSection = allPositioned.slice(preEndIndex + 1);

    /* --- the production run becomes entries ----------------------------------
     * Each step runs until the next one starts, whatever length the plan booked it
     * for, and the last of them hands over to the run sheet's own first item (see
     * `runEnds`). So the sync runs to the 06:30 call time, the briefing is five
     * minutes because the broadcast brief follows it, and the broadcast brief is ten
     * because the prayer meeting back-times to 8:20.
     */

    const derivedEntries: Positioned[] = [];
    const runHandsOverAt = preSection.length > 0 ? preSection[0].sortKey : preStartOfDay;

    // a production step takes the same per-row choices as a run sheet item
    const stepEffects = derivedSteps.map((step) => resolveDerivedEffect(step.title, rules));
    const stepEnds = runEnds(
      derivedSteps.map((step, index) => ({
        start: step.start,
        end: step.end,
        takesTime: takesTime(stepEffects[index]),
      })),
      runHandsOverAt,
    );

    for (let index = 0; index < derivedSteps.length; index++) {
      const step = derivedSteps[index];
      const duration = Math.max(0, (stepEnds[index] ?? step.start) - step.start);

      const effect = stepEffects[index];
      if (effect.importAs === 'omit') {
        continue;
      }
      if (effect.importAs === 'block') {
        derivedEntries.push({
          sortKey: step.start,
          entry: { type: SupportedEvent.Block, id: generateId(), title: step.title, importedFrom: step.source },
        });
        continue;
      }

      if (duration === 0) {
        notes.push(`Nothing follows "${step.title}" in the plan, so it was imported as 0:00.`);
      }

      derivedEntries.push({
        sortKey: step.start,
        entry: makeEvent({
          title: step.title,
          note: step.note,
          timeStart: step.start,
          duration,
          effect,
          source: step.source,
        }),
      });
    }

    /**
     * The lead-in is the one entry of the morning still stated rather than read:
     * powering the building on is not something Planning Center records. It ends
     * where the first step that takes a row starts, so it moves when the plan moves.
     */
    if (rules.leadIn && derivedSteps.length > 0) {
      const firstStep = derivedSteps.find((_, index) => takesTime(stepEffects[index])) ?? derivedSteps[0];
      const start = firstStep.start - rules.leadIn.duration;
      const effect = { ...resolveDerivedEffect(rules.leadIn.title, rules), ...rules.leadIn.effect };

      if (effect.importAs !== 'omit') {
        derivedEntries.unshift({
          sortKey: start,
          entry: makeEvent({
            title: rules.leadIn.title,
            note: '',
            timeStart: start,
            duration: rules.leadIn.duration,
            effect,
            source: 'pco:rule:lead-in',
          }),
        });
      }
    }

    if (rules.deriveRehearsalTimes && day.rehearsalTimes.length === 0) {
      notes.push(
        'This plan has no rehearsal times on the chosen day, so the rundown starts at the run sheet rather than at the production run.',
      );
    }

    // already in clock order, and every one of them sits ahead of the run sheet
    preSection.unshift(...derivedEntries);

    /* --- inferred entries ---------------------------------------------------- */

    const anchors: Record<PcoInferredEntry['anchor'], number> = {
      'pre-start': preStartOfDay,
      'service-start': serviceStartOfDay,
      'service-end': serviceEndOfDay,
    };

    for (const inferred of rules.inferredEntries) {
      const anchor = anchors[inferred.anchor];
      if (anchor === undefined) {
        notes.push(`Inferred entry "${inferred.name}" has an unknown anchor "${inferred.anchor}" and was skipped.`);
        continue;
      }
      const timeStart = anchor + inferred.offset;
      const positioned: Positioned = {
        sortKey: timeStart,
        entry: makeEvent({
          title: inferred.title,
          note: '',
          timeStart,
          duration: inferred.duration,
          effect: { ...baseEffect(rules), ...inferred.effect },
          source: `pco:rule:${inferred.name}`,
        }),
      };

      const target = inferred.section === 'pre' ? preSection : serviceSection;
      // keep each section in clock order; ties land after what is already there
      const at = target.findIndex((existing) => existing.sortKey > positioned.sortKey);
      if (at === -1) {
        target.push(positioned);
      } else {
        target.splice(at, 0, positioned);
      }
    }

    /* --- what an overrun does to the rest of a section ------------------------
     * The message is a fixed-duration countdown, so it can overrun. Anything after
     * it counting down to a wall clock time would absorb that overrun and shrink --
     * a two minute announcement quietly becoming thirty seconds. So once a section
     * holds something that can move what follows, what follows keeps its own length
     * and moves instead.
     *
     * Per section: PRE is its own run and so is each service, so a section always
     * starts where the run sheet says it starts.
     */

    if (rules.fixedDurationCarriesForward) {
      for (const section of [preSection, serviceSection]) {
        let holding = false;
        for (const { entry } of section) {
          if (!isOntimeEvent(entry)) {
            continue;
          }
          if (holding) {
            entry.timerType = TimerType.CountDown;
            entry.countToEnd = false;
          } else if (entry.countToEnd === false) {
            holding = true;
          }
        }
      }
    }

    return { preSection, serviceSection, notes };
  };

  /* --- assemble ------------------------------------------------------------ */

  const layouts = day.serviceTimes.map((planTime, index) => layOutService(planTime, services[index].name, index === 0));

  // the same run sheet read once per service says the same thing once per service
  for (const note of layouts.flatMap((layout) => layout.notes)) {
    if (!warnings.includes(note)) {
      warnings.push(note);
    }
  }

  /** the morning above the run sheet, which belongs to the day rather than to a service */
  const preSection = layouts[0].preSection;
  const serviceBlocks: OntimeBlock[] = [];
  const rundown: OntimeRundown = preSection.map(({ entry }) => entry);
  /**
   * Where a service opens, which is where a chain of links stops.
   *
   * The 11am starts at eleven because the plan says so, not because of how the
   * 9am went. Linking into it would have a service that ran five minutes long
   * take the next one with it.
   */
  const unlinked = new Set<string>();

  for (let index = 0; index < layouts.length; index++) {
    const block: OntimeBlock = {
      type: SupportedEvent.Block,
      id: generateId(),
      title: services[index].name,
      // what a later read of the plan matches its sections against
      importedFrom: `pco:service:${day.serviceTimes[index].id}`,
    };
    serviceBlocks.push(block);
    rundown.push(block);

    const section = layouts[index].serviceSection.map(({ entry }) => entry);

    /**
     * What the previous service ends on hands over to what this one opens on, so
     * the morning runs through the gap between them rather than stopping in it.
     */
    const handingOver = rundown.findLast(isOntimeEvent);
    const openingIndex = section.findIndex(isOntimeEvent);
    if (index > 0 && handingOver && openingIndex >= 0) {
      const opening = section[openingIndex] as OntimeEvent;
      const gap = (opening.timeStart - handingOver.timeEnd + dayInMs) % dayInMs;
      // a gap to carry, rather than a plan whose services overlap
      if (gap > 0 && gap < dayInMs / 2) {
        const handover = makeHandover(opening, handingOver, handingOver.timeEnd);
        section.splice(openingIndex, 0, handover);
        unlinked.add(handover.id);
      }
      unlinked.add(opening.id);
    }

    rundown.push(...section);
  }

  // cue numbers and links are positional, so they wait until the order is final
  let cueNumber = 1;
  let previousEvent: OntimeEvent | null = null;

  for (const entry of rundown) {
    if (!isOntimeEvent(entry)) {
      continue;
    }
    entry.cue = String(cueNumber++);

    /**
     * Every entry is linked to the one above it, which is what makes the rundown
     * move as one when something runs long.
     *
     * Only where the times already meet, so a link records the relationship the
     * run sheet already has rather than changing a time: the first entry of the
     * morning has nothing above it, and a gap -- which `preAnchor: 'plan-time'`
     * can leave -- is a gap for a reason. Each service opens a chain of its own,
     * so a 9am that runs five minutes long stays five minutes long in the 9am.
     */
    const linksUp = previousEvent !== null && !unlinked.has(entry.id) && previousEvent.timeEnd === entry.timeStart;
    entry.linkStart = linksUp ? previousEvent.id : null;
    previousEvent = entry;
  }

  const planLabel = plan.attributes.title || plan.attributes.dates || plan.id;
  warnings.unshift(
    `Built ${preSection.length} PRE entries from plan "${planLabel}", then ` +
      `${layouts.map((layout, index) => `${layout.serviceSection.length} for ${services[index].name}`).join(', ')}.`,
  );

  return {
    rundown,
    /**
     * Every service is in the rundown already, so nothing is generated from the
     * first. Were this left to mirror, `regenerateInstances` would clone the
     * first service and append it after the ones the plan states.
     */
    serviceProfiles: { boundaryBlockId: serviceBlocks[0].id, services, mirrored: false },
    warnings,
    day,
    availableDays,
  };
}
