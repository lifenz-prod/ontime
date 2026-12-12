/**
 * The app-facing half of the Planning Center connector.
 *
 * `PcoClient` knows how to talk to the API and `pcoRundownBuilder` knows how to
 * turn a plan into a rundown. This module is what the rest of the server sees: it
 * answers whether the connector is usable, lists the plans which can be recalled,
 * and builds one of them on demand.
 *
 * It is registered as a rundown source provider, so a plan is recalled through the
 * same `loadsource` command as a Google Sheet tab and lands in the project through
 * the same guarded path. See services/rundown-source-service.
 *
 * Credentials are read from the environment, never written to disk:
 *   PCO_APP_ID / PCO_SECRET   a Personal Access Token pair
 *   PCO_SERVICE_TYPE_ID       optional, pins the service type
 *   PCO_TIMEZONE              optional, overrides the timezone in pco-rules.json
 *
 * A `.env` in the Ontime data directory is read as well, because a packaged app has
 * no shell to export anything from. See `loadEnvFiles`.
 */

import {
  LogOrigin,
  type OntimeRundown,
  type MaybeString,
  type PcoCredentialSource,
  type PcoCredentialsRequest,
  type PcoImportRequest,
  type PcoImportResult,
  type PcoPlanChanges,
  type PcoPlanLink,
  type PcoPlanTimes,
  type PcoKnownItems,
  type PcoPlanSheet,
  type PcoPlanSummary,
  type PcoRules,
  type PcoServiceTypeSummary,
  type PcoTimeChange,
  type PcoStatus,
} from 'ontime-types';
import { getErrorMessage } from 'ontime-utils';

import { existsSync } from 'fs';
import { join, resolve } from 'path';

import dotenv from 'dotenv';

import { logger } from '../../classes/Logger.js';
import { publicDir } from '../../setup/index.js';
import { patchCurrentProject } from '../project-service/ProjectService.js';
import { getCustomFields } from '../rundown-service/rundownCache.js';
import { patchEvents } from '../rundown-service/RundownService.js';
import { getRundown } from '../rundown-service/rundownUtils.js';
import { getDataProvider } from '../../classes/data-provider/DataProvider.js';
import { getState } from '../../stores/runtimeState.js';
import { playbackBlocksRecall } from '../rundown-source-service/rundownSourceUtils.js';

import { PcoClient, PcoError, type PcoCredentials } from './PcoClient.js';
import { diffPlanTimes, keyRundown, planTimesOf } from './pcoPlanDiff.js';
import { previewPlanTimes } from './pcoPlanPreview.js';
import { clearStoredCredentials, readStoredCredentials, writeStoredCredentials } from './pcoCredentialsFile.js';
import type { PcoItem, PcoItemTime, PcoPlan, PcoPlanTime, PcoServiceType } from './pcoTypes.js';
import { ensurePcoRulesFile, readPcoRules } from './pcoRulesFile.js';
import {
  buildRundownFromPlan,
  groupPlanTimesByDay,
  scopeRulesToServiceType,
  serviceName,
  type PcoBuildResult,
} from './pcoRundownBuilder.js';
import {
  findPcoSourceByName,
  knownItemsFromPlans,
  planSheetItems,
  maskCredentialId,
  pcoSourceNames,
  pickPlanDay,
  planSourceName,
  planSummary,
  resolveServiceType,
} from './pcoSourceUtils.js';
import { localDateKey } from './pcoTime.js';
import { savePcoRules } from './pcoRulesFile.js';

/** how many upcoming plans the import tab lists per service type */
const PLANS_PER_SERVICE_TYPE = 8;

const missingCredentialsMessage =
  'Planning Center credentials are not set. Add PCO_APP_ID and PCO_SECRET from a Personal Access Token ' +
  'created at https://api.planningcenteronline.com/oauth/applications';

/**
 * The resolved service type, remembered so that listing plans does not re-read the
 * service type list on every refresh. Keyed by the configuration it was resolved
 * from, so editing pco-rules.json takes effect without a restart.
 */
let resolvedServiceType: { key: string; id: string; name: string } | null = null;

