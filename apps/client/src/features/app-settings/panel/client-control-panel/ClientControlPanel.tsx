import { Button, useDisclosure } from '@chakra-ui/react';

import { RenameClientModal } from '../../../../common/components/client-modal/RenameClientModal';
import { useClientStore } from '../../../../common/stores/clientStore';
import * as Panel from '../../panel-utils/PanelUtils';

import ClientList from './ClientList';

export default function ClientControlPanel() {
  return (
    <>
      <ThisClient />
      <Panel.Section>
        <Panel.Card>
          <Panel.SubHeader>Manage clients</Panel.SubHeader>
          <Panel.Divider />
          <ClientList />
        </Panel.Card>
      </Panel.Section>
    </>
  );
}

/**
 * Renaming the browser this page is open in, kept beside the list of clients,
 * which is where the others are renamed.
 */
function ThisClient() {
  const id = useClientStore((store) => store.id);
  const name = useClientStore((store) => store.name);
  const { isOpen, onOpen, onClose } = useDisclosure();

  return (
    <Panel.Section>
      {/* mounted only while open, so the field starts from the name as it is now */}
      {isOpen && <RenameClientModal id={id} name={name} isOpen={isOpen} onClose={onClose} />}
      <Panel.Card>
        <Panel.SubHeader>
          This client
          <Panel.InlineElements>
            <Button variant='ontime-subtle' size='sm' onClick={onOpen}>
              Rename Client
            </Button>
          </Panel.InlineElements>
        </Panel.SubHeader>
        <Panel.Divider />
        <Panel.Paragraph>
          This browser is listed as <strong>{name ?? id}</strong> among the clients below.
        </Panel.Paragraph>
      </Panel.Card>
    </Panel.Section>
  );
}
