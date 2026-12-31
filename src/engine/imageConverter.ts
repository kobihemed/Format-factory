import { getFileExtension, stripExtension } from './formats';

export type ImageFormatId = 'jpg' | 'png' | 'webp' | 'avif' | 'bmp' | 'ico';

export interface ImageFormatSpec {
  id: ImageFormatId;
  label: string;
  ext: string;
  mime: string;
  lossless: boolean;
  supportsAlpha: boolean;
  accentColor: string;
  badgeHe?: string;
  badgeEn?: string;
  descHe: string;
  descEn: string;
}

export const IMAGE_FORMATS: ImageFormatSpec[] = [
  {
    id: 'jpg',
    label: 'JPG / JPEG',
    ext: 'jpg',
    mime: 'image/jpeg',
    lossless: false,
    supportsAlpha: false,
    accentColor: '#e11d48',
    badgeHe: 'מומלץ ל-HEIC',
    badgeEn: 'Best for HEIC',
    descHe: 'תאימות מלאה ל-Windows, הדפסה וכל אפליקציה',
    descEn: 'Universal compatibility for Windows, print & sharing',
  },
  {
    id: 'png',
    label: 'PNG',
    ext: 'png',
    mime: 'image/png',
    lossless: true,
    supportsAlpha: true,
    accentColor: '#2563eb',
    badgeHe: 'ללא איבוד איכות',
    badgeEn: 'Lossless',
    descHe: 'איכות מלאה עם שקיפות — מעולה לעריכה וגרפיקה',
    descEn: 'Lossless quality with transparency for editing',
  },
  {
    id: 'webp',
    label: 'WEBP',
    ext: 'webp',
    mime: 'image/webp',
    lossless: false,
    supportsAlpha: true,
    accentColor: '#059669',
    badgeHe: 'קל ומהיר',
    badgeEn: 'Compact Web',
    descHe: 'עד 40% קטן יותר מ-JPG באותה איכות (ווב ווואטסאפ)',
    descEn: 'Up to 40% smaller than JPG with transparency',
  },
  {
    id: 'avif',
    label: 'AVIF',
    ext: 'avif',
    mime: 'image/avif',
    lossless: false,
    supportsAlpha: true,
    accentColor: '#7c3aed',
    badgeHe: 'דור חדש',
    badgeEn: 'Next-Gen',
    descHe: 'דחיסה מודרנית מקסימלית למשקל מינימלי',
    descEn: 'Ultra-efficient next-gen image compression',
  },
  {
    id: 'bmp',
    label: 'BMP',
    ext: 'bmp',
    mime: 'image/bmp',
    lossless: true,
    supportsAlpha: false,
    accentColor: '#d97706',
    descHe: 'תמונת Bitmap לא דחוסה ל-Windows ותוכנות קלאסיות',
    descEn: 'Uncompressed classic Windows bitmap image',
  },
  {
    id: 'ico',
    label: 'ICO',
    ext: 'ico',
    mime: 'image/x-icon',
    lossless: true,
    supportsAlpha: true,
    accentColor: '#0284c7',
    badgeHe: 'אייקון 256px',
    badgeEn: '256px Icon',
    descHe: 'פורמט אייקון לתיקיות Windows ולאתרי אינטרנט',
    descEn: 'Windows desktop icon & website favicon format',
  },
];

export const IMAGE_FORMAT_MAP: Record<ImageFormatId, ImageFormatSpec> =
  IMAGE_FORMATS.reduce(
    (acc, f) => {
      acc[f.id] = f;
      return acc;
    },
    {} as Record<ImageFormatId, ImageFormatSpec>,
  );

export type ResizeMode = 'original' | 'max-width' | 'custom';

export interface ImageConvertSettings {
  format: ImageFormatId;
  quality: number; // 10..100
  resizeMode: ResizeMode;
  maxWidth: number; // e.g. 1920
  customWidth: number;
  customHeight: number;
  keepAspect: boolean;
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  backgroundColor: string;
}

