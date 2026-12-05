import {
  CustomFields,
  LogOrigin,
  OntimeBlock,
  OntimeDelay,
  OntimeEvent,
  OntimeRundownEntry,
  isOntimeBlock,
  isOntimeDelay,
  isOntimeEvent,
  OntimeRundown,
  PatchWithId,
  EventPostPayload,
} from 'ontime-types';
import { getCueCandidate } from 'ontime-utils';

import { block as blockDef, delay as delayDef } from '../../models/eventsDefinition.js';
import { sendRefetch } from '../../adapters/websocketAux.js';
import { logger } from '../../classes/Logger.js';
import { createEvent } from '../../utils/parser.js';
import { getDataProvider } from '../../classes/data-provider/DataProvider.js';
import { getState, updateRundownData } from '../../stores/runtimeState.js';
import { runtimeService } from '../runtime-service/RuntimeService.js';

import * as cache from './rundownCache.js';
import { anchorInsertedEvent } from './rundownCacheUtils.js';
import { getPlayableEvents, getTimedEvents } from './rundownUtils.js';

type CompleteEntry<T> =
  T extends Partial<OntimeEvent>
    ? OntimeEvent
    : T extends Partial<OntimeDelay>
      ? OntimeDelay
      : T extends Partial<OntimeBlock>
        ? OntimeBlock
        : never;

function generateEvent<T extends Partial<OntimeEvent> | Partial<OntimeDelay> | Partial<OntimeBlock>>(
  eventData: T,
  afterId?: string,
): CompleteEntry<T> {
  // we discard any UI provided IDs and add our own
  const id = cache.getUniqueId();

  if (isOntimeEvent(eventData)) {
    return createEvent(eventData, getCueCandidate(cache.getPersistedRundown(), afterId)) as CompleteEntry<T>;
  }

  if (isOntimeDelay(eventData)) {
    return { ...delayDef, duration: eventData.duration ?? 0, id } as CompleteEntry<T>;
  }

  if (isOntimeBlock(eventData)) {
    return { ...blockDef, title: eventData?.title ?? '', id } as CompleteEntry<T>;
  }

  throw new Error('Invalid event type');
}

/**
 * @description creates a new event with given data
 * @param {object} eventData
 * @return {OntimeRundownEntry}
 */
export async function addEvent(eventData: EventPostPayload): Promise<OntimeRundownEntry> {
  // if the user didnt provide an index, we add the event to start
  let atIndex = 0;
  let afterId: string | undefined = eventData?.after;

  if (eventData?.after !== undefined) {
    const previousIndex = cache.getIndexOf(eventData.after);
    if (previousIndex < 0) {
      logger.warning(LogOrigin.Server, `Could not find event with id ${eventData.after}`);
    } else {
      atIndex = previousIndex + 1;
    }
  } else if (eventData?.before !== undefined) {
    const previousIndex = cache.getIndexOf(eventData.before);
    if (previousIndex < 0) {
      logger.warning(LogOrigin.Server, `Could not find event with id ${eventData.before}`);
    } else {
      atIndex = previousIndex;
      if (previousIndex > 0) {
        afterId = cache.getPersistedRundown()[atIndex - 1].id;
      }
    }
  }

  // a new event takes its times from where it lands in the rundown
  // (inserting a linked, zero duration cue leaves the following events where they were)
  const anchoredData = isOntimeEvent(eventData)
    ? anchorInsertedEvent(eventData, atIndex, cache.getPersistedRundown())
    : eventData;

  // generate a fully formed event from the patch
  const eventToAdd = generateEvent(anchoredData, afterId);

  // modify rundown
  const scopedMutation = cache.mutateCache(cache.add);
  const { newEvent } = await scopedMutation({ atIndex, event: eventToAdd });

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: [eventData.id], external: true });

  maybeRegenerateServiceInstances([newEvent.id]);

  return newEvent;
}

/**
 * deletes event by its ID
 * @param eventId
 */
export async function deleteEvent(eventIds: string[]) {
  // deleted entries are not findable after the mutation, so we check first
  const willRegenerate = shouldRegenerateInstances(eventIds);

  const scopedMutation = cache.mutateCache(cache.remove);
  const { didMutate } = await scopedMutation({ eventIds });

  if (!didMutate) {
    return;
  }

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: eventIds, external: true });

  if (willRegenerate) {
    maybeRegenerateServiceInstances(true);
  }
}

/**
 * deletes all events in database
 */
export async function deleteAllEvents() {
  const scopedMutation = cache.mutateCache(cache.removeAll);
  await scopedMutation({});

  // notify event loader that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: true, external: true });
}

/**
 * Apply patch to an element in rundown
 * @param patch
 */
export async function editEvent(patch: PatchWithId) {
  if (isOntimeEvent(patch) && patch?.cue === '') {
    throw new Error('Cue value invalid');
  }

  const scopedMutation = cache.mutateCache(cache.edit);
  const { newEvent, didMutate } = await scopedMutation({ patch, eventId: patch.id });

  // short circuit if nothing changed
  if (!didMutate) {
    return newEvent;
  }

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: [patch.id], external: true });

  maybeRegenerateServiceInstances([patch.id]);

  return newEvent;
}

/**
 * Applies a patch to several elements in a rundown
 * @param ids
 * @param data
 */
export async function batchEditEvents(ids: string[], data: Partial<OntimeEvent>) {
  const scopedMutation = cache.mutateCache(cache.batchEdit);
  await scopedMutation({ patch: data, eventIds: ids });

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: ids, external: true });

  maybeRegenerateServiceInstances(ids);
}

/**
 * Applies a patch of its own to each of several entries
 *
 * What a re-read of an imported source asks for: every row moved by its own
 * amount, so one shared patch would not do.
 */
