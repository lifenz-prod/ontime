/**
 * Asserted against the real Central AM run sheet for 23 August 2026.
 * Every expected clock time below is read off that sheet, not derived from the
 * implementation, so a regression in the timing model fails here.
 */

import {
  isOntimeBlock,
  isOntimeEvent,
  OntimeEvent,
  OntimeRundownEntry,
  SupportedEvent,
  TimeStrategy,
  TimerType,
  type PcoRules,
} from 'ontime-types';
import { MILLIS_PER_HOUR, MILLIS_PER_MINUTE, MILLIS_PER_SECOND } from 'ontime-utils';
import { describe, expect, it } from 'vitest';

import { regenerateInstances } from '../../rundown-service/serviceInstanceUtils.js';
import { defaultPcoRules } from '../pcoRules.js';
import {
  buildRundownFromPlan,
  groupPlanTimesByDay,
  parseTitleTime,
  rehearsalSteps,
  runEnds,
  toLeadingCapitals,
} from '../pcoRundownBuilder.js';
import { localTimeOfDayMs } from '../pcoTime.js';
import type { PcoItem, PcoPlanTime } from '../pcoTypes.js';

import { items, itemTimes, plan, planTimes } from './fixtures/centralAm.js';
import { items as fullItems, itemTimes as fullItemTimes } from './fixtures/centralAmFullSheet.js';

/** the shipped configuration, exactly as an installation receives it */
const shippedRules: PcoRules = { ...defaultPcoRules, timezone: 'Pacific/Auckland' };

/**
 * The timing model with the church's own configuration taken back off: nothing
 * folded, nothing merged, nothing dropped, headings as blocks, and only the
 * briefing inferred.
 *
 * The production run is derived off too, so these stay tests of how items are laid
 * out rather than of what the plan's rehearsal times add above them. The
 * derivation has its own describe block, and what the shipped rules produce
 * together is asserted in one place, "the corrected rundown".
 */
const rules: PcoRules = {
  ...shippedRules,
  serviceNames: ['9am', '11am'],
  headersBecome: 'block',
  preBoundaryTitleMatch: 'prayer meeting',
  collapseSections: [],
  mergeIntoPrevious: [],
  followOn: [],
  deriveRehearsalTimes: false,
  deriveTimedHeaders: false,
  leadIn: null,
  ignoreItems: [
    { titleMatch: '^\\s*service briefing', itemType: 'header' },
    { titleMatch: '^\\s*broadcast brief', itemType: 'header' },
  ],
  inferredEntries: [
    {
      name: 'Service Briefing',
      title: 'Service Briefing',
      section: 'pre',
      anchor: 'pre-start',
      offset: -15 * MILLIS_PER_MINUTE,
      duration: 15 * MILLIS_PER_MINUTE,
    },
  ],
};

/** a clock time as written on the run sheet */
const at = (hours: number, minutes = 0, seconds = 0): number =>
  hours * MILLIS_PER_HOUR + minutes * MILLIS_PER_MINUTE + seconds * MILLIS_PER_SECOND;

const build = (overrides: Partial<Parameters<typeof buildRundownFromPlan>[0]> = {}) =>
  buildRundownFromPlan({ plan, planTimes, items, itemTimes, rules, ...overrides });

/** delays carry no title, so reading one has to be guarded */
const titleOf = (entry: OntimeRundownEntry): string => ('title' in entry ? entry.title : '');
const titles = (rundown: ReturnType<typeof build>['rundown']) => rundown.map(titleOf);

const eventNamed = (rundown: ReturnType<typeof build>['rundown'], title: string): OntimeEvent => {
  const found = rundown.find((entry) => isOntimeEvent(entry) && entry.title === title);
  if (!found || !isOntimeEvent(found)) {
    throw new Error(`no event titled "${title}" in [${titles(rundown).join(', ')}]`);
  }
  return found;
};

/** a PCO item, for the run sheet shapes the fixtures do not carry */
const item = (
  id: string,
  sequence: number,
  title: string,
  length: string,
  itemType: 'song' | 'header' | 'media' | 'item' = 'item',
): PcoItem => {
  const [minutes, seconds] = length.split(':').map(Number);
  return {
    type: 'Item',
    id,
    attributes: {
      title,
      description: '',
      html_details: null,
      length: minutes * 60 + (seconds ?? 0),
      sequence,
      item_type: itemType,
      service_position: 'during',
    },
  };
};

const boundaryIndexOf = (result: ReturnType<typeof build>): number =>
  result.rundown.findIndex((entry) => entry.id === result.serviceProfiles.boundaryBlockId);

/** the entries under one service's block, up to where the next service begins */
const sectionOf = (result: ReturnType<typeof build>, index: number): OntimeRundownEntry[] => {
  const opens = result.serviceProfiles.services.map((service, position) =>
    position === 0
      ? boundaryIndexOf(result)
      : result.rundown.findIndex((entry) => isOntimeBlock(entry) && titleOf(entry) === service.name),
  );
  return result.rundown.slice(opens[index] + 1, opens[index + 1] ?? result.rundown.length);
};

describe('timezone handling', () => {
  it('reads a UTC timestamp as an Auckland time of day', () => {
    // 21:00Z in August is 09:00 NZST the following morning
    expect(localTimeOfDayMs('2026-08-22T21:00:00Z', 'Pacific/Auckland')).toBe(at(9));
    expect(localTimeOfDayMs('2026-08-22T23:00:00Z', 'Pacific/Auckland')).toBe(at(11));
  });
});

describe('groupPlanTimesByDay', () => {
  it('separates the midweek rehearsal from the Sunday services', () => {
    const days = groupPlanTimesByDay(planTimes, rules.timezone);

    expect(days).toHaveLength(2);
    expect(days[0].dateKey).toBe('2026-08-19');
    expect(days[0].serviceTimes).toHaveLength(0);
    expect(days[1].dateKey).toBe('2026-08-23');
    expect(days[1].serviceTimes.map((time) => time.id)).toEqual(['t-9am', 't-11am']);
  });

  it('labels each day so a caller can offer the choice', () => {
    const days = groupPlanTimesByDay(planTimes, rules.timezone);
    expect(days[0].label).toContain('Wednesday');
    expect(days[1].label).toContain('Sunday');
  });
});

describe('day selection', () => {
  it('defaults to the day that actually holds services', () => {
    expect(build().day.dateKey).toBe('2026-08-23');
  });

  it('builds the midweek rehearsal day from its own times, services or not', () => {
    expect(build({ targetDate: '2026-08-19' }).day.dateKey).toBe('2026-08-19');
  });

  it('refuses a day that is not on the plan at all, naming what is available', () => {
    expect(() => build({ targetDate: '2026-08-20' })).toThrow(/2026-08-19, 2026-08-23/);
  });

  it('reports every day the plan covers', () => {
    expect(build().availableDays.map((day) => day.dateKey)).toEqual(['2026-08-19', '2026-08-23']);
  });
});

describe('pre-service items back-time to the service start', () => {
  it('places the whole pre run exactly as the sheet does', () => {
    const { rundown } = build();

    expect(eventNamed(rundown, 'Prayer Meeting').timeStart).toBe(at(8, 20));
    expect(eventNamed(rundown, 'Prayer Meeting').timeEnd).toBe(at(8, 45));
    expect(eventNamed(rundown, 'Doors Open').timeStart).toBe(at(8, 45));
    expect(eventNamed(rundown, 'Doors Open').timeEnd).toBe(at(8, 57, 20));
    expect(eventNamed(rundown, 'Online Pre Service Message').timeStart).toBe(at(8, 57, 20));
    expect(eventNamed(rundown, 'Pre Service Video').timeStart).toBe(at(8, 58, 20));
  });

  it('lands the last pre-service item exactly on the service start', () => {
    expect(eventNamed(build().rundown, 'Pre Service Video').timeEnd).toBe(at(9));
  });

  it('starts the pre run 40:00 before the service, where the sheet puts it', () => {
    // 25:00 prayer + 12:20 doors + 1:00 online + 1:40 video = 40:00, so 8:20
    expect(eventNamed(build().rundown, 'Prayer Meeting').timeStart).toBe(at(9) - at(0, 40));
  });
});

describe('reading a clock time out of a title', () => {
  it('reads the time two headers state and nothing else records', () => {
    expect(parseTitleTime('SERVICE BRIEFING 8:05AM')).toBe(at(8, 5));
    expect(parseTitleTime('BROADCAST BRIEF 8:10am')).toBe(at(8, 10));
  });

  it('says nothing about a heading that states no time', () => {
    expect(parseTitleTime('PRAISE & WORSHIP')).toBeNull();
    expect(parseTitleTime('DRAFT RUNSHEET')).toBeNull();
  });

  it('ignores a bare time, which is far more likely to be a length', () => {
    // "Father's Day VID (1:58)" is a duration, and reading it as 1:58am would be worse
    expect(parseTitleTime("Father's Day VID (1:58) // BROADCAST")).toBeNull();
  });

  it('puts noon and midnight on the right side of the clock', () => {
    expect(parseTitleTime('Doors 12:00am')).toBe(at(0));
    expect(parseTitleTime('Lunch 12:30pm')).toBe(at(12, 30));
    expect(parseTitleTime('Rehearsal 1:00pm')).toBe(at(13));
  });

  it('refuses a time that is not one', () => {
    expect(parseTitleTime('Room 25:99pm')).toBeNull();
  });
});

