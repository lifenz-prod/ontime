import { useCallback, useMemo, useRef, useState } from 'react';
import {
  IoArrowBack,
  IoCheckmark,
  IoDownloadOutline,
  IoOptionsOutline,
  IoRefresh,
  IoSwapHorizontal,
} from 'react-icons/io5';
import { Link } from 'react-router-dom';
import { Button, IconButton, Select } from '@chakra-ui/react';
import type { PcoImportResult, PcoPlanSummary, PcoRuleEffect, PcoRules } from 'ontime-types';

import { PCO_PLAN_SHEET, PCO_RULES } from '../../common/api/constants';
import { getPcoPlanSheet, importPcoPlan } from '../../common/api/pco';
import { invalidateAllCaches, maybeAxiosError } from '../../common/api/utils';
import {
  usePcoPlans,
  usePcoPlanSheet,
  usePcoRules,
  usePcoRulesMutation,
  usePcoStatus,
} from '../../common/hooks-query/usePco';
import { ontimeQueryClient } from '../../common/queryClient';
import {
  hasServiceTypeEffect,
  serviceTypeEffectFor,
  serviceTypeRulesOf,
  withoutServiceTypeRules,
  withServiceTypeEffect,
} from '../app-settings/panel/pco-panel/pcoRuleUtils';

import PcoImportConfirm from './PcoImportConfirm';
import PcoMorning from './PcoMorning';
import { buildMorning, listOf, morningSpan } from './pcoMorningUtils';
import PcoRunSheet from './PcoRunSheet';

import style from './PcoImport.module.scss';

/** groups a campus heading over its service types, ungrouped ones last */
function groupLabel(rules: PcoRules, serviceTypeId: string): string {
  const pinned = rules.pinnedServiceTypes.find((candidate) => candidate.id === serviceTypeId);
  return pinned?.group?.trim() || 'Other';
}

/**
 * "Sunday" rather than "6 December", for a plan close enough that the weekday is
 * how anybody would refer to it.
 *
 * The list is a fortnight of dates arriving in morning/evening pairs, and picking
 * the wrong half of a pair is the easiest mistake the page allows. Saying which
 * one is the next one coming costs a word.
 */
function relativeDay(date: string): string | null {
  const [year, month, day] = date.split('-').map(Number);
  if (!year || !month || !day) {
    return null;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(year, month - 1, day);
  const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);

  if (days < 0 || days > 6) {
    return null;
  }
  if (days === 0) {
    return 'Today';
  }
  if (days === 1) {
    return 'Tomorrow';
  }
  return target.toLocaleDateString(undefined, { weekday: 'long' });
}

/**
 * Choosing a plan and importing it.
 *
 * The page carries two jobs that want different things. Somebody importing this
 * Sunday needs to pick a plan, read the morning and press one button; somebody
 * setting a service type up needs a control on every row. They are not the same
 * person and usually not the same week, so the first is what the page opens on and
 * the second sits behind "Adjust what each item becomes".
 *
 * Every row change in the adjust view saves immediately, against the plan's
 * **service type** -- so the next Central AM plan opens with the same choices
 * already made, and Central PM is untouched by them. That outlives the import,
 * which is why that view says so and offers to put it all back.
 */
/**
 * A day of the plan, named for the picker. The label carries the date twice -- once
 * for a person and once as a key -- and only one of them is worth the width.
 */
function dayLabel(day: { label: string; hasServices: boolean }): string {
  const named = day.label.replace(/\s*\(\d{4}-\d{2}-\d{2}\)/, '');
  // the marker leads, so a narrow picker truncates the year rather than the point
  return day.hasServices ? named : `Rehearsal — ${named}`;
}

