import type { PcoPlanSheetItem } from 'ontime-types';
import { describe, expect, it } from 'vitest';

import { buildMorning, clockLabel, leftOutReason, lengthLabel, morningGroup, morningSpan } from '../pcoMorningUtils';

const minutes = (count: number) => count * 60_000;

let nextId = 0;
const item = (partial: Partial<PcoPlanSheetItem>): PcoPlanSheetItem =>
  ({
    id: `item-${(nextId += 1)}`,
    source: 'item',
    title: 'Untitled',
    sourceTitle: 'Untitled',
    itemType: 'item',
    servicePosition: 'during',
    duration: 0,
    startsAt: null,
    disposition: 'event',
    matchedBy: null,
    matchedByServiceType: false,
    alongside: null,
    effect: {},
    ...partial,
  }) as PcoPlanSheetItem;

describe('buildMorning', () => {
  it('gives every imported item a row of its own', () => {
    const morning = buildMorning([
      item({ title: 'Doors Open', disposition: 'event' }),
      item({ title: 'Welcome', disposition: 'event' }),
    ]);

    expect(morning.rows.map((row) => row.item.title)).toEqual(['Doors Open', 'Welcome']);
    expect(morning.leftOut).toEqual([]);
  });

  it('nests a folded section under the cue that carries its time', () => {
    const morning = buildMorning([
      item({ title: 'Praise & Worship', disposition: 'event', duration: minutes(18) }),
      item({ title: 'Shalom', disposition: 'collapsed', alongside: 'Praise & Worship' }),
      item({ title: 'Build My Life', disposition: 'collapsed', alongside: 'Praise & Worship' }),
      item({ title: 'Message', disposition: 'event' }),
    ]);

    expect(morning.rows).toHaveLength(2);
    expect(morning.rows[0].children.map((child) => child.title)).toEqual(['Shalom', 'Build My Life']);
    expect(morning.rows[1].children).toEqual([]);
    // the songs are not omissions: their length is in the cue above them, and
    // calling them left out would say the morning is shorter than it is
    expect(morning.leftOut).toEqual([]);
  });

  it('nests a merged row under the entry above it', () => {
    const morning = buildMorning([
      item({ title: 'Notices', disposition: 'event' }),
      item({ title: 'Notices video', disposition: 'merged' }),
    ]);

    expect(morning.rows).toHaveLength(1);
    expect(morning.rows[0].children.map((child) => child.title)).toEqual(['Notices video']);
  });

  it('keeps a block as a row of its own', () => {
    const morning = buildMorning([item({ title: 'SERVICE', disposition: 'block' })]);

    expect(morning.rows.map((row) => row.item.disposition)).toEqual(['block']);
  });

  it('sets an ignored row aside instead of listing it in the morning', () => {
    const morning = buildMorning([
      item({ title: 'Doors Open', disposition: 'event' }),
      item({ title: 'Doors Open', disposition: 'ignored', excludedFrom: '9AM SERVICE' }),
    ]);

    expect(morning.rows).toHaveLength(1);
    expect(morning.leftOut.map((left) => left.title)).toEqual(['Doors Open']);
  });

  it('sets a fold aside when nothing has opened a row to carry it', () => {
    const morning = buildMorning([item({ title: 'Shalom', disposition: 'collapsed' })]);

    expect(morning.rows).toEqual([]);
    expect(morning.leftOut.map((left) => left.title)).toEqual(['Shalom']);
  });

  it('is happy about a plan with nothing in it', () => {
    expect(buildMorning([])).toEqual({ rows: [], leftOut: [] });
  });
});

describe('leftOutReason', () => {
  it('says a half of a per-service pair is imported into the service it belongs to', () => {
    const reason = leftOutReason(item({ disposition: 'ignored', excludedFrom: '9AM SERVICE' }));

    expect(reason).toContain('imported into the service it does belong to');
  });

  it('calls a heading a heading', () => {
    const reason = leftOutReason(item({ title: 'Draft Runsheet', disposition: 'ignored', itemType: 'header' }));

    expect(reason).toBe('a heading in Planning Center, not something that runs');
  });

  it('does not blame the rule that merely matched the title', () => {
    // the "Message" heading matches a rule about how long the message runs, and
    // that rule is not why the heading produces nothing
    const reason = leftOutReason(
      item({
        title: 'Message',
        disposition: 'ignored',
        itemType: 'header',
        matchedBy: 'message is a fixed-duration countdown',
      }),
    );

    expect(reason).not.toContain('message is a fixed-duration countdown');
  });

  it('says only that a row is not imported when there is nothing else to say', () => {
    expect(leftOutReason(item({ disposition: 'ignored' }))).toBe('not imported');
  });
});

describe('morningGroup', () => {
  it('puts the production run and its lead-in before the doors open', () => {
    expect(morningGroup(item({ source: 'lead-in' }))).toBe('Before the doors open');
    expect(morningGroup(item({ source: 'rehearsal' }))).toBe('Before the doors open');
  });

  it("puts the plan's own items in the run sheet", () => {
    expect(morningGroup(item({ source: 'item' }))).toBe('The run sheet');
  });
});

describe('lengthLabel', () => {
  it('reads a length the way a run sheet says it', () => {
    expect(lengthLabel(minutes(5))).toBe('5 min');
    expect(lengthLabel(minutes(90))).toBe('1 hr 30 min');
    expect(lengthLabel(minutes(60))).toBe('1 hr');
    expect(lengthLabel(30_000)).toBe('30 sec');
  });

  it('keeps the seconds of a length that has them', () => {
    // a four-and-a-half minute video is not a five minute video
    expect(lengthLabel(minutes(4) + 30_000)).toBe('4 min 30 sec');
  });

  it('says nothing at all for a row with no length of its own', () => {
    expect(lengthLabel(0)).toBe('');
  });
});

describe('clockLabel', () => {
  it('drops seconds that are not there', () => {
    expect(clockLabel(8 * 3600_000 + 30 * 60_000)).toBe('08:30');
  });

  it('keeps seconds that are', () => {
    expect(clockLabel(8 * 3600_000 + 58 * 60_000 + 20_000)).toBe('08:58:20');
  });
});

describe('morningSpan', () => {
  it('runs from the first entry to the end of the last', () => {
    const morning = buildMorning([
      item({ title: 'Doors Open', disposition: 'event', startsAt: 8 * 3600_000, duration: minutes(30) }),
      item({ title: 'End', disposition: 'event', startsAt: 12 * 3600_000, duration: minutes(15) }),
    ]);

    expect(morningSpan(morning)).toBe('08:00 to 12:15');
  });

  it('says nothing when no day was resolved to place the rows against', () => {
    expect(morningSpan(buildMorning([item({ title: 'Doors Open', disposition: 'event' })]))).toBe('');
  });
});
