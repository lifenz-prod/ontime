import { useState } from 'react';
import { Button } from '@chakra-ui/react';
import type { PcoPlanChanges, PcoTimeChange } from 'ontime-types';
import { millisToString, removeLeadingZero, removeSeconds } from 'ontime-utils';

import { usePcoPlanChanges, usePcoPlanChangesMutation } from '../../common/hooks-query/usePco';

import PcoPlanPreview from './PcoPlanPreview';

import styles from './PcoPlanWatch.module.scss';

/**
 * What the operator is being asked to accept, as a string.
 *
 * Dismissing is about this set of changes, not about the banner: if the plan moves
 * again afterwards the operator should be asked again, so what was dismissed is
 * remembered by what it said rather than by a flag.
 */
function signatureOf(changes: PcoPlanChanges): string {
  const times = changes.times.map((change) => `${change.id}@${change.to.timeStart}+${change.to.duration}`);
  return [...times, ...changes.added.map((title) => `+${title}`), ...changes.removed.map((title) => `-${title}`)].join(
    '|',
  );
}

function countOf(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * What moved on one entry, in the terms it moved in: a length that changed reads
 * as a length, and a start that changed reads as a clock time.
 */
function changeLabel(change: PcoTimeChange): string {
  const title = change.title || 'untitled';

  if (change.from.duration !== change.to.duration) {
    const was = removeLeadingZero(millisToString(change.from.duration));
    const now = removeLeadingZero(millisToString(change.to.duration));
    return `${title} ${was} → ${now}`;
  }

  return `${title} → ${removeSeconds(millisToString(change.to.timeStart))}`;
}

/** A line naming what moved, cut short once it stops being readable */
function describe(changes: PcoPlanChanges): string {
  const parts: string[] = [];

  if (changes.times.length > 0) {
    const named = changes.times.slice(0, 3).map(changeLabel);
    const rest = changes.times.length - named.length;
    parts.push(named.join(', ') + (rest > 0 ? ` and ${countOf(rest, 'other', 'others')}` : ''));
  }

  if (changes.added.length > 0) {
    parts.push(`${countOf(changes.added.length, 'new item', 'new items')} in the plan`);
  }
  if (changes.removed.length > 0) {
    parts.push(`${countOf(changes.removed.length, 'item', 'items')} taken out of the plan`);
  }
  if (changes.skipped > 0) {
    parts.push(`${countOf(changes.skipped, 'change', 'changes')} the show has already passed`);
  }

  return parts.join(' · ');
}

/**
 * Offers to bring a rundown's times back in line with the Planning Center plan it
 * was imported from.
 *
 * Only times are on offer. An item added to or taken out of the plan is reported
 * here but not applied: it changes the shape of the run, which is somebody's
 * decision rather than a patch, and they can re-import when they have made it.
 */
export default function PcoPlanWatch({ className }: { className?: string }) {
  const { data } = usePcoPlanChanges();
  const { isPending, applyChanges } = usePcoPlanChangesMutation();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [isPreviewOpen, setPreviewOpen] = useState(false);

  // nothing to watch, nothing has moved, or the connector is not answering --
  // none of which is worth a bar across the top of a running show
  if (!data?.watching || data.error) {
    return null;
  }

  const hasSomething = data.times.length > 0 || data.added.length > 0 || data.removed.length > 0;
  if (!hasSomething) {
    return null;
  }

  const signature = signatureOf(data);
  if (signature === dismissed) {
    return null;
  }

  const hasTimes = data.times.length > 0;
  const applyLabel = hasTimes ? `Update ${countOf(data.times.length, 'time', 'times')}` : 'Got it';

  // either way this takes the plan as it now stands, so the same change is not offered twice
  const apply = async () => {
    await applyChanges();
    setPreviewOpen(false);
    setDismissed(signature);
  };

  return (
    <div className={`${styles.banner} ${className ?? ''}`} data-testid='pco-plan-watch'>
      <div className={styles.text}>
        <span className={styles.title}>
          {hasTimes
            ? 'PCO runsheet changed, update times?'
            : 'PCO runsheet changed: items have been added or taken out'}
        </span>
        <span className={styles.detail}>{describe(data)}</span>
      </div>
      <div className={styles.actions}>
        <Button variant='ontime-ghosted-white' size='sm' onClick={() => setDismissed(signature)}>
          Not now
        </Button>
        <Button variant='ontime-subtle-white' size='sm' onClick={() => setPreviewOpen(true)}>
          Preview
        </Button>
        <Button variant='ontime-filled' size='sm' isLoading={isPending} onClick={apply}>
          {applyLabel}
        </Button>
      </div>
      <PcoPlanPreview
        changes={data}
        isOpen={isPreviewOpen}
        isPending={isPending}
        applyLabel={applyLabel}
        onApply={apply}
        onClose={() => setPreviewOpen(false)}
      />
    </div>
  );
}
