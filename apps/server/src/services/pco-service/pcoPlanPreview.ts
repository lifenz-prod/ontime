/**
 * What accepting a plan's new times would do to the rundown, worked out before it
 * is accepted.
 *
 * The update patches only the entries Planning Center changed, but the rundown
 * carries the rest along: an entry linked to one that changed length starts
 * somewhere new, and whether it keeps its own length or its end is its own time
 * strategy's call. So the patches and the link pass are run over a copy, the way
 * the rundown cache runs them when the update lands, and every entry that comes
 * out different is reported. An operator reading the list sees the whole ripple,
 * including an entry that would shrink because it keeps its end.
 */

import { isOntimeBlock, isOntimeEvent, type OntimeRundown, type PcoTimeChange, type PcoTimeMove } from 'ontime-types';

import { createPatch } from '../../utils/parser.js';
import { handleLink } from '../rundown-service/rundownCacheUtils.js';

export function previewPlanTimes(rundown: OntimeRundown, times: PcoTimeChange[]): PcoTimeMove[] {
  if (times.length === 0) {
    return [];
  }

  const changes = new Map(times.map((change) => [change.id, change]));
  const copy = structuredClone(rundown);
  const moves: PcoTimeMove[] = [];
  let section = '';

  for (let i = 0; i < copy.length; i++) {
    const entry = copy[i];
    if (isOntimeBlock(entry)) {
      section = entry.title;
      continue;
    }
    if (!isOntimeEvent(entry)) {
      continue;
    }

    // the same patch the update sends, through the same function that applies it
    const change = changes.get(entry.id);
    const after = change
      ? createPatch(entry, { timeStart: change.to.timeStart, timeEnd: change.to.timeEnd, duration: change.to.duration })
      : entry;
    copy[i] = after;

    // links resolve top to bottom, so the entry above has already been moved
    handleLink(i, copy, after, {});

    const before = rundown[i];
    if (!isOntimeEvent(before)) {
      continue;
    }
    const moved =
      before.timeStart !== after.timeStart || before.timeEnd !== after.timeEnd || before.duration !== after.duration;
    if (!moved) {
      continue;
    }

    moves.push({
      id: after.id,
      cue: after.cue,
      title: after.title,
      section,
      from: { timeStart: before.timeStart, timeEnd: before.timeEnd, duration: before.duration },
      to: { timeStart: after.timeStart, timeEnd: after.timeEnd, duration: after.duration },
      why: change ? 'plan' : 'follows',
    });
  }

  return moves;
}
