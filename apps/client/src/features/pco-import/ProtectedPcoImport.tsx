import { useCallback } from 'react';
import { IoApps, IoClose, IoSettingsOutline } from 'react-icons/io5';
import { IconButton, useDisclosure } from '@chakra-ui/react';
import { useHotkeys } from '@mantine/hooks';

import NavigationMenu from '../../common/components/navigation-menu/NavigationMenu';
import ProtectRoute from '../../common/components/protect-route/ProtectRoute';
import { useWindowTitle } from '../../common/hooks/useWindowTitle';
import AppSettings from '../app-settings/AppSettings';
import useAppSettingsNavigation from '../app-settings/useAppSettingsNavigation';
import { MobileEditorOverview } from '../overview/MobileOverview';

import PcoImport from './PcoImport';

import styles from '../editors/Editor.module.scss';

export default function ProtectedPcoImport() {
  return (
    <ProtectRoute permission='editor'>
      <PcoImportPage />
    </ProtectRoute>
  );
}

/**
 * The import page, in the editor's own frame.
 *
 * It used to be a page on its own with one way off it, a link back to the editor,
 * which made importing a thing you left the application to do. The frame is the
 * same one every editor wears: the menu reaches every other screen, settings opens
 * in place rather than somewhere else, and the overview above keeps saying whether
 * a show is running -- which is the one thing that decides whether the import at
 * the bottom of this page will be allowed to run at all.
 */
function PcoImportPage() {
  const { isOpen: isSettingsOpen, setLocation, close } = useAppSettingsNavigation();
  const { isOpen: isMenuOpen, onOpen, onClose } = useDisclosure();

  useWindowTitle('Import from Planning Center');

  const toggleSettings = useCallback(() => {
    if (isSettingsOpen) {
      close();
    } else {
      // the Planning Center tab, not the project one: it is what somebody leaves
      // this page for -- the credentials, the pinned service types, the defaults
      setLocation('pco');
    }
  }, [close, isSettingsOpen, setLocation]);

  useHotkeys([['mod + ,', toggleSettings]]);

  return (
    <div className={styles.mainContainer} data-testid='pco-import'>
      <NavigationMenu isOpen={isMenuOpen} onClose={onClose} />
      <MobileEditorOverview>
        <IconButton
          aria-label='Toggle navigation'
          variant='ontime-subtle-white'
          size='lg'
          icon={<IoApps />}
          onClick={onOpen}
        />
        <IconButton
          aria-label='Toggle settings'
          variant={isSettingsOpen ? 'ontime-subtle' : 'ontime-subtle-white'}
          size='lg'
          icon={isSettingsOpen ? <IoClose /> : <IoSettingsOutline />}
          onClick={toggleSettings}
        />
      </MobileEditorOverview>
      {isSettingsOpen ? <AppSettings /> : <PcoImport />}
    </div>
  );
}