export async function patchEvents(patches: { id: string; patch: Partial<OntimeEvent> }[]) {
  const scopedMutation = cache.mutateCache(cache.patchMany);
  const { didMutate } = await scopedMutation({ patches });

  if (!didMutate) {
    return;
  }

  const ids = patches.map(({ id }) => id);

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: ids, external: true });

  maybeRegenerateServiceInstances(ids);
}

/**
 * reorders a given event
 * @param {string} eventId - ID of event from, for sanity check
 * @param {number} from - index of event from
 * @param {number} to - index of event to
 */
export async function reorderEvent(eventId: string, from: number, to: number) {
  const scopedMutation = cache.mutateCache(cache.reorder);
  const reorderedItem = await scopedMutation({ eventId, from, to });

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: true, external: true });

  maybeRegenerateServiceInstances([eventId]);

  return reorderedItem;
}

export async function applyDelay(eventId: string) {
  // the delay entry is deleted by the mutation, so we check first
  const willRegenerate = shouldRegenerateInstances([eventId]);

  const scopedMutation = cache.mutateCache(cache.applyDelay);
  await scopedMutation({ eventId });

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: true, external: true });

  if (willRegenerate) {
    maybeRegenerateServiceInstances(true);
  }
}

/**
 * swaps two events
 * @param {string} from - id of event from
 * @param {string} to - id of event to
 * @returns {Promise<void>}
 */
export async function swapEvents(from: string, to: string) {
  const scopedMutation = cache.mutateCache(cache.swap);
  await scopedMutation({ fromId: from, toId: to });

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: true, external: true });

  maybeRegenerateServiceInstances([from, to]);
}

/**
 * Whether dual-service generation is configured and the given mutation affects the master section
 * @param affectedIds - ids touched by the mutation, or true for structural changes
 */
function shouldRegenerateInstances(affectedIds: string[] | true): boolean {
  const serviceProfiles = getDataProvider().getServiceProfiles();
  if (!serviceProfiles.boundaryBlockId || serviceProfiles.services.length < 2) {
    return false;
  }
  // every service is authored, so editing one says nothing about the others
  if (serviceProfiles.mirrored === false) {
    return false;
  }

  const rundown = cache.getPersistedRundown();
  const boundaryIndex = rundown.findIndex((entry) => entry.id === serviceProfiles.boundaryBlockId);
  if (boundaryIndex < 0) {
    return false;
  }

  if (affectedIds === true) {
    return true;
  }

  // only mutations to master-section entries re-derive
  // rehearsal entries (before the boundary) and generated entries do not
  return affectedIds.some((id) => {
    const index = rundown.findIndex((entry) => entry.id === id);
    return index >= boundaryIndex && !rundown[index].generatedFor;
  });
}

/**
 * Rebuilds the generated service sections from the master section and notifies services
 * Skipped while a generated section is loaded to avoid disturbing a live service
 */
export async function regenerateServiceInstances() {
  const { eventNow } = getState();
  if (eventNow !== null && eventNow.generatedFor) {
    logger.warning(LogOrigin.Server, 'Skipping service regeneration: a generated service section is loaded');
    return;
  }

  const serviceProfiles = getDataProvider().getServiceProfiles();
  const scopedMutation = cache.mutateCache(cache.regenerateServiceInstances);
  await scopedMutation({ serviceProfiles });

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer and external services of change
  notifyChanges({ timer: true, external: true, reload: true });
}

/**
 * Schedules a re-derive of generated service sections if the mutation affects the master section
 */
function maybeRegenerateServiceInstances(affectedIds: string[] | true) {
  if (!shouldRegenerateInstances(affectedIds)) {
    return;
  }
  setImmediate(async () => {
    try {
      await regenerateServiceInstances();
    } catch (error) {
      logger.error(LogOrigin.Server, `Failed regenerating service instances: ${error}`);
    }
  });
}

/**
 * Forces update in the store
 * Called when we make changes to the rundown object
 */
function updateRuntimeOnChange() {
  const timedEvents = getTimedEvents();
  const numEvents = timedEvents.length;
  const metadata = cache.getMetadata();

  // schedule an update for the end of the event loop
  setImmediate(() =>
    updateRundownData({
      numEvents,
      ...metadata,
    }),
  );
}

type NotifyChangesOptions = {
  timer?: boolean | string[]; // whether to notify the timer, could be a yes / no or an array of affected IDs
  external?: boolean; // whether to notify external services
  reload?: boolean; // major change, clients should consider refetching everything
};

/**
 * Notify services of changes in the rundown
 */
function notifyChanges(options: NotifyChangesOptions) {
  if (options.timer) {
    const playableEvents = getPlayableEvents();

    if (playableEvents.length === 0) {
      runtimeService.stop();
    } else {
      // notify timer service of changed events
      // timer can be true or an array of changed IDs
      const affected = Array.isArray(options.timer) ? options.timer : undefined;
      runtimeService.notifyOfChangedEvents(affected);
    }
  }

  if (options.external) {
    // advice socket subscribers of change
    const payload = {
      target: 'RUNDOWN',
      changes: Array.isArray(options.timer) ? options.timer : undefined,
      reload: options.reload,
      revision: cache.getMetadata().revision,
    };
    sendRefetch(payload);
  }
}

/**
 * Overrides the rundown with the given
 * @param rundown
 */
export async function initRundown(rundown: Readonly<OntimeRundown>, customFields: Readonly<CustomFields>) {
  await cache.init(rundown, customFields);

  // notify runtime that rundown has changed
  updateRuntimeOnChange();

  // notify timer of change
  notifyChanges({ timer: true, external: true, reload: true });
}
