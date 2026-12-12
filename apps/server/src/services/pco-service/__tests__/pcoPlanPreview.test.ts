import {
  SupportedEvent,
  TimeStrategy,
  type OntimeBlock,
  type OntimeEvent,
  type OntimeRundown,
  type PcoTimeChange,
} from 'ontime-types';
import { MILLIS_PER_HOUR, MILLIS_PER_MINUTE } from 'ontime-utils';
import { describe, expect, it } from 'vitest';

import { event as eventDef } from '../../../models/eventsDefinition.js';
import { previewPlanTimes } from '../pcoPlanPreview.js';

const at = (hours: number, minutes = 0): number => hours * MILLIS_PER_HOUR + minutes * MILLIS_PER_MINUTE;
const minutes = (count: number): number => count * MILLIS_PER_MINUTE;

const block = (id: string, title: string): OntimeBlock => ({ type: SupportedEvent.Block, id, title });

const entry = (args: {
  id: string;
  title: string;
  start: number;
  duration: number;
  linked?: string | null;
  strategy?: TimeStrategy;
}): OntimeEvent => ({
  ...eventDef,
  id: args.id,
  cue: args.id,
  title: args.title,
  timeStart: args.start,
  timeEnd: args.start + args.duration,
  duration: args.duration,
  linkStart: args.linked ?? null,
  timeStrategy: args.strategy ?? TimeStrategy.LockDuration,
});

/** a service run linked top to bottom, then the next service, which stands on its own */
const rundownOf = (prayerStrategy = TimeStrategy.LockDuration): OntimeRundown => [
  block('b9', '9AM Service'),
  entry({ id: 'doors', title: 'Doors Open', start: at(8, 45), duration: minutes(15) }),
  entry({ id: 'welcome', title: 'Welcome', start: at(9), duration: minutes(5), linked: 'doors' }),
  entry({ id: 'worship', title: 'Praise & Worship', start: at(9, 5), duration: minutes(20), linked: 'welcome' }),
  entry({
    id: 'prayer',
    title: 'MC Prayer',
    start: at(9, 25),
    duration: minutes(2),
    linked: 'worship',
    strategy: prayerStrategy,
  }),
  block('b11', '11AM Service'),
  entry({ id: 'doors11', title: 'Doors Open', start: at(10, 45), duration: minutes(15) }),
];

const lengthChange = (rundown: OntimeRundown, id: string, duration: number): PcoTimeChange => {
  const target = rundown.find((item) => item.id === id) as OntimeEvent;
  return {
    id,
    cue: target.cue,
    title: target.title,
    from: { timeStart: target.timeStart, duration: target.duration },
    to: { timeStart: target.timeStart, timeEnd: target.timeStart + duration, duration },
  };
};

describe('previewPlanTimes', () => {
  it('has nothing to show when there is nothing to apply', () => {
    expect(previewPlanTimes(rundownOf(), [])).toEqual([]);
  });

  it('shows a longer item and every linked item after it moving later with its own length', () => {
    const rundown = rundownOf();
    const moves = previewPlanTimes(rundown, [lengthChange(rundown, 'worship', minutes(25))]);

    expect(moves).toEqual([
      {
        id: 'worship',
        cue: 'worship',
        title: 'Praise & Worship',
        section: '9AM Service',
        from: { timeStart: at(9, 5), timeEnd: at(9, 25), duration: minutes(20) },
        to: { timeStart: at(9, 5), timeEnd: at(9, 30), duration: minutes(25) },
        why: 'plan',
      },
      {
        id: 'prayer',
        cue: 'prayer',
        title: 'MC Prayer',
        section: '9AM Service',
        from: { timeStart: at(9, 25), timeEnd: at(9, 27), duration: minutes(2) },
        to: { timeStart: at(9, 30), timeEnd: at(9, 32), duration: minutes(2) },
        why: 'follows',
      },
    ]);
  });

  it('pulls the items after a shorter one in', () => {
    const rundown = rundownOf();
    const moves = previewPlanTimes(rundown, [lengthChange(rundown, 'welcome', minutes(3))]);

    expect(moves.map((move) => [move.id, move.why, move.to.timeStart, move.to.duration])).toEqual([
      ['welcome', 'plan', at(9), minutes(3)],
      ['worship', 'follows', at(9, 3), minutes(20)],
      ['prayer', 'follows', at(9, 23), minutes(2)],
    ]);
  });

  it('moves the whole run when the item it hangs from starts somewhere else', () => {
    const rundown = rundownOf();
    const moves = previewPlanTimes(rundown, [
      {
        id: 'doors',
        cue: 'doors',
        title: 'Doors Open',
        from: { timeStart: at(8, 45), duration: minutes(15) },
        to: { timeStart: at(8, 30), timeEnd: at(8, 45), duration: minutes(15) },
      },
    ]);

    expect(moves.map((move) => [move.id, move.why, move.to.timeStart])).toEqual([
      ['doors', 'plan', at(8, 30)],
      ['welcome', 'follows', at(8, 45)],
      ['worship', 'follows', at(8, 50)],
      ['prayer', 'follows', at(9, 10)],
    ]);
  });

  it('shows an item that keeps its end losing length rather than moving, so it can be caught first', () => {
    const rundown = rundownOf(TimeStrategy.LockEnd);
    const moves = previewPlanTimes(rundown, [lengthChange(rundown, 'worship', minutes(25))]);
    const prayer = moves.find((move) => move.id === 'prayer');

    expect(prayer?.why).toBe('follows');
    expect(prayer?.to.timeStart).toBe(at(9, 30));
    expect(prayer?.to.timeEnd).toBe(at(9, 27));
    expect(prayer?.to.duration).not.toBe(minutes(2));
  });

  it('leaves the next service alone, which is not linked to the one before it', () => {
    const rundown = rundownOf();
    const moves = previewPlanTimes(rundown, [lengthChange(rundown, 'prayer', minutes(10))]);

    expect(moves.map((move) => move.id)).toEqual(['prayer']);
  });

  it('names the service each item sits in, since both services carry the same titles', () => {
    const rundown = rundownOf();
    const moves = previewPlanTimes(rundown, [
      lengthChange(rundown, 'worship', minutes(25)),
      lengthChange(rundown, 'doors11', minutes(10)),
    ]);

    expect(moves.map((move) => [move.id, move.section])).toEqual([
      ['worship', '9AM Service'],
      ['prayer', '9AM Service'],
      ['doors11', '11AM Service'],
    ]);
  });

  it('works on a copy, leaving the rundown it was given as it was', () => {
    const rundown = rundownOf();
    const before = structuredClone(rundown);
    previewPlanTimes(rundown, [lengthChange(rundown, 'worship', minutes(25))]);

    expect(rundown).toEqual(before);
  });
});
