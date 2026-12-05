import { SupportedEvent, type OntimeBlock, type OntimeEvent, type OntimeRundown } from 'ontime-types';
import { MILLIS_PER_HOUR, MILLIS_PER_MINUTE } from 'ontime-utils';
import { describe, expect, it } from 'vitest';

import { event as eventDef } from '../../../models/eventsDefinition.js';
import { diffPlanTimes, planTimesOf } from '../pcoPlanDiff.js';

const at = (hours: number, minutes = 0): number => hours * MILLIS_PER_HOUR + minutes * MILLIS_PER_MINUTE;

const block = (id: string, title: string, importedFrom?: string): OntimeBlock => ({
  type: SupportedEvent.Block,
  id,
  title,
  ...(importedFrom ? { importedFrom } : {}),
});

const entry = (args: {
  id: string;
  title: string;
  start: number;
  duration: number;
  importedFrom?: string;
  linked?: string | null;
}): OntimeEvent => ({
  ...eventDef,
  id: args.id,
  cue: args.id,
  title: args.title,
  timeStart: args.start,
  timeEnd: args.start + args.duration,
  duration: args.duration,
  linkStart: args.linked ?? null,
  ...(args.importedFrom ? { importedFrom: args.importedFrom } : {}),
});

/** the shape the builder produces: a PRE run, then one block per service */
const rundownOf = (openingStart: number, welcomeLength: number): OntimeRundown => [
  entry({ id: 'pre1', title: 'Power On', start: at(5, 15), duration: at(0, 45), importedFrom: 'pco:rule:lead-in' }),
  block('b9', '9AM Service', 'pco:service:t-9am'),
  entry({ id: 'doors9', title: 'Doors Open', start: openingStart, duration: at(0, 15), importedFrom: 'pco:item:i-1' }),
  entry({
    id: 'welcome9',
    title: 'Welcome',
    start: openingStart + at(0, 15),
    duration: welcomeLength,
    importedFrom: 'pco:item:i-2',
    linked: 'doors9',
  }),
  block('b11', '11AM Service', 'pco:service:t-11am'),
  entry({ id: 'doors11', title: 'Doors Open', start: at(10, 45), duration: at(0, 15), importedFrom: 'pco:item:i-1' }),
];

/** as imported: the rundown, and what the plan said when it was built */
const asImported = () => {
  const rundown = rundownOf(at(8, 45), at(0, 5));
  return { rundown, baseline: planTimesOf(rundown) };
};

describe('diffPlanTimes', () => {
  it('finds nothing when the plan has not moved', () => {
    const { rundown, baseline } = asImported();

    expect(diffPlanTimes(rundown, rundownOf(at(8, 45), at(0, 5)), baseline)).toEqual({
      times: [],
      added: [],
      removed: [],
    });
  });

  it('reports a length the plan has changed', () => {
    const { rundown, baseline } = asImported();

    const { times } = diffPlanTimes(rundown, rundownOf(at(8, 45), at(0, 8)), baseline);

    expect(times).toHaveLength(1);
    expect(times[0]).toMatchObject({
      id: 'welcome9',
      title: 'Welcome',
      from: { duration: at(0, 5) },
      to: { duration: at(0, 8) },
    });
  });

  it('reports a service that now opens at a different time', () => {
    const { rundown, baseline } = asImported();

    const { times } = diffPlanTimes(rundown, rundownOf(at(8, 30), at(0, 5)), baseline);

    expect(times.map((change) => change.id)).toEqual(['doors9']);
    expect(times[0].to.timeStart).toBe(at(8, 30));
  });

  it('leaves a linked entry alone when only its start moved, since the link carries it', () => {
    const { rundown, baseline } = asImported();
    const fresh = rundownOf(at(8, 45), at(0, 5));
    // what the builder would produce if everything above it shifted by five minutes
    const welcome = fresh[3] as OntimeEvent;
    welcome.timeStart += at(0, 5);
    welcome.timeEnd += at(0, 5);

    expect(diffPlanTimes(rundown, fresh, baseline).times).toEqual([]);
  });

  it('matches by service, so the same item in two services is compared against its own', () => {
    const { rundown, baseline } = asImported();
    const fresh = rundownOf(at(8, 45), at(0, 5));
    const elevenDoors = fresh[5] as OntimeEvent;
    elevenDoors.timeStart = at(10, 30);
    elevenDoors.timeEnd = at(10, 45);

    const { times } = diffPlanTimes(rundown, fresh, baseline);

    expect(times.map((change) => change.id)).toEqual(['doors11']);
  });

  it('reports an item the plan has gained and one it has lost, without offering to apply either', () => {
    const { rundown, baseline } = asImported();
    const fresh = rundownOf(at(8, 45), at(0, 5));
    fresh.splice(
      4,
      0,
      entry({ id: 'new', title: 'Notices', start: at(9), duration: at(0, 3), importedFrom: 'pco:item:i-9' }),
    );
    // the 11am no longer opens the doors
    fresh.splice(6, 1);

    const { times, added, removed } = diffPlanTimes(rundown, fresh, baseline);

    expect(times).toEqual([]);
    expect(added).toEqual(['Notices']);
    expect(removed).toEqual(['Doors Open']);
  });

  it('is blind to an entry somebody added by hand', () => {
    const { rundown, baseline } = asImported();
    rundown.splice(4, 0, entry({ id: 'mine', title: 'My own cue', start: at(9), duration: at(0, 2) }));

    expect(diffPlanTimes(rundown, rundownOf(at(8, 45), at(0, 5)), baseline)).toEqual({
      times: [],
      added: [],
      removed: [],
    });
  });

  it('says nothing about a time the operator changed here, which Planning Center did not', () => {
    const { baseline } = asImported();
    // the same plan, read again, against a rundown somebody has since corrected
    const corrected = rundownOf(at(8, 45), at(0, 12));

    expect(diffPlanTimes(corrected, rundownOf(at(8, 45), at(0, 5)), baseline).times).toEqual([]);
  });

  it('offers the plan the operator asked for even where they had corrected that entry here', () => {
    const { baseline } = asImported();
    const corrected = rundownOf(at(8, 45), at(0, 12));

    const { times } = diffPlanTimes(corrected, rundownOf(at(8, 45), at(0, 8)), baseline);

    expect(times).toHaveLength(1);
    expect(times[0]).toMatchObject({ id: 'welcome9', from: { duration: at(0, 12) }, to: { duration: at(0, 8) } });
  });

  it('reports nothing at all against a link that kept no yardstick', () => {
    const { rundown } = asImported();

    expect(diffPlanTimes(rundown, rundownOf(at(8, 30), at(0, 8)), {})).toEqual({
      times: [],
      added: expect.any(Array),
      removed: [],
    });
  });

  it('leaves both copies alone when an entry has been duplicated, since neither can be told from the other', () => {
    const { rundown, baseline } = asImported();
    rundown.splice(4, 0, { ...(rundown[3] as OntimeEvent), id: 'welcome9-copy' });

    expect(diffPlanTimes(rundown, rundownOf(at(8, 45), at(0, 9)), baseline).times).toEqual([]);
  });
});