describe('the production run, read off the plan', () => {
  const derived = () => buildRundownFromPlan({ plan, planTimes, items, itemTimes, rules: shippedRules });

  it('takes its rows from the rehearsal times, with the names the plan gives them', () => {
    const result = derived();
    const preTitles = titles(result.rundown).slice(0, boundaryIndexOf(result));

    expect(preTitles).toEqual([
      'Power On',
      'Service Sync',
      'Call Time - Creative Team',
      'Band Soundcheck + Rehearsal',
      'Creative Team Prayer',
      'Vocal Soundcheck',
      'Mix Changes',
      'Link Worship Record',
      'Worship Rehearsal',
      'Production Checks',
      'Service Briefing',
      'Broadcast Brief',
      'Prayer Meeting',
      // not a rehearsal time: the house rule that ends the meeting ten minutes in
      'End Of Prayer Meeting',
    ]);
  });

  it('places each step where the plan places it', () => {
    const { rundown } = derived();

    expect(eventNamed(rundown, 'Service Sync').timeStart).toBe(at(6, 15));
    expect(eventNamed(rundown, 'Call Time - Creative Team').timeStart).toBe(at(6, 30));
    expect(eventNamed(rundown, 'Production Checks').timeEnd).toBe(at(8, 5));
  });

  it('runs each step to the next start, whatever length the plan booked it for', () => {
    const { rundown } = derived();

    // the plan books the sync for 06:15 to 06:25 and the call time for 06:30
    const sync = eventNamed(rundown, 'Service Sync');
    expect(sync.timeEnd).toBe(at(6, 30));
    expect(sync.duration).toBe(at(0, 15));
    expect(eventNamed(rundown, 'Call Time - Creative Team').linkStart).toBe(sync.id);
  });

  it('cuts a step short where the next one starts before the plan says it ends', () => {
    const overrun = planTimes.map((time) =>
      time.attributes.name === 'Production Checks'
        ? // booked to 08:15, ten minutes into the briefing at 08:05
          {
            ...time,
            attributes: { ...time.attributes, ends_at: time.attributes.ends_at?.replace(':05:', ':15:') ?? null },
          }
        : time,
    );
    const { rundown } = buildRundownFromPlan({ plan, planTimes: overrun, items, itemTimes, rules: shippedRules });

    expect(eventNamed(rundown, 'Production Checks').timeEnd).toBe(at(8, 5));
    expect(eventNamed(rundown, 'Service Briefing').timeStart).toBe(at(8, 5));
  });

  it('keeps one row for two rehearsals in different rooms, and records the other in its note', () => {
    const band = eventNamed(derived().rundown, 'Band Soundcheck + Rehearsal');

    expect(band.timeStart).toBe(at(6, 35));
    expect(band.timeEnd).toBe(at(6, 55));
    expect(band.note).toBe('Vocal Rehearsal - Backstage');
  });

  it('never lets a staffing call time become a row', () => {
    // the producer's morning runs 07:30 to 12:45, straight through both services
    expect(titles(derived().rundown)).not.toContain('Producer Call Time');
  });

  it('runs the briefs at the times their titles state, handing over to the run sheet', () => {
    const { rundown } = derived();

    expect(eventNamed(rundown, 'Service Briefing').timeStart).toBe(at(8, 5));
    expect(eventNamed(rundown, 'Service Briefing').timeEnd).toBe(at(8, 10));
    expect(eventNamed(rundown, 'Broadcast Brief').timeStart).toBe(at(8, 10));
    // the prayer meeting back-times to 8:20, and the brief ends exactly there
    expect(eventNamed(rundown, 'Broadcast Brief').timeEnd).toBe(at(8, 20));
    expect(eventNamed(rundown, 'Prayer Meeting').timeStart).toBe(at(8, 20));
  });

  it('drops the time from the title, since the entry now sits at it', () => {
    expect(titles(derived().rundown)).not.toContain('SERVICE BRIEFING 8:05AM');
  });

  it('opens with an hour of lead-in, ending where the first rehearsal time starts', () => {
    const powerOn = eventNamed(derived().rundown, 'Power On');

    expect(powerOn.timeStart).toBe(at(5, 15));
    expect(powerOn.timeEnd).toBe(at(6, 15));
  });

  it('moves the lead-in when the plan moves, rather than holding a clock time', () => {
    // the whole production morning pushed back half an hour
    const shift = (iso: string) => new Date(new Date(iso).valueOf() + 30 * MILLIS_PER_MINUTE).toISOString();
    const later = planTimes.map((time) =>
      time.attributes.time_type === 'rehearsal'
        ? { ...time, attributes: { ...time.attributes, starts_at: shift(time.attributes.starts_at) } }
        : time,
    );
    const { rundown } = buildRundownFromPlan({ plan, planTimes: later, items, itemTimes, rules: shippedRules });

    expect(eventNamed(rundown, 'Service Sync').timeStart).toBe(at(6, 45));
    expect(eventNamed(rundown, 'Power On').timeStart).toBe(at(5, 45));
  });

  it('is not mirrored, because the morning happens once', () => {
    const result = derived();
    const mirrored = regenerateInstances(result.rundown, result.serviceProfiles);

    expect(mirrored.filter((entry) => titleOf(entry) === 'Worship Rehearsal')).toHaveLength(1);
    expect(mirrored.filter((entry) => titleOf(entry) === 'Prayer Meeting')).toHaveLength(1);
    // doors, which each service does for itself, is the one either side of the boundary
    expect(mirrored.filter((entry) => titleOf(entry) === 'Doors Open')).toHaveLength(2);
  });

  it('can be turned off, leaving the morning to start at the run sheet', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items,
      itemTimes,
      rules: { ...shippedRules, deriveRehearsalTimes: false, deriveTimedHeaders: false, leadIn: null },
    });

    expect(titles(rundown)).not.toContain('Worship Rehearsal');
    expect(titles(rundown)[0]).toBe('Prayer Meeting');
  });

  it('takes a rule written against a step, since a step is an entry like any other', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items,
      itemTimes,
      rules: {
        ...shippedRules,
        serviceTypeRules: {
          '156118': [
            { name: 'Worship Rehearsal', match: { titleContains: 'Worship Rehearsal' }, effect: { hideTimer: true } },
          ],
        },
      },
      serviceTypeId: '156118',
    });

    expect(eventNamed(rundown, 'Worship Rehearsal').hideTimer).toBe(true);
    expect(eventNamed(rundown, 'Production Checks').hideTimer).toBe(false);
  });

  it('leaves a step out when a rule says to, running the one above it on to the next start', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items,
      itemTimes,
      rules: {
        ...shippedRules,
        timerRules: [
          { name: 'no mix changes', match: { titleContains: 'Mix Changes' }, effect: { importAs: 'omit' } },
        ],
      },
    });

    expect(titles(rundown)).not.toContain('Mix Changes');
    // the row is gone and the soundcheck runs on over it, so no gap is left
    expect(eventNamed(rundown, 'Vocal Soundcheck').timeEnd).toBe(at(7, 15));
    expect(eventNamed(rundown, 'Link Worship Record').timeStart).toBe(at(7, 15));
    expect(eventNamed(rundown, 'Link Worship Record').linkStart).toBe(eventNamed(rundown, 'Vocal Soundcheck').id);
  });

  it('names a timed heading without the time, which is what a rule has to match', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items,
      itemTimes,
      rules: {
        ...shippedRules,
        timerRules: [
          { name: 'briefing', match: { titleContains: 'SERVICE BRIEFING' }, effect: { showAsAuxTimer: true } },
        ],
      },
    });

    expect(eventNamed(rundown, 'Service Briefing').showAsAuxTimer).toBe(true);
  });

  it('says so when the plan holds no rehearsal times to read', () => {
    const servicesOnly = planTimes.filter((time) => time.attributes.time_type === 'service');
    const { warnings } = buildRundownFromPlan({
      plan,
      planTimes: servicesOnly,
      items,
      itemTimes,
      rules: shippedRules,
    });

    expect(warnings.join(' ')).toMatch(/no rehearsal times/i);
  });
});

describe('the inferred service briefing', () => {
  it('runs 8:05 to 8:20, the time its header claims', () => {
    const briefing = eventNamed(build().rundown, 'Service Briefing');

    expect(briefing.timeStart).toBe(at(8, 5));
    expect(briefing.timeEnd).toBe(at(8, 20));
  });

  it('sits at the top of PRE, immediately before the prayer meeting', () => {
    const result = build();
    const preTitles = titles(result.rundown).slice(0, boundaryIndexOf(result));

    expect(preTitles.indexOf('Service Briefing')).toBe(0);
    expect(preTitles.indexOf('Prayer Meeting')).toBe(1);
  });

  it('tracks the plan rather than a fixed clock time', () => {
    // drop the 1:40 pre-service video and the whole run, briefing included, slides later
    const withoutVideo = items.filter((entry) => entry.attributes.title !== 'Pre Service Video');
    const briefing = eventNamed(build({ items: withoutVideo }).rundown, 'Service Briefing');

    expect(briefing.timeStart).toBe(at(8, 6, 40));
    expect(briefing.timeEnd).toBe(at(8, 21, 40));
  });

  it('is not carried into the mirrored service, because PRE runs once', () => {
    const result = build();
    const mirrored = regenerateInstances(result.rundown, result.serviceProfiles);

    expect(mirrored.filter((entry) => titleOf(entry) === 'Service Briefing')).toHaveLength(1);
  });

  it('counts down to its end time, like everything else in the house style', () => {
    const briefing = eventNamed(build().rundown, 'Service Briefing');

    expect(briefing.timerType).toBe(TimerType.CountDown);
    expect(briefing.countToEnd).toBe(true);
    expect(briefing.timeStrategy).toBe(TimeStrategy.LockDuration);
  });

  it('leaves the stranded briefing header out of the rundown', () => {
    expect(titles(build().rundown)).not.toContain('SERVICE BRIEFING 8:05AM');
  });
});

describe('the service itself accumulates forward from 9:00', () => {
  it.each([
    ['I Thank God', at(9, 0, 0), at(9, 4, 0)],
    ['O Praise The Name (Anástasis)', at(9, 4, 0), at(9, 9, 30)],
    ['Jesus Have It All', at(9, 9, 30), at(9, 16, 30)],
    ['I Exalt Thee', at(9, 16, 30), at(9, 20, 0)],
    ['MC Moment', at(9, 20, 0), at(9, 24, 0)],
    ['Welcome', at(9, 24, 0), at(9, 25, 0)],
    ['Meet & Greet', at(9, 25, 0), at(9, 26, 0)],
    ['Message', at(9, 26, 0), at(10, 11, 0)],
    ['EOS Announcements', at(10, 11, 0), at(10, 12, 0)],
    ['End', at(10, 12, 0), at(10, 12, 0)],
  ])('%s runs %d to %d', (title, expectedStart, expectedEnd) => {
    const event = eventNamed(build().rundown, title as string);
    expect(event.timeStart).toBe(expectedStart);
    expect(event.timeEnd).toBe(expectedEnd);
  });
});

