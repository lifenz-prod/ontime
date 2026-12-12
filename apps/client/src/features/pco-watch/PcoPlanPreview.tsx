import {
  Button,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
} from '@chakra-ui/react';
import type { PcoPlanChanges, PcoTimeMove } from 'ontime-types';
import { millisToString, removeLeadingZero, removeSeconds } from 'ontime-utils';

import styles from './PcoPlanPreview.module.scss';

/** what the editor's tabs call the run above the first service */
const preSection = 'PRE';

const clock = (millis: number) => removeSeconds(millisToString(millis));
const length = (millis: number) => removeLeadingZero(millisToString(millis));

function countOf(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Consecutive moves under the same block, so each service gets its own heading */
function bySection(moves: PcoTimeMove[]): { section: string; moves: PcoTimeMove[] }[] {
  const groups: { section: string; moves: PcoTimeMove[] }[] = [];
  for (const move of moves) {
    const last = groups.at(-1);
    if (last && last.section === move.section) {
      last.moves.push(move);
    } else {
      groups.push({ section: move.section, moves: [move] });
    }
  }
  return groups;
}

/** A value that may have changed: the old one struck through only when it did */
function Change({ from, to }: { from: string; to: string }) {
  if (from === to) {
    return <span className={styles.same}>{to}</span>;
  }
  return (
    <span className={styles.changed}>
      <span className={styles.was}>{from}</span> → <span className={styles.now}>{to}</span>
    </span>
  );
}

/**
 * An item that moves only because it is linked to one the plan changed should
 * keep its length. One that keeps its end instead loses or gains length, which
 * is worth stopping for before it happens rather than finding during the service.
 */
const changesLength = (move: PcoTimeMove) => move.why === 'follows' && move.from.duration !== move.to.duration;

function Reason({ move }: { move: PcoTimeMove }) {
  if (move.why === 'plan') {
    return <span className={styles.fromPlan}>Changed in Planning Center</span>;
  }
  if (changesLength(move)) {
    return <span className={styles.warning}>Keeps its end time, so its length changes</span>;
  }
  return <span className={styles.follows}>Moves with the item above</span>;
}

interface PcoPlanPreviewProps {
  changes: PcoPlanChanges;
  isOpen: boolean;
  isPending: boolean;
  applyLabel: string;
  onApply: () => void;
  onClose: () => void;
}

/**
 * Every rundown item an update from Planning Center would touch, before it is applied.
 *
 * The bar names at most three changes; this lists the lot, including the items
 * that only move because they are linked to one that changed, so an operator can
 * see the whole service as it would stand before saying yes.
 */
export default function PcoPlanPreview({
  changes,
  isOpen,
  isPending,
  applyLabel,
  onApply,
  onClose,
}: PcoPlanPreviewProps) {
  const planned = changes.moves.filter((move) => move.why === 'plan').length;
  const following = changes.moves.length - planned;
  const lengthWarnings = changes.moves.filter(changesLength).length;

  return (
    <Modal isOpen={isOpen} onClose={onClose} variant='ontime' isCentered size='3xl' scrollBehavior='inside'>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>Changes from Planning Center</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <div className={styles.preview} data-testid='pco-plan-preview'>
            {changes.moves.length > 0 && (
              <p className={styles.summary}>
                {countOf(planned, 'item has', 'items have')} changed in Planning Center
                {following > 0 && `, and ${countOf(following, 'item', 'items')} after them would move with them`}.
                Nothing else in the rundown changes.
              </p>
            )}

            {lengthWarnings > 0 && (
              <p className={styles.alert}>
                {countOf(lengthWarnings, 'item keeps its', 'items keep their')} end time, so{' '}
                {lengthWarnings === 1 ? 'its' : 'their'} length would change. Re-import the plan to give every item a
                fixed length.
              </p>
            )}

            {bySection(changes.moves).map((group, index) => (
              <section key={`${group.section}-${index}`} className={styles.section}>
                <h3 className={styles.sectionTitle}>{group.section || preSection}</h3>
                <div className={styles.rows}>
                  <div className={`${styles.row} ${styles.head}`}>
                    <span>Cue</span>
                    <span>Item</span>
                    <span>Start</span>
                    <span>Length</span>
                  </div>
                  {group.moves.map((move) => (
                    <div
                      key={move.id}
                      className={`${styles.row} ${move.why === 'plan' ? styles.planRow : ''}`}
                      data-testid='pco-plan-preview-row'
                    >
                      <span className={styles.cue}>{move.cue}</span>
                      <span className={styles.item}>
                        <span className={styles.title}>{move.title || 'untitled'}</span>
                        <Reason move={move} />
                      </span>
                      <Change from={clock(move.from.timeStart)} to={clock(move.to.timeStart)} />
                      <Change from={length(move.from.duration)} to={length(move.to.duration)} />
                    </div>
                  ))}
                </div>
              </section>
            ))}

            {changes.added.length > 0 && (
              <section className={styles.section}>
                <h3 className={styles.sectionTitle}>New in the plan: not added by Update</h3>
                <ul className={styles.list}>
                  {changes.added.map((title, index) => (
                    <li key={`${title}-${index}`}>{title}</li>
                  ))}
                </ul>
              </section>
            )}

            {changes.removed.length > 0 && (
              <section className={styles.section}>
                <h3 className={styles.sectionTitle}>Taken out of the plan: not removed by Update</h3>
                <ul className={styles.list}>
                  {changes.removed.map((title, index) => (
                    <li key={`${title}-${index}`}>{title}</li>
                  ))}
                </ul>
              </section>
            )}

            {(changes.added.length > 0 || changes.removed.length > 0) && (
              <p className={styles.note}>Re-import the plan to bring in items that were added or taken out.</p>
            )}

            {changes.skipped > 0 && (
              <p className={styles.note}>
                {countOf(changes.skipped, 'change is', 'changes are')} left out because the show has already reached{' '}
                {changes.skipped === 1 ? 'that item' : 'those items'}. {changes.skipped === 1 ? 'It' : 'They'} will be
                offered again once playback is stopped.
              </p>
            )}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant='ontime-subtle' onClick={onClose}>
            Close
          </Button>
          <Button variant='ontime-filled' isLoading={isPending} onClick={onApply}>
            {applyLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
