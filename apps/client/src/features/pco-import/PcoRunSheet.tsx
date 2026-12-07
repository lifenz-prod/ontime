import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IoRefresh } from 'react-icons/io5';
import { Button, Checkbox, IconButton, Select, Switch } from '@chakra-ui/react';
import { type PcoItemImportAs, type PcoPlanSheetItem, type PcoRuleEffect, EndAction } from 'ontime-types';
import { millisToString, removeLeadingZero } from 'ontime-utils';

import { endActionOptions } from '../../common/utils/endAction';
import {
  type TimingChoice,
  type ToggleKey,
  applyEndAction,
  applyImportAs,
  applyTiming,
  applyToggle,
  importAsLabels,
  importAsOf,
  timingLabels,
  timingOf,
  toggleKeys,
  toggleLabels,
} from '../app-settings/panel/pco-panel/pcoRuleUtils';

import { clockLabel } from './pcoMorningUtils';

import style from './PcoImport.module.scss';

interface PcoRunSheetProps {
  items: PcoPlanSheetItem[];
  /** true when this service type holds a choice of its own for the title */
  isCustomised: (title: string) => boolean;
  /** what this service type explicitly holds for the title, which is what a change edits */
  ownEffect: (title: string) => PcoRuleEffect;
  /**
   * One change, made to every title given, as a single write.
   *
   * A transform rather than a finished effect, because each title is applied to its
   * own: setting "hide timer" across a selection must not carry the first row's
   * other choices onto the rest of them.
   */
  onChange: (titles: string[], apply: (effect: PcoRuleEffect) => PcoRuleEffect) => void;
  onReset: (titles: string[]) => void;
}

/** an em dash, which reads as "nothing to say" where "--" reads as "not loaded yet" */
const lengthLabel = (millis: number): string => (millis > 0 ? removeLeadingZero(millisToString(millis)) : '—');

/**
 * What a row is doing instead of taking a cue of its own, and null when it has one.
 *
 * Said rather than enforced: every row can be asked for as a timed event, which is
 * the only way somebody reading the sheet can give a cue to something the rules
 * folded or merged away. This is why its time is not where you might look for it.
 */
const noCueReason: Partial<Record<PcoPlanSheetItem['disposition'], string>> = {
  merged: 'merged into the entry above',
};