export interface ImageConversionResult {
  blob: Blob;
  url: string;
  fileName: string;
  size: number;
  width: number;
  height: number;
  srcWidth: number;
  srcHeight: number;
}

const HEIC_EXTS = new Set(['heic', 'heif', 'hif']);
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heis', 'heim'];

export function isHeicByNameOrMime(file: File): boolean {
  const ext = getFileExtension(file.name);
  if (HEIC_EXTS.has(ext)) return true;
  const mime = (file.type || '').toLowerCase();
  return mime.includes('heic') || mime.includes('heif');
}

export async function detectAppleHeic(file: File): Promise<boolean> {
  if (isHeicByNameOrMime(file)) return true;
  try {
    const header = new Uint8Array(await file.slice(0, 24).arrayBuffer());
    if (header.length >= 12) {
      const text = String.fromCharCode(...header.slice(4, 16)).toLowerCase();
      if (text.startsWith('ftyp') && HEIC_BRANDS.some((b) => text.includes(b))) {
        return true;
      }
    }
  } catch {
    // ignore slice errors
  }
  return false;
}

interface DecodedImage {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  dispose: () => void;
}

async function decodeViaImgElement(blob: Blob): Promise<DecodedImage> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image in browser'));
      el.src = url;
    });
    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;
    return {
      width: w,
      height: h,
      draw: (ctx, dw, dh) => ctx.drawImage(img, 0, 0, dw, dh),
      dispose: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function decodeSvgFile(file: File): Promise<DecodedImage> {
  // Parse explicit width/height or viewBox so viewBox-only SVGs render at true dimensions (not 150px fallback)
  let explicitW: number | null = null;
  let explicitH: number | null = null;
  try {
    const svgText = await file.text();
    const openTagMatch = svgText.match(/<svg\b[^>]*>/i);
    if (openTagMatch) {
      const tag = openTagMatch[0];
      const wMatch = tag.match(/\bwidth\s*=\s*["']\s*([\d.]+)\s*(?:px)?\s*["']/i);
      const hMatch = tag.match(/\bheight\s*=\s*["']\s*([\d.]+)\s*(?:px)?\s*["']/i);
      if (wMatch && hMatch) {
        explicitW = Math.round(Number(wMatch[1]));
        explicitH = Math.round(Number(hMatch[1]));
      } else {
        const vbMatch = tag.match(
          /\bviewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i,
        );
        if (vbMatch) {
          explicitW = Math.round(Number(vbMatch[1]));
          explicitH = Math.round(Number(vbMatch[2]));
        }
      }
    }
  } catch {
    // fall back to img intrinsic sizing
  }

  const decoded = await decodeViaImgElement(file);
  if (explicitW && explicitH && explicitW > 0 && explicitH > 0) {
    return {
      ...decoded,
      width: explicitW,
      height: explicitH,
    };
  }
  return decoded;
}

async function decodeImageFile(file: File, forceHeic: boolean): Promise<DecodedImage> {
  const isHeic = forceHeic || (await detectAppleHeic(file));

  if (isHeic) {
    const { heicTo } = await import('heic-to');
    try {
      const bitmap = await heicTo({ blob: file, type: 'bitmap' });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, dw, dh) => ctx.drawImage(bitmap, 0, 0, dw, dh),
        dispose: () => bitmap.close(),
      };
    } catch {
      const pngBlob = await heicTo({ blob: file, type: 'image/png' });
      return decodeViaImgElement(pngBlob);
    }
  }

  const ext = getFileExtension(file.name);
  if (ext === 'svg' || file.type === 'image/svg+xml') {
    return decodeSvgFile(file);
  }

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, dw, dh) => ctx.drawImage(bitmap, 0, 0, dw, dh),
        dispose: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement
    }
  }

  return decodeViaImgElement(file);
}

