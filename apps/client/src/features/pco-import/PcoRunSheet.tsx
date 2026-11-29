import { IoRefresh } from 'react-icons/io5';
import { IconButton, Select, Switch } from '@chakra-ui/react';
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
  onChange: (title: string, effect: PcoRuleEffect) => void;
  onReset: (title: string) => void;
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
  if (items.length === 0) {
    return <div className={style.empty}>This plan has no items.</div>;
  }

  return (
    <div className={style.scroller}>
      <table className={style.sheet}>
        <thead>
          <tr>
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
          {items.map((item) => (
            <RunSheetRow
              key={item.id}
              item={item}
              isCustomised={isCustomised(item.title)}
              ownEffect={ownEffect(item.title)}
              onChange={(effect) => onChange(item.title, effect)}
              onReset={() => onReset(item.title)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface RunSheetRowProps {
  item: PcoPlanSheetItem;
  isCustomised: boolean;
  ownEffect: PcoRuleEffect;
  onChange: (effect: PcoRuleEffect) => void;
  onReset: () => void;
}

function RunSheetRow({ item, isCustomised, ownEffect, onChange, onReset }: RunSheetRowProps) {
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
  const effect = ownEffect;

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
  const setsImportAs = effect.importAs !== undefined;
  const setsTiming = timingOf(effect) !== 'default';
  const setsEndAction = effect.endAction !== undefined;

  return (
    <tr data-inert={noTimer}>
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
          onChange={(event) => onChange(applyImportAs(effect, event.target.value as PcoItemImportAs))}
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
          onChange={(event) => onChange(applyTiming(effect, event.target.value as TimingChoice))}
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
          onChange={(event) => onChange(applyEndAction(effect, event.target.value as EndAction))}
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
            onChange={(event) => onChange(applyToggle(effect, key, event.target.checked))}
          />
        </td>
      ))}

      <td className={style.fit}>
        <IconButton
          size='sm'
          variant='ontime-ghosted'
          aria-label={`Reset ${item.title} to the defaults`}
          icon={<IoRefresh />}
          isDisabled={!isCustomised}
          onClick={onReset}
        />
      </td>
    </tr>
  );
}
