import { useMemo } from 'react';

export type SettingsOption = {
  id: string;
  label: string;
  secondary?: Readonly<SettingsOption[]>;
  split?: boolean;
  highlight?: string;
  /** a route to go to instead of a panel to show: the entry leaves settings behind */
  to?: string;
};

const staticOptions = [
  {
    id: 'project',
    label: 'Project',
    secondary: [
      { id: 'project__create', label: 'Create...' },
      { id: 'project__data', label: 'Project data' },
      { id: 'project__manage', label: 'Manage projects' },
    ],
  },
  {
    id: 'general',
    label: 'App Settings',
    secondary: [
      { id: 'general__settings', label: 'General settings' },
      { id: 'general__editor', label: 'Editor settings' },
      { id: 'general__view', label: 'View settings' },
    ],
  },
  {
    id: 'feature_settings',
    label: 'Feature Settings',
    secondary: [
      { id: 'feature_settings__custom', label: 'Custom fields' },
      { id: 'feature_settings__urlpresets', label: 'URL Presets' },
      { id: 'feature_settings__report', label: 'Report' },
    ],
  },
  {
    id: 'sources',
    label: 'Import',
    secondary: [
      { id: 'sources__gsheet_import', label: 'Import from Google Sheet' },
      { id: 'sources__xlsx', label: 'Import spreadsheet' },
    ],
    split: true,
  },
  {
    id: 'automation',
    label: 'Automation',
    secondary: [
      { id: 'automation__settings', label: 'Automation settings' },
      { id: 'automation__automations', label: 'Manage automations' },
      { id: 'automation__triggers', label: 'Manage triggers' },
    ],
  },
  {
    /**
     * The only entry here that leaves settings. Picking a plan is an operator's
     * job, done against a run sheet minutes before a service, so it has a page of
     * its own -- but this menu is where people look for anything Planning Center,
     * and the page is otherwise a room with one door.
     */
    id: 'pco_import',
    label: 'Planning Center Import',
    to: '/pco-import',
  },
  {
    id: 'pco',
    label: 'Planning Center Settings',
    secondary: [
      { id: 'pco__import', label: 'Import from Planning Center' },
      { id: 'pco__defaults', label: 'Import defaults' },
    ],
  },
  {
    id: 'qlab',
    label: 'QLab',
    secondary: [
      { id: 'qlab__settings', label: 'QLab settings' },
    ],
  },
  {
    id: 'mitti',
    label: 'Mitti',
    secondary: [
      { id: 'mitti__settings', label: 'Mitti settings' },
    ],
  },
  {
    id: 'ableton',
    label: 'Ableton',
    secondary: [
      { id: 'ableton__settings', label: 'Ableton settings' },
    ],
  },
  {
    id: 'timecode',
    label: 'Timecode',
    secondary: [
      { id: 'timecode__settings', label: 'Timecode settings' },
    ],
  },
  {
    id: 'service_profiles',
    label: 'Service Profiles',
    secondary: [
      { id: 'service_profiles__settings', label: 'Manage profiles' },
    ],
  },
  {
    id: 'network',
    label: 'Network',
    split: true,
    secondary: [
      {
        id: 'network__link',
        label: 'Share link',
      },
      {
        id: 'network__log',
        label: 'Event log',
      },
      {
        id: 'network__clients',
        label: 'Manage clients',
      },
    ],
  },
  {
    id: 'about',
    label: 'About',
    split: true,
  },
  {
    id: 'shutdown',
    label: 'Shutdown',
    split: true,
  },
] as const;

export type SettingsOptionId = (typeof staticOptions)[number]['id'];

export function useAppSettingsMenu() {
  const options: Readonly<SettingsOption[]> = useMemo(
    () => staticOptions.map((option) => ({ ...option })),
    [],
  );

  return { options };
}
