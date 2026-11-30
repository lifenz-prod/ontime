import { useRef } from 'react';
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  Button,
} from '@chakra-ui/react';

import { listOf } from './pcoMorningUtils';

import style from './PcoImport.module.scss';

const countLabel = (count: number): string => `${count} ${count === 1 ? 'entry' : 'entries'}`;

interface PcoImportConfirmProps {
  isOpen: boolean;
  /** how the plan is named on the page, so the dialog names the same thing */
  planLabel: string;
  /** counted the way the page and the result both count, which is in entries */
  entryCount: number;
  /** a rehearsal day carries no service times, so the warning does not claim any */
  isRehearsal: boolean;
  /** the services the day holds, each of which is built from its own times */
  services: string[];
  isImporting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * The last word before the rundown is thrown away.
 *
 * The page said this at the top, in a subtitle that is several screens behind you
 * by the time you reach the button. A warning that is only readable before you
 * have any reason to read it is not a warning.
 */
export default function PcoImportConfirm({
  isOpen,
  planLabel,
  entryCount,
  isRehearsal,
  services,
  isImporting,
  onCancel,
  onConfirm,
}: PcoImportConfirmProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  return (
    <AlertDialog variant='ontime' isOpen={isOpen} leastDestructiveRef={cancelRef} onClose={onCancel}>
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize='lg' fontWeight='bold'>
            Replace the rundown?
          </AlertDialogHeader>
          <AlertDialogBody>
            <p>
              The rundown on this computer is deleted and rebuilt from {planLabel}.{' '}
              {isRehearsal && `The rehearsal replaces whatever is loaded — ${countLabel(entryCount)}.`}
              {!isRehearsal &&
                (services.length > 1
                  ? `${listOf(services)} are built, each from its own times in Planning Center.`
                  : `The service and the morning above it — ${countLabel(entryCount)}.`)}
            </p>
            <p className={style.dialogWarning}>Nothing of the current rundown is kept, and this cannot be undone.</p>
          </AlertDialogBody>
          <AlertDialogFooter>
            <Button ref={cancelRef} onClick={onCancel} variant='ontime-ghosted-white' isDisabled={isImporting}>
              Cancel
            </Button>
            <Button variant='ontime-filled' onClick={onConfirm} isLoading={isImporting} ml={4}>
              Replace the rundown
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}
