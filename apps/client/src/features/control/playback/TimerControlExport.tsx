import { memo } from 'react';

import ErrorBoundary from '../../../common/components/error-boundary/ErrorBoundary';
import { handleLinks } from '../../../common/utils/linkUtils';
import { Corner } from '../../editors/editor-utils/EditorUtils';

import NowNext from './now-next/NowNext';
import PlaybackControl from './PlaybackControl';

import style from '../../editors/Editor.module.scss';

const TimerControlExport = () => {
  const isExtracted = window.location.pathname.includes('/timercontrol');
  return (
    <div className={style.playback} data-testid='panel-timer-control'>
      {!isExtracted && <Corner onClick={(event) => handleLinks(event, 'timercontrol')} />}
      <div className={style.content}>
        <ErrorBoundary>
          {/* only on the page by itself: in the editor the rundown already says this */}
          {isExtracted && <NowNext />}
          <PlaybackControl />
        </ErrorBoundary>
      </div>
    </div>
  );
};

export default memo(TimerControlExport);
