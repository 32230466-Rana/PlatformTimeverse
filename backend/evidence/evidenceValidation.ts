import { z } from 'zod';

const uuid = z.uuid().toLowerCase();
export const resultUuid = z.uuid().lowercase();
const timestamp = z.iso.datetime({ precision: 6 });

export const reportParamsSchema = z.strictObject({ reportId: uuid });
export const attachmentParamsSchema = z.strictObject({ attachmentId: uuid });

// Decimal MB. The upload parser must also enforce these limits while streaming.
export const MAX_IMAGE_BYTES = 5_000_000;
export const MAX_VIDEO_BYTES = 25_000_000;

export const evidenceMimeTypeSchema = z.enum([
  'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm',
]);

type EvidenceMimeType = z.infer<typeof evidenceMimeTypeSchema>;
const extensions: Record<EvidenceMimeType, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'video/mp4': ['mp4'],
  'video/webm': ['webm'],
};

// Display name only. Allow Unicode letters and digits, with one extension.
const reservedName = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\./i;
const allowedCharacters = /^[^\p{C}\p{Zl}\p{Zp}]*$/u;
const allowedFileName = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_ ()-]*\.[a-zA-Z0-9]+$/u;

export const fileNameSchema = z.string()
  .regex(allowedCharacters)
  .trim()
  .max(255)
  .regex(allowedFileName)
  .refine(name => {
    if (name.includes(' .')) return false;
    return !reservedName.test(name);
  }, 'Unsafe filename');

// Compare canonical decimal strings without converting untrusted input to a number.
function isWithinLimit(size: string, limit: string) {
  if (size.length < limit.length) return true;
  if (size.length > limit.length) return false;
  return size <= limit;
}

export const fileSizeSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(size => isWithinLimit(size, '9223372036854775807'), 'Size exceeds BIGINT');

// Supply measured bytes and detected type from the server, never multipart text fields.
const metadata = z.strictObject({
  fileName: fileNameSchema,
  mimeType: evidenceMimeTypeSchema,
  fileSize: fileSizeSchema,
});

type FileMetadata = z.infer<typeof metadata>;
type FileHeader = Pick<FileMetadata, 'fileName' | 'mimeType'>;

function matchesExtension(file: FileHeader): boolean {
  const dotPosition = file.fileName.lastIndexOf('.');
  const extension = file.fileName.slice(dotPosition + 1).toLowerCase();
  return extensions[file.mimeType].includes(extension);
}

export const fileHeaderSchema = metadata.omit({ fileSize: true }).refine(matchesExtension);

function isValidFile(file: FileMetadata): boolean {
  if (!matchesExtension(file)) return false;

  const isImage = file.mimeType.startsWith('image/');
  const maximumSize = isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  return isWithinLimit(file.fileSize, String(maximumSize));
}

export const evidenceUploadSchema = metadata.refine(isValidFile, 'Invalid extension or file size');

export const attachmentSchema = metadata.extend({
  id: resultUuid,
  reportId: resultUuid,
  createdAt: timestamp,
}).refine(isValidFile, 'Invalid attachment metadata');

const cursor = z.string().length(64).refine(value => {
  const [createdAt, attachmentId] = value.split('~');
  if (!timestamp.safeParse(createdAt).success) return false;
  return uuid.safeParse(attachmentId).success;
}, 'Invalid evidence cursor');

export const evidenceCursorSchema = cursor.transform(value => {
  const [createdAt, attachmentId] = value.split('~');
  return createdAt + '~' + attachmentId.toLowerCase();
});

export const attachmentPageSchema = z.strictObject({
  attachments: z.array(attachmentSchema).max(50),
  nextCursor: cursor.refine(value => resultUuid.safeParse(value.split('~')[1]).success).nullable(),
});

const numericString = z.string().regex(/^\d+$/).transform(Number);
const limitSchema = z.union([z.number(), numericString])
  .pipe(z.number().int().min(1).max(50))
  .default(20);

export const evidencePaginationSchema = z.strictObject({
  limit: limitSchema,
  cursor: evidenceCursorSchema.optional(),
});
