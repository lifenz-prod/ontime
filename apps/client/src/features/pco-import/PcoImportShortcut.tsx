import { IoCalendarOutline } from 'react-icons/io5';
import { Link } from 'react-router-dom';
import { IconButton, Tooltip } from '@chakra-ui/react';

import { usePcoStatus } from '../../common/hooks-query/usePco';
import { tooltipDelayMid } from '../../ontimeConfig';

/**
 * The way to the import page from the editor's own bar.
 *
 * Importing a plan is the first thing done on a Sunday and the last thing the
 * editor offers: it lived two levels inside app settings, on the Planning Center
 * tab, which is a reasonable place to keep a connection and a poor one to keep a
 * task. This is the same button the sheet import has beside it.
 *
 * Nothing is drawn where Planning Center has no credentials, since the page would
 * then have nothing to offer but the message saying so.
 */
export default function PcoImportShortcut() {
  const { data: status } = usePcoStatus();

  if (!status?.hasCredentials) {
    return null;
  }

  return (
    <Tooltip label='Import from Planning Center' openDelay={tooltipDelayMid}>
      <IconButton
        as={Link}
        to='/pco-import'
        aria-label='Import from Planning Center'
        variant='ontime-subtle-white'
        size='lg'
        icon={<IoCalendarOutline />}
      />
    </Tooltip>
  );
}
