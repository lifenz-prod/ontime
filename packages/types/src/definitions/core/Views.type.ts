import type { CountdownSource } from './Countdown.type.js';

/**
 * How the cue screens introduce the item coming up: `next` reads "NEXT:",
 * `timer-to` reads "Timer to:", the wording our ProPresenter cue screen used
 */
export type CueNextLabel = 'next' | 'timer-to';

export type ViewSettings = {
  countdownSource: CountdownSource;
  cueNextLabel: CueNextLabel;
  dangerColor: string;
  endMessage: string;
  freezeEnd: boolean;
  normalColor: string;
  overrideStyles: boolean;
  warningColor: string;
};
