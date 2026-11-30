import type { PcoPlanSheetItem } from 'ontime-types';
import { millisToString } from 'ontime-utils';

/**
 * The morning as it will land in the rundown: one entry per cue, carrying the run
 * sheet rows whose time went into it.
 *
 * The flat sheet is the honest account of what the import *read*, and it is what
 * somebody setting the rules up needs. It is a poor account of what the import
 * *produces*: a worship set reads as five rows of which four are greyed out, and a
 * pair of services reads as the same cue listed twice. Nesting is what makes the
 * list add up to the morning somebody is about to run.
 */
export interface MorningRow {
  item: PcoPlanSheetItem;
  /** rows that get no cue of their own because this one carries their time */
  children: PcoPlanSheetItem[];
}

export interface Morning {
  rows: MorningRow[];
  /** rows that are not imported at all, which is a different thing from folded */
  leftOut: PcoPlanSheetItem[];
}

export function buildMorning(items: PcoPlanSheetItem[]): Morning {
  const rows: MorningRow[] = [];
  const leftOut: PcoPlanSheetItem[] = [];

  for (const item of items) {
    if (item.disposition === 'event' || item.disposition === 'block') {
      rows.push({ item, children: [] });
      continue;
    }

    /**
     * Folded and merged rows are not left out -- their length is in the cue above
     * them, which is the one that just opened a row. Listing them as omissions
     * would say the morning is shorter than it is.
     */
    if (item.disposition === 'collapsed' || item.disposition === 'merged') {
      const parent = rows.at(-1);
      if (parent) {
        parent.children.push(item);
        continue;
      }
    }

    leftOut.push(item);
  }

  return { rows, leftOut };
}

/** names as a sentence says them: "the 9am", "the 9am and the 11am", "A, B and C" */
export function listOf(names: string[]): string {
  if (names.length < 2) {
    return names[0] ?? '';
  }
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Why a row produces nothing, in the reader's terms rather than the rules'.
 *
 * Deliberately not `matchedBy`. That field is the rule whose match won, which is
 * not the same as the rule that left the row out: the "Message" heading matches a
 * rule about how long the message runs, and saying that rule left it out would be
 * an invented cause for something that is simply a heading.
 */
export function leftOutReason(item: PcoPlanSheetItem): string {
  if (item.excludedFrom) {
    return 'not in this service in Planning Center — it is imported into the service it does belong to';
  }
  if (item.itemType === 'header') {
    return 'a heading in Planning Center, not something that runs';
  }
  return 'not imported';
}

/**
 * Which half of the morning a row belongs to.
 *
 * Said once over the group rather than on each row: ten consecutive rows each
 * carrying the same "before the doors open" badge is the same fact printed ten
 * times, and it crowded out the per-row detail that differs.
 */
export function morningGroup(item: PcoPlanSheetItem): string {
  return item.source === 'item' ? 'The run sheet' : 'Before the doors open';
}

/**
 * The time of day a row starts.
 *
 * Seconds only when there are any. The production run sits on whole minutes and a
 * column of "08:20:00" reads worse than "08:20", but the run sheet's own rows are
 * laid out by adding up lengths and land wherever that puts them -- doors running
 * 13:20 puts the video at 08:58:20, and rounding that off would be a lie the
 * length beside it immediately contradicts.
 */
export function clockLabel(millis: number): string {
  const clock = millisToString(millis);
  return clock.endsWith(':00') ? clock.slice(0, 5) : clock;
}

/**
 * A length as somebody reading a run sheet says it.
 *
 * "00:05:00" is how a rundown stores five minutes and how the desk shows it, but
 * this list is read the way a printed order of service is, and a column of
 * zero-padded clocks there is harder to scan than the thing it describes. Empty
 * for a row with no length of its own, where "--" read as data that had not
 * loaded.
 */
export function lengthLabel(millis: number): string {
  if (millis <= 0) {
    return '';
  }
  const totalSeconds = Math.round(millis / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (hours > 0) {
    parts.push(`${hours} hr`);
  }
  if (minutes > 0) {
    parts.push(`${minutes} min`);
  }
  // never rounded away: a four-and-a-half minute video is not a five minute video
  if (seconds > 0) {
    parts.push(`${seconds} sec`);
  }
  return parts.join(' ');
}

/** how long the whole morning runs, said once at the bottom rather than per row */
export function morningSpan(morning: Morning): string {
  const placed = morning.rows.filter((row) => row.item.startsAt !== null);
  if (placed.length === 0) {
    return '';
  }
  const starts = placed.map((row) => row.item.startsAt as number);
  const ends = placed.map((row) => (row.item.startsAt as number) + row.item.duration);
  return `${clockLabel(Math.min(...starts))} to ${clockLabel(Math.max(...ends))}`;
}