describe('sectioning', () => {
  it('puts the boundary block immediately after the prayer meeting', () => {
    const result = build();
    const index = boundaryIndexOf(result);

    expect(index).toBeGreaterThan(-1);
    expect(titleOf(result.rundown[index - 1])).toBe('Prayer Meeting');
    expect(result.rundown[index].type).toBe(SupportedEvent.Block);
    expect(titleOf(result.rundown[index])).toBe('9am');
  });

  it('keeps only the briefing and the prayer meeting in PRE', () => {
    const result = build();
    expect(titles(result.rundown).slice(0, boundaryIndexOf(result))).toEqual(['Service Briefing', 'Prayer Meeting']);
  });

  it('puts doors, walk-in and the pre-service video in the master section, not PRE', () => {
    const result = build();
    const serviceTitles = titles(result.rundown).slice(boundaryIndexOf(result) + 1);

    expect(serviceTitles.slice(0, 3)).toEqual(['Doors Open', 'Online Pre Service Message', 'Pre Service Video']);
  });

  it('turns every PCO header into an Ontime block', () => {
    const { rundown } = build();
    // the briefing header is absent by rule, see ignoreItems
    for (const title of ['Praise & Worship', 'Welcome & Announcements', 'Message', 'End']) {
      // a block with that title, not the first entry carrying it: the sheet ends with
      // a heading and an item both called End
      const found = rundown.some((entry) => isOntimeBlock(entry) && titleOf(entry) === title);
      expect(found, `${title} should be a block`).toBe(true);
    }
  });

  it('numbers cues positionally, skipping blocks', () => {
    const cues = build()
      .rundown.filter(isOntimeEvent)
      .map((entry) => entry.cue);
    expect(cues).toEqual(cues.map((_, index) => String(index + 1)));
  });
});

describe('per-service item variants', () => {
  it('gives each service the doors item PCO wrote for it', () => {
    const result = build();
    // the two are a minute apart in length and each is excluded from the other
    expect(titles(sectionOf(result, 0))).toContain('Doors Open');
    expect(titles(sectionOf(result, 1))).toContain('Doors Open');
    expect(titles(result.rundown)).not.toContain('Doors Open // 11am');
    expect(eventNamed(sectionOf(result, 0), 'Doors Open').duration).toBe(at(0, 12, 20));
    expect(eventNamed(sectionOf(result, 1), 'Doors Open').duration).toBe(at(0, 13, 20));
  });

  it('strips the service suffix from the item it keeps', () => {
    const { rundown } = build();
    expect(titles(rundown)).toContain('Doors Open');
    expect(titles(rundown)).not.toContain('Doors Open // 9am');
  });

  it('says what each service left out and why', () => {
    const warnings = build().warnings.join('\n');
    expect(warnings).toMatch(/Excluded from 9am in Planning Center.*"Doors Open \/\/ 11am"/);
    expect(warnings).toMatch(/Excluded from 11am in Planning Center.*"Doors Open \/\/ 9am"/);
  });

  it('keeps both variants in both services when exclusions are not respected', () => {
    const result = build({ rules: { ...rules, respectMasterExclusions: false } });
    // both survive, and both lose their suffix, which is exactly the double-up to avoid
    expect(titles(sectionOf(result, 0)).filter((title) => title === 'Doors Open')).toHaveLength(2);
    expect(titles(sectionOf(result, 1)).filter((title) => title === 'Doors Open')).toHaveLength(2);
  });

  it('leaves titles alone when the strip rule is empty', () => {
    const { rundown } = build({ rules: { ...rules, titleStrip: '' } });
    expect(titles(rundown)).toContain('Doors Open // 9am');
  });
});

describe('timer rules', () => {
  it('makes the message a fixed-duration countdown', () => {
    const message = eventNamed(build().rundown, 'Message');

    expect(message.timerType).toBe(TimerType.CountDown);
    expect(message.countToEnd).toBe(false);
    expect(message.timeStrategy).toBe(TimeStrategy.LockDuration);
    expect(message.duration).toBe(45 * MILLIS_PER_MINUTE);
  });

  it('does not mistake "Online Pre Service Message" for the message', () => {
    // regression: an unanchored /message/ caught this row too
    const online = eventNamed(build().rundown, 'Online Pre Service Message');
    expect(online.countToEnd).toBe(true);
  });

  it('makes every other timer count down to a time of day', () => {
    const { rundown } = build();

    // only up to the message: everything after it holds its own duration instead,
    // see "holding durations after something that can overrun"
    for (const title of ['Doors Open', 'Pre Service Video', 'I Thank God', 'Welcome', 'Meet & Greet']) {
      const event = eventNamed(rundown, title);
      expect(event.countToEnd, `${title} should count to end`).toBe(true);
    }
  });

  it('locks the duration of every event, so lengthening one moves the rest rather than shrinking them', () => {
    const events = build().rundown.filter(isOntimeEvent);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.timeStrategy, `${event.title || 'the handover'} should lock its duration`).toBe(
        TimeStrategy.LockDuration,
      );
    }
  });

  it('locks the duration even where a rule asks for the end', () => {
    // rules files written before this carry the strategy; it is no longer read
    const { rundown } = build({
      rules: {
        ...rules,
        defaultEffect: { ...rules.defaultEffect, timeStrategy: TimeStrategy.LockEnd },
        timerRules: [
          { name: 'welcome', match: { titleContains: 'welcome' }, effect: { timeStrategy: TimeStrategy.LockEnd } },
        ],
      },
    });

    expect(eventNamed(rundown, 'Welcome').timeStrategy).toBe(TimeStrategy.LockDuration);
    expect(eventNamed(rundown, 'Doors Open').timeStrategy).toBe(TimeStrategy.LockDuration);
  });

  it('carries the PCO description across as the event note', () => {
    expect(eventNamed(build().rundown, 'Prayer Meeting').note).toBe('Ps A. Speaker');
  });

  it('drops items matched by an ignore rule', () => {
    const { rundown } = build({ rules: { ...rules, ignoreItems: [{ titleMatch: '^fall like rain$' }] } });
    expect(titles(rundown)).not.toContain('Fall Like Rain');
  });

  it('does not let an empty match object swallow the rundown', () => {
    expect(titles(build({ rules: { ...rules, ignoreItems: [{}] } }).rundown)).toContain('I Thank God');
  });

  it('reports the zero-length rows rather than hiding them', () => {
    expect(build().warnings.join('\n')).toMatch(/imported as 0:00.*"Fall Like Rain".*"End"/);
  });
});

describe('service profiles', () => {
  it('records one service per plan time, and the gap between them', () => {
    const { serviceProfiles } = build();

    expect(serviceProfiles.services).toHaveLength(2);
    expect(serviceProfiles.services[0]).toMatchObject({ name: '9am', offset: 0 });
    expect(serviceProfiles.services[1]).toMatchObject({ name: '11am', offset: 2 * MILLIS_PER_HOUR });
  });

  it('asks not to be mirrored, since both services are in the rundown', () => {
    expect(build().serviceProfiles.mirrored).toBe(false);
  });

  it('falls back to the PCO plan time name when no name is configured', () => {
    const { serviceProfiles } = build({ rules: { ...rules, serviceNames: [] } });
    expect(serviceProfiles.services.map((service) => service.name)).toEqual(['9:00 AM', '11:00 AM']);
  });

  it('takes a configured name for the service it names', () => {
    const { serviceProfiles } = build({ rules: { ...rules, serviceNames: ['9AM SERVICE', '11AM SERVICE'] } });
    expect(serviceProfiles.services.map((service) => service.name)).toEqual(['9AM SERVICE', '11AM SERVICE']);
  });

  it('will not call a four o\'clock performance the 11am', () => {
    // a production plan's performances are unnamed service times on days of their
    // own, so the configured list lands on them by position and means nothing
    const performances: PcoPlanTime[] = [
      {
        type: 'PlanTime',
        id: 'p-1',
        attributes: { name: null, starts_at: '2026-12-12T03:00:00Z', ends_at: null, time_type: 'service' },
      },
      {
        type: 'PlanTime',
        id: 'p-2',
        attributes: { name: null, starts_at: '2026-12-12T06:00:00Z', ends_at: null, time_type: 'service' },
      },
    ];
    const { serviceProfiles } = build({ planTimes: performances });

    // 03:00Z is 4pm in Auckland in December, where NZDT is UTC+13
    expect(serviceProfiles.services.map((service) => service.name)).toEqual(['4pm Service', '7pm Service']);
  });
});

describe('what the two services do not share', () => {
  it('builds the Online Pre Service Message into the 9am and leaves it out of the 11am', () => {
    const result = build();

    expect(titles(sectionOf(result, 0))).toContain('Online Pre Service Message');
    expect(titles(sectionOf(result, 1))).not.toContain('Online Pre Service Message');
  });

  it('gives each service the same rundown when PCO draws no distinction', () => {
    const result = build({ itemTimes: [] });

    expect(titles(sectionOf(result, 1)).filter(Boolean)).toEqual(titles(sectionOf(result, 0)));
  });

  it('warns that the plan spans more than one day', () => {
    expect(build().warnings.join('\n')).toMatch(/times on 2 days/);
  });
});

describe('preAnchor', () => {
  /** the same Sunday with the production morning stripped out of the plan */
  const servicesOnly = planTimes.filter((time) => time.attributes.time_type === 'service');

  it('back-times from the service when the day has no other plan time', () => {
    const { rundown } = build({ planTimes: servicesOnly, rules: { ...rules, preAnchor: 'plan-time' } });
    expect(eventNamed(rundown, 'Pre Service Video').timeEnd).toBe(at(9));
  });

  it('anchors to a plan time when the day has one to anchor to', () => {
    // the producer's call time, the only non-service time left once rehearsals are derived
    const { rundown } = build({ rules: { ...rules, deriveRehearsalTimes: true, preAnchor: 'plan-time' } });
    expect(eventNamed(rundown, 'Prayer Meeting').timeStart).toBe(at(7, 30));
  });

  it('will not anchor the run sheet to a rehearsal time that is now an entry of its own', () => {
    // 06:15 is the service sync, which is a row in the production run above
    const { rundown } = build({ rules: { ...rules, deriveRehearsalTimes: true, preAnchor: 'plan-time' } });
    expect(eventNamed(rundown, 'Prayer Meeting').timeStart).not.toBe(at(6, 15));
  });
});

