import { Readable } from 'node:stream';
import type { PrivateStorageAdapter } from '../evidence/evidenceStorage.ts';

// Test only. Keep deleted keys reserved so a delayed deletion cannot target new data.
export class MemoryEvidenceStorage implements PrivateStorageAdapter {
  private readonly files = new Map<string, Buffer[]>();
  private readonly reserved = new Set<string>();
  private readonly pending = new Set<string>();

  async createExclusive(key: string, source: Readable): Promise<void> {
    if (this.reserved.has(key)) throw new Error('Evidence key already reserved');
    this.reserved.add(key);
    this.pending.add(key);
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of source) {
        chunks.push(Buffer.from(chunk));
      }
      this.files.set(key, chunks);
    } finally {
      this.pending.delete(key);
    }
  }

  async open(key: string): Promise<Readable> {
    const chunks = this.files.get(key);
    if (!chunks) throw new Error('Evidence not found');
    function* readCopies(data: Buffer[]) {
      for (const chunk of data) yield Buffer.from(chunk);
    }
    return Readable.from(readCopies(chunks), { objectMode: false });
  }

  async deleteIfPresent(key: string): Promise<void> {
    if (this.pending.has(key)) throw new Error('Evidence write in progress');
    this.files.delete(key);
  }

  async exists(key: string): Promise<boolean> {
    return this.files.has(key);
  }
}