/**
 * The service type list, cached because it is the expensive call: this organisation
 * has 329 of them over four pages, and the settings panel wants the list to pick
 * from. They change about never.
 */
const SERVICE_TYPE_TTL = 10 * 60 * 1000;
let serviceTypeCache: { at: number; serviceTypes: PcoServiceType[] } | null = null;

/**
 * One plan's raw content, cached while somebody is working through it on the
 * import page.
 *
 * Reading a plan is three calls to Planning Center and the item list is paginated,
 * so it is the better part of a second. The page re-reads the sheet after every row
 * change -- it has to, since a rule can change what other rows say -- and without
 * this that is a second of a greyed out table for every switch flipped. The rules
 * are applied to the cached content instead, which is arithmetic.
 *
 * Short lived, because a plan being edited in Planning Center while it is open here
 * is a real thing. Saving rules deliberately does not drop it -- the rules changing
 * is exactly the case this exists for -- so the page's refresh is the way to go back
 * and re-read.
 */
const PLAN_CONTENT_TTL = 2 * 60 * 1000;
type CachedPlan = { at: number; plan: PcoPlan; planTimes: PcoPlanTime[]; items: PcoItem[]; itemTimes: PcoItemTime[] };
const planContentCache = new Map<string, CachedPlan>();

export type PcoConfig = {
  rules: PcoRules;
  credentials: PcoCredentials | null;
  /** where the credentials came from, null when there are none */
  credentialSource: PcoCredentialSource | null;
  /** id pinned through the environment, which wins over the rules file */
  pinnedServiceTypeId: MaybeString;
};

/**
 * Files the credentials may come from, in the order they are tried.
 *
 * `dotenv/config` in app.ts only covers the working directory, which is the server
 * folder in development and something arbitrary in a packaged app. Neither is where
 * anyone would put the file:
 *
 * - the Ontime data directory, next to pco-rules.json, is the one that matters for
 *   an installed copy. There is no shell to export a variable from.
 * - the repository root is where the file sits in development.
 *
 * dotenv does not overwrite a variable that is already set, so a real environment
 * variable still wins over both.
 */
function loadEnvFiles(): void {
  if (envFilesLoaded) {
    return;
  }
  envFilesLoaded = true;

  const candidates = [
    join(publicDir.root, '.env'),
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '../../.env'),
  ];

  for (const path of candidates) {
    if (existsSync(path)) {
      dotenv.config({ path });
    }
  }
}

let envFilesLoaded = false;

/**
 * Reads the environment and the rules file.
 * The timezone override is applied here so every caller sees the same rules.
 *
 * The rules file is written out as soon as credentials appear, so that whoever is
 * setting Planning Center up has a document to turn `enabled` on in. Without
 * credentials nothing is created: this runs on every source refresh, and a project
 * which has nothing to do with PCO should not collect its config file.
 */
export function getPcoConfig(): PcoConfig {
  loadEnvFiles();

  const timezone = process.env.PCO_TIMEZONE;
  const applicationId = process.env.PCO_APP_ID;
  const secret = process.env.PCO_SECRET;

  /**
   * Saved credentials win over the environment.
   *
   * The panel is the operator's tool: a token typed there and saved has to take
   * effect, and silently deferring to a stale variable somebody exported months ago
   * would look like the save had failed. The status reports which source is in use,
   * so the precedence is visible rather than a surprise.
   */
  const stored = readStoredCredentials();
  const fromEnvironment = applicationId && secret ? { applicationId, secret } : null;
  const credentials = stored ?? fromEnvironment;

  if (credentials) {
    ensurePcoRulesFile();
  }
  const rules = readPcoRules();

  return {
    rules: timezone ? { ...rules, timezone } : rules,
    credentials,
    credentialSource: credentials ? (stored ? 'stored' : 'environment') : null,
    pinnedServiceTypeId: process.env.PCO_SERVICE_TYPE_ID || null,
  };
}

export function hasPcoCredentials(): boolean {
  return getPcoConfig().credentials !== null;
}

/**
 * Whether the pinned service types should be offered as rundown sources.
 *
 * Both halves are deliberate: `enabled` is the decision to answer recalls, the
 * credentials are the ability to. Being on takes nothing away from the linked
 * sheet -- both providers are listed.
 */