describe('the second service, read off the plan rather than copied forward', () => {
  it('reproduces the 11am column of the run sheet', () => {
    const eleven = sectionOf(build(), 1);
    const row = (title: string): OntimeEvent => eventNamed(eleven, title);

    // every one of these is read off the 11:00am column
    expect(row('Doors Open').timeStart).toBe(at(10, 45));
    expect(row('Pre Service Video').timeStart).toBe(at(10, 58, 20));
    expect(row('I Thank God').timeStart).toBe(at(11));
    expect(row('Jesus Have It All').timeStart).toBe(at(11, 9, 30));
    expect(row('Message').timeStart).toBe(at(11, 26));
    expect(row('EOS Announcements').timeStart).toBe(at(12, 11));
    expect(row('End').timeStart).toBe(at(12, 12));
  });

  it('opens with a block named after the service', () => {
    const { rundown, serviceProfiles } = build();
    const blocks = rundown.filter(isOntimeBlock).filter((block) => titleOf(block) === '11am');

    expect(blocks).toHaveLength(1);
    expect(serviceProfiles.boundaryBlockId).not.toBe(blocks[0].id);
  });

  it('leaves the PRE section out of it, so the morning runs once', () => {
    const { rundown } = build();

    expect(rundown.filter((entry) => titleOf(entry) === 'Prayer Meeting')).toHaveLength(1);
    expect(rundown.filter((entry) => titleOf(entry) === 'Doors Open')).toHaveLength(2);
  });

  it('carries the 9am into it with a blank cue over the gap between them', () => {
    const result = build();
    const nine = sectionOf(result, 0).filter(isOntimeEvent);
    const eleven = sectionOf(result, 1).filter(isOntimeEvent);
    const [handover, doors] = eleven;

    expect(handover.title).toBe('');
    expect(handover.timeStart).toBe(nine.at(-1)?.timeEnd);
    expect(handover.timeEnd).toBe(doors.timeStart);
    expect(doors.title).toBe('Doors Open');
  });

  it('is left alone by the mirror, which would otherwise add a third service', () => {
    const result = build();
    const mirrored = regenerateInstances(result.rundown, result.serviceProfiles);

    expect(mirrored).toEqual(result.rundown);
  });
});

describe('rules the settings panel writes', () => {
  /** the panel writes literal substrings, never regex */
  const withRules = (timerRules: PcoRules['timerRules']) => build({ rules: { ...rules, timerRules } });

  it('hides the timer on the pre-service video', () => {
    const { rundown } = withRules([
      {
        name: 'pre-service video has no timer',
        match: { titleContains: 'pre service video' },
        effect: { hideTimer: true },
      },
    ]);

    expect(eventNamed(rundown, 'Pre Service Video').hideTimer).toBe(true);
    expect(eventNamed(rundown, 'Welcome').hideTimer).toBe(false);
  });

  it('shows an item as an aux timer', () => {
    const { rundown } = withRules([
      {
        name: 'altar call runs on the aux timer',
        match: { titleContains: 'ministry' },
        effect: { showAsAuxTimer: true },
      },
    ]);

    expect(eventNamed(rundown, 'Message').showAsAuxTimer).toBe(true);
  });

  it('makes an item a fixed-duration countdown instead of counting to a time', () => {
    const { rundown } = withRules([
      {
        name: 'message and altar call are countdowns',
        match: { titleContains: 'message' },
        effect: { timerType: TimerType.CountDown, countToEnd: false, timeStrategy: TimeStrategy.LockDuration },
      },
    ]);

    const message = eventNamed(rundown, 'Message');
    expect(message.countToEnd).toBe(false);
    expect(message.timeStrategy).toBe(TimeStrategy.LockDuration);

    /**
     * What comes before still counts down to its end time. Only Doors Open is
     * checked, and not Welcome: an unanchored /message/ catches "Online Pre Service
     * Message" too, and everything after that now holds its duration. Which is why
     * the shipped rule anchors the pattern to the start of the title.
     */
    expect(eventNamed(rundown, 'Doors Open').countToEnd).toBe(true);
  });

  it('matches a title containing regex characters without escaping', () => {
    const { rundown } = withRules([
      { name: 'meet and greet', match: { titleContains: 'Meet & Greet' }, effect: { skip: true } },
    ]);

    expect(eventNamed(rundown, 'Meet & Greet').skip).toBe(true);
  });

  it('applies the first matching rule only', () => {
    const { rundown } = withRules([
      { name: 'first', match: { titleContains: 'welcome' }, effect: { colour: 'red' } },
      { name: 'second', match: { titleContains: 'welcome' }, effect: { colour: 'blue' } },
    ]);

    expect(eventNamed(rundown, 'Welcome').colour).toBe('red');
  });

  it('narrows a rule to a position, so a pre-service item is left alone', () => {
    const { rundown } = withRules([
      { name: 'during only', match: { titleContains: 'o', servicePosition: 'during' }, effect: { skip: true } },
    ]);

    expect(eventNamed(rundown, 'Doors Open').skip).toBe(false);
    expect(eventNamed(rundown, 'MC Moment').skip).toBe(true);
  });
});

describe('folding a section into one event', () => {
  const folded = (overrides: Partial<PcoRules['collapseSections'][number]> = {}) =>
    build({
      rules: {
        ...rules,
        collapseSections: [
          { name: 'worship', match: { itemType: 'header', titleContains: 'praise & worship' }, ...overrides },
        ],
      },
    });

  it('replaces the section with a single event of its total length', () => {
    const { rundown } = folded();
    // 4:00 + 5:30 + 7:00 + 3:30 + 4:00 = 24:00
    const worship = eventNamed(rundown, 'Praise & Worship');

    expect(worship.timeStart).toBe(at(9));
    expect(worship.duration).toBe(24 * MILLIS_PER_MINUTE);
    expect(titles(rundown)).not.toContain('I Thank God');
  });

  it('leaves everything after the section where the sheet puts it', () => {
    expect(eventNamed(folded().rundown, 'Welcome').timeStart).toBe(at(9, 24));
  });

  it('stops at the next heading rather than swallowing the rest of the service', () => {
    expect(titles(folded().rundown)).toContain('Welcome');
    expect(titles(folded().rundown)).toContain('Meet & Greet');
  });

  it('can be given a name of its own', () => {
    expect(titles(folded({ title: 'Praise & Worship' }).rundown)).toContain('Praise & Worship');
  });

  it('keeps the set list as the note', () => {
    expect(eventNamed(folded().rundown, 'Praise & Worship').note).toBe(
      ['I Thank God', 'O Praise The Name (Anástasis)', 'Jesus Have It All', 'I Exalt Thee', 'MC Moment'].join('\n'),
    );
  });

  it('can be asked not to', () => {
    expect(eventNamed(folded({ listContents: false }).rundown, 'Praise & Worship').note).toBe('');
  });

  it('folds only the members a rule names, leaving the rest their own rows', () => {
    // Planning Center types the songs `song` and the MC moment `item`, and somebody
    // cues that moment: folding it away takes the section's one cue with it
    const { rundown } = folded({ title: 'Praise & Worship', membersMatch: { itemType: 'song' } });

    // 4:00 + 5:30 + 7:00 + 3:30 = 20:00, and the 4:00 MC moment follows it
    expect(eventNamed(rundown, 'Praise & Worship').duration).toBe(20 * MILLIS_PER_MINUTE);
    expect(eventNamed(rundown, 'MC Moment').timeStart).toBe(at(9, 20));
    expect(eventNamed(rundown, 'MC Moment').duration).toBe(4 * MILLIS_PER_MINUTE);
    // and nothing after it has moved
    expect(eventNamed(rundown, 'Welcome').timeStart).toBe(at(9, 24));
  });

  it('lists only what it folded, not what it left alone', () => {
    const { rundown } = folded({ title: 'Praise & Worship', membersMatch: { itemType: 'song' } });

    expect(eventNamed(rundown, 'Praise & Worship').note).toBe(
      ['I Thank God', 'O Praise The Name (Anástasis)', 'Jesus Have It All', 'I Exalt Thee'].join('\n'),
    );
  });

  describe('a section a non-member splits in two', () => {
    /** the shape of a communion week: songs, an MC thought, then more songs */
    const split = [
      item('s-1', 1, 'PRAISE & WORSHIP', '0:00', 'header'),
      item('s-2', 2, 'Praise', '4:00', 'song'),
      item('s-3', 3, 'Cornerstone', '6:00', 'song'),
      item('s-4', 4, 'MC Communion Thought', '4:00', 'item'),
      item('s-5', 5, 'O Praise The Name', '5:00', 'song'),
      item('s-6', 6, 'Christ And Christ Crucified TAG', '3:00', 'song'),
      item('s-7', 7, 'MESSAGE', '0:00', 'header'),
      item('s-8', 8, 'Message', '40:00'),
    ];

    const splitRundown = () =>
      buildRundownFromPlan({
        plan,
        planTimes,
        items: split,
        itemTimes: [],
        rules: {
          ...rules,
          headersBecome: 'nothing',
          collapseSections: [
            {
              name: 'worship',
              match: { itemType: 'header', titleContains: 'praise & worship' },
              title: 'Praise & Worship',
              membersMatch: { itemType: 'song' },
            },
          ],
        },
      }).rundown;

    it('keeps the run sheet order rather than gathering the songs together', () => {
      // after the PRE entry and the boundary block, which this shape does not test
      expect(titles(splitRundown()).slice(-4)).toEqual([
        'Praise & Worship',
        'MC Communion Thought',
        'Praise & Worship (cont.)',
        'Message',
      ]);
    });

    it('gives each run the length of the songs actually in it', () => {
      const rundown = splitRundown();

      expect(eventNamed(rundown, 'Praise & Worship').duration).toBe(10 * MILLIS_PER_MINUTE);
      expect(eventNamed(rundown, 'MC Communion Thought').timeStart).toBe(at(9, 10));
      expect(eventNamed(rundown, 'Praise & Worship (cont.)').timeStart).toBe(at(9, 14));
      expect(eventNamed(rundown, 'Praise & Worship (cont.)').duration).toBe(8 * MILLIS_PER_MINUTE);
    });

    it('keeps each run listing its own songs', () => {
      const rundown = splitRundown();

      expect(eventNamed(rundown, 'Praise & Worship').note).toBe('Praise\nCornerstone');
      expect(eventNamed(rundown, 'Praise & Worship (cont.)').note).toBe(
        'O Praise The Name\nChrist And Christ Crucified TAG',
      );
    });
  });

  it('leaves a heading to the header rule when the fold swallows nothing after it', () => {
    // nothing under the heading matches, so there is no fold and no empty event: the
    // heading follows headersBecome, which is a block in this configuration
    const { rundown } = folded({ title: 'Praise & Worship', membersMatch: { itemType: 'media' } });
    const heading = rundown.find((entry) => titleOf(entry) === 'Praise & Worship');

    expect(heading).toSatisfy(isOntimeBlock);
    expect(titles(rundown)).toContain('I Thank God');
  });

  it('survives a rule that drops every heading, since the fold needs the heading', () => {
    const { rundown } = build({
      rules: {
        ...rules,
        headersBecome: 'nothing',
        collapseSections: [{ name: 'worship', match: { itemType: 'header', titleContains: 'praise & worship' } }],
      },
    });

    expect(titles(rundown)).toContain('Praise & Worship');
    expect(titles(rundown)).not.toContain('MESSAGE');
  });
});

