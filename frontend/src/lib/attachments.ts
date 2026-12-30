import { generateId } from './id';

// Files attached to a message are prepared here, in the browser, before sending:
//   images (PNG, JPEG, WebP): made smaller (at most 1568 px on the longest side, the size Gemini
//     reads best) and sent as JPEG data. They are not stored on the server.
//   PDFs and text files: their text is read here and sent as text, so every AI model can read them,
//     and it is stored with the message so follow-up questions work.
// The limits match the server's (backend/src/utils/attachments.js).

export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGES = 3;
export const MAX_DOCUMENT_CHARS = 40_000;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_SIDE = 1568;
// Under the server's limit for one image (3.5 million characters of data).
const MAX_IMAGE_DATA_URL_CHARS = 3_400_000;

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|xml|html?|css|js|jsx|ts|tsx|py|java|c|cc|cpp|h|hpp|cs|go|rs|rb|php|swift|kt|sql|sh|ya?ml|toml|ini|log)$/i;

/** What the file picker offers. */
export const ACCEPTED_FILES = [
  ...IMAGE_TYPES,
  'application/pdf',
  'text/*',
  'application/json',
  '.md,.csv,.tsv,.json,.xml,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.h,.cs,.go,.rs,.rb,.php,.swift,.kt,.sql,.sh,.yml,.yaml,.toml,.ini,.log',
].join(',');

export interface PreparedAttachment {
  id: string;
  kind: 'image' | 'document';
  name: string;
  /** Images: the data sent to the AI (also used as the small preview). */
  dataUrl?: string;
  /** Documents: the extracted text. */
  text?: string;
  /** Documents: the text was cut to fit the limit. */
  truncated?: boolean;
}

/** A user-facing reason a file cannot be attached. */
export class AttachmentError extends Error {}

const isImage = (file: File) => IMAGE_TYPES.includes(file.type);
const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
const isText = (file: File) => file.type.startsWith('text/') || file.type === 'application/json' || TEXT_EXTENSIONS.test(file.name);

export function isSupportedFile(file: File) {
  return isImage(file) || isPdf(file) || isText(file);
}

async function prepareImage(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AttachmentError(`"${file.name}" could not be opened as an image.`);
  }
  try {
    // A few tries, each smaller, until it fits the limit (photos are usually fine on the first).
    for (const [side, quality] of [[MAX_IMAGE_SIDE, 0.85], [1280, 0.8], [1024, 0.72]] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      if (!context) break;
      // JPEG has no transparency: a white background keeps transparent images readable.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= MAX_IMAGE_DATA_URL_CHARS) return dataUrl;
    }
  } finally {
    bitmap.close();
  }
  throw new AttachmentError(`"${file.name}" is too large to attach.`);
}

async function readPdfText(file: File, maxChars: number): Promise<string> {
  // pdf.js is large, so it loads only when a PDF is attached.
  const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  GlobalWorkerOptions.workerSrc = workerUrl;
  // Only the text is needed: no fonts, forms, scripts or WebAssembly decoders.
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
    stopAtErrors: false,
    // Errors only: fonts are not needed for reading text, so pdf.js's font warnings are noise.
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch (error) {
    void task.destroy();
    const name = (error as { name?: string })?.name;
    if (name === 'PasswordException') throw new AttachmentError(`"${file.name}" is password-protected.`);
    throw new AttachmentError(`"${file.name}" could not be read as a PDF.`);
  }
  try {
    const pages: string[] = [];
    let length = 0;
    for (let number = 1; number <= pdf.numPages && length <= maxChars; number += 1) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .trim();
      if (text) {
        pages.push(text);
        length += text.length + 2;
      }
      page.cleanup();
    }
    return pages.join('\n\n');
  } finally {
    // Ends the worker's work on this file and frees its memory.
    void task.destroy();
  }
}

/**
 * Prepares one file. `documentCharsLeft` is how much document text the message can still take.
 * Throws an AttachmentError with a message for the user when the file cannot be used.
 */
export async function prepareAttachment(file: File, documentCharsLeft: number): Promise<PreparedAttachment> {
  const name = file.name || 'file';
  if (file.size > MAX_FILE_BYTES) throw new AttachmentError(`"${name}" is larger than 20 MB.`);

  if (isImage(file)) {
    return { id: generateId(), kind: 'image', name, dataUrl: await prepareImage(file) };
  }

  if (!isPdf(file) && !isText(file)) {
    throw new AttachmentError(`"${name}" is not a supported file. Attach images (PNG, JPEG, WebP), PDFs or text files.`);
  }
  if (documentCharsLeft <= 0) {
    throw new AttachmentError('The attached documents already use all the text one message can hold.');
  }

  let text: string;
  if (isPdf(file)) {
    text = await readPdfText(file, documentCharsLeft);
  } else {
    if (file.size > MAX_TEXT_FILE_BYTES) throw new AttachmentError(`"${name}" is larger than 2 MB.`);
    text = await file.text();
  }
  // Windows line endings and stray control characters only cost space.
  // eslint-disable-next-line no-control-regex
  text = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!text) {
    throw new AttachmentError(
      isPdf(file) ? `"${name}" has no selectable text (it may be a scanned image). Try a screenshot instead.` : `"${name}" is empty.`,
    );
  }
  const truncated = text.length > documentCharsLeft;
  return { id: generateId(), kind: 'document', name, text: truncated ? text.slice(0, documentCharsLeft) : text, truncated };
}