export function isPcoEnabled(): boolean {
  const { rules, credentials } = getPcoConfig();
  return rules.enabled && credentials !== null;
}

/** The service type currently in use, once something has resolved it */
export function getResolvedServiceTypeId(): MaybeString {
  return resolvedServiceType?.id ?? null;
}

/** identifies the configuration a cached resolution came from */
function configKey(config: PcoConfig): string {
  return [
    config.pinnedServiceTypeId,
    config.rules.serviceTypeId,
    config.rules.serviceTypeName,
    config.rules.pinnedServiceTypes.map((pinned) => pinned.id).join(','),
  ].join('|');
}

/** today's date in the organisation's timezone, which is what "next plan" is relative to */
function todayFor(config: PcoConfig): string {
  return localDateKey(new Date().toISOString(), config.rules.timezone);
}

function getClient(config: PcoConfig): PcoClient {
  if (!config.credentials) {
    throw new PcoError(missingCredentialsMessage, 401);
  }
  return new PcoClient(config.credentials);
}

/**
 * Resolves the service type, reusing the cached answer while the configuration
 * behind it is unchanged.
 */
async function useServiceType(client: PcoClient, config: PcoConfig): Promise<{ id: string; name: string }> {
  const key = configKey(config);
  if (resolvedServiceType?.key === key) {
    return resolvedServiceType;
  }

  const serviceType = resolveServiceType(await listServiceTypesFor(client), {
    pinnedServiceTypeId: config.pinnedServiceTypeId,
    serviceTypeId: config.rules.serviceTypeId,
    serviceTypeName: config.rules.serviceTypeName,
    pinnedServiceTypes: config.rules.pinnedServiceTypes,
  });
  resolvedServiceType = { key, id: serviceType.id, name: serviceType.attributes.name };
  logger.info(LogOrigin.Server, `Planning Center service type ${serviceType.id} "${serviceType.attributes.name}"`);

  return resolvedServiceType;
}

/**
 * The recallable sources: the service day and the rehearsal day of each pinned
 * service type.
 *
 * Not one per plan. A button that says "Central AM" still means the right thing
 * next Sunday; a button holding a date is dead by Monday. Which plan a name
 * resolves to, and which of that plan's days, is decided at recall time, in
 * `fetchPcoSource`.
 */
export async function listPcoSources(): Promise<string[]> {
  return pcoSourceNames(getPcoConfig().rules.pinnedServiceTypes).map((source) => source.name);
}

/**
 * Builds the rundown for one plan.
 *
 * Custom fields are not returned: a plan carries no column mapping, so the ones
 * already in the project are kept. Divergence between the two service times is
 * reported to the log rather than silently flattened.
 */
