import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { z } from 'zod';

// Keys stay server-side. Authorization must happen before accessing storage.
export interface EvidenceStorage {
  save(source: Readable): Promise<string>;
  open(key: string, signal?: AbortSignal): Promise<Readable>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

// Providers must publish complete objects atomically and reject collisions.
// Never implement exclusive creation as an exists() check followed by a write.
export interface PrivateStorageAdapter {
  createExclusive(key: string, source: Readable): Promise<void>;
  open(key: string, signal?: AbortSignal): Promise<Readable>;
  deleteIfPresent(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

const storageKey = z.uuidv4().lowercase();

function checkKey(key: string) {
  if (!storageKey.safeParse(key).success) {
    throw new Error('Invalid evidence storage key');
  }
}

export function createEvidenceStorage(adapter: PrivateStorageAdapter): EvidenceStorage {
  return {
    async save(source) {
      const key = randomUUID();
      try {
        await adapter.createExclusive(key, source);
        return key;
      } catch (error) {
        source.destroy();
        throw error;
      }
    },

    async open(key, signal) {
      checkKey(key);
      signal?.throwIfAborted();
      return adapter.open(key, signal);
    },

    async delete(key) {
      checkKey(key);
      await adapter.deleteIfPresent(key);
      // A missing object is success. An uncertain storage result must fail.
      const stillExists = await adapter.exists(key);
      if (stillExists !== false) {
        throw new Error('Evidence deletion not confirmed');
      }
    },

    async exists(key) {
      checkKey(key);
      return adapter.exists(key);
    },
  };
}
