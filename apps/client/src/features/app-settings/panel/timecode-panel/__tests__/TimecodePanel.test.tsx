import { type Root, createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { ChakraProvider } from '@chakra-ui/react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { TimecodeSettings } from 'ontime-types';

import { TIMECODE } from '../../../../../common/api/constants';
import * as api from '../../../../../common/api/timecode';
import { timecodePlaceholderSettings } from '../../../../../common/hooks-query/useTimecodeSettings';
import { ontimeQueryClient } from '../../../../../common/queryClient';
import TimecodePanel from '../TimecodePanel';

vi.mock('../../../../../common/api/timecode');

const hour = 60 * 60 * 1000;
const makeTimers = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    name: `${prefix} ${i}`,
    from: (i + 1) * hour,
    zero: (i + 1) * hour + 60000,
  }));

describe('TimecodePanel', () => {
  let container: HTMLDivElement;
  let root: Root;
  let stored: TimecodeSettings;

  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

  const click = async (label: string, index = 0) => {
    const matches = [...container.querySelectorAll('button')].filter(
      (button) => button.getAttribute('aria-label') === label || button.textContent === label,
    );
    expect(matches[index]?.disabled).toBe(false);
    await act(async () => matches[index].click());
    await settle();
  };

  const type = async (target: string | HTMLInputElement, value: string) => {
    const input = typeof target === 'string' ? (container.querySelector(target) as HTMLInputElement) : target;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  };

  const names = () =>
    [...container.querySelectorAll<HTMLInputElement>('input[name$=".name"]')].map((input) => input.value);
  const lastSaved = () => vi.mocked(api.editTimecodeSettings).mock.lastCall?.[0] as TimecodeSettings;

  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    stored = { ...timecodePlaceholderSettings, timers: makeTimers(9, 'old') };
    vi.mocked(api.getTimecodeSettings).mockImplementation(async () => structuredClone(stored));
    vi.mocked(api.getTimecodeSetups).mockResolvedValue([]);
    vi.mocked(api.editTimecodeSettings).mockReset();
    vi.mocked(api.editTimecodeSettings).mockImplementation(async (settings) => {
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
            <TimecodePanel />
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

  it('does not bring deleted timers back, empty, on the save after', async () => {
    expect(names()).toHaveLength(9);
    for (let i = 0; i < 4; i++) await click('Delete timer');
    await click('Save');
    expect(lastSaved().timers).toHaveLength(5);

    await type('input[name="timers.0.name"]', 'Noel');
    await click('Save');
    expect(lastSaved().timers).toHaveLength(5);
    expect(lastSaved().timers[0].name).toBe('Noel');
  });

  it('keeps timers deleted when a shorter setup replaces an edited list', async () => {
    vi.mocked(api.getTimecodeSetups).mockResolvedValue([
      { id: 'setup', name: 'Carols', savedAt: 1, timers: makeTimers(5, 'carol') },
    ]);
    await act(async () => ontimeQueryClient.invalidateQueries());
    await settle();
    // an edited time, not only a name, is what used to bring the old rows back after saving
    const zero = container.querySelectorAll<HTMLInputElement>('input[placeholder="hh:mm:ss:ff"]')[13];
    await type(zero, '23:59:00:00');
    await act(async () => {
      zero.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    const select = container.querySelector('select[aria-label="Saved setups"]') as HTMLSelectElement;
    await act(async () => {
      select.value = 'setup';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click('Load');
    await click('Save');
    expect(names()).toHaveLength(5);

    await type('input[name="timers.0.name"]', 'Noel');
    await click('Save');
    expect(lastSaved().timers).toHaveLength(5);
    expect(lastSaved().timers.every((timer) => timer.from >= 0 && timer.zero > timer.from)).toBe(true);
  });

  it('keeps unsaved edits when the settings change elsewhere', async () => {
    await click('Delete timer', 8);
    await type('input[name="timers.0.name"]', 'Noel');
    await act(async () => {
      ontimeQueryClient.setQueryData(TIMECODE, { ...stored, timers: makeTimers(3, 'new') });
    });
    await settle();
    expect(names()).toHaveLength(8);
    expect(names()[0]).toBe('Noel');

    await click('Revert to saved');
    expect(names()).toEqual(['new 0', 'new 1', 'new 2']);
  });

  it('follows settings changed elsewhere when there is nothing unsaved', async () => {
    await act(async () => {
      ontimeQueryClient.setQueryData(TIMECODE, { ...stored, timers: makeTimers(3, 'new') });
    });
    await settle();
    expect(names()).toEqual(['new 0', 'new 1', 'new 2']);
  });
});
