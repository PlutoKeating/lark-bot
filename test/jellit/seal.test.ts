import { describe, expect, it } from 'vitest';
import { relayToken, Seal } from '../../src/jellit/seal.js';

/** The same values stand in the contract, so that both sides test against them. */
const vector = {
  "jellitPrivate": "0M1TvyauERwWP0U2qynI8cPafoZariJIPU8HrTvCC3s",
  "jellitPublic": "rDgkNBSAD0SKktwvyDOZYA-ggha1Sd8dgFpR9Pa8RS4",
  "hailitPrivate": "KGYgBfXpwT1TFZrDz5kH0bpfkssOoqlIRRXMkWCZNHk",
  "hailitPublic": "OdH2RqWKEgri1k8yFWESQTVzHfS2kiUFy_O60ROu1GM",
  "secret": "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
  "channel": "channel_0123456789",
  "token": "E-cVB3tfHtpzZ2a21-Rgldk9oUHj6zKb4V5xa5ralOg",
  "envelope": {
    "id": "00000000-0000-4000-8000-000000000001",
    "box": "86KWAa3n23xK_-YEEzxrBXW8VRCuNq-Ik2tHUynwWJwyyMZYrBN1Ncx7OqhGW2iDRkrhVakz0y1x2Zi0mb2l8IYJ6HR7pscTWG6pPnabTls-ygg"
  }
};

describe('Seal', () => {
  const { channel, secret, envelope } = vector;

  it('derives the token and the keys of the contract, on either side', () => {
    expect(relayToken({ secret, channel })).toBe(vector.token);
    const content = { type: 'update', task: 't1', seq: 1, state: 'waiting' };
    expect(new Seal(channel, vector.jellitPrivate, vector.hailitPublic, secret).open('to-jellit', envelope)).toEqual(content);
    expect(new Seal(channel, vector.hailitPrivate, vector.jellitPublic, secret).open('to-jellit', envelope)).toEqual(content);
  });

  it('opens nothing that was meant for another place or made without the secret', () => {
    const seal = new Seal(channel, vector.jellitPrivate, vector.hailitPublic, secret);
    expect(seal.open('to-hailit', envelope)).toBeUndefined();
    expect(seal.open('to-jellit', { ...envelope, id: 'other' })).toBeUndefined();
    expect(new Seal('other_channel_0000', vector.jellitPrivate, vector.hailitPublic, secret).open('to-jellit', envelope)).toBeUndefined();
    expect(new Seal(channel, vector.jellitPrivate, vector.hailitPublic, vector.token).open('to-jellit', envelope)).toBeUndefined();
    for (const box of [undefined, null, 7, {}, '']) expect(seal.open('to-jellit', { id: 'x', box } as never)).toBeUndefined();
  });
});