export async function fetchPcoSource(
  name: string,
): Promise<Pick<PcoBuildResult, 'rundown' | 'serviceProfiles'> & { pcoPlan: PcoPlanLink }> {
  const config = getPcoConfig();
  const client = getClient(config);

  const source = findPcoSourceByName(config.rules.pinnedServiceTypes, name);
  if (!source) {
    throw new PcoError(
      `No Planning Center source named "${name}". ` +
        `Available: ${pcoSourceNames(config.rules.pinnedServiceTypes)
          .map((candidate) => candidate.name)
          .join(', ') || 'none'}`,
    );
  }
  const { pinned } = source;

  // the soonest plan from today, so a Sunday morning recall loads that morning
  const from = todayFor(config);
  const [plan] = await client.getPlansFrom(pinned.id, from, 1);

  if (!plan) {
    throw new PcoError(`"${pinned.name}" has no plan on or after ${from}`);
  }

  const [planTimes, content] = await Promise.all([
    client.getPlanTimes(pinned.id, plan.id),
    client.getPlanContent(pinned.id, plan.id),
  ]);

  /**
   * Which of the plan's days this source names: the soonest service, or the soonest
   * rehearsal, from the same day the plan itself was resolved against. A rehearsal
   * that is not in the plan at all is worth refusing rather than quietly recalling
   * the Sunday instead; a plan with no service day is left to the builder, which
   * falls back to the only day it has.
   */
  const days = groupPlanTimesByDay(planTimes, config.rules.timezone);
  const targetDay = pickPlanDay(days, source.day, from);
  if (source.day === 'rehearsal' && !targetDay) {
    throw new PcoError(
      `"${source.name}": the plan on ${planSourceName(plan)} carries no rehearsal day. ` +
        `It has times on ${days.map((day) => day.dateKey).join(', ') || 'no day at all'}.`,
    );
  }

  logger.info(
    LogOrigin.Server,
    `Planning Center "${source.name}" resolved to the ${source.day} on ` +
      `${targetDay?.label ?? planSourceName(plan)}`,
  );

  const result = buildRundownFromPlan({
    plan,
    planTimes,
    items: content.items,
    itemTimes: content.itemTimes,
    rules: config.rules,
    targetDate: targetDay?.dateKey,
    serviceTypeId: pinned.id,
  });

  logger.info(
    LogOrigin.Server,
    `Built ${result.rundown.length} entries from Planning Center plan ${plan.id} (${result.day.label})`,
  );
  for (const warning of result.warnings) {
    logger.warning(LogOrigin.Server, `Planning Center: ${warning}`);
  }

  return {
    rundown: result.rundown,
    serviceProfiles: result.serviceProfiles,
    pcoPlan: {
      serviceTypeId: pinned.id,
      planId: plan.id,
      targetDate: result.day.dateKey,
      importedAt: new Date().toISOString(),
      times: planTimesOf(result.rundown),
    },
  };
}

/** Drops the cached service type and service type list, so the next call re-reads */
export function resetPcoCache(): void {
  resolvedServiceType = null;
  serviceTypeCache = null;
}

/** drops a cached plan, so the next read goes back to Planning Center */
export function forgetPcoPlan(serviceTypeId: string, planId: string): void {
  planContentCache.delete(`${serviceTypeId}/${planId}`);
}

/* -------------------------------------------------------------------------- */
/* what the settings panel calls                                               */
/* -------------------------------------------------------------------------- */

/** The service type list, from cache when it is fresh */
async function listServiceTypesFor(client: PcoClient): Promise<PcoServiceType[]> {
  if (serviceTypeCache && Date.now() - serviceTypeCache.at < SERVICE_TYPE_TTL) {
    return serviceTypeCache.serviceTypes;
  }
  const serviceTypes = await client.getServiceTypes();
  serviceTypeCache = { at: Date.now(), serviceTypes };
  return serviceTypes;
}

/**
 * Every service type in the organisation, for the picker.
 * Sorted by name because PCO returns them in creation order, which is meaningless
 * once there are hundreds.
 */
