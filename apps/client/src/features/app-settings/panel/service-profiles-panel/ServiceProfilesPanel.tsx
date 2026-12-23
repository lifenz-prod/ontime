import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { IoAdd, IoTrash } from 'react-icons/io5';
import { Button, IconButton, Input, Select, Switch } from '@chakra-ui/react';
import { isOntimeBlock, ServiceProfiles } from 'ontime-types';
import { generateId } from 'ontime-utils';

import { maybeAxiosError } from '../../../../common/api/utils';
import useFollowSaved from '../../../../common/hooks/useFollowSaved';
import useRundown from '../../../../common/hooks-query/useRundown';
import useServiceProfiles, { useServiceProfilesMutation } from '../../../../common/hooks-query/useServiceProfiles';
import * as Panel from '../../panel-utils/PanelUtils';

function msToTimeString(ms: number): string {
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function timeStringToMs(timeStr: string): number {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return ((hours || 0) * 60 + (minutes || 0)) * 60000;
}

type ProfileForm = {
  boundaryBlockId: string;
  mirrored: boolean;
  services: Array<{ id: string; name: string; offsetStr: string }>;
};

function toForm(profiles: ServiceProfiles): ProfileForm {
  return {
    boundaryBlockId: profiles.boundaryBlockId ?? '',
    mirrored: profiles.mirrored !== false,
    services: profiles.services.map((service) => ({
      id: service.id,
      name: service.name,
      offsetStr: msToTimeString(service.offset),
    })),
  };
}

export default function ServiceProfilesPanel() {
  const { data } = useServiceProfiles();
  const { data: rundownData } = useRundown();
  const { mutateAsync } = useServiceProfilesMutation();

  // boundary candidates are the blocks authored in the rundown, not generated ones
  const blockOptions = rundownData.order
    .map((id) => rundownData.rundown[id])
    .filter((entry) => entry && isOntimeBlock(entry) && !entry.generatedFor);

  const {
    control,
    handleSubmit,
    register,
    reset,
    setError,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<ProfileForm>({ defaultValues: toForm(data) });
  useFollowSaved(data, isDirty, (saved) => reset(toForm(saved)));

  const { fields, append, remove } = useFieldArray({ control, name: 'services' });

  const onSubmit = async (formData: ProfileForm) => {
    try {
      const profiles: ServiceProfiles = {
        boundaryBlockId: formData.boundaryBlockId || null,
        mirrored: formData.mirrored,
        services: formData.services.map((service) => ({
          id: service.id,
          name: service.name,
          offset: timeStringToMs(service.offsetStr),
        })),
      };
      reset(toForm(await mutateAsync(profiles)));
    } catch (error) {
      const message = maybeAxiosError(error);
      setError('root', { message });
    }
  };

  const addService = () => {
    // a new service defaults to the common two-hour offset from the master
    append({ id: generateId(), name: 'New Service', offsetStr: fields.length === 0 ? '00:00' : '02:00' });
  };

  return (
    <Panel.Card>
      <Panel.SubHeader>
        Service Profiles
        <Panel.InlineElements>
          <Button
            variant='ontime-ghosted'
            size='sm'
            onClick={() => reset(toForm(data))}
            isDisabled={!isDirty || isSubmitting}
          >
            Revert
          </Button>
          <Button
            variant='ontime-filled'
            size='sm'
            type='submit'
            form='service-profiles-form'
            isDisabled={!isDirty || isSubmitting}
            isLoading={isSubmitting}
          >
            Save
          </Button>
        </Panel.InlineElements>
      </Panel.SubHeader>
      {errors?.root && <Panel.Error>{errors.root.message}</Panel.Error>}

      <Panel.Divider />

      <Panel.Section as='form' id='service-profiles-form' onSubmit={handleSubmit(onSubmit)}>
        <Panel.Description>
          Configure dual-service mode. The boundary block marks where the service sections begin: entries before it are
          rehearsal and run once. The iPad and mobile editors split the rundown there, into PRE and SERVICE.
        </Panel.Description>

        <Panel.ListGroup>
          <Panel.ListItem>
            <Panel.Field
              title='Generate the later services'
              description='Copies the first service after itself, once per service below, shifted by its offset. Turn this off when the rundown already holds every service, which is what a Planning Center import writes.'
            />
            <Controller
              control={control}
              name='mirrored'
              render={({ field: { onChange, value, ref } }) => (
                <Switch variant='ontime' size='lg' isChecked={value} onChange={onChange} ref={ref} />
              )}
            />
          </Panel.ListItem>
        </Panel.ListGroup>

        <Panel.ListGroup>
          <Panel.ListItem>
            <Panel.Field title='Service boundary block' description='Block where the first service section begins' />
            <Select size='sm' width='14rem' variant='ontime' {...register('boundaryBlockId')}>
              <option value=''>No boundary (single section)</option>
              {blockOptions.map((block) => (
                <option key={block.id} value={block.id}>
                  {isOntimeBlock(block) ? block.title || 'Untitled block' : block.id}
                </option>
              ))}
            </Select>
          </Panel.ListItem>
        </Panel.ListGroup>

        <Panel.ListGroup>
          {fields.map((field, index) => (
            <Panel.ListItem key={field.id}>
              <Input
                placeholder='Service name'
                size='sm'
                width='10rem'
                variant='ontime-filled'
                {...register(`services.${index}.name`, { required: true })}
              />
              <Input
                type='time'
                size='sm'
                width='8rem'
                variant='ontime-filled'
                title={index === 0 ? 'Offset of the first service (usually 00:00)' : 'Offset from the first service'}
                {...register(`services.${index}.offsetStr`, { required: true })}
              />
              <IconButton
                aria-label='Delete service'
                icon={<IoTrash />}
                size='sm'
                variant='ontime-ghosted'
                colorScheme='red'
                onClick={() => remove(index)}
              />
            </Panel.ListItem>
          ))}
        </Panel.ListGroup>

        <Button leftIcon={<IoAdd />} variant='ontime-subtle' size='sm' onClick={addService} marginTop={2}>
          Add service
        </Button>
      </Panel.Section>
    </Panel.Card>
  );
}
