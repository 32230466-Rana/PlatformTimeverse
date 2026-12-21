# Evidence interfaces (proposed)

The five functions below are pending. Each returns exactly one non-null JSONB
object. Use canonical lowercase UUIDs, camelCase fields, decimal strings for
BIGINT bytes and UTC timestamps with six fractional digits. Reject unknown
fields. Use a verified session actor, check activity and permissions on every
call and expose only the restricted functions to the backend. Keep tables,
trigger helpers, audit writers and storage credentials private.

## Upload

1. `tv.authorize_evidence_upload(actor uuid, report uuid)` verifies that the
   active actor owns the report, its status is OPEN or UNDER_REVIEW, it has
   no resolution timestamp and it has capacity. Return
   `{authorized: true, reportId, reporterId}`. A denial must stop storage access.
2. The upload handler must bound multipart data, inspect media content and
   scan it before calling the service with a clean stream, detected type and
   measured byte count. Never accept those values as trusted client fields.
   The service checks the stream length, generates a public attachment UUID
   and uses the storage adapter to create a separate, private UUID key.
   Do not hold a database lock or transaction during storage I/O.
3. `tv.register_evidence(actor uuid, report uuid, attachment uuid, storage_key text,
   file_name text, mime_type text, file_size bigint)` must lock the report
   consistently with dispute resolution and repeat all authorization, status
   and capacity checks under the lock. Enforce a proposed five files per report.
   Preserve the existing open_only trigger. Insert the exact supplied IDs and
   metadata and audit the upload atomically. Never overwrite another row.
   Return only the public attachment object.

Public fields are `id, reportId, fileName, mimeType, fileSize, createdAt`.
Use the same safe display-name rules and type allowlist as evidenceValidation.ts.
JPEG, PNG and WebP allow 1–5,000,000 bytes. MP4 and WebM allow 1–25,000,000
bytes. Never use the display name as a storage path.

## Metadata and downloads

Allow the original reporter or an independent active administrator investigating
an OPEN or UNDER_REVIEW report. Exclude unrelated users and the other booking
participant. Deny access when deleted or at or after delete_after, even if the
physical object remains. Audit sensitive administrative reads.

- `tv.attachments_for(actor uuid, report uuid, page_limit integer, cursor text)`
  returns `{attachments, nextCursor}`. Filter by report and authorization before
  paging. Use descending (created_at, id) and a strict less-than boundary.
  NULL starts the first page. Use 1–50 rows, default 20, plus one lookahead
  to determine whether to emit the final returned row's
  `YYYY-MM-DDTHH:mm:ss.ffffffZ~UUID` cursor. At exhaustion return a null cursor.
- `tv.attachment_details(actor uuid, attachment uuid, expected_key text)`
  returns public metadata. Normal reads pass NULL. For reconciliation, require
  reporter ownership and an exact match against the internal key in addition
  to all normal checks. Never return the key. The key is never an HTTP input.
- `tv.evidence_download(actor uuid, attachment uuid)` returns the internal
  `{attachment, storageKey}` pair from the same row. Enforce independence,
  reuse tv.evidence_key and commit its EVIDENCE_READ audit before opening
  storage. Use a standalone pool query. Never expose the grant, provider
  paths or errors. Send only the authorized byte stream with safe download
  headers and private, no-store caching. A key alone grants no HTTP access.

## Failure handling and reconciliation

Reserve SQLSTATE TV403 for authorization denial, TV404 for absent or concealed
resources and TV409 for closure or capacity conflicts. On registration these
codes must guarantee rollback with no reference to the newly saved key.
Only these explicit rejections trigger immediate, idempotent object deletion.
Do not map key collisions or unknown errors to these codes.

After a timeout, disconnect, unexpected constraint failure or malformed result,
the service performs one read through attachment_details using the generated
attachment ID and key. Return success only when the report and all file metadata
also match. Never repeat the write or delete on an uncertain result. A lookup
may race a commit or fail due to access changes.

Pending cleanup and unresolved reconciliation require a separate trusted
operational process before production. Reconcile aged private objects against
authoritative references after in-flight writes finish. Confirm an orphan
before deleting, retry failed cleanup and alert on unresolved cases. Never
reuse keys or log private keys, signed URLs, parameters or provider errors.
Keep registered evidence on the existing 30-day post-resolution retention
schedule. Only the dedicated retention worker acknowledges verified deletion.

## Remaining integration work

- Wire the four routes to real authentication and the same verified identity
  resolver throughout. The five SQL functions and least-privilege execution
  grants are pending. Test independent administrator access, simultaneous
  registrations at capacity, resolution races and expiry against PostgreSQL.
- Supply a production EvidenceScanner to createEvidenceUpload. It must read
  the private file without modifying it, honor AbortSignal and enforce its own
  resource limits. Only an explicit clean verdict proceeds. Infection returns
  422 and unavailable or inconclusive scanning returns 503. Signature checks
  alone cannot validate a complete media file. Test scanners are fixtures only.
- Supply an absolute tempRoot dedicated to one worker, retained across its
  restarts. Restrict it to the service account (0700 on POSIX, private ACL on
  Windows). Schedule sweepStaleUploads(tempRoot) at startup and periodically.
  It skips active directories, links and unexpected contents. The default
  minimum age is 24 hours. Monitor cleanup failures and available disk space.
- Reuse one middleware instance per worker. Defaults are maxConcurrent 4,
  maxPerMinute 20 attempts per actor in a fixed window and timeoutMs 120000
  for preauthorization, receiving and scanning. Admission errors return 429,
  timeouts return 408. Keep the 5 MB and 25 MB ceilings. Coordinate aggregate
  rate, disk and connection limits across workers at deployment.
- Configure private production storage with atomic exclusive writes, bounded
  provider timeouts and cancellation-aware open(key, signal). Application
  cancellation stops waiting but cannot stop an uncooperative external job.
  Schedule trusted retention and orphan reconciliation, including lost write
  acknowledgements. Agree on upload retry semantics before automatic retries.