describe('merging an item into the one above it', () => {
  const merged = build({ rules: { ...rules, mergeIntoPrevious: [{ titleContains: 'online pre service message' }] } });

  it('gives its length to the entry above rather than taking it out of the run', () => {
    expect(titles(merged.rundown)).not.toContain('Online Pre Service Message');
    expect(eventNamed(merged.rundown, 'Doors Open').duration).toBe(at(0, 13, 20));
  });

  it('leaves the published doors time where it was', () => {
    // ignoring the minute instead would move doors from 8:45 to 8:46
    expect(eventNamed(merged.rundown, 'Doors Open').timeStart).toBe(at(8, 45));
    expect(eventNamed(merged.rundown, 'Pre Service Video').timeEnd).toBe(at(9));
  });

  it('stops reporting it as a divergence, because the entry above carries the right total', () => {
    // PCO holds an 11am doors item a minute longer to account for this one, so the
    // mirror's 13:20 is right and a warning here would only read as a fault
    expect(merged.warnings.join('\n')).not.toMatch(/"Online Pre Service Message" is excluded/);
  });

  it('keeps an item that has nothing above it, and says so', () => {
    const stranded = build({ rules: { ...rules, mergeIntoPrevious: [{ titleContains: 'prayer meeting' }] } });

    expect(titles(stranded.rundown)).toContain('Prayer Meeting');
    expect(stranded.warnings.join('\n')).toMatch(/Nothing above them to merge into.*"Prayer Meeting"/);
  });
});

describe('what a heading becomes', () => {
  it('is a block by default in this configuration', () => {
    expect(build().rundown.find((entry) => titleOf(entry) === 'Message')).toSatisfy(isOntimeBlock);
  });

  it('can be dropped entirely', () => {
    const { rundown } = build({ rules: { ...rules, headersBecome: 'nothing' } });

    for (const title of ['Praise & Worship', 'Welcome & Announcements']) {
      expect(titles(rundown)).not.toContain(title);
    }
    // End and Message are each a heading AND an item on this sheet, so one of each
    // survives per service: what is dropped is the heading
    expect(titles(rundown).filter((title) => title === 'End')).toHaveLength(2);
    expect(titles(rundown).filter((title) => title === 'Message')).toHaveLength(2);
    // dropping the headings moves nothing: they carry no length
    expect(eventNamed(rundown, 'I Thank God').timeStart).toBe(at(9));
  });

  it('can be an event, for a sheet whose headings carry length', () => {
    const { rundown } = build({ rules: { ...rules, headersBecome: 'event' } });
    expect(rundown.find((entry) => titleOf(entry) === 'Message')).toSatisfy(isOntimeEvent);
  });
});

describe('renaming an event', () => {
  it('replaces the title the run sheet uses', () => {
    const { rundown } = build({
      rules: {
        ...rules,
        timerRules: [{ name: 'shorter', match: { titleContains: 'meet & greet' }, effect: { title: 'Greeting' } }],
      },
    });

    expect(titles(rundown)).toContain('Greeting');
    expect(titles(rundown)).not.toContain('Meet & Greet');
  });

  it('is ignored in the default effect, which would otherwise retitle the rundown', () => {
    const { rundown } = build({ rules: { ...rules, defaultEffect: { ...rules.defaultEffect, title: 'Everything' } } });
    expect(titles(rundown)).not.toContain('Everything');
  });
});

describe('a PRE section nothing on the run sheet closes', () => {
  const inferredOnly = build({ rules: { ...rules, preBoundaryTitleMatch: '' } });

  it('says nothing, because a blank boundary is a decision, not a failure', () => {
    expect(inferredOnly.warnings.join('\n')).not.toMatch(/PRE boundary/);
  });

  it('leaves PRE to the inferred entries and puts every PCO item after the boundary', () => {
    const preTitles = titles(inferredOnly.rundown).slice(0, boundaryIndexOf(inferredOnly));

    expect(preTitles).toEqual(['Service Briefing']);
    expect(titles(inferredOnly.rundown).slice(boundaryIndexOf(inferredOnly) + 1)).toContain('Prayer Meeting');
  });
});

describe('linking each entry to the one above it', () => {
  it('links everything except the first entry of the morning and the head of the 11am', () => {
    const result = build();
    const events = result.rundown.filter(isOntimeEvent);
    const eleven = sectionOf(result, 1).filter(isOntimeEvent);

    expect(events.filter((event) => event.linkStart === null)).toEqual([events[0], eleven[0], eleven[1]]);
  });

  it('links across the boundary block, since the times meet there', () => {
    const result = build();
    const events = result.rundown.filter(isOntimeEvent);
    const doors = eventNamed(result.rundown, 'Doors Open');
    const above = events[events.indexOf(doors) - 1];

    expect(doors.linkStart).toBe(above.id);
    expect(above.timeEnd).toBe(doors.timeStart);
  });

  it('leaves the 11am unlinked at its head and linked after it', () => {
    const eleven = sectionOf(build(), 1).filter(isOntimeEvent);

    // the section opens with the blank cue counting down to its first real cue, and
    // linking either of them would have a 9am that ran long take the 11am with it
    const [handover, firstCue] = eleven;
    expect(handover).toMatchObject({ title: '', linkStart: null });
    expect(firstCue).toMatchObject({ title: 'Doors Open', linkStart: null });
    expect(handover.timeEnd).toBe(firstCue.timeStart);

    expect(eleven.slice(2).every((event) => event.linkStart !== null)).toBe(true);
  });

  it('points every link at an entry that is actually in the rundown', () => {
    const { rundown } = build();
    const ids = new Set(rundown.map((entry) => entry.id));

    for (const event of rundown.filter(isOntimeEvent)) {
      if (event.linkStart !== null) {
        expect(ids.has(event.linkStart), `${event.title} links to a missing entry`).toBe(true);
      }
    }
  });

  it('does not link across a gap, which would move an entry', () => {
    // anchoring PRE to a 7:00 rehearsal leaves it ending well before the service
    const withRehearsal = [
      ...planTimes,
      {
        type: 'PlanTime' as const,
        id: 't-sun-rehearsal',
        attributes: {
          name: 'Rehearsal',
          starts_at: '2026-08-22T19:00:00Z',
          ends_at: '2026-08-22T20:00:00Z',
          time_type: 'rehearsal' as const,
        },
      },
    ];
    const result = build({ planTimes: withRehearsal, rules: { ...rules, preAnchor: 'plan-time' } });
    const firstOfService = eventNamed(result.rundown, 'I Thank God');

    expect(eventNamed(result.rundown, 'Pre Service Video').timeEnd).not.toBe(firstOfService.timeStart);
    expect(firstOfService.linkStart).toBeNull();
  });
});

describe('holding durations after something that can overrun', () => {
  const held = build({
    rules: {
      ...rules,
      timerRules: [
        {
          name: 'message',
          match: { titleContains: 'ministry' },
          effect: { timerType: TimerType.CountDown, countToEnd: false, timeStrategy: TimeStrategy.LockDuration },
        },
      ],
    },
  });

  it('makes everything after it keep its own length', () => {
    for (const title of ['Fall Like Rain', 'EOS Announcements', 'End']) {
      const event = eventNamed(held.rundown, title);
      expect(event.countToEnd, `${title} should hold its duration`).toBe(false);
      expect(event.timeStrategy, `${title} should be duration-anchored`).toBe(TimeStrategy.LockDuration);
    }
  });

  it('leaves what comes before it counting down to a time', () => {
    expect(eventNamed(held.rundown, 'I Thank God').countToEnd).toBe(true);
    expect(eventNamed(held.rundown, 'Welcome').countToEnd).toBe(true);
  });

  it('changes no times, only what happens when one moves', () => {
    expect(eventNamed(held.rundown, 'EOS Announcements').timeStart).toBe(at(10, 11));
    expect(eventNamed(held.rundown, 'EOS Announcements').duration).toBe(MILLIS_PER_MINUTE);
  });

  it('does not carry out of PRE into the service', () => {
    // a section starts where the run sheet says it starts, whatever ran before it
    const fromPre = build({
      rules: {
        ...rules,
        inferredEntries: [
          {
            ...rules.inferredEntries[0],
            effect: { countToEnd: false, timeStrategy: TimeStrategy.LockDuration },
          },
        ],
      },
    });

    // the briefing holds its duration, so the rest of PRE does too
    expect(eventNamed(fromPre.rundown, 'Prayer Meeting').countToEnd).toBe(false);
    // but the service still counts down to its own times
    expect(eventNamed(fromPre.rundown, 'Doors Open').countToEnd).toBe(true);
  });

  it('can be turned off', () => {
    const loose = build({
      rules: {
        ...rules,
        fixedDurationCarriesForward: false,
        timerRules: [{ name: 'message', match: { titleContains: 'ministry' }, effect: { countToEnd: false } }],
      },
    });

    expect(eventNamed(loose.rundown, 'EOS Announcements').countToEnd).toBe(true);
  });
});

