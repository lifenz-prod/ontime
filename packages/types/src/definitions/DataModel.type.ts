import type {
  AbletonSettings,
  AutomationSettings,
  CustomFields,
  MittiSettings,
  OntimeRundown,
  PcoPlanLink,
  ProjectData,
  QlabSettings,
  ServiceProfiles,
  Settings,
  TimecodeSettings,
  URLPreset,
  ViewSettings,
} from '../index.js';

export type DatabaseModel = {
  rundown: OntimeRundown;
  project: ProjectData;
  settings: Settings;
  viewSettings: ViewSettings;
  urlPresets: URLPreset[];
  customFields: CustomFields;
  automation: AutomationSettings;
  qlab: QlabSettings;
  mitti: MittiSettings;
  ableton: AbletonSettings;
  timecode: TimecodeSettings;
  serviceProfiles: ServiceProfiles;
  /** the Planning Center plan this rundown was built from, null when it came from anywhere else */
  pcoPlan: PcoPlanLink | null;
};
