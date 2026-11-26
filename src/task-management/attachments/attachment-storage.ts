import { constants } from 'node:fs';
import { access, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

/**
 * Local disk storage for task attachments:
 *   <UPLOAD_DIR>/task-management/tasks/{taskId}/attachments/{fileName}
 * UPLOAD_DIR defaults to `<cwd>/public/uploads`. The stored `fileUrl` is the
 * matching URL path `/uploads/task-management/tasks/{taskId}/attachments/{fileName}`.
 */
export const uploadRoot = () =>
  resolve(process.env.UPLOAD_DIR ?? join(process.cwd(), 'public', 'uploads'));

const URL_PREFIX = '/uploads/';
const MAX_FILE_NAME_LENGTH = 200;

export type FileKind = 'office' | 'archive' | 'image' | 'video';

type AllowedType = {
  kind: FileKind;
  /** Canonical MIME type stored in the DB / sent on download. */
  mime: string;
  /** MIME types browsers are known to send for this extension. */
  accepts: string[];
  /** Magic-byte check on the first bytes of the file. */
  signature: (head: Buffer) => boolean;
};

const startsWith = (head: Buffer, bytes: number[], offset = 0) =>
  bytes.every((b, i) => head[offset + i] === b);

const PDF = (h: Buffer) => startsWith(h, [0x25, 0x50, 0x44, 0x46]); // %PDF
const ZIP = (h: Buffer) => startsWith(h, [0x50, 0x4b, 0x03, 0x04]); // PK..
// Legacy Office (doc/xls/ppt) = OLE2 compound file.
const OLE = (h: Buffer) =>
  startsWith(h, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const RAR = (h: Buffer) => startsWith(h, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]); // Rar!..
const PNG = (h: Buffer) =>
  startsWith(h, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = (h: Buffer) => startsWith(h, [0xff, 0xd8, 0xff]);
const GIF = (h: Buffer) => startsWith(h, [0x47, 0x49, 0x46, 0x38]); // GIF8
const WEBP = (h: Buffer) =>
  startsWith(h, [0x52, 0x49, 0x46, 0x46]) &&
  startsWith(h, [0x57, 0x45, 0x42, 0x50], 8); // RIFF....WEBP
const BMP = (h: Buffer) => startsWith(h, [0x42, 0x4d]); // BM

// ISO base media (mp4/m4v/mov): box type at offset 4. Old QuickTime files may
// start with moov/mdat/wide/free/skip instead of ftyp.
const ISO_BMFF = (h: Buffer) => startsWith(h, [0x66, 0x74, 0x79, 0x70], 4); // ftyp
const QUICKTIME = (h: Buffer) =>
  ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].some(
    (box) => h.subarray(4, 8).toString('latin1') === box,
  );
const EBML = (h: Buffer) => startsWith(h, [0x1a, 0x45, 0xdf, 0xa3]); // webm/mkv
const AVI = (h: Buffer) =>
  startsWith(h, [0x52, 0x49, 0x46, 0x46]) &&
  startsWith(h, [0x41, 0x56, 0x49, 0x20], 8); // RIFF....AVI

const GENERIC = ['application/octet-stream'];
const OOXML = 'application/vnd.openxmlformats-officedocument';

/**
 * Allow-list by extension: office documents, archives, images, videos.
 * SVG is deliberately excluded (can carry script).
 * OOXML files (docx/xlsx/pptx) are ZIP containers, so they share its signature.
 */
export const ALLOWED_TYPES: Record<string, AllowedType> = {
  pdf: { kind: 'office', mime: 'application/pdf', accepts: [], signature: PDF },
  doc: {
    kind: 'office',
    mime: 'application/msword',
    accepts: [],
    signature: OLE,
  },
  docx: {
    kind: 'office',
    mime: `${OOXML}.wordprocessingml.document`,
    accepts: [],
    signature: ZIP,
  },
  xls: {
    kind: 'office',
    mime: 'application/vnd.ms-excel',
    accepts: [],
    signature: OLE,
  },
  xlsx: {
    kind: 'office',
    mime: `${OOXML}.spreadsheetml.sheet`,
    accepts: [],
    signature: ZIP,
  },
  ppt: {
    kind: 'office',
    mime: 'application/vnd.ms-powerpoint',
    accepts: [],
    signature: OLE,
  },
  pptx: {
    kind: 'office',
    mime: `${OOXML}.presentationml.presentation`,
    accepts: [],
    signature: ZIP,
  },
  zip: {
    kind: 'archive',
    mime: 'application/zip',
    accepts: ['application/x-zip-compressed', 'application/x-zip'],
    signature: ZIP,
  },
  rar: {
    kind: 'archive',
    mime: 'application/vnd.rar',
    accepts: ['application/x-rar-compressed', 'application/x-rar'],
    signature: RAR,
  },
  jpg: {
    kind: 'image',
    mime: 'image/jpeg',
    accepts: ['image/jpg'],
    signature: JPEG,
  },
  jpeg: {
    kind: 'image',
    mime: 'image/jpeg',
    accepts: ['image/jpg'],
    signature: JPEG,
  },
  png: { kind: 'image', mime: 'image/png', accepts: [], signature: PNG },
  gif: { kind: 'image', mime: 'image/gif', accepts: [], signature: GIF },
  webp: { kind: 'image', mime: 'image/webp', accepts: [], signature: WEBP },
  bmp: {
    kind: 'image',
    mime: 'image/bmp',
    accepts: ['image/x-ms-bmp'],
    signature: BMP,
  },
  mp4: { kind: 'video', mime: 'video/mp4', accepts: [], signature: ISO_BMFF },
  m4v: {
    kind: 'video',
    mime: 'video/x-m4v',
    accepts: ['video/mp4'],
    signature: ISO_BMFF,
  },
  mov: {
    kind: 'video',
    mime: 'video/quicktime',
    accepts: [],
    signature: QUICKTIME,
  },
  webm: { kind: 'video', mime: 'video/webm', accepts: [], signature: EBML },
  mkv: {
    kind: 'video',
    mime: 'video/x-matroska',
    accepts: ['video/mkv'],
    signature: EBML,
  },
  avi: {
    kind: 'video',
    mime: 'video/x-msvideo',
    accepts: ['video/avi', 'video/msvideo'],
    signature: AVI,
  },
};

export const ALLOWED_EXTENSIONS = Object.keys(ALLOWED_TYPES);

export const extensionOf = (fileName: string) =>
  extname(fileName).slice(1).toLowerCase();

/**
 * Cheap pre-check on the client-declared name/MIME (runs before the body is
 * buffered). The authoritative check is `matchesSignature` on the content.
 */
export function isAllowedDeclaredType(fileName: string, mimeType: string) {
  const type = ALLOWED_TYPES[extensionOf(fileName)];
  if (!type) return false;
  const mime = mimeType.toLowerCase();
  return (
    mime === type.mime || type.accepts.includes(mime) || GENERIC.includes(mime)
  );
}

export function matchesSignature(fileName: string, content: Buffer) {
  const type = ALLOWED_TYPES[extensionOf(fileName)];
  return !!type && type.signature(content.subarray(0, 16));
}

export const canonicalMimeType = (fileName: string) =>
  ALLOWED_TYPES[extensionOf(fileName)]?.mime ?? 'application/octet-stream';

/**
 * Multer decodes multipart file names as latin1; browsers send UTF-8.
 * Re-decode so Vietnamese names survive (e.g. "Báo cáo.pdf").
 */
export function decodeOriginalName(originalname: string) {
  const decoded = Buffer.from(originalname, 'latin1').toString('utf8');
  // If it wasn't valid UTF-8 the decode yields U+FFFD; keep the original then.
  return decoded.includes('�') ? originalname : decoded;
}

/**
 * Makes a client file name safe to use on disk: strips any directory part,
 * control and reserved characters, leading dots; caps the length while
 * keeping the extension.
 */
export function sanitizeFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  let clean = [...base.normalize('NFC')]
    // Drop control characters and characters reserved on Windows / in URLs.
    .filter(
      (ch) =>
        ch.charCodeAt(0) > 0x1f && ch !== '\x7f' && !'<>:"|?*'.includes(ch),
    )
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  const ext = extname(clean);
  if (clean.length > MAX_FILE_NAME_LENGTH) {
    clean = clean.slice(0, MAX_FILE_NAME_LENGTH - ext.length).trimEnd() + ext;
  }
  return clean || `file${ext}`;
}

