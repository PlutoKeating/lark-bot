import { randomUUID } from 'node:crypto';

export interface SecretReceipt {
  ok: boolean;
  error?: 'invalid-request' | 'forbidden' | 'expired' | 'empty-value' | 'write-failed' | 'cancelled';
}

/** Where the App Secret of the bot is kept. */
export interface AppSecretStore {
  configured(): boolean;
  set(value: string): Promise<void>;
}

export interface SecretRequest {
  id: string;
  scope: string;
  ownerId: string;
  createdAt: number;
}

const TTL_MS = 10 * 60_000;

/** Open forms for the App Secret of the bot. A form belongs to whoever asked for it and is used once. */
export class SecretRequestRegistry {
  private readonly pending = new Map<string, SecretRequest>();

  constructor(private readonly store: AppSecretStore, private readonly now: () => number = Date.now) {}

  configured(): boolean {
    return this.store.configured();
  }

  register(scope: string, ownerId: string): SecretRequest {
    const request = { id: `secret-${randomUUID().replaceAll('-', '')}`, scope, ownerId, createdAt: this.now() };
    this.pending.set(request.id, request);
    return request;
  }

  async submit(scope: string, id: string, operatorId: string | undefined, value: string): Promise<SecretReceipt> {
    const refused = this.refusal(scope, id, operatorId);
    if (refused) return refused;
    if (this.now() - this.pending.get(id)!.createdAt > TTL_MS) {
      this.pending.delete(id);
      return { ok: false, error: 'expired' };
    }
    if (!value.trim()) return { ok: false, error: 'empty-value' };
    // Claim before the asynchronous write: duplicate/replayed callbacks fail closed.
    this.pending.delete(id);
    try {
      await this.store.set(value.trim());
      return { ok: true };
    } catch {
      // Never propagate storage errors: an upstream error may echo the supplied value.
      return { ok: false, error: 'write-failed' };
    }
  }

  cancel(scope: string, id: string, operatorId: string | undefined): SecretReceipt {
    const refused = this.refusal(scope, id, operatorId);
    if (refused) return refused;
    this.pending.delete(id);
    return { ok: false, error: 'cancelled' };
  }

  private refusal(scope: string, id: string, operatorId: string | undefined): SecretReceipt | undefined {
    const request = this.pending.get(id);
    if (request?.scope !== scope) return { ok: false, error: 'invalid-request' };
    return operatorId === request.ownerId ? undefined : { ok: false, error: 'forbidden' };
  }
}
