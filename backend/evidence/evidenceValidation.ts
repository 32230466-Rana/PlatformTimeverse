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

const extensions: Record<z.infer<typeof evidenceMimeTypeSchema>, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'video/mp4': ['mp4'],
  'video/webm': ['webm'],
};

// Display name only. Allow Unicode letters and digits, with one extension.
const reservedName = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\./i;
export const fileNameSchema = z.string().regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u).trim().max(255)
  .regex(/^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_ ()-]*\.[a-zA-Z0-9]+$/u)
  .refine(name => !name.includes(' .') && !reservedName.test(name), 'Unsafe filename');

// Compare canonical decimal strings without converting untrusted input to a number.
function withinLimit(size: string, limit: string) {
  return size.length < limit.length || (size.length === limit.length && size <= limit);
}

export const fileSizeSchema = z.string().regex(/^[1-9]\d{0,18}$/)
  .refine(size => withinLimit(size, '9223372036854775807'), 'Size exceeds BIGINT');

// Supply measured bytes and detected type from the server, never multipart text fields.
const metadata = z.strictObject({
  fileName: fileNameSchema,
  mimeType: evidenceMimeTypeSchema,
  fileSize: fileSizeSchema,
});

function matchesExtension(file: Pick<z.infer<typeof metadata>, 'fileName' | 'mimeType'>) {
  const extension = file.fileName.slice(file.fileName.lastIndexOf('.') + 1).toLowerCase();
  return extensions[file.mimeType].includes(extension);
}

export const fileHeaderSchema = metadata.omit({ fileSize: true }).refine(matchesExtension);

function validFile(file: z.infer<typeof metadata>) {
  const limit = file.mimeType.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
  return matchesExtension(file) && withinLimit(file.fileSize, String(limit));
}

export const evidenceUploadSchema = metadata.refine(validFile, 'Invalid extension or file size');

export const attachmentSchema = metadata.extend({
  id: resultUuid,
  reportId: resultUuid,
  createdAt: timestamp,
}).refine(validFile, 'Invalid attachment metadata');

const cursor = z.string().length(64).refine(value => {
  const [time, id] = value.split('~');
  return timestamp.safeParse(time).success && uuid.safeParse(id).success;
}, 'Invalid evidence cursor');

export const evidenceCursorSchema = cursor.transform(value => {
  const [time, id] = value.split('~');
  return time + '~' + id.toLowerCase();
});

export const attachmentPageSchema = z.strictObject({
  attachments: z.array(attachmentSchema).max(50),
  nextCursor: cursor.refine(value => resultUuid.safeParse(value.split('~')[1]).success).nullable(),
});

export const evidencePaginationSchema = z.strictObject({
  limit: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(50))
    .default(20),
  cursor: evidenceCursorSchema.optional(),
});