describe('the corrected rundown', () => {
  /**
   * The whole run sheet, against the rundown a producer corrected by hand and
   * exported. Every row of that export is below, so a rule that stops reproducing
   * it fails here and names the row that moved.
   *
   * Both services are asserted. The plan makes the 11am the 9am two hours later,
   * which is why the export reads that way -- but it is built from the 11am's own
   * plan time and its own exclusions, so the two agreeing is a result rather than
   * an assumption.
   */
  const result = buildRundownFromPlan({
    plan,
    planTimes,
    items: fullItems,
    itemTimes: fullItemTimes,
    rules: shippedRules,
  });

  const corrected: [title: string, start: number, duration: number][] = [
    // the hour before the first rehearsal time, the one entry not read off the plan
    ['Power On', at(5, 15), at(1, 0)],
    // the production run, read off the plan's rehearsal times
    // booked 06:15 to 06:25 in the plan; it runs on to the call time, leaving no gap
    ['Service Sync', at(6, 15), at(0, 15)],
    ['Call Time - Creative Team', at(6, 30), at(0, 5)],
    // the vocalists rehearse alongside this one; they are in its note
    ['Band Soundcheck + Rehearsal', at(6, 35), at(0, 20)],
    ['Creative Team Prayer', at(6, 55), at(0, 10)],
    ['Vocal Soundcheck', at(7, 5), at(0, 5)],
    ['Mix Changes', at(7, 10), at(0, 5)],
    ['Link Worship Record', at(7, 15), at(0, 5)],
    ['Worship Rehearsal', at(7, 20), at(0, 25)],
    ['Production Checks', at(7, 45), at(0, 20)],
    // the two times the opening headers claim, in their titles and nowhere else
    ['Service Briefing', at(8, 5), at(0, 5)],
    ['Link Brief', at(8, 10), at(0, 10)],
    // the run sheet's own first item, which the briefs hand over to. The plan books
    // it for the whole 25 minutes to doors; the room prays for ten of them and the
    // changeover takes the rest, so doors still open at 8:45
    ['Prayer Meeting', at(8, 20), at(0, 10)],
    ['End Of Prayer Meeting', at(8, 30), at(0, 15)],
    // -- 9AM SERVICE ---------------------------------------------------------
    // 13:20 is doors plus the online message merged into it
    ['Doors Open', at(8, 45), at(0, 13, 20)],
    ['Pre Service Video', at(8, 58, 20), at(0, 1, 40)],
    // five songs and the MC moment, folded into one segment
    // the four songs fold; the MC moment between the set and the welcome is cued,
    // so it keeps the row Planning Center gives it
    ['Praise & Worship', at(9), at(0, 18)],
    ['MC Moment', at(9, 18), at(0, 4)],
    ['Welcome & Meet & Greet', at(9, 22), at(0, 1)],
    ['Fun', at(9, 23), at(0, 4)],
    ['Honour All Men', at(9, 27), at(0, 2)],
    ["Father's Day Vid", at(9, 29), at(0, 2)],
    ['Message - LINK', at(9, 31), at(0, 40)],
    // the sheet says the message includes the altar call; the desk wants to cue it
    ['Altar Call', at(10, 11), 0],
    ['EOS Announcements', at(10, 11), at(0, 1)],
    ['End', at(10, 12), 0],
  ];

  /**
   * The 11am column of the same export: every row of the 9am two hours later,
   * opened by the blank cue that carries one service into the next.
   */
  const eleven: [title: string, start: number, duration: number][] = [
    ['', at(10, 12), at(0, 33)],
    ...corrected
      .slice(corrected.findIndex(([title]) => title === 'Doors Open'))
      .map(([title, start, duration]): [string, number, number] => [title, start + 2 * MILLIS_PER_HOUR, duration]),
  ];

  it('reproduces every row', () => {
    const actual = result.rundown.filter(isOntimeEvent).map((event) => [event.title, event.timeStart, event.duration]);

    expect(actual).toEqual([...corrected, ...eleven]);
  });

  it('holds durations from the message to the end of the service', () => {
    // an overrunning message must push the announcements, not eat them
    for (const title of ['Message - LINK', 'EOS Announcements', 'End']) {
      expect(eventNamed(result.rundown, title).countToEnd, title).toBe(false);
    }
    expect(eventNamed(result.rundown, 'Praise & Worship').countToEnd).toBe(true);
  });

  it('links every entry except the first of the morning and the 11am', () => {
    const events = result.rundown.filter(isOntimeEvent);
    expect(events[0].title).toBe('Power On');

    // the blank cue and the doors it leads to hold the 11am where the plan put it
    const unlinked = events.filter((event) => event.linkStart === null).map((event) => event.title);
    expect(unlinked).toEqual(['Power On', '', 'Doors Open']);
  });

  it('marks every event public', () => {
    expect(result.rundown.filter(isOntimeEvent).every((event) => event.isPublic)).toBe(true);
  });

  it('has a block per service, the first where the hand correction put it', () => {
    const blocks = result.rundown.filter(isOntimeBlock);
    expect(blocks.map(titleOf)).toEqual(['9AM SERVICE', '11AM SERVICE']);
    expect(blocks[0].id).toBe(result.serviceProfiles.boundaryBlockId);

    const index = boundaryIndexOf(result);
    // the entry the follow-on adds belongs to PRE with the meeting it ends
    expect(titleOf(result.rundown[index - 1])).toBe('End Of Prayer Meeting');
    expect(titleOf(result.rundown[index + 1])).toBe('Doors Open');
  });

  it('keeps the set list on the folded worship segment', () => {
    // folding four songs into one segment would otherwise lose them entirely
    expect(eventNamed(result.rundown, 'Praise & Worship').note).toBe(
      ['Just That Good *NEW', 'I Know That I Know', 'Jesus Have It All', 'Here I Am To Worship TAG'].join('\n'),
    );
  });

  it('renames the linked message but leaves an unlinked one alone', () => {
    expect(eventNamed(result.rundown, 'Message - LINK').timerType).toBe(TimerType.CountDown);
    expect(eventNamed(result.rundown, 'Message - LINK').countToEnd).toBe(false);

    const unlinked = fullItems.map((item) =>
      item.id === 'f-21' ? { ...item, attributes: { ...item.attributes, title: 'Message' } } : item,
    );
    const plain = buildRundownFromPlan({
      plan,
      planTimes,
      items: unlinked,
      itemTimes: fullItemTimes,
      rules: shippedRules,
    });

    expect(titles(plain.rundown)).toContain('Message');
    expect(titles(plain.rundown)).not.toContain('Message - LINK');
  });
});

describe('a row asked for explicitly beats the rule that would claim it', () => {
  const withRule = (effect: Record<string, unknown>, titleContains: string) =>
    buildRundownFromPlan({
      plan,
      planTimes,
      items,
      itemTimes,
      rules: {
        ...shippedRules,
        serviceTypeRules: { '156118': [{ name: titleContains, match: { titleContains }, effect }] },
      },
      serviceTypeId: '156118',
    }).rundown;

  it('takes a song out of the fold and gives it a cue of its own', () => {
    const rundown = withRule({ importAs: 'event' }, 'I Thank God');

    expect(titles(rundown)).toContain('I Thank God');
    // the rest of the set is still one segment, now four minutes shorter
    expect(eventNamed(rundown, 'Praise & Worship').duration).toBe(16 * MILLIS_PER_MINUTE);
  });

  it('takes an item out of a merge, so the entry above stops carrying its time', () => {
    // the online message is merged into doors by the shipped rules
    const rundown = withRule({ importAs: 'event' }, 'Online Pre Service Message');

    expect(titles(rundown)).toContain('Online Pre Service Message');
    expect(eventNamed(rundown, 'Doors Open').duration).toBe(12 * MILLIS_PER_MINUTE + 20 * MILLIS_PER_SECOND);
  });

  it('gives a heading the run sheet drops a cue when asked', () => {
    const rundown = withRule({ importAs: 'event' }, 'WELCOME & ANNOUNCEMENTS');
    expect(titles(rundown)).toContain('Welcome & Announcements');
  });

  it('drops the whole fold when its heading is left out', () => {
    const rundown = withRule({ importAs: 'omit' }, 'PRAISE & WORSHIP');

    expect(titles(rundown)).not.toContain('Praise & Worship');
    // the songs are no longer folded into anything, so they stand on their own
    expect(titles(rundown)).toContain('I Thank God');
  });
});

describe('a title the run sheet shouts', () => {
  it('is given leading capitals', () => {
    expect(toLeadingCapitals('PRAISE & WORSHIP')).toBe('Praise & Worship');
    expect(toLeadingCapitals('SERVICE BRIEFING')).toBe('Service Briefing');
    expect(toLeadingCapitals('WELCOME & ANNOUNCEMENTS')).toBe('Welcome & Announcements');
    expect(toLeadingCapitals('END')).toBe('End');
  });

  it('leaves a title somebody cased deliberately alone', () => {
    // the test that matters: recasing these would spell the acronyms wrong
    expect(toLeadingCapitals('EOS Announcements')).toBe('EOS Announcements');
    expect(toLeadingCapitals('MC Moment')).toBe('MC Moment');
    expect(toLeadingCapitals('Just That Good *NEW')).toBe('Just That Good *NEW');
    expect(toLeadingCapitals("Father's Day VID (1:58) // BROADCAST")).toBe("Father's Day VID (1:58) // BROADCAST");
  });

  it('leaves a word glued to a digit alone, so a meridiem keeps its case', () => {
    expect(toLeadingCapitals('SERVICE BRIEFING 8:05AM')).toBe('Service Briefing 8:05AM');
  });

  it('reaches the rundown, not only the import page', () => {
    const { rundown } = buildRundownFromPlan({ plan, planTimes, items, itemTimes, rules: shippedRules });

    expect(titles(rundown)).toContain('Service Briefing');
    expect(titles(rundown)).toContain('Broadcast Brief');
    expect(titles(rundown)).not.toContain('SERVICE BRIEFING');
  });

  it('recases a brief whose lower case meridiem hid that it was shouting', () => {
    // "BROADCAST BRIEF 8:10am" is not all caps until the time comes off it
    const { rundown } = buildRundownFromPlan({ plan, planTimes, items, itemTimes, rules: shippedRules });
    expect(titles(rundown)).toContain('Broadcast Brief');
  });

  it('can be turned off, for a sheet whose caps are meant', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items,
      itemTimes,
      rules: { ...shippedRules, normaliseTitleCase: false },
    });

    expect(titles(rundown)).toContain('SERVICE BRIEFING');
  });
});

