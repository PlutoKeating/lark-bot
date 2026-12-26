import {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID,
} from 'node:crypto';

/** What JellIt shows for pairing. Its private key and the secret are known to no server. */
export interface Invitation {
  relay: string;
  channel: string;
  key: string;
  secret: string;
  name: string;
}

export interface Envelope {
  id: string;
  box: string;
}

type Direction = 'to-hailit' | 'to-jellit';

const VERSION = 'jellit-hailit-1';
/** DER in front of a raw X25519 key. */
const PUBLIC = Buffer.from('302a300506032b656e032100', 'hex');
const PRIVATE = Buffer.from('302e020100300506032b656e04220420', 'hex');
const NONCE = 12;
const TAG = 16;

export const INVITATION = /^jellit-hailit-1\.[A-Za-z0-9_-]{40,2000}$/u;

export function readInvitation(text: string): Invitation | undefined {
  if (!INVITATION.test(text)) return undefined;
  try {
    const value = JSON.parse(Buffer.from(text.slice(VERSION.length + 1), 'base64url').toString('utf8')) as Record<keyof Invitation, unknown>;
    const { relay, channel, key, secret, name } = value;
    if (typeof relay !== 'string' || typeof channel !== 'string' || typeof key !== 'string' || typeof secret !== 'string' || typeof name !== 'string') return undefined;
    const url = new URL(relay);
    if (url.protocol !== 'https:' || url.username || url.search || url.hash) return undefined;
    if (!/^[A-Za-z0-9_-]{16,64}$/u.test(channel) || [key, secret].some((part) => Buffer.from(part, 'base64url').length !== 32)) return undefined;
    return { relay: url.href.replace(/\/$/u, ''), channel, key, secret, name: name.slice(0, 60) };
  } catch {
    return undefined;
  }
}

export function newKeys(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32).toString('base64url'),
  };
}

function derive(material: Buffer, salt: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', material, salt, `${VERSION} ${info}`, 32));
}

/** Lets the relay tell the two sides from strangers without learning the secret. */
export function relayToken({ secret, channel }: Pick<Invitation, 'secret' | 'channel'>): string {
  return derive(Buffer.from(secret, 'base64url'), Buffer.from(channel), 'relay').toString('base64url');
}

/** Both sides build the same from their own private key, the other's public key and the secret of the invitation. */
export class Seal {
  private readonly keys: Record<Direction, Buffer>;

  constructor(private readonly channel: string, privateKey: string, otherKey: string, secret: string) {
    const shared = diffieHellman({
      privateKey: createPrivateKey({ key: Buffer.concat([PRIVATE, Buffer.from(privateKey, 'base64url')]), format: 'der', type: 'pkcs8' }),
      publicKey: createPublicKey({ key: Buffer.concat([PUBLIC, Buffer.from(otherKey, 'base64url')]), format: 'der', type: 'spki' }),
    });
    const salt = Buffer.from(secret, 'base64url');
    this.keys = { 'to-hailit': derive(shared, salt, 'to-hailit'), 'to-jellit': derive(shared, salt, 'to-jellit') };
  }

  close(direction: Direction, content: object, id: string = randomUUID()): Envelope {
    const nonce = randomBytes(NONCE);
    const cipher = createCipheriv('aes-256-gcm', this.keys[direction], nonce).setAAD(this.bound(direction, id));
    const sealed = Buffer.concat([cipher.update(JSON.stringify(content), 'utf8'), cipher.final()]);
    return { id, box: Buffer.concat([nonce, sealed, cipher.getAuthTag()]).toString('base64url') };
  }

  /** Undefined for anything the other side did not make for this place. */
  open(direction: Direction, { id, box }: Envelope): unknown {
    if (typeof box !== 'string') return undefined;
    const data = Buffer.from(box, 'base64url');
    if (data.length <= NONCE + TAG) return undefined;
    const decipher = createDecipheriv('aes-256-gcm', this.keys[direction], data.subarray(0, NONCE), { authTagLength: TAG })
      .setAAD(this.bound(direction, id)).setAuthTag(data.subarray(-TAG));
    try {
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(NONCE, -TAG)), decipher.final()]).toString('utf8'));
    } catch {
      return undefined;
    }
  }

  private bound(direction: Direction, id: string): Buffer {
    return Buffer.from([VERSION, this.channel, direction, id].join('|'));
  }
}
