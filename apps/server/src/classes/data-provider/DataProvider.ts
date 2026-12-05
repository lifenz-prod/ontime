import {
  ProjectData,
  OntimeRundown,
  ViewSettings,
  DatabaseModel,
  Settings,
  CustomFields,
  URLPreset,
  AbletonSettings,
  AutomationSettings,
  MittiSettings,
  PcoPlanLink,
  QlabSettings,
  ServiceProfiles,
  TimecodeSettings,
} from 'ontime-types';

import type { Low } from 'lowdb';
import { JSONFilePreset } from 'lowdb/node';

import { isPath } from '../../utils/fileManagement.js';
import { shouldCrashDev } from '../../utils/development.js';
import { isTest } from '../../externals.js';

import { safeMerge } from './DataProvider.utils.js';

type ReadonlyPromise<T> = Promise<Readonly<T>>;

let db = {} as Low<DatabaseModel>;

export async function initPersistence(filePath: string, fallbackData: DatabaseModel) {
  // eslint-disable-next-line no-unused-labels -- dev code path
  DEV: shouldCrashDev(!isPath(filePath), 'initPersistence should be called with a path');
  const newDb = await JSONFilePreset<DatabaseModel>(filePath, fallbackData);

  // Read the database to initialize it
  newDb.data = fallbackData;
  await newDb.write();
  await newDb.read();

  db = newDb;
}

export function getDataProvider() {
  if (db === null) throw new Error('Database not initialized');

  return {
    getData,
    setProjectData,
    getProjectData,
    setCustomFields,
    getCustomFields,
    setRundown,
    getSettings,
    setSettings,
    getUrlPresets,
    setUrlPresets,
    getViewSettings,
    setViewSettings,
    getAutomation,
    setAutomation,
    getQlab,
    setQlab,
    getMitti,
    setMitti,
    getAbleton,
    setAbleton,
    getTimecode,
    setTimecode,
    getServiceProfiles,
    setServiceProfiles,
    getPcoPlan,
    setPcoPlan,
    getRundown,
    mergeIntoData,
  };
}

function getData(): Readonly<DatabaseModel> {
  return db.data;
}

async function setProjectData(newData: Partial<ProjectData>): ReadonlyPromise<ProjectData> {
  db.data.project = { ...db.data.project, ...newData };
  await persist();
  return db.data.project;
}

function getProjectData(): Readonly<ProjectData> {
  return db.data.project;
}

async function setCustomFields(newData: CustomFields): ReadonlyPromise<CustomFields> {
  db.data.customFields = { ...newData };
  await persist();
  return db.data.customFields;
}

function getCustomFields(): Readonly<CustomFields> {
  return db.data.customFields;
}

async function setRundown(newData: OntimeRundown): ReadonlyPromise<OntimeRundown> {
  db.data.rundown = newData;
  await persist();
  return db.data.rundown;
}

function getSettings(): Readonly<Settings> {
  return db.data.settings;
}

async function setSettings(newData: Settings): ReadonlyPromise<Settings> {
  db.data.settings = { ...newData };
  await persist();
  return db.data.settings;
}

function getUrlPresets(): Readonly<URLPreset[]> {
  return db.data.urlPresets;
}

async function setUrlPresets(newData: URLPreset[]): ReadonlyPromise<URLPreset[]> {
  db.data.urlPresets = newData;
  await persist();
  return db.data.urlPresets;
}

function getViewSettings(): Readonly<ViewSettings> {
  return db.data.viewSettings;
}

async function setViewSettings(newData: ViewSettings): ReadonlyPromise<ViewSettings> {
  db.data.viewSettings = { ...newData };
  await persist();
  return db.data.viewSettings;
}

function getAutomation(): Readonly<AutomationSettings> {
  return db.data.automation;
}

async function setAutomation(newData: AutomationSettings): ReadonlyPromise<AutomationSettings> {
  db.data.automation = { ...newData };
  await persist();
  return db.data.automation;
}

function getQlab(): Readonly<QlabSettings> {
  return db.data.qlab;
}

async function setQlab(newData: QlabSettings): ReadonlyPromise<QlabSettings> {
  db.data.qlab = { ...newData };
  await persist();
  return db.data.qlab;
}

function getMitti(): Readonly<MittiSettings> {
  return db.data.mitti;
}

async function setMitti(newData: MittiSettings): ReadonlyPromise<MittiSettings> {
  db.data.mitti = { ...newData };
  await persist();
  return db.data.mitti;
}

function getAbleton(): Readonly<AbletonSettings> {
  return db.data.ableton;
}

async function setAbleton(newData: AbletonSettings): ReadonlyPromise<AbletonSettings> {
  db.data.ableton = { ...newData };
  await persist();
  return db.data.ableton;
}

function getTimecode(): Readonly<TimecodeSettings> {
  return db.data.timecode;
}

async function setTimecode(newData: TimecodeSettings): ReadonlyPromise<TimecodeSettings> {
  db.data.timecode = { ...newData };
  await persist();
  return db.data.timecode;
}

function getServiceProfiles(): Readonly<ServiceProfiles> {
  return db.data.serviceProfiles ?? { boundaryBlockId: null, services: [] };
}

async function setServiceProfiles(newData: ServiceProfiles): ReadonlyPromise<ServiceProfiles> {
  db.data.serviceProfiles = {
    boundaryBlockId: newData.boundaryBlockId,
    services: [...newData.services],
    mirrored: newData.mirrored !== false,
  };
  await persist();
  return db.data.serviceProfiles;
}

function getPcoPlan(): Readonly<PcoPlanLink> | null {
  return db.data.pcoPlan ?? null;
}

async function setPcoPlan(newData: PcoPlanLink | null): ReadonlyPromise<PcoPlanLink | null> {
  db.data.pcoPlan = newData === null ? null : { ...newData, times: { ...newData.times } };
  await persist();
  return db.data.pcoPlan;
}

function getRundown(): Readonly<OntimeRundown> {
  return db.data.rundown;
}

async function mergeIntoData(newData: Partial<DatabaseModel>): ReadonlyPromise<DatabaseModel> {
  const mergedData = safeMerge(db.data, newData);
  db.data.project = mergedData.project;
  db.data.settings = mergedData.settings;
  db.data.viewSettings = mergedData.viewSettings;
  db.data.automation = mergedData.automation;
  db.data.urlPresets = mergedData.urlPresets;
  db.data.customFields = mergedData.customFields;
  db.data.rundown = mergedData.rundown;
  db.data.qlab = mergedData.qlab;
  db.data.mitti = mergedData.mitti;
  db.data.ableton = mergedData.ableton;
  db.data.timecode = mergedData.timecode;
  db.data.serviceProfiles = mergedData.serviceProfiles;
  db.data.pcoPlan = mergedData.pcoPlan;

  await persist();
  return db.data;
}

/**
 * Handles persisting data to file
 */
async function persist() {
  if (isTest) return;
  await db.write();
}