export const taskUploadDir = (taskId: number) =>
  join(uploadRoot(), 'task-management', 'tasks', String(taskId), 'attachments');

export const publicUrlFor = (taskId: number, fileName: string) =>
  `${URL_PREFIX}task-management/tasks/${taskId}/attachments/${encodeURIComponent(fileName)}`;

const exists = (path: string) =>
  access(path, constants.F_OK).then(
    () => true,
    () => false,
  );

/**
 * Claims a free file name in the task's folder by creating it empty with the
 * `wx` flag (fails instead of overwriting if another request took the name).
 * On a clash, appends " (1)", " (2)"… before the extension.
 */
export async function reserveTaskFile(
  taskId: number,
  fileName: string,
): Promise<{ storedName: string; path: string }> {
  const dir = taskUploadDir(taskId);
  await mkdir(dir, { recursive: true });

  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  for (let i = 0; i < 1000; i++) {
    const candidate = i === 0 ? fileName : `${stem} (${i})${ext}`;
    const path = join(dir, candidate);
    if (await exists(path)) continue;
    try {
      await writeFile(path, '', { flag: 'wx' });
      return { storedName: candidate, path };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Could not find a free file name for "${fileName}"`);
}

/** Writes a small in-memory file under a reserved name; returns that name. */
export async function storeTaskFile(
  taskId: number,
  fileName: string,
  content: Buffer,
): Promise<string> {
  const { storedName, path } = await reserveTaskFile(taskId, fileName);
  await writeFile(path, content);
  return storedName;
}

/**
 * Maps a stored `fileUrl` back to its absolute path on disk, or null when the
 * attachment points to external storage. Refuses anything resolving outside
 * the upload root (path traversal).
 */
export function localPathFor(fileUrl: string): string | null {
  if (!fileUrl.startsWith(URL_PREFIX)) return null;
  let relative: string;
  try {
    relative = fileUrl
      .slice(URL_PREFIX.length)
      .split('/')
      .map(decodeURIComponent)
      .join(sep);
  } catch {
    return null;
  }
  const root = uploadRoot();
  const path = resolve(root, relative);
  return path.startsWith(root + sep) ? path : null;
}

/** Deletes a locally stored file; external URLs and missing files are ignored. */
export async function removeStoredFile(fileUrl: string): Promise<void> {
  const path = localPathFor(fileUrl);
  if (!path) return;
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

/** Removes the whole upload folder of each task (after a cascading delete). */
export async function removeTaskUploads(taskIds: number[]): Promise<void> {
  const root = join(uploadRoot(), 'task-management', 'tasks');
  await Promise.all(
    taskIds.map((id) =>
      rm(join(root, String(id)), { recursive: true, force: true }),
    ),
  );
}