function encodeBmpFromImageData(imageData: ImageData): Blob {
  const { width, height, data } = imageData;
  const rowSize = Math.floor((24 * width + 31) / 32) * 4;
  const pixelArraySize = rowSize * height;
  const fileSize = 54 + pixelArraySize;
  const buffer = new ArrayBuffer(fileSize);
  const view = new DataView(buffer);

  // BITMAPFILEHEADER (14 bytes)
  view.setUint8(0, 0x42); // 'B'
  view.setUint8(1, 0x4d); // 'M'
  view.setUint32(2, fileSize, true);
  view.setUint32(6, 0, true);
  view.setUint32(10, 54, true);

  // BITMAPINFOHEADER (40 bytes)
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true); // bottom-up
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(30, 0, true);
  view.setUint32(34, pixelArraySize, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  view.setUint32(46, 0, true);
  view.setUint32(50, 0, true);

  const bytes = new Uint8Array(buffer);
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width * 4;
    const dstRow = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      const si = srcRow + x * 4;
      const di = dstRow + x * 3;
      bytes[di] = data[si + 2]; // B
      bytes[di + 1] = data[si + 1]; // G
      bytes[di + 2] = data[si]; // R
    }
  }

  return new Blob([buffer], { type: 'image/bmp' });
}

async function encodeIcoFromCanvas(sourceCanvas: HTMLCanvasElement): Promise<Blob> {
  const size = 256;
  const icoCanvas = document.createElement('canvas');
  icoCanvas.width = size;
  icoCanvas.height = size;
  const ctx = icoCanvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const scale = Math.min(size / sourceCanvas.width, size / sourceCanvas.height);
  const dw = Math.max(1, Math.round(sourceCanvas.width * scale));
  const dh = Math.max(1, Math.round(sourceCanvas.height * scale));
  const dx = Math.floor((size - dw) / 2);
  const dy = Math.floor((size - dh) / 2);
  ctx.drawImage(sourceCanvas, dx, dy, dw, dh);

  const pngBlob = await canvasToBlob(icoCanvas, 'image/png', 1);
  const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());

  // 6-byte ICONDIR + 16-byte ICONDIRENTRY + PNG payload
  const out = new ArrayBuffer(22 + pngBytes.length);
  const view = new DataView(out);
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // type: 1 = ICO
  view.setUint16(4, 1, true); // count: 1 image

  view.setUint8(6, 0); // width (0 = 256)
  view.setUint8(7, 0); // height (0 = 256)
  view.setUint8(8, 0); // palette
  view.setUint8(9, 0); // reserved
  view.setUint16(10, 1, true); // color planes
  view.setUint16(12, 32, true); // bits per pixel
  view.setUint32(14, pngBytes.length, true); // image size
  view.setUint32(18, 22, true); // offset to PNG data

  new Uint8Array(out, 22).set(pngBytes);
  return new Blob([out], { type: 'image/x-icon' });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`Browser could not encode ${mime}`));
      },
      mime,
      quality,
    );
  });
}

let cachedAvifSupport: boolean | null = null;
export async function checkAvifEncodeSupport(): Promise<boolean> {
  if (cachedAvifSupport !== null) return cachedAvifSupport;
  try {
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 2;
    const blob = await canvasToBlob(c, 'image/avif', 0.8);
    cachedAvifSupport = blob.type === 'image/avif';
  } catch {
    cachedAvifSupport = false;
  }
  return cachedAvifSupport;
}

export async function generatePreviewThumbnail(
  file: File,
  isHeic: boolean,
): Promise<{ url: string; width: number; height: number } | null> {
  try {
    const decoded = await decodeImageFile(file, isHeic);
    try {
      const maxDim = 220;
      const scale = Math.min(1, maxDim / Math.max(decoded.width, decoded.height));
      const tw = Math.max(1, Math.round(decoded.width * scale));
      const th = Math.max(1, Math.round(decoded.height * scale));
      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      const ctx = c.getContext('2d')!;
      decoded.draw(ctx, tw, th);
      const blob = await canvasToBlob(c, 'image/webp', 0.82).catch(() =>
        canvasToBlob(c, 'image/jpeg', 0.82),
      );
      return {
        url: URL.createObjectURL(blob),
        width: decoded.width,
        height: decoded.height,
      };
    } finally {
      decoded.dispose();
    }
  } catch {
    return null;
  }
}