describe('what a run sheet carries and a timer screen does not', () => {
  const titleAfterRules = (raw: string, overrides: Partial<PcoRules> = {}) => {
    const rules = { ...shippedRules, ...overrides };
    const only = [item('x-1', 1, raw, '1:00')];
    return titles(buildRundownFromPlan({ plan, planTimes, items: only, itemTimes: [], rules }).rundown);
  };

  it('takes a video length off the title', () => {
    // the sheet says how long the video runs; the event already holds that
    expect(titleAfterRules("Father's Day VID (1:58)")).toContain("Father's Day Vid");
  });

  it('leaves a bracket that is not a length alone', () => {
    expect(titleAfterRules('Message')).toContain(
      'Message',
    );
  });

  it('still takes the per-service suffix off, which was the first thing it stripped', () => {
    expect(titleAfterRules('Doors Open // 9am')).toContain('Doors Open');
  });

  it('re-spells only the words it is told to', () => {
    // both are a three letter word in caps inside a title that is not, and only one
    // of them is short for something; no rule reads that off the letters
    expect(titleAfterRules("Father's Day VID")).toContain("Father's Day Vid");
    expect(titleAfterRules('EOS Announcements')).toContain('EOS Announcements');
    expect(titleAfterRules('MC Moment')).toContain('MC Moment');
  });

  it('matches a word rather than a fragment of one', () => {
    expect(titleAfterRules('Pre Service Video')).toContain('Pre Service Video');
  });

  it('can be given other spellings, and is not one shipped rule', () => {
    expect(titleAfterRules('EOS Announcements', { titleWords: { EOS: 'End of Service' } })).toContain(
      'End of Service Announcements',
    );
  });
});

/**
 * The shipped rule holds the prayer meeting to ten minutes and gives the rest of its
 * slot to "End Of Prayer Meeting". The plan books the auditorium from 8:20 to doors,
 * but the room only prays for the first ten minutes of it.
 *
 * The item is placed in `during` here so a single-item plan lays out from a known
 * 9:00 and the assertions are about the pair rather than about back-timing, which
 * "the corrected rundown" already covers on the real sheet.
 */
describe('an item held to a length, handing the rest to what follows', () => {
  const held = (length: string, overrides: Partial<PcoRules> = {}) =>
    buildRundownFromPlan({
      plan,
      planTimes,
      items: [item('p-1', 1, 'Prayer Meeting', length)],
      itemTimes: [],
      rules: {
        ...shippedRules,
        deriveRehearsalTimes: false,
        deriveTimedHeaders: false,
        leadIn: null,
        ...overrides,
      },
    });

  const pair = (length: string, overrides: Partial<PcoRules> = {}) =>
    held(length, overrides).rundown.filter(isOntimeEvent);

  it('holds the item to the length the rule states and gives the rest to the entry after it', () => {
    expect(pair('25:00').map((event) => [event.title, event.duration])).toEqual([
      ['Prayer Meeting', 10 * MILLIS_PER_MINUTE],
      ['End Of Prayer Meeting', 15 * MILLIS_PER_MINUTE],
    ]);
  });

  it('leaves the run total alone, so nothing after it moves', () => {
    const events = pair('25:00');

    expect(events[0].timeStart).toBe(at(9));
    expect(events[1].timeStart).toBe(at(9, 10));
    // where the item on its own would have ended, which is where doors open
    expect(events[1].timeEnd).toBe(at(9, 25));
    expect(events[1].linkStart).toBe(events[0].id);
  });

  it('keeps the hold when the plan is shorter, and says so', () => {
    const result = held('5:00');

    expect(result.rundown.filter(isOntimeEvent).map((event) => event.duration)).toEqual([10 * MILLIS_PER_MINUTE, 0]);
    // holding it to more than the plan gives lengthens the run, which is worth saying
    expect(result.warnings.join('\n')).toMatch(/held to.*"Prayer Meeting"/);
  });

  it('adds a placeholder at nothing when the rule states no hold', () => {
    const events = pair('25:00', {
      followOn: [{ name: 'end of prayer meeting', match: { titleContains: 'prayer meeting' }, title: 'Stage Reset' }],
    });

    expect(events.map((event) => [event.title, event.duration])).toEqual([
      ['Prayer Meeting', 25 * MILLIS_PER_MINUTE],
      ['Stage Reset', 0],
    ]);
  });

  it('does not report the entry it adds as a plan row with no length', () => {
    const result = held('25:00', {
      followOn: [{ name: 'end of prayer meeting', match: { titleContains: 'prayer meeting' }, title: 'Stage Reset' }],
    });

    expect(result.warnings.join('\n')).not.toMatch(/No length in Planning Center.*Stage Reset/);
  });

  it('lets a rule reach the entry it adds, which is why it resolves like any other', () => {
    const { rundown } = held('25:00', {
      timerRules: [
        { name: 'end of prayer meeting', match: { titleContains: 'end of prayer' }, effect: { showAsAuxTimer: true } },
      ],
    });

    expect(eventNamed(rundown, 'End Of Prayer Meeting').showAsAuxTimer).toBe(true);
    expect(eventNamed(rundown, 'Prayer Meeting').showAsAuxTimer).toBe(false);
  });

  it('adds nothing to an item that was left out, or made a divider', () => {
    const omitted = pair('25:00', {
      timerRules: [{ name: 'no meeting', match: { titleContains: 'prayer meeting' }, effect: { importAs: 'omit' } }],
    });
    expect(omitted).toHaveLength(0);

    const asBlock = held('25:00', {
      timerRules: [{ name: 'divider', match: { titleContains: 'prayer meeting' }, effect: { importAs: 'block' } }],
    });
    // a block hands over no time, so there is nothing for a follow-on to take
    expect(asBlock.rundown.filter(isOntimeEvent)).toHaveLength(0);
    expect(titles(asBlock.rundown)).toContain('Prayer Meeting');
  });

  /**
   * The shipped pair get this for free, since "End Of Prayer Meeting" matches the
   * boundary pattern itself. Renaming it must not put it on the service side, where
   * every service would run it again.
   */
  it('keeps the entry it adds on the PRE side of the boundary, whatever it is called', () => {
    const result = held('25:00', {
      followOn: [{ name: 'end of prayer meeting', match: { titleContains: 'prayer meeting' }, title: 'Stage Reset' }],
    });

    expect(titles(result.rundown)).toEqual(['Prayer Meeting', 'Stage Reset', '9AM SERVICE', '11AM SERVICE']);
    expect(boundaryIndexOf(result)).toBe(2);
  });

  it('can be turned off', () => {
    expect(pair('25:00', { followOn: [] }).map((event) => [event.title, event.duration])).toEqual([
      ['Prayer Meeting', 25 * MILLIS_PER_MINUTE],
    ]);
  });
});

describe('an item that lists what it includes', () => {
  const splitOf = (raw: string, length = '40:00') =>
    buildRundownFromPlan({
      plan,
      planTimes,
      items: [item('m-1', 1, raw, length)],
      itemTimes: [],
      rules: shippedRules,
    }).rundown.filter(isOntimeEvent);

  it('becomes one entry per thing, in the order the sheet lists them', () => {
    const events = splitOf('Message (Incl. Ministry & Altar Call)');
    const service = events.slice(-3);

    expect(service.map((event) => event.title)).toEqual(['Message', 'Ministry', 'Altar Call']);
  });

  it('leaves the whole length on the message and nothing on the rest', () => {
    const [message, ministry, altarCall] = splitOf('Message (Incl. Ministry & Altar Call)').slice(-3);

    expect(message.duration).toBe(40 * MILLIS_PER_MINUTE);
    expect(ministry.duration).toBe(0);
    expect(altarCall.duration).toBe(0);
    // the placeholders sit where the message ends, for the desk to give a time to
    expect(ministry.timeStart).toBe(message.timeEnd);
    expect(altarCall.timeStart).toBe(message.timeEnd);
  });

  it('handles a single one just as well', () => {
    expect(splitOf('Message (Incl. Altar Call)').slice(-2).map((event) => event.title)).toEqual([
      'Message',
      'Altar Call',
    ]);
  });

  it('reads the clause however the sheet writes it', () => {
    expect(splitOf('Message (incl ministry and altar call)').slice(-3).map((event) => event.title)).toEqual([
      'Message',
      'Ministry',
      'Altar Call',
    ]);
  });

  it('leaves a bracket that lists nothing alone', () => {
    expect(splitOf("Father's Day Vid (1:58)").slice(-1)[0].title).toBe("Father's Day Vid");
    expect(splitOf('Welcome (Ps B. Speaker)').slice(-1)[0].title).toBe('Welcome (Ps B. Speaker)');
  });

  it('lets a rule reach a part, which is why they resolve like any entry', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items: [item('m-1', 1, 'Message (Incl. Altar Call)', '40:00')],
      itemTimes: [],
      rules: {
        ...shippedRules,
        timerRules: [
          { name: 'altar call', match: { titleContains: 'altar call' }, effect: { showAsAuxTimer: true } },
        ],
      },
    });

    expect(eventNamed(rundown, 'Altar Call').showAsAuxTimer).toBe(true);
  });

  it('can be turned off', () => {
    const { rundown } = buildRundownFromPlan({
      plan,
      planTimes,
      items: [item('m-1', 1, 'Message (Incl. Altar Call)', '40:00')],
      itemTimes: [],
      rules: { ...shippedRules, splitIncluded: null },
    });

    expect(titles(rundown)).toContain('Message (Incl. Altar Call)');
    expect(titles(rundown)).not.toContain('Altar Call');
  });
});

