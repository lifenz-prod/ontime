import { DatabaseModel } from 'ontime-types';

/**
 * Merges a partial ontime project into a given ontime project
 */
export function safeMerge(existing: DatabaseModel, newData: Partial<DatabaseModel>): DatabaseModel {
  const {
    rundown = existing.rundown,
    project = {},
    settings = {},
    viewSettings = {},
    urlPresets = existing.urlPresets,
    customFields = existing.customFields,
    automation = existing.automation,
    qlab = existing.qlab,
    mitti = existing.mitti,
    ableton = existing.ableton,
    timecode = existing.timecode,
    serviceProfiles = existing.serviceProfiles,
    pcoPlan = existing.pcoPlan,
  } = newData;

  return {
    ...existing,
    rundown,
    project: { ...existing.project, ...project },
    settings: { ...existing.settings, ...settings },
    viewSettings: { ...existing.viewSettings, ...viewSettings },
    urlPresets: urlPresets ?? existing.urlPresets,
    customFields: customFields ?? existing.customFields,
    automation: { ...existing.automation, ...automation },
    qlab: { ...existing.qlab, ...qlab },
    mitti: { ...existing.mitti, ...mitti },
    ableton: { ...existing.ableton, ...ableton },
    timecode: { ...existing.timecode, ...timecode },
    serviceProfiles: serviceProfiles ?? existing.serviceProfiles,
    // null is a value here -- it says the rundown no longer comes from a plan
    pcoPlan: pcoPlan === undefined ? existing.pcoPlan : pcoPlan,
  };
}