export async function convertImageFile(
  file: File,
  settings: ImageConvertSettings,
  isHeicHint = false,
  onProgress?: (pct: number) => void,
): Promise<ImageConversionResult> {
  onProgress?.(12);
  const decoded = await decodeImageFile(file, isHeicHint);
  onProgress?.(48);

  try {
    const srcW = decoded.width;
    const srcH = decoded.height;
    const rotated = settings.rotate === 90 || settings.rotate === 270;
    const baseW = rotated ? srcH : srcW;
    const baseH = rotated ? srcW : srcH;

    let outW = baseW;
    let outH = baseH;

    if (settings.resizeMode === 'max-width' && settings.maxWidth > 0 && baseW > settings.maxWidth) {
      const ratio = settings.maxWidth / baseW;
      outW = Math.round(settings.maxWidth);
      outH = Math.max(1, Math.round(baseH * ratio));
    } else if (settings.resizeMode === 'custom') {
      const cw = Math.max(0, Math.round(settings.customWidth || 0));
      const ch = Math.max(0, Math.round(settings.customHeight || 0));
      if (cw > 0 && ch > 0) {
        if (settings.keepAspect) {
          const scale = Math.min(cw / baseW, ch / baseH);
          outW = Math.max(1, Math.round(baseW * scale));
          outH = Math.max(1, Math.round(baseH * scale));
        } else {
          outW = cw;
          outH = ch;
        }
      } else if (cw > 0) {
        outW = cw;
        outH = Math.max(1, Math.round((baseH * cw) / baseW));
      } else if (ch > 0) {
        outH = ch;
        outW = Math.max(1, Math.round((baseW * ch) / baseH));
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d')!;
    const spec = IMAGE_FORMAT_MAP[settings.format];

    if (!spec.supportsAlpha) {
      ctx.fillStyle = settings.backgroundColor || '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
    }

    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    if (settings.rotate) {
      ctx.rotate((settings.rotate * Math.PI) / 180);
    }
    ctx.scale(settings.flipH ? -1 : 1, settings.flipV ? -1 : 1);

    const drawW = rotated ? outH : outW;
    const drawH = rotated ? outW : outH;
    ctx.translate(-drawW / 2, -drawH / 2);
    decoded.draw(ctx, drawW, drawH);
    ctx.restore();

    onProgress?.(76);

    const q = Math.max(0.1, Math.min(1, settings.quality / 100));
    let outBlob: Blob;
    let finalW = outW;
    let finalH = outH;

    if (settings.format === 'bmp') {
      const imgData = ctx.getImageData(0, 0, outW, outH);
      outBlob = encodeBmpFromImageData(imgData);
    } else if (settings.format === 'ico') {
      outBlob = await encodeIcoFromCanvas(canvas);
      finalW = 256;
      finalH = 256;
    } else if (settings.format === 'avif') {
      const ok = await checkAvifEncodeSupport();
      if (!ok) {
        throw new Error('AVIF_UNSUPPORTED');
      }
      outBlob = await canvasToBlob(canvas, 'image/avif', q);
    } else {
      outBlob = await canvasToBlob(canvas, spec.mime, spec.lossless ? 1 : q);
    }

    onProgress?.(100);
    const url = URL.createObjectURL(outBlob);
    const fileName = `${stripExtension(file.name)}.${spec.ext}`;

    return {
      blob: outBlob,
      url,
      fileName,
      size: outBlob.size,
      width: finalW,
      height: finalH,
      srcWidth: srcW,
      srcHeight: srcH,
    };
  } finally {
    decoded.dispose();
  }
}
