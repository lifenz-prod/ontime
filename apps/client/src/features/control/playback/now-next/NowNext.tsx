import { useInfoPanel } from '../../../../common/hooks/useSocket';
import { cx, enDash } from '../../../../common/utils/styleUtils';

import style from './NowNext.module.scss';

/**
 * What is running and what comes next, for the timer control page on its own.
 *
 * In the editor the rundown sits beside these controls, so the buttons always have
 * a visible subject. Opened on its own -- which is how this page gets used on a
 * phone -- there is nothing on screen saying what Next would start, which is a poor
 * thing to be unsure of with a thumb over the button.
 */
export default function NowNext() {
  const { eventNow, eventNext } = useInfoPanel();

  return (
    <div className={style.nowNext}>
      <Heading label='Now' cue={eventNow?.cue} title={eventNow?.title} accent />
      <Heading label='Next' cue={eventNext?.cue} title={eventNext?.title} />
    </div>
  );
}

interface HeadingProps {
  label: string;
  /** undefined when there is no such event; an empty string when it is untitled */
  title?: string;
  cue?: string;
  accent?: boolean;
}

function Heading({ label, title, cue, accent }: HeadingProps) {
  return (
    <div className={cx([style.row, accent && style.accent])}>
      <span className={style.label}>{label}</span>
      {title === undefined ? (
        <span className={style.empty}>{enDash}</span>
      ) : (
        <span className={style.title}>
          {cue && <span className={style.cue}>{cue}</span>}
          {title || 'Untitled'}
        </span>
      )}
    </div>
  );
}