export async function listPcoServiceTypes(): Promise<PcoServiceTypeSummary[]> {
  const config = getPcoConfig();
  const serviceTypes = await listServiceTypesFor(getClient(config));

  return serviceTypes
    .map((serviceType) => ({ id: serviceType.id, name: serviceType.attributes.name.trim() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Whether the connector is usable and what it is pointed at.
 *
 * Resolving the service type is a live call, so a failure here is the honest answer
 * to "is this working" rather than something to throw.
 */
export async function getPcoStatus(): Promise<PcoStatus> {
  const config = getPcoConfig();

  const status: PcoStatus = {
    hasCredentials: config.credentials !== null,
    credentialSource: config.credentialSource,
    applicationIdHint: config.credentials ? maskCredentialId(config.credentials.applicationId) : null,
    enabled: config.rules.enabled,
    connected: false,
    serviceTypeCount: null,
    serviceType: null,
    error: null,
  };

  if (!config.credentials) {
    return { ...status, error: missingCredentialsMessage };
  }

  const client = getClient(config);

  // reaching the API is the connection test; anything after it is configuration
  let serviceTypeCount: number;
  try {
    serviceTypeCount = (await listServiceTypesFor(client)).length;
  } catch (error) {
    return { ...status, error: getErrorMessage(error) };
  }

  const connected = { ...status, connected: true, serviceTypeCount };

  try {
    const serviceType = await useServiceType(client, config);
    return { ...connected, serviceType: { id: serviceType.id, name: serviceType.name.trim() } };
  } catch {
    // nothing chosen yet, or the choice no longer exists. The panel says so itself
    return connected;
  }
}

/**
 * Upcoming plans across the given service types, or across the pinned ones.
 *
 * Failures are per service type: a pinned type that has been archived should not
 * take the whole list down, so it is logged and skipped.
 */
export async function listPcoPlans(
  serviceTypeIds?: string[],
  perServiceType = PLANS_PER_SERVICE_TYPE,
): Promise<PcoPlanSummary[]> {
  const config = getPcoConfig();
  const client = getClient(config);

  const wanted = serviceTypeIds?.length ? serviceTypeIds : config.rules.pinnedServiceTypes.map((pinned) => pinned.id);

  if (wanted.length === 0) {
    return [];
  }

  const serviceTypes = await listServiceTypesFor(client);
  const summaries: PcoPlanSummary[] = [];

  const from = todayFor(config);

  for (const serviceTypeId of wanted) {
    const serviceType = serviceTypes.find((candidate) => candidate.id === serviceTypeId);
    if (!serviceType) {
      logger.warning(LogOrigin.Server, `Planning Center service type ${serviceTypeId} no longer exists`);
      continue;
    }

    try {
      const plans = await client.getPlansFrom(serviceTypeId, from, perServiceType);
      for (const plan of plans) {
        summaries.push(planSummary(plan, { id: serviceTypeId, name: serviceType.attributes.name }));
      }
    } catch (error) {
      logger.warning(
        LogOrigin.Server,
        `Could not read plans for "${serviceType.attributes.name.trim()}": ${getErrorMessage(error)}`,
      );
    }
  }

  // soonest first across every service type, so a Sunday's services sit together
  return summaries.sort((a, b) => a.date.localeCompare(b.date) || a.serviceTypeName.localeCompare(b.serviceTypeName));
}

/**
 * The distinct item titles a service type's run sheets use, with the rule that
 * currently claims each one.
 *
 * Sampling several plans rather than one is deliberate: a single week is missing
 * whatever did not happen that week, and the panel is for configuring the usual.
 */
export async function getPcoKnownItems(serviceTypeId?: string, plansToSample = 4): Promise<PcoKnownItems> {
  const config = getPcoConfig();
  const client = getClient(config);
  const serviceType = serviceTypeId
    ? (await listServiceTypesFor(client)).find((candidate) => candidate.id === serviceTypeId)
    : undefined;

  const resolved = serviceType
    ? { id: serviceType.id, name: serviceType.attributes.name.trim() }
    : await useServiceType(client, config);

  const plans = await client.getPlansFrom(resolved.id, todayFor(config), plansToSample);
  const contents: PcoItem[][] = [];

  for (const plan of plans) {
    try {
      const { items } = await client.getPlanContent(resolved.id, plan.id);
      contents.push(items);
    } catch (error) {
      logger.warning(LogOrigin.Server, `Could not read plan ${plan.id}: ${getErrorMessage(error)}`);
    }
  }

  return {
    serviceTypeId: resolved.id,
    serviceTypeName: resolved.name,
    plansSampled: contents.length,
    items: knownItemsFromPlans(contents, config.rules),
  };
}

/**
 * One plan's run sheet, resolved through the rules as the import will resolve it.
 *
 * This is what the import page lists. It reads a single named plan rather than
 * sampling the next few, because the person looking at it is about to import that
 * plan and wants to see the morning, not a summary of the mornings like it.
 */
export async function getPcoPlanSheet(
  serviceTypeId: string,
  planId: string,
  refresh = false,
  /** YYYY-MM-DD; a plan spans several days and each is a different morning */
  targetDate?: string,
): Promise<PcoPlanSheet> {
  if (refresh) {
    forgetPcoPlan(serviceTypeId, planId);
  }
  const config = getPcoConfig();
  const client = getClient(config);

  const serviceType = (await listServiceTypesFor(client)).find((candidate) => candidate.id === serviceTypeId);
  if (!serviceType) {
    throw new PcoError(`No Planning Center service type with id ${serviceTypeId}`);
  }

  const cacheKey = `${serviceTypeId}/${planId}`;
  const cached = planContentCache.get(cacheKey);
  let entry: CachedPlan;

  if (cached && Date.now() - cached.at < PLAN_CONTENT_TTL) {
    entry = cached;
  } else {
    const plan = await client.getPlan(serviceTypeId, planId);
    const [planTimes, content] = await Promise.all([
      client.getPlanTimes(serviceTypeId, plan.id),
      client.getPlanContent(serviceTypeId, plan.id),
    ]);
    entry = { at: Date.now(), plan, planTimes, items: content.items, itemTimes: content.itemTimes };
    planContentCache.set(cacheKey, entry);
  }

  const { plan, planTimes } = entry;

  /**
   * The day the rundown would be built for. It decides which rehearsal times are
   * listed -- a plan routinely carries a midweek one, and that morning is not the
   * one being imported.
   */
  const days = groupPlanTimesByDay(planTimes, config.rules.timezone);
  const buildDay =
    (targetDate ? days.find((day) => day.dateKey === targetDate) : undefined) ??
    days.find((day) => day.serviceTimes.length > 0);

  return {
    serviceTypeId,
    serviceTypeName: serviceType.attributes.name.trim(),
    planId: plan.id,
    planTitle: plan.attributes.title ?? '',
    dates: plan.attributes.dates ?? '',
    // a plan often carries a midweek rehearsal, which is a morning of its own
    availableDays: days.map((day) => ({
      dateKey: day.dateKey,
      label: day.label,
      hasServices: day.serviceTimes.length > 0,
      hasRehearsal: day.rehearsalTimes.length > 0,
    })),
    targetDate: buildDay?.dateKey ?? null,
    services: (buildDay?.serviceTimes ?? []).map((planTime, index) =>
      serviceName(planTime, index, scopeRulesToServiceType(config.rules, serviceTypeId)),
    ),
    items: planSheetItems(entry.items, config.rules, serviceTypeId, buildDay, entry.itemTimes),
  };
}

/**
 * Builds one plan and replaces the project's rundown with it.
 *
 * The same destructive operation as a recall or a sheet import, so it carries the
 * same refusal: not while a show is running.
 */
export async function importPcoPlan(request: PcoImportRequest): Promise<PcoImportResult> {
  const { playback } = getState().timer;
  if (playbackBlocksRecall(playback)) {
    throw new Error(`Refusing to import while playback is ${playback}, stop playback first`);
  }

  const config = getPcoConfig();
  const client = getClient(config);

  const plan = await client.getPlan(request.serviceTypeId, request.planId);
  const [planTimes, content] = await Promise.all([
    client.getPlanTimes(request.serviceTypeId, plan.id),
    client.getPlanContent(request.serviceTypeId, plan.id),
  ]);

  const result = buildRundownFromPlan({
    plan,
    planTimes,
    items: content.items,
    itemTimes: content.itemTimes,
    rules: config.rules,
    targetDate: request.targetDate,
    serviceTypeId: request.serviceTypeId,
  });

  // replaces the rundown, stops playback and regenerates the mirrored service
  await patchCurrentProject({
    rundown: result.rundown,
    customFields: getCustomFields(),
    serviceProfiles: result.serviceProfiles,
    // what the plan watch reads again to see whether the times have moved since
    pcoPlan: {
      serviceTypeId: request.serviceTypeId,
      planId: plan.id,
      targetDate: result.day.dateKey,
      importedAt: new Date().toISOString(),
      times: planTimesOf(result.rundown),
    },
  });

  logger.info(
    LogOrigin.Server,
    `Imported Planning Center plan ${plan.id} (${result.day.dateKey}) with ${result.rundown.length} entries`,
  );
  for (const warning of result.warnings) {
    logger.warning(LogOrigin.Server, `Planning Center: ${warning}`);
  }

  return {
    planId: plan.id,
    date: result.day.dateKey,
    entries: result.rundown.length,
    warnings: result.warnings,
  };
}

/**
 * Writes the rules and drops the caches the change could invalidate.
 * The whole object is written, because that is what the panel holds.
 */
export function setPcoRules(rules: PcoRules): PcoRules {
  savePcoRules(rules);
  resetPcoCache();
  return getPcoConfig().rules;
}

/**
 * Checks a token pair against Planning Center, then saves it.
 *
 * Verified before it is written on purpose: a typo in a token is invisible -- there
 * is nothing to look at afterwards to tell whether it was right -- and saving a bad
 * pair would leave the panel reporting credentials that cannot be used.
 * @throws when Planning Center rejects the pair, in which case nothing is written
 */
export async function setPcoCredentials(request: PcoCredentialsRequest): Promise<void> {
  const applicationId = request.applicationId.trim();
  const secret = request.secret.trim();

  if (!applicationId || !secret) {
    throw new PcoError('Both the application id and the secret are required', 400);
  }

  await new PcoClient({ applicationId, secret }).checkAuth();

  writeStoredCredentials({ applicationId, secret });
  resetPcoCache();
}

/**
 * Forgets the saved pair. Any pair in the environment takes over again, which the
 * status reports, so removing here does not necessarily leave the connector unusable.
 */
export function removePcoCredentials(): void {
  clearStoredCredentials();
  resetPcoCache();
}

/* -------------------------------------------------------------------------- */
/* watching the plan                                                           */
/* -------------------------------------------------------------------------- */

/**
 * How long a read of the watched plan is reused for.
 *
 * Every editor view asks on its own clock, and all of them want the same answer,
 * so the first to ask does the read and the rest are served from it. A plan read
 * is three requests against a budget of a hundred per twenty seconds.
 */
const planWatchInterval = 10_000;

let planWatch: { at: number; changes: PcoPlanChanges } | null = null;
let planWatchInFlight: Promise<PcoPlanChanges> | null = null;
/** what the held read found the plan saying, which accepting it makes the new yardstick */
let planTimesRead: PcoPlanTimes | null = null;

const notWatching: PcoPlanChanges = {
  watching: false,
  planId: null,
  checkedAt: null,
  times: [],
  moves: [],
  added: [],
  removed: [],
  skipped: 0,
  error: null,
};

/** Drops the held read, so the next ask goes back to Planning Center */
export function forgetPcoPlanChanges(): void {
  planWatch = null;
  planTimesRead = null;
}

/**
 * Leaves alone anything the running show has already reached.
 *
 * Correcting the entry that is loaded, or one above it, moves the ground under a
 * service in progress. What is still ahead is fair game.
 */
function holdBackPassed(
  rundown: OntimeRundown,
  times: PcoTimeChange[],
): { times: PcoTimeChange[]; passed: Set<string> } {
  const { eventNow } = getState();
  const positions = new Map(rundown.map((entry, index) => [entry.id, index]));
  const loadedAt = eventNow ? positions.get(eventNow.id) : undefined;

  if (loadedAt === undefined) {
    return { times, passed: new Set() };
  }

  const ahead: PcoTimeChange[] = [];
  const passed = new Set<string>();
  for (const change of times) {
    const at = positions.get(change.id);
    if (at !== undefined && at <= loadedAt) {
      passed.add(change.id);
    } else {
      ahead.push(change);
    }
  }
  return { times: ahead, passed };
}

/**
 * The plan as it was just read, except where the running show held a change back.
 *
 * Those entries keep the yardstick they had, so the change is offered again once
 * the show is no longer standing on them rather than quietly lost.
 */
function nextBaseline(
  rundown: OntimeRundown,
  read: PcoPlanTimes,
  was: PcoPlanTimes,
  passed: Set<string>,
): PcoPlanTimes {
  if (passed.size === 0) {
    return read;
  }

  const times = { ...read };
  for (const [key, entry] of keyRundown(rundown)) {
    if (passed.has(entry.id) && was[key]) {
      times[key] = was[key];
    }
  }
  return times;
}

/** Reads the watched plan and compares it against the rundown in the project */
async function readPlanChanges(link: PcoPlanLink): Promise<PcoPlanChanges> {
  try {
    const config = getPcoConfig();
    const client = getClient(config);

    const plan = await client.getPlan(link.serviceTypeId, link.planId);
    const [planTimes, content] = await Promise.all([
      client.getPlanTimes(link.serviceTypeId, plan.id),
      client.getPlanContent(link.serviceTypeId, plan.id),
    ]);

    const result = buildRundownFromPlan({
      plan,
      planTimes,
      items: content.items,
      itemTimes: content.itemTimes,
      rules: config.rules,
      targetDate: link.targetDate,
      serviceTypeId: link.serviceTypeId,
    });

    const current = getRundown();
    const diff = diffPlanTimes(current, result.rundown, link.times);
    const { times, passed } = holdBackPassed(current, diff.times);
    // held so that accepting the banner does not have to read the plan a second time
    planTimesRead = nextBaseline(current, planTimesOf(result.rundown), link.times, passed);

    const changes: PcoPlanChanges = {
      watching: true,
      planId: link.planId,
      checkedAt: new Date().toISOString(),
      times,
      moves: previewPlanTimes(current, times),
      added: diff.added,
      removed: diff.removed,
      skipped: passed.size,
      error: null,
    };
    planWatch = { at: Date.now(), changes };
    return changes;
  } catch (error) {
    // a failed read is held for the same interval, so a broken token is not retried every tick
    const changes: PcoPlanChanges = {
      watching: true,
      planId: link.planId,
      checkedAt: planWatch?.changes.checkedAt ?? null,
      times: [],
      moves: [],
      added: [],
      removed: [],
      skipped: 0,
      error: getErrorMessage(error),
    };
    planWatch = { at: Date.now(), changes };
    return changes;
  }
}

/**
 * What the plan this rundown came from says now.
 *
 * Answers without touching Planning Center when the project has no plan link, when
 * the connector is switched off, or when a read from the last few seconds still stands.
 */
export async function getPcoPlanChanges(): Promise<PcoPlanChanges> {
  const link = getDataProvider().getPcoPlan();
  if (!link || !isPcoEnabled()) {
    forgetPcoPlanChanges();
    return notWatching;
  }

  if (planWatch && planWatch.changes.planId === link.planId && Date.now() - planWatch.at < planWatchInterval) {
    return planWatch.changes;
  }

  if (!planWatchInFlight) {
    planWatchInFlight = readPlanChanges(link);
    planWatchInFlight.finally(() => {
      planWatchInFlight = null;
    });
  }
  return planWatchInFlight;
}

/**
 * Corrects the rundown's times to the plan's, and nothing else.
 *
 * The patches are the ones a fresh comparison produces rather than ones a client
 * sent, so what lands is what the plan says at the moment the button is pressed.
 */
export async function applyPcoPlanTimes(): Promise<{ applied: number; skipped: number }> {
  const changes = await getPcoPlanChanges();

  if (!changes.watching) {
    throw new PcoError('This rundown was not imported from a Planning Center plan', 409);
  }
  if (changes.error) {
    throw new PcoError(changes.error);
  }
  if (changes.times.length > 0) {
    await patchEvents(
      changes.times.map(({ id, to }) => ({
        // all three, so the entry's own time strategy decides which two it keeps
        id,
        patch: { timeStart: to.timeStart, timeEnd: to.timeEnd, duration: to.duration },
      })),
    );
  }

  /**
   * The plan as this read found it becomes the yardstick, so what was just accepted
   * is not offered again. Items the read could only report move with it too -- the
   * operator has seen them and answered -- but changes the running show held back
   * keep their old yardstick and come round again once it has moved on.
   */
  const link = getDataProvider().getPcoPlan();
  if (link && planTimesRead) {
    await getDataProvider().setPcoPlan({ ...link, times: planTimesRead });
  }
  forgetPcoPlanChanges();

  if (changes.times.length === 0) {
    return { applied: 0, skipped: changes.skipped };
  }

  logger.info(
    LogOrigin.Server,
    `Planning Center: corrected ${changes.times.length} entr${changes.times.length === 1 ? 'y' : 'ies'} to the plan` +
      (changes.skipped > 0 ? `, leaving ${changes.skipped} the show has passed` : ''),
  );

  return { applied: changes.times.length, skipped: changes.skipped };
}