export default function PcoImport() {
  const { data: status } = usePcoStatus();
  const { data: rules } = usePcoRules();
  const { mutateAsync: saveRules, isPending: isSaving } = usePcoRulesMutation();

  const pinnedIds = useMemo(() => rules?.pinnedServiceTypes.map((pinned) => pinned.id) ?? [], [rules]);
  const {
    data: plans,
    isFetching: isLoadingPlans,
    refetch: refetchPlans,
  } = usePcoPlans(pinnedIds, pinnedIds.length > 0);

  const [selected, setSelected] = useState<PcoPlanSummary | null>(null);
  const [view, setView] = useState<'import' | 'adjust'>('import');
  const [isRefreshingSheet, setIsRefreshingSheet] = useState(false);
  const [targetDate, setTargetDate] = useState<string>('');
  const [isConfirming, setIsConfirming] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [result, setResult] = useState<PcoImportResult | null>(null);
  const [error, setError] = useState('');

  const { data: sheet, error: sheetError } = usePcoPlanSheet(
    selected?.serviceTypeId,
    selected?.planId,
    targetDate || undefined,
  );

  /** plans keep their soonest-first order inside each campus heading */
  const grouped = useMemo(() => {
    if (!rules) {
      return [];
    }
    const groups = new Map<string, PcoPlanSummary[]>();
    for (const plan of plans) {
      const label = groupLabel(rules, plan.serviceTypeId);
      groups.set(label, [...(groups.get(label) ?? []), plan]);
    }
    return [...groups.entries()].sort(([a], [b]) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b)));
  }, [plans, rules]);

  /** the cues the import will write, with the run sheet rows folded into them */
  const morning = useMemo(() => (sheet ? buildMorning(sheet.items) : null), [sheet]);

  const choosePlan = (plan: PcoPlanSummary) => {
    setSelected(plan);
    setTargetDate('');
    setResult(null);
    setError('');
    setView('import');
  };

  const changePlan = () => {
    setSelected(null);
    setResult(null);
    setError('');
    setView('import');
  };

  /**
   * Writes run one after another, and each reads the rules as they stand rather than
   * as they were when the row rendered. Flipping two switches quickly used to be
   * safe only because the whole table was disabled between them; now that it is not,
   * the second write would otherwise be computed from rules without the first in
   * them and would silently undo it.
   */
  const writeQueue = useRef<Promise<void>>(Promise.resolve());

  /**
   * A rules change re-reads the sheet, because the rules decide what every other row
   * says: turning one item into a block can change nothing else, but a rename or a
   * fold can, and a sheet showing one thing while the import does another is the
   * failure worth avoiding.
   *
   * The re-read is cheap -- the server holds the plan while it is being worked
   * through, so only the rules are applied again -- which is what lets the controls
   * stay live instead of greying out between every change.
   */
  const writeRules = useCallback(
    (transform: (current: PcoRules) => PcoRules) => {
      const write = async () => {
        const current = ontimeQueryClient.getQueryData<PcoRules>(PCO_RULES);
        if (!current) {
          return;
        }
        const next = transform(current);
        setError('');
        // the badge and the reset button answer at once; the save confirms it
        ontimeQueryClient.setQueryData(PCO_RULES, next);
        try {
          await saveRules(next);
          await ontimeQueryClient.invalidateQueries({ queryKey: PCO_PLAN_SHEET });
        } catch (maybeError) {
          ontimeQueryClient.setQueryData(PCO_RULES, current);
          setError(maybeAxiosError(maybeError));
        }
      };

      writeQueue.current = writeQueue.current.then(write, write);
      return writeQueue.current;
    },
    [saveRules],
  );

  /**
   * One change, made to every title given.
   *
   * The whole set is folded into a single rules object and saved once, so ticking
   * twenty rows and changing one control is one write rather than twenty: twenty
   * would each re-read the plan behind them and the table would crawl.
   *
   * A transform rather than a finished effect, because each title is applied to
   * what it already holds -- setting "hide timer" across a selection must not carry
   * the first row's other choices onto the rest of them.
   */
  const changeItems = useCallback(
    (titles: string[], apply: (effect: PcoRuleEffect) => PcoRuleEffect) => {
      if (!selected || titles.length === 0) {
        return writeQueue.current;
      }
      return writeRules((current) =>
        titles.reduce(
          (rules, title) =>
            withServiceTypeEffect(
              rules,
              selected.serviceTypeId,
              title,
              apply(serviceTypeEffectFor(rules, selected.serviceTypeId, title)),
            ),
          current,
        ),
      );
    },
    [selected, writeRules],
  );

  const resetServiceType = useCallback(() => {
    if (!selected) {
      return writeQueue.current;
    }
    return writeRules((current) => withoutServiceTypeRules(current, selected.serviceTypeId));
  }, [selected, writeRules]);

  /** goes back to Planning Center for the plan itself, which is otherwise held */
  const refreshSheet = async () => {
    if (!selected) {
      return;
    }
    setIsRefreshingSheet(true);
    setError('');
    try {
      const fresh = await getPcoPlanSheet(selected.serviceTypeId, selected.planId, true, targetDate || undefined);
      ontimeQueryClient.setQueryData(
        [...PCO_PLAN_SHEET, selected.serviceTypeId, selected.planId, targetDate || undefined],
        fresh,
      );
    } catch (maybeError) {
      setError(maybeAxiosError(maybeError));
    } finally {
      setIsRefreshingSheet(false);
    }
  };

  const resetItems = useCallback((titles: string[]) => changeItems(titles, () => ({})), [changeItems]);

  const isCustomised = useCallback(
    (title: string) => Boolean(rules && selected && hasServiceTypeEffect(rules, selected.serviceTypeId, title)),
    [rules, selected],
  );

  const ownEffect = useCallback(
    (title: string) => (rules && selected ? serviceTypeEffectFor(rules, selected.serviceTypeId, title) : {}),
    [rules, selected],
  );

  const runImport = async () => {
    if (!selected) {
      return;
    }
    setIsImporting(true);
    setError('');
    setResult(null);
    try {
      const imported = await importPcoPlan({
        serviceTypeId: selected.serviceTypeId,
        planId: selected.planId,
        ...(targetDate ? { targetDate } : {}),
      });
      setResult(imported);
      setIsConfirming(false);
      // the rundown, custom fields and service profiles have all been replaced
      await invalidateAllCaches();
    } catch (maybeError) {
      setIsConfirming(false);
      setError(maybeAxiosError(maybeError));
    } finally {
      setIsImporting(false);
    }
  };

  /**
   * A plan is several mornings: the Sunday, and the midweek rehearsal it is for.
   * A day holding only call times is not one of them -- those overlap each other
   * and the whole morning, and never become entries.
   */
  const days = sheet?.availableDays.filter((day) => day.hasServices || day.hasRehearsal) ?? [];
  const chosenDay = days.find((day) => day.dateKey === (targetDate || sheet?.targetDate));
  const isRehearsalDay = chosenDay !== undefined && !chosenDay.hasServices;
  /** the services beyond the one the page lays out, which are imported all the same */
  const laterServices = sheet?.services.slice(1) ?? [];
  const customisedCount = rules && selected ? serviceTypeRulesOf(rules, selected.serviceTypeId).length : 0;
  const planLabel = selected ? `${selected.serviceTypeName}, ${sheet?.dates || selected.dates || selected.date}` : '';
  const span = morning ? morningSpan(morning) : '';

  return (
    <div className={style.page}>
      <div className={style.header}>
        <div className={style.title}>Import from Planning Center</div>
        <Button as={Link} to='/editor' size='sm' variant='ontime-subtle' leftIcon={<IoArrowBack />}>
          Back to the editor
        </Button>
      </div>
      <div className={style.subtitle}>
        Build the rundown for a service or a rehearsal from its Planning Center plan. You cannot import while a show is
        running.
      </div>

      {status && !status.hasCredentials && (
        <div className={style.error}>
          Planning Center has no credentials. Add a token pair on the Planning Center tab in app settings.
        </div>
      )}
      {status?.hasCredentials && status.error && <div className={style.error}>{status.error}</div>}

      {/* the picker is the whole page until a plan is chosen, and a line afterwards:
          it has nothing to say once it has been used, and left open it pushes the
          thing you came to read below the fold */}
      {!selected && (
        <section className={style.section}>
          <div className={style.sectionTitle}>
            Choose a plan
            <IconButton
              size='xs'
              variant='ontime-ghosted'
              aria-label='Refresh the plan list'
              icon={<IoRefresh />}
              isLoading={isLoadingPlans}
              onClick={() => refetchPlans()}
            />
          </div>
          <div className={style.sectionHint}>
            The upcoming plans of every pinned service type. Pin more on the Planning Center tab in app settings.
          </div>

          {pinnedIds.length === 0 && (
            <div className={style.empty}>No service types are pinned, so there is nothing to list.</div>
          )}
          {pinnedIds.length > 0 && plans.length === 0 && !isLoadingPlans && (
            <div className={style.empty}>No upcoming plans on the pinned service types.</div>
          )}

          {grouped.map(([label, groupPlans]) => (
            <div key={label}>
              <div className={style.groupLabel}>{label}</div>
              <div className={style.planGrid}>
                {groupPlans.map((plan) => {
                  const when = relativeDay(plan.date);
                  return (
                    <button
                      key={`${plan.serviceTypeId}-${plan.planId}`}
                      type='button'
                      className={style.planCard}
                      onClick={() => choosePlan(plan)}
                    >
                      {when && <span className={style.planWhen}>{when}</span>}
                      <div className={style.planDate}>{plan.dates || plan.date}</div>
                      <div className={style.planService}>
                        {plan.serviceTypeName}
                        {plan.firstServiceTime && <span className={style.planTime}>{plan.firstServiceTime}</span>}
                      </div>
                      <div className={style.planMeta}>
                        {plan.title || plan.seriesTitle || (plan.itemsCount ? `${plan.itemsCount} items` : '')}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      )}

      {selected && (
        <>
          <div className={style.planBar}>
            <div className={style.planBarMain}>
              <span className={style.planBarName}>{selected.serviceTypeName}</span>
              <span className={style.planBarDate}>{sheet?.dates || selected.dates || selected.date}</span>
              {selected.firstServiceTime && <span className={style.planTime}>{selected.firstServiceTime}</span>}
            </div>
            {days.length > 1 && (
              <Select
                size='sm'
                width='17rem'
                variant='ontime'
                aria-label='Which day of the plan to import'
                value={targetDate || sheet?.targetDate || days[0].dateKey}
                onChange={(event) => setTargetDate(event.target.value)}
              >
                {days.map((day) => (
                  <option key={day.dateKey} value={day.dateKey}>
                    {dayLabel(day)}
                  </option>
                ))}
              </Select>
            )}
            <IconButton
              size='sm'
              variant='ontime-ghosted'
              aria-label='Re-read this plan from Planning Center'
              icon={<IoRefresh />}
              isLoading={isRefreshingSheet}
              onClick={refreshSheet}
            />
            <Button size='sm' variant='ontime-subtle' leftIcon={<IoSwapHorizontal />} onClick={changePlan}>
              Change plan
            </Button>
          </div>

          <section className={style.section}>
            <div className={style.sectionTitle}>
              {view === 'import' ? 'What will be imported' : 'What each item becomes'}
              <div className={style.spacer} />
              {view === 'import' ? (
                <Button
                  size='sm'
                  variant='ontime-ghosted'
                  leftIcon={<IoOptionsOutline />}
                  onClick={() => setView('adjust')}
                >
                  Adjust what each item becomes
                </Button>
              ) : (
                <Button size='sm' variant='ontime-subtle' leftIcon={<IoCheckmark />} onClick={() => setView('import')}>
                  Done adjusting
                </Button>
              )}
            </div>

            {!sheet && !sheetError && <div className={style.sectionHint}>Reading the plan from Planning Center...</div>}
            {sheetError && <div className={style.error}>{maybeAxiosError(sheetError)}</div>}

            {sheet && view === 'import' && (
              <>
                <div className={style.sectionHint}>
                  {isRehearsalDay
                    ? 'The rehearsal as the plan times it. The run sheet belongs to the service, so it is not imported.'
                    : "The whole morning, not just the run sheet: the production run read from the plan's rehearsal times, then the items themselves."}
                  {laterServices.length > 0 &&
                    ` Laid out here for ${sheet.services[0]}; ${listOf(laterServices)} ${
                      laterServices.length === 1
                        ? 'is imported as well, from its own times'
                        : 'are imported as well, each from its own times'
                    } in Planning Center.`}
                </div>
                {morning && <PcoMorning morning={morning} />}
              </>
            )}

            {sheet && view === 'adjust' && (
              <>
                <div className={style.notice}>
                  <div>
                    These choices are remembered for {sheet.serviceTypeName} and used again on its next plan. They are
                    not just for this import.
                  </div>
                  {customisedCount > 0 && (
                    <Button size='sm' variant='ontime-ghosted' isDisabled={isSaving} onClick={resetServiceType}>
                      Forget {customisedCount === 1 ? 'the 1 change' : `all ${customisedCount} changes`}
                    </Button>
                  )}
                </div>
                <PcoRunSheet
                  items={sheet.items}
                  isCustomised={isCustomised}
                  ownEffect={ownEffect}
                  onChange={changeItems}
                  onReset={resetItems}
                />
              </>
            )}

            <div className={style.footer}>
              <div className={style.summary}>
                {morning ? `${morning.rows.length} entries${span ? ` · ${span}` : ''}` : ''}
              </div>
              <Button
                size='md'
                variant='ontime-filled'
                rightIcon={<IoDownloadOutline />}
                isDisabled={!morning || morning.rows.length === 0 || isSaving || isImporting}
                onClick={() => setIsConfirming(true)}
              >
                Import this plan
              </Button>
            </div>

            {error && <div className={style.error}>{error}</div>}
            {result && (
              <>
                <div className={style.success}>
                  Imported {result.entries} entries for {result.date}.{' '}
                  <Link to='/editor' className={style.successLink}>
                    Open the rundown
                  </Link>
                </div>
                {result.warnings.length > 0 && (
                  <ul className={style.warnings}>
                    {result.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>

          <PcoImportConfirm
            isOpen={isConfirming}
            planLabel={planLabel}
            entryCount={morning?.rows.length ?? 0}
            isRehearsal={isRehearsalDay}
            services={sheet?.services ?? []}
            isImporting={isImporting}
            onCancel={() => setIsConfirming(false)}
            onConfirm={runImport}
          />
        </>
      )}
    </div>
  );
}
