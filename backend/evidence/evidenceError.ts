const messages = {
  DENIED: 'Evidence access denied',
  NOT_FOUND: 'Evidence not found',
  CONFLICT: 'Report closed or attachment limit reached',
  CLEANUP_PENDING: 'Evidence cleanup pending',
  RECONCILIATION_PENDING: 'Evidence reconciliation pending',
  DOWNLOAD_FAILED: 'Unable to download evidence',
  STORAGE_FAILED: 'Evidence storage failed',
  QUERY_FAILED: 'Evidence request failed',
};

type EvidenceErrorCode = keyof typeof messages;

export class EvidenceError extends Error {
  readonly code: EvidenceErrorCode;

  constructor(code: EvidenceErrorCode) {
    super(messages[code]);
    this.code = code;
  }
}

// Stop waiting even if an external adapter is slow to acknowledge cancellation.
export async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal) {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}
