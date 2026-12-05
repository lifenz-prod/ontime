import type { EndAction, EventCustomFields, MaybeString, TimerType, TimeStrategy, Trigger } from '../../index.js';

export enum SupportedEvent {
  Event = 'event',
  Delay = 'delay',
  Block = 'block',
}

export type OntimeBaseEvent = {
  type: SupportedEvent;
  id: string;
  /** ServiceProfile id this entry was generated for; absent on rehearsal and master-section entries */
  generatedFor?: string;
  /** Id of the master entry this generated entry was cloned from */
  mirrorOf?: string;
  /** Generated entry edited by hand: kept as-is instead of being re-cloned from the master */
  deviated?: boolean;
  /**
   * What in the imported source this entry was made from, as `<source>:<kind>:<id>` --
   * `pco:item:9912` for a Planning Center run sheet item, `pco:time:4471` for one of
   * its plan times. Unique within a service section, which is what lets a later read
   * of the same plan find the entry again and correct its times without touching
   * anything the rundown has made of it. Absent on an entry somebody added by hand.
   */
  importedFrom?: string;
};

export type OntimeDelay = OntimeBaseEvent & {
  type: SupportedEvent.Delay;
  duration: number;
};

export type OntimeBlock = OntimeBaseEvent & {
  type: SupportedEvent.Block;
  title: string;
};

export type OntimeEvent = OntimeBaseEvent & {
  type: SupportedEvent.Event;
  cue: string;
  title: string;
  note: string;
  endAction: EndAction;
  timerType: TimerType;
  countToEnd: boolean;
  showAsAuxTimer: boolean;
  hideTimer: boolean;
  linkStart: MaybeString; // ID of event to link to
  timeStrategy: TimeStrategy;
  timeStart: number;
  timeEnd: number;
  duration: number;
  isPublic: boolean;
  skip: boolean;
  colour: string;
  revision: number;
  delay: number; // calculated at runtime
  dayOffset: number; // calculated at runtime
  gap: number; // calculated at runtime
  timeWarning: number;
  timeDanger: number;
  custom: EventCustomFields;
  triggers?: Trigger[];
};

export type PlayableEvent = OntimeEvent & { skip: false };
export type TimeField = 'timeStart' | 'timeEnd' | 'duration';
