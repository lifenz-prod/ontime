import { Fragment, useState } from 'react';
import { IoChevronDown, IoChevronForward } from 'react-icons/io5';

import { type Morning, clockLabel, leftOutReason, lengthLabel, morningGroup } from './pcoMorningUtils';

import style from './PcoImport.module.scss';

interface PcoMorningProps {
  morning: Morning;
}

/**
 * The morning, read-only: time, title, length, in the order it runs.
 *
 * Nothing here is a control. Somebody importing this Sunday is checking that the
 * list looks like the service they are about to run, and every control on the page
 * was an invitation to change next week while trying to answer that question.
 */
export default function PcoMorning({ morning }: PcoMorningProps) {
  const [showLeftOut, setShowLeftOut] = useState(false);

  if (morning.rows.length === 0) {
    return <div className={style.empty}>This plan has nothing to import.</div>;
  }

  /**
   * The headings separate the production run from the run sheet. A rehearsal day is
   * all production run and nothing else, and a heading over the whole list labels
   * nothing -- so they appear only where there is a line to draw.
   */
  const showGroups = new Set(morning.rows.map((row) => morningGroup(row.item))).size > 1;

  return (
    <>
      <ol className={style.morning}>
        {morning.rows.map(({ item, children }, index) => {
          const group = morningGroup(item);
          const previous = morning.rows[index - 1];
          const opensGroup = showGroups && (!previous || morningGroup(previous.item) !== group);

          return (
            <Fragment key={item.id}>
              {opensGroup && <li className={style.cueGroup}>{group}</li>}
              <li className={style.cue} data-block={item.disposition === 'block'}>
                <span className={style.cueTime}>{item.startsAt === null ? '' : clockLabel(item.startsAt)}</span>
                <span className={style.cueBody}>
                  <span className={style.cueLine}>
                    <span className={style.cueTitle}>{item.title || 'Untitled'}</span>
                    {item.source === 'lead-in' && <span className={style.badge}>lead-in</span>}
                    {item.alongside && item.source === 'rehearsal' && (
                      <span className={style.muted}> · alongside {item.alongside}</span>
                    )}
                  </span>
                  {children.length > 0 && (
                    <span className={style.cueChildren}>
                      includes {children.map((child) => child.title || 'Untitled').join(' · ')}
                    </span>
                  )}
                </span>
                <span className={style.cueLength}>{lengthLabel(item.duration)}</span>
              </li>
            </Fragment>
          );
        })}
      </ol>

      {/* behind a disclosure, because a row that produces nothing is the page's
          least interesting fact and listing it inline read as duplication */}
      {morning.leftOut.length > 0 && (
        <div className={style.leftOut}>
          <button type='button' className={style.disclosure} onClick={() => setShowLeftOut((shown) => !shown)}>
            {showLeftOut ? <IoChevronDown /> : <IoChevronForward />}
            {morning.leftOut.length === 1
              ? '1 row of the run sheet is not imported'
              : `${morning.leftOut.length} rows of the run sheet are not imported`}
          </button>
          {showLeftOut && (
            <ul className={style.leftOutList}>
              {morning.leftOut.map((item) => (
                <li key={item.id}>
                  <span className={style.itemTitle}>{item.title || 'Untitled'}</span>
                  <span className={style.muted}> · {leftOutReason(item)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
