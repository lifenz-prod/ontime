import { integrationPayloadFromPath, integrationRequestFromPath } from '../parse.js';

describe('objectFromPath()', () => {
  it('start index', () => {
    const arr = ['index'];
    const value = 1;
    const objExpected = { index: 1 };

    const obj = integrationPayloadFromPath(arr, value);
    expect(obj).toStrictEqual(objExpected);
  });
  it('start next', () => {
    const arr = ['next'];
    const value = undefined;
    const objExpected = 'next';

    const obj = integrationPayloadFromPath(arr, value);
    expect(obj).toStrictEqual(objExpected);
  });
  it('set timer message text', () => {
    const arr = ['timer', 'text'];
    const value = 'hello';
    const objExpected = { timer: { text: value } };

    const obj = integrationPayloadFromPath(arr, value);
    expect(obj).toStrictEqual(objExpected);
  });
  it('set timer message text and visible', () => {
    const arr = ['timer'];
    const value = { text: 'hello', visible: true };
    const objExpected = { timer: value };

    const obj = integrationPayloadFromPath(arr, value);
    expect(obj).toStrictEqual(objExpected);
  });

  it('nests object with undefined value', () => {
    const arr = ['a', 'b', 'c', 'd'];
    const objExpected = { a: { b: { c: 'd' } } };

    const obj = integrationPayloadFromPath(arr);
    expect(obj).toStrictEqual(objExpected);
  });
  it('empty array creates undefined object', () => {
    const arr: string[] = [];
    const value = '1234567890';
    const objExpected = null;

    const obj = integrationPayloadFromPath(arr, value);
    expect(obj).toStrictEqual(objExpected);
  });
});

describe('integrationRequestFromPath()', () => {
  it('reads the action and a value from the path', () => {
    expect(integrationRequestFromPath('/loadsource/3')).toStrictEqual({ action: 'loadsource', payload: '3' });
  });

  it('hands the query string over when the path carries nothing else', () => {
    expect(integrationRequestFromPath('/loadsource', { name: 'Rehearsal' })).toStrictEqual({
      action: 'loadsource',
      payload: { name: 'Rehearsal' },
    });
  });

  it('decodes a value in the path, which is how names with spaces arrive', () => {
    // express leaves req.path encoded, so without this the name is looked up as "Central%20AM"
    expect(integrationRequestFromPath('/loadsource/pco/Central%20AM')).toStrictEqual({
      action: 'loadsource',
      payload: { pco: 'Central AM' },
    });
  });

  it('nests the query string under a path segment', () => {
    expect(integrationRequestFromPath('/loadsource/pco', { name: 'Central AM' })).toStrictEqual({
      action: 'loadsource',
      payload: { pco: { name: 'Central AM' } },
    });
  });

  it('keeps an encoded slash inside its segment', () => {
    expect(integrationRequestFromPath('/loadsource/gsheet/Run%2FShow')).toStrictEqual({
      action: 'loadsource',
      payload: { gsheet: 'Run/Show' },
    });
  });

  it('passes a malformed escape through rather than throwing', () => {
    expect(integrationRequestFromPath('/message/timer/text/100%')).toStrictEqual({
      action: 'message',
      payload: { timer: { text: '100%' } },
    });
  });

  it('reports no action for an empty path', () => {
    expect(integrationRequestFromPath('/')).toStrictEqual({ action: '', payload: undefined });
  });
});
