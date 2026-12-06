import { validateMessage, validateTimerMessage } from '../messageUtils.js';

describe('validateMessage()', () => {
  it('returns a valid Message object', () => {
    expect(validateMessage('test')).toEqual('test');
  });
});

describe('validateTimerMessage()', () => {
  it('returns a valid Timer Message object', () => {
    const payload = {
      text: '12312',
      visible: 'true',
      blink: 'true',
      blackout: 'true',
    };
    const expected = {
      text: '12312',
      visible: true,
      blink: true,
      blackout: true,
    };

    expect(validateTimerMessage(payload)).toEqual(expected);
  });
  it('skips keys not given', () => {
    const payload = {
      visible: 'true',
    };
    const expected = {
      visible: true,
    };

    expect(validateTimerMessage(payload)).toStrictEqual(expected);
  });
});

describe('message text is taken as it stands', () => {
  it('leaves a literal percent alone', () => {
    // decoding it here threw "URI malformed"; the HTTP router decodes its own path
    expect(validateMessage('100% there')).toBe('100% there');
    expect(validateTimerMessage({ text: '100% there' })).toStrictEqual({ text: '100% there' });
  });

  it('leaves an escape that the sender meant literally alone', () => {
    expect(validateMessage('see %20 for a space')).toBe('see %20 for a space');
  });
});
