import { serverURL } from '../../externals';

// keys in tanstack store
export const APP_INFO = ['appinfo'];
export const APP_SETTINGS = ['appSettings'];
export const APP_VERSION = ['appVersion'];
export const AUTOMATION = ['automation'];
export const CUSTOM_FIELDS = ['customFields'];
export const PROJECT_DATA = ['project'];
export const PROJECT_LIST = ['projectList'];
export const RUNDOWN = ['rundown'];
export const RUNTIME = ['runtimeStore'];
export const SHEET_STATE = ['sheetState'];
export const URL_PRESETS = ['urlpresets'];
export const VIEW_SETTINGS = ['viewSettings'];
export const CLIENT_LIST = ['clientList'];
export const REPORT = ['report'];
export const PCO_STATUS = ['pcoStatus'];
export const PCO_SERVICE_TYPES = ['pcoServiceTypes'];
export const PCO_PLANS = ['pcoPlans'];
export const PCO_KNOWN_ITEMS = ['pcoKnownItems'];
export const PCO_PLAN_SHEET = ['pcoPlanSheet'];
export const PCO_RULES = ['pcoRules'];
export const PCO_PLAN_CHANGES = ['pcoPlanChanges'];
export const QLAB = ['qlab'];
export const MITTI = ['mitti'];
export const ABLETON = ['ableton'];
export const TIMECODE = ['timecode'];
export const TIMECODE_SETUPS = ['timecode', 'setups'];
export const SERVICE_PROFILES = ['serviceProfiles'];

// API URLs
export const apiEntryUrl = `${serverURL}/data`;

export const projectDataURL = `${serverURL}/project`;
export const rundownURL = `${serverURL}/events`;
export const ontimeURL = `${serverURL}/ontime`;

export const userAssetsPath = 'user';
export const cssOverridePath = 'styles/override.css';
export const overrideStylesURL = `${serverURL}/${userAssetsPath}/${cssOverridePath}`;
export const projectLogoPath = `${serverURL}/${userAssetsPath}/logo`;
