import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

export const randomId = () => randomBytes(32).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest();

/** Authenticated encryption for data the server hands to itself: AES-256-GCM, random nonce per message. */
export class Sealer {
  readonly #key: Buffer;

  constructor(secret: string, purpose: string) {
    if (secret.length < 32) throw new Error('session_key must have at least 32 characters');
    this.#key = Buffer.from(hkdfSync('sha256', secret, '', purpose, 32));
  }

  seal(value: unknown): Buffer {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce);
    const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]);
  }

  open<T>(sealed: Buffer): T | undefined {
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key, sealed.subarray(0, 12), {
        authTagLength: 16,
      });
      decipher.setAuthTag(sealed.subarray(12, 28));
      const body = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
      return JSON.parse(body.toString('utf8')) as T;
    } catch {
      return undefined;
    }
  }
}