describe('a time that holds the whole session inside it', () => {
  /**
   * Wednesday 30 September 2026, as Central AM holds it: the evening opens with a
   * reminder spanning all of it, and the six real steps sit inside that span.
   * NZDT is UTC+13, so 18:30 local arrives as 05:30Z.
   */
  const rehearsalTime = (id: string, name: string, startsAt: string, endsAt: string): PcoPlanTime => ({
    type: 'PlanTime',
    id,
    attributes: { name, starts_at: startsAt, ends_at: endsAt, time_type: 'rehearsal' },
  });

  const wednesday = [
    rehearsalTime('w-0', '*REHEARSAL REMINDER*', '2026-09-30T05:30:00Z', '2026-09-30T07:00:00Z'),
    rehearsalTime('w-1', 'Call Time', '2026-09-30T05:30:00Z', '2026-09-30T05:35:00Z'),
    rehearsalTime('w-2', 'Circle Time', '2026-09-30T05:35:00Z', '2026-09-30T05:55:00Z'),
    rehearsalTime('w-3', 'Worship Rehearsal', '2026-09-30T05:55:00Z', '2026-09-30T07:00:00Z'),
  ];

  it('is the session rather than a step of it, so it takes no row', () => {
    const steps = rehearsalSteps(wednesday, 'Pacific/Auckland');

    expect(steps.map((step) => step.title)).toEqual(['Call Time', 'Circle Time', 'Worship Rehearsal']);
    expect(steps[0].start).toBe(at(18, 30));
    expect(steps[2].end).toBe(at(20));
  });

  it('is recorded on the first step inside it rather than dropped', () => {
    expect(rehearsalSteps(wednesday, 'Pacific/Auckland')[0].note).toBe('*REHEARSAL REMINDER*');
  });

  it('makes a time that starts partway through another a step of its own', () => {
    const steps = rehearsalSteps(
      [
        rehearsalTime('c-1', 'My Favourite Things', '2026-10-28T05:55:00Z', '2026-10-28T06:05:00Z'),
        rehearsalTime('c-2', 'Choir Call Time', '2026-10-28T06:00:00Z', '2026-10-28T06:05:00Z'),
      ],
      'Pacific/Auckland',
    );

    expect(steps.map((step) => [step.title, step.start])).toEqual([
      ['My Favourite Things', at(18, 55)],
      ['Choir Call Time', at(19)],
    ]);
    expect(steps[0].note).toBe('');
  });

  it('treats two times that start together as running alongside each other', () => {
    const steps = rehearsalSteps(
      [
        rehearsalTime('p-1', 'Band Rehearsal', '2026-09-30T05:35:00Z', '2026-09-30T05:55:00Z'),
        rehearsalTime('p-2', 'Vocal Rehearsal', '2026-09-30T05:35:00Z', '2026-09-30T05:55:00Z'),
      ],
      'Pacific/Auckland',
    );

    expect(steps).toHaveLength(1);
    expect(steps[0].note).toBe('Vocal Rehearsal');
  });
});

describe('where each step of a production run ends', () => {
  const step = (start: number, end: number | null, takesTime = true) => ({ start, end, takesTime });

  it('ends each step where the next starts, ignoring the end the plan gave it', () => {
    expect(runEnds([step(at(6, 15), at(6, 25)), step(at(6, 30), at(6, 35))], at(6, 40))).toEqual([
      at(6, 30),
      at(6, 40),
    ]);
  });

  it('runs a step on over one that takes no row', () => {
    const ends = runEnds([step(at(7), at(7, 5)), step(at(7, 5), at(7, 10), false), step(at(7, 10), at(7, 15))], null);
    expect(ends[0]).toBe(at(7, 10));
  });

  it('lets the last step keep its own end when nothing follows it', () => {
    expect(runEnds([step(at(19), at(19, 30)), step(at(19, 30), at(21))], null)).toEqual([at(19, 30), at(21)]);
    expect(runEnds([step(at(19), null)], null)).toEqual([null]);
  });
});

describe('a day of the plan that holds a rehearsal and no service', () => {
  // the fixture's midweek rehearsal: 19:00 to 21:00 on Wednesday 19 August
  const midweek = () => build({ rules: shippedRules, targetDate: '2026-08-19' });

  it('builds from the plan times, leaving the run sheet to the service', () => {
    const { rundown } = midweek();

    expect(titles(rundown)).toEqual(['Rehearsal', 'Midweek Rehearsal']);
    expect(eventNamed(rundown, 'Midweek Rehearsal').timeStart).toBe(at(19));
    expect(eventNamed(rundown, 'Midweek Rehearsal').timeEnd).toBe(at(21));
  });

  it('leaves out the entries anchored to a service this day does not have', () => {
    // the lead-in opens the Sunday and the briefing is inferred from its pre-start
    expect(titles(midweek().rundown)).not.toContain('Power On');
    expect(titles(midweek().rundown)).not.toContain('Service Briefing');
  });

  it('configures one service, so the dual-service mirror generates nothing', () => {
    const result = midweek();

    expect(result.serviceProfiles.services).toHaveLength(1);
    expect(regenerateInstances(result.rundown, result.serviceProfiles)).toHaveLength(result.rundown.length);
  });

  it('says what it built and what it left behind', () => {
    expect(midweek().warnings[0]).toContain('Built 1 entries from the rehearsal on 2026-08-19');
    expect(midweek().warnings[0]).toContain('run sheet belongs to the service');
  });

  it('runs each step to the next start, leaving no gaps, and lets the last keep its own end', () => {
    /**
     * Wednesday 26 August, as a team might type it: the call time booked short of the
     * rehearsal after it, two rooms starting together, and the choir's call time
     * landing in the middle of a song. NZST is UTC+12, so 18:30 arrives as 06:30Z.
     */
    const time = (id: string, name: string, from: string, to: string): PcoPlanTime => ({
      type: 'PlanTime',
      id,
      attributes: {
        name,
        starts_at: `2026-08-26T${from}:00Z`,
        ends_at: `2026-08-26T${to}:00Z`,
        time_type: 'rehearsal',
      },
    });
    const wednesday = [
      time('x-1', 'Call Time', '06:30', '06:35'),
      time('x-2', 'Band Rehearsal', '06:40', '06:55'),
      time('x-3', 'Vocal Rehearsal', '06:40', '06:55'),
      time('x-4', 'My Favourite Things', '06:55', '07:05'),
      time('x-5', 'Choir Call Time', '07:00', '07:05'),
      time('x-6', 'Worship Rehearsal', '07:05', '08:00'),
    ];

    const { rundown } = build({
      rules: shippedRules,
      planTimes: [...planTimes, ...wednesday],
      targetDate: '2026-08-26',
    });
    const events = rundown.filter(isOntimeEvent);

    expect(events.map((event) => [event.title, event.timeStart, event.timeEnd])).toEqual([
      ['Call Time', at(18, 30), at(18, 40)],
      ['Band Rehearsal', at(18, 40), at(18, 55)],
      ['My Favourite Things', at(18, 55), at(19)],
      ['Choir Call Time', at(19), at(19, 5)],
      // nothing follows the last step, so it keeps the end the plan gave it
      ['Worship Rehearsal', at(19, 5), at(20)],
    ]);
    expect(eventNamed(rundown, 'Band Rehearsal').note).toBe('Vocal Rehearsal');
    expect(events.slice(1).every((event) => event.linkStart !== null)).toBe(true);
  });

  it('refuses a day that holds only staffing call times', () => {
    const callTimesOnly = planTimes.map((time) =>
      time.id === 't-wed' ? { ...time, attributes: { ...time.attributes, time_type: 'other' as const } } : time,
    );

    expect(() => build({ rules: shippedRules, planTimes: callTimesOnly, targetDate: '2026-08-19' })).toThrow(
      /no service and no rehearsal/,
    );
  });
});

describe('the key that links an entry back to the plan', () => {
  const corrected = () => build({ rules: shippedRules });

  it('stamps every entry it makes', () => {
    const result = corrected();
    const unmarked = result.rundown.filter((entry) => !entry.importedFrom);

    expect(unmarked).toEqual([]);
  });

  it('names the plan time on each service block, so a section can be found again', () => {
    const result = corrected();
    const blocks = result.rundown.filter(isOntimeBlock).filter((entry) => entry.importedFrom?.startsWith('pco:'));

    expect(blocks.map((block) => block.importedFrom)).toEqual(
      expect.arrayContaining(['pco:service:t-9am', 'pco:service:t-11am']),
    );
  });

  it('gives one key per entry within a service, so a later read can tell them apart', () => {
    const result = corrected();

    for (const index of [0, 1]) {
      const keys = sectionOf(result, index).map((entry) => entry.importedFrom);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('gives an item the same key in every service it is in', () => {
    const result = corrected();
    const keyed = (index: number) =>
      new Map(sectionOf(result, index).map((entry) => [entry.importedFrom, titleOf(entry)]));

    const first = keyed(0);
    const second = keyed(1);
    const shared = [...second.keys()].filter((key) => first.has(key));

    expect(shared.length).toBeGreaterThan(0);
    for (const key of shared) {
      expect(second.get(key)).toBe(first.get(key));
    }
  });

  it('leaves a key out of the service PCO excludes it from', () => {
    const result = corrected();
    const keysIn = (index: number) => sectionOf(result, index).map((entry) => entry.importedFrom);

    // "Doors Open // 9am" is excluded from the 11am, and its counterpart the other way
    expect(keysIn(0)).toContain('pco:item:i-04');
    expect(keysIn(0)).not.toContain('pco:item:i-03');
    expect(keysIn(1)).toContain('pco:item:i-03');
    expect(keysIn(1)).not.toContain('pco:item:i-04');
  });

  it('gives the hand-over entry a key of its own rather than the one it was cloned from', () => {
    const result = corrected();
    const blank = sectionOf(result, 1).find((entry) => isOntimeEvent(entry) && entry.title === '');

    expect(blank?.importedFrom).toMatch(/^pco:handover:/);
  });
});