export default function PcoRunSheet({ items, isCustomised, ownEffect, onChange, onReset }: PcoRunSheetProps) {
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  /** the row a shift click measures its run from */
  const anchor = useRef<number | null>(null);

  /**
   * A tick survives a rules change -- the sheet is re-read after every one of them,
   * so a new array arrives each time somebody changes a control, and clearing on
   * that would undo the selection with the first change made to it. Only rows that
   * have genuinely gone, which means a different plan or a different day, are
   * dropped.
   */
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) {
        return current;
      }
      const present = new Set(items.map((item) => item.id));
      const next = new Set([...current].filter((id) => present.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [items]);

  const toggleAt = useCallback(
    (index: number, extend: boolean) => {
      setSelectedIds((current) => {
        const next = new Set(current);
        const from = extend && anchor.current !== null ? anchor.current : index;
        const [first, last] = from <= index ? [from, index] : [index, from];
        // the whole run takes what the clicked row is about to become, so a shift
        // click reads as painting a range rather than flipping each row in it
        const select = !current.has(items[index].id);

        for (let step = first; step <= last; step += 1) {
          if (select) {
            next.add(items[step].id);
          } else {
            next.delete(items[step].id);
          }
        }
        return next;
      });
      anchor.current = index;
    },
    [items],
  );

  const clearSelection = useCallback(() => {
    anchor.current = null;
    setSelectedIds(new Set());
  }, []);

  const toggleAll = useCallback(() => {
    anchor.current = null;
    setSelectedIds((current) => (current.size > 0 ? new Set() : new Set(items.map((item) => item.id))));
  }, [items]);

  /**
   * The titles a change to a selected row is made to, in the order of the table.
   *
   * Titles rather than rows, because a rule is held against the title: two rows
   * reading "End" are one choice, and sending it twice would write it twice.
   */
  const selectedTitles = useMemo(() => {
    const titles: string[] = [];
    for (const item of items) {
      if (selectedIds.has(item.id) && !titles.includes(item.title)) {
        titles.push(item.title);
      }
    }
    return titles;
  }, [items, selectedIds]);

  /** a control on a ticked row speaks for every ticked row; on any other, for itself */
  const targetsFor = useCallback(
    (item: PcoPlanSheetItem) => (selectedIds.has(item.id) ? selectedTitles : [item.title]),
    [selectedIds, selectedTitles],
  );

  /** whether resetting the selection would put anything back, which is what greys the button */
  const selectionIsCustomised = selectedTitles.some(isCustomised);

  if (items.length === 0) {
    return <div className={style.empty}>This plan has no items.</div>;
  }

  const selectedCount = selectedIds.size;

  return (
    <>
      {/* one slot, whether or not anything is ticked: the hint and the bar swap in
          place, so ticking the first row does not shift the table under the cursor */}
      {selectedCount === 0 ? (
        <div className={style.selectHint}>
          Tick rows to change several at once — shift-click to take a whole run of them.
        </div>
      ) : (
        <div className={style.selectionBar}>
          <span>
            <strong>{selectedCount}</strong> {selectedCount === 1 ? 'row' : 'rows'} ticked · a control you change on any
            of them is changed on all of them
          </span>
          <div className={style.spacer} />
          <Button
            size='sm'
            variant='ontime-ghosted'
            isDisabled={!selectionIsCustomised}
            onClick={() => onReset(selectedTitles)}
          >
            Reset {selectedCount === 1 ? 'it' : 'them'} to the defaults
          </Button>
          <Button size='sm' variant='ontime-subtle' onClick={clearSelection}>
            Clear
          </Button>
        </div>
      )}

      <div className={style.scroller}>
        <table className={style.sheet}>
          <thead>
            <tr>
              <th className={style.tick}>
                <Checkbox
                  variant='ontime-ondark'
                  aria-label={selectedCount > 0 ? 'Clear the selection' : 'Tick every row'}
                  isChecked={selectedCount === items.length}
                  isIndeterminate={selectedCount > 0 && selectedCount < items.length}
                  onChange={toggleAll}
                />
              </th>
              <th>Item</th>
              <th className={style.fit}>Starts</th>
              <th className={style.fit}>Length</th>
              <th className={style.fit}>Becomes</th>
              <th className={style.fit}>Timing</th>
              <th className={style.fit}>At the end</th>
              {toggleKeys.map((key: ToggleKey) => (
                <th key={key} className={style.fit} title={toggleLabels[key].description}>
                  {toggleLabels[key].title}
                </th>
              ))}
              <th className={style.fit} />
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <RunSheetRow
                key={item.id}
                item={item}
                isSelected={selectedIds.has(item.id)}
                onSelect={(extend) => toggleAt(index, extend)}
                isCustomised={isCustomised(item.title)}
                canReset={selectedIds.has(item.id) ? selectionIsCustomised : isCustomised(item.title)}
                ownEffect={ownEffect(item.title)}
                onChange={(apply) => onChange(targetsFor(item), apply)}
                onReset={() => onReset(targetsFor(item))}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface RunSheetRowProps {
  item: PcoPlanSheetItem;
  isSelected: boolean;
  onSelect: (extend: boolean) => void;
  isCustomised: boolean;
  /** the row's own reset button acts on the whole selection when the row is in one */
  canReset: boolean;
  ownEffect: PcoRuleEffect;
  onChange: (apply: (effect: PcoRuleEffect) => PcoRuleEffect) => void;
  onReset: () => void;
}

function RunSheetRow({
  item,
  isSelected,
  onSelect,
  isCustomised,
  canReset,
  ownEffect,
  onChange,
  onReset,
}: RunSheetRowProps) {
  const reason = noCueReason[item.disposition];
  const importAs = importAsOf(item.disposition);

  /**
   * A row that is not a timed event carries no timer settings, so those controls are
   * disabled -- but "Becomes" never is. Asking for a cue of its own takes an item out
   * of a fold, out of a merge or off the ignore list, and there is no other way to
   * do that from here.
   */
  const noTimer = importAs !== 'event';

  /**
   * Two effects, and the difference is the point. The controls read `shown`, the
   * fully resolved effect, so a row says what the import will really do. A change
   * is applied to `ownEffect`, so a rule ends up holding only what was actually
   * chosen and everything else keeps following the defaults.
   */
  const shown = item.effect;

  const timing = timingOf(shown);
  const endAction = shown.endAction ?? EndAction.None;

  /**
   * Whether this service type has an opinion about each control, which is what
   * decides how loudly it is drawn.
   *
   * Not the value: the timing a row *resolves* to is a countdown to a time on
   * almost every row, because that is the shipped default, so testing the value
   * would draw twenty-six lit controls and say nothing. Lit means somebody set
   * this here.
   */
  const setsImportAs = ownEffect.importAs !== undefined;
  const setsTiming = timingOf(ownEffect) !== 'default';
  const setsEndAction = ownEffect.endAction !== undefined;

  return (
    <tr data-inert={noTimer} data-selected={isSelected}>
      <td className={style.tick}>
        <Checkbox
          variant='ontime-ondark'
          aria-label={`Tick ${item.title}`}
          isChecked={isSelected}
          // the shift key is on the click underneath, which is what makes a range
          onChange={(event) => onSelect(Boolean((event.nativeEvent as MouseEvent).shiftKey))}
        />
      </td>
      <td>
        <span className={style.itemTitle}>{item.title || 'Untitled'}</span>
        {item.source === 'rehearsal' && <span className={style.badge}>rehearsal time</span>}
        {item.source === 'lead-in' && <span className={style.badge}>lead-in</span>}
        {item.source === 'item' && item.itemType === 'song' && <span className={style.badge}>song</span>}
        {item.source === 'item' && item.itemType === 'header' && <span className={style.badge}>heading</span>}
        {item.source === 'item' && item.servicePosition === 'pre' && <span className={style.badge}>pre-service</span>}
        {item.includedIn && <span className={style.muted}> · included in {item.includedIn}</span>}
        {item.follows && <span className={style.muted}> · added after {item.follows}</span>}
        {/* not a rule anybody set: PCO itself says this half of the pair is the other
            service's, and the mirror is what generates that one */}
        {item.excludedFrom && <span className={style.muted}> · not in {item.excludedFrom} in Planning Center</span>}
        {item.alongside && item.source === 'rehearsal' && (
          <span className={style.muted}> · alongside {item.alongside}</span>
        )}
        {/* where a folded row's time went, since "leave out" would otherwise imply it was lost */}
        {item.alongside && item.disposition === 'collapsed' && (
          <span className={style.muted}> · its time is in {item.alongside}</span>
        )}
        {reason && <span className={style.muted}> · {reason}</span>}
        {isCustomised && <span className={`${style.badge} ${style.customised}`}>set for this service type</span>}
      </td>
      <td className={style.numeric}>{item.startsAt === null ? '' : clockLabel(item.startsAt)}</td>
      <td className={style.numeric}>{lengthLabel(item.duration)}</td>

      {/* a control nobody has touched is noise, and a column of twenty-six identical
          boxes hides the two rows that were actually set. Quiet until hovered,
          focused, or given a choice of its own */}
      <td className={style.fit} data-default={!setsImportAs}>
        <Select
          size='sm'
          width='11.5rem'
          variant='ontime'
          aria-label={`What ${item.title} becomes`}
          value={importAs}
          onChange={(event) => {
            const choice = event.target.value as PcoItemImportAs;
            onChange((effect) => applyImportAs(effect, choice));
          }}
        >
          {Object.entries(importAsLabels).map(([choice, label]) => (
            <option key={choice} value={choice}>
              {label}
            </option>
          ))}
        </Select>
      </td>

      {/* three states, not two: a switch cannot say "no opinion, follow the default",
          and the default here is a countdown to a time -- so an off switch labelled
          "fixed duration" was claiming the opposite of what the row would do */}
      <td className={style.fit} data-default={!setsTiming}>
        <Select
          size='sm'
          width='11rem'
          variant='ontime'
          aria-label={`Timing for ${item.title}`}
          value={timing}
          isDisabled={noTimer}
          onChange={(event) => {
            const choice = event.target.value as TimingChoice;
            onChange((effect) => applyTiming(effect, choice));
          }}
        >
          {Object.entries(timingLabels).map(([choice, label]) => (
            <option key={choice} value={choice}>
              {label}
            </option>
          ))}
        </Select>
      </td>

      <td className={style.fit} data-default={!setsEndAction}>
        <Select
          size='sm'
          width='11rem'
          variant='ontime'
          aria-label={`At the end of ${item.title}`}
          value={endAction}
          isDisabled={noTimer}
          onChange={(event) => {
            const action = event.target.value as EndAction;
            onChange((effect) => applyEndAction(effect, action));
          }}
        >
          {endActionOptions.map(([action, label]) => (
            <option key={action} value={action}>
              {label}
            </option>
          ))}
        </Select>
      </td>

      {toggleKeys.map((key: ToggleKey) => (
        <td key={key} className={style.fit}>
          <Switch
            variant='ontime'
            size='md'
            aria-label={`${toggleLabels[key].title} for ${item.title}`}
            isChecked={Boolean(shown[key])}
            isDisabled={noTimer}
            onChange={(event) => {
              const value = event.target.checked;
              onChange((effect) => applyToggle(effect, key, value));
            }}
          />
        </td>
      ))}

      <td className={style.fit}>
        <IconButton
          size='sm'
          variant='ontime-ghosted'
          aria-label={`Reset ${item.title} to the defaults`}
          icon={<IoRefresh />}
          isDisabled={!canReset}
          onClick={onReset}
        />
      </td>
    </tr>
  );
}
