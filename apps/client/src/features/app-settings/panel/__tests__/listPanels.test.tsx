import type { ComponentType } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { MemoryRouter } from 'react-router-dom';
import { ChakraProvider } from '@chakra-ui/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { Mock } from 'vitest';

import * as ableton from '../../../../common/api/ableton';
import { ABLETON, MITTI, SERVICE_PROFILES } from '../../../../common/api/constants';
import * as mitti from '../../../../common/api/mitti';
import * as serviceProfiles from '../../../../common/api/serviceProfiles';
import { ontimeQueryClient } from '../../../../common/queryClient';
import AbletonPanel from '../ableton-panel/AbletonPanel';
import MittiPanel from '../mitti-panel/MittiPanel';
import ServiceProfilesPanel from '../service-profiles-panel/ServiceProfilesPanel';

vi.mock('../../../../common/api/ableton');
vi.mock('../../../../common/api/mitti');
vi.mock('../../../../common/api/serviceProfiles');
vi.mock('../../../../common/api/rundown');
vi.mock('../../../../common/api/viewSettings');

const connection = {
  enabled: true,
  host: '127.0.0.1',
  port: 11000,
  listenPort: 11001,
  warningThreshold: 30000,
  dangerThreshold: 10000,
  timeout: 5000,
};
const rows = <T,>(make: (i: number) => T) => [0, 1, 2].map(make);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the three panels save different shapes
type Stored = any;
type PanelCase = {
  name: string;
  Panel: ComponentType;
  queryKey: readonly string[];
  list: string;
  text: string;
  add: string;
  remove: (row: number) => string;
  revert: string;
  get: Mock;
  edit: Mock;
  saved: Stored;
};

const cases: PanelCase[] = [
  {
    name: 'Ableton',
    Panel: AbletonPanel,
    queryKey: ABLETON,
    list: 'timers',
    text: 'name',
    add: 'Add timer',
    remove: () => 'Delete timer',
    revert: 'Revert to saved',
    get: ableton.getAbletonSettings as Mock,
    edit: ableton.editAbletonSettings as Mock,
    saved: {
      ...connection,
      timers: rows((i) => ({ id: `t${i}`, name: `row ${i}`, track: 1, clip: i + 1, target: 60000 })),
    },
  },
  {
    name: 'Mitti',
    Panel: MittiPanel,
    queryKey: MITTI,
    list: 'relays',
    text: 'host',
    add: 'Add relay',
    remove: (row: number) => `Remove relay ${row + 1}`,
    revert: 'Revert to saved',
    get: mitti.getMittiSettings as Mock,
    edit: mitti.editMittiSettings as Mock,
    saved: { ...connection, relays: rows((i) => ({ host: `10.0.0.${i + 1}`, port: 5000 + i })) },
  },
  {
    name: 'Service profiles',
    Panel: ServiceProfilesPanel,
    queryKey: SERVICE_PROFILES,
    list: 'services',
    text: 'name',
    add: 'Add service',
    remove: () => 'Delete service',
    revert: 'Revert',
    get: serviceProfiles.getServiceProfiles as Mock,
    edit: serviceProfiles.editServiceProfiles as Mock,
    saved: {
      boundaryBlockId: null,
      mirrored: true,
      services: rows((i) => ({ id: `s${i}`, name: `row ${i}`, offset: i * 3600000 })),
    },
  },
];

describe.each(cases)('$name panel', ({ Panel, queryKey, list, text, add, remove, revert, get, edit, saved }) => {
  let container: HTMLDivElement;
  let root: Root;
  let stored: Stored;

  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  const click = async (label: string, last = false) => {
    const matches = [...container.querySelectorAll('button')].filter(
      (button) => button.getAttribute('aria-label') === label || button.textContent === label,
    );
    const button = matches[last ? matches.length - 1 : 0];
    expect(button?.disabled).toBe(false);
    await act(async () => button.click());
    await settle();
  };
  const inputs = () => [...container.querySelectorAll<HTMLInputElement>(`input[name^="${list}."][name$=".${text}"]`)];
  const values = () => inputs().map((input) => input.value);
  const type = async (row: number, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(inputs()[row], value);
      inputs()[row].dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  };
  const changeElsewhere = async () => {
    stored = { ...stored, [list]: stored[list].slice(2) };
    await act(async () => ontimeQueryClient.setQueryData(queryKey, structuredClone(stored)));
    await settle();
  };

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stored = structuredClone(saved);
    get.mockImplementation(async () => structuredClone(stored));
    edit.mockReset();
    edit.mockImplementation(async (settings: Stored) => {
      stored = JSON.parse(JSON.stringify(settings));
      return structuredClone(stored);
    });
    ontimeQueryClient.clear();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
    await act(async () =>
      root.render(
        <QueryClientProvider client={ontimeQueryClient}>
          <ChakraProvider>
            <MemoryRouter>
              <Panel />
            </MemoryRouter>
          </ChakraProvider>
        </QueryClientProvider>,
      ),
    );
    await settle();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('keeps deleted rows deleted after saving', async () => {
    const original = values();
    expect(original).toHaveLength(3);
    await click(add);
    await click(remove(3), true);
    await type(2, 'edited');
    await click('Save');
    expect(values()).toEqual([original[0], original[1], 'edited']);

    await click(remove(0));
    await click('Save');
    expect(values()).toEqual([original[1], 'edited']);
    // everything but the edited text goes back exactly as it was
    const [, second, third] = saved[list];
    expect(stored[list]).toEqual([second, { ...third, [text]: 'edited' }]);
  });

  it('keeps unsaved edits when the settings change elsewhere, and reverts to the new ones', async () => {
    const original = values();
    await type(0, 'edited');
    await changeElsewhere();
    expect(values()).toEqual(['edited', original[1], original[2]]);
    await click(revert);
    expect(values()).toEqual([original[2]]);
  });

  it('follows settings changed elsewhere when nothing is unsaved', async () => {
    const original = values();
    await changeElsewhere();
    expect(values()).toEqual([original[2]]);
  });
});
