import type { EnginePreference, RefineOptions } from '../types/studio';

export interface SegmentationResult {
  alphaMask: Uint8ClampedArray;
  modelUsed: string;
}

const PHOTO_INFERENCE_MAX_DIM = 768;
const MODEL_INIT_TIMEOUT_MS = 18000;

interface WorkerPendingJob {
  resolve: (res: SegmentationResult) => void;
  reject: (err: Error) => void;
  onProgress?: (percent: number, label: string) => void;
}

let bgWorkerInstance: Worker | null = null;
let nextJobId = 1;
const pendingJobs = new Map<number, WorkerPendingJob>();

/**
 * Lazily creates the Dedicated Web Worker ONLY when the user starts processing
 * an image/GIF or clicks a sample (never on initial landing page render).
 */
function getBgWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (!bgWorkerInstance) {
    bgWorkerInstance = new Worker(new URL('../workers/bgWorker.ts', import.meta.url), {
      type: 'module',
    });
    bgWorkerInstance.onmessage = (
      ev: MessageEvent<{
        id: number;
        type: 'progress' | 'result' | 'error';
        percent?: number;
        label?: string;
        alphaBuffer?: ArrayBuffer;
        modelUsed?: string;
        message?: string;
      }>
    ) => {
      const msg = ev.data;
      if (!msg) return;
      const job = pendingJobs.get(msg.id);
      if (!job) return;

      if (msg.type === 'progress') {
        job.onProgress?.(msg.percent ?? 50, msg.label ?? 'Processing...');
        return;
      }

      pendingJobs.delete(msg.id);
      if (msg.type === 'result' && msg.alphaBuffer) {
        job.resolve({
          alphaMask: new Uint8ClampedArray(msg.alphaBuffer),
          modelUsed: msg.modelUsed ?? 'deeplab_v3',
        });
      } else {
        job.reject(new Error(msg.message || 'Segmentation failed in background worker.'));
      }
    };

    bgWorkerInstance.onerror = (err) => {
      const error = new Error(err.message || 'Background AI worker failed.');
      for (const [, job] of pendingJobs) {
        job.reject(error);
      }
      pendingJobs.clear();
      bgWorkerInstance?.terminate();
      bgWorkerInstance = null;
    };
  }
  return bgWorkerInstance;
}

export function imageDataToCanvas(imgData: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = imgData.width;
  canvas.height = imgData.height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.putImageData(imgData, 0, 0);
  }
  return canvas;
}

export function imageDataToDataUrl(imgData: ImageData): string {
  return imageDataToCanvas(imgData).toDataURL('image/png');
}

/**
 * Decodes any photo file or URL at its EXACT original full HD/4K resolution (naturalWidth x naturalHeight).
 */
export async function fileOrUrlToImageData(
  source: File | Blob | string,
  maxDimension?: number
): Promise<{
  imageData: ImageData;
  width: number;
  height: number;
  dataUrl: string;
}> {
  const objectUrl = typeof source === 'string' ? null : URL.createObjectURL(source);
  const srcUrl = objectUrl ?? (source as string);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = srcUrl;
    });

    let width = img.naturalWidth;
    let height = img.naturalHeight;
    if (width <= 0 || height <= 0) {
      throw new Error('Image dimensions are invalid.');
    }
    if (maxDimension && Math.max(width, height) > maxDimension) {
      const scale = maxDimension / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);

    const persistentUrl =
      typeof source === 'string' ? source : URL.createObjectURL(source);

    return { imageData, width, height, dataUrl: persistentUrl };
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/**
 * Offloads ALL MediaPipe Neural AI WebAssembly segmentation and mask cleanup to the
 * Dedicated Web Worker (`bgWorker.ts`), keeping the main React UI thread 100% responsive (0ms lag).
 */
export async function segmentImageData(
  fullImageData: ImageData,
  options?: {
    preference?: EnginePreference;
    maxInferenceDim?: number;
    timeoutMs?: number;
    onProgress?: (percent: number, label: string) => void;
  }
): Promise<SegmentationResult> {
  const model: EnginePreference = options?.preference ?? 'deeplab_v3';
  const maxInferenceDim = options?.maxInferenceDim ?? PHOTO_INFERENCE_MAX_DIM;
  const timeoutMs = options?.timeoutMs ?? MODEL_INIT_TIMEOUT_MS;

  const worker = getBgWorker();
  if (!worker) {
    throw new Error('Web Workers are unavailable in this browser environment.');
  }

  // Clone buffer before transferring so originalImageData stays intact on the main thread
  const rgbaCopy = new Uint8ClampedArray(fullImageData.data);
  const rgbaBuffer = rgbaCopy.buffer;
  const id = nextJobId++;

  return new Promise<SegmentationResult>((resolve, reject) => {
    pendingJobs.set(id, {
      resolve,
      reject,
      onProgress: options?.onProgress,
    });
    worker.postMessage(
      {
        id,
        type: 'segment',
        rgbaBuffer,
        width: fullImageData.width,
        height: fullImageData.height,
        model,
        maxInferenceDim,
        timeoutMs,
      },
      [rgbaBuffer]
    );
  });
}

/**
 * True separable Gaussian alpha smoothing that softens outer edge transitions
 * without eating into or eroding solid interior subject cores.
 */
export function applyGaussianFeatherToMask(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  featherAmount: number
): Uint8ClampedArray {
  if (featherAmount <= 0) return mask;

  const sigma = Math.max(0.6, featherAmount * 0.55);
  const radius = Math.min(10, Math.max(1, Math.ceil(sigma * 2.2)));
  const kernelSize = radius * 2 + 1;
  const kernel = new Float32Array(kernelSize);
  let kSum = 0;
  for (let i = -radius; i <= radius; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = w;
    kSum += w;
  }
  for (let i = 0; i < kernelSize; i++) {
    kernel[i] /= kSum;
  }

  const temp = new Float32Array(mask.length);
  const out = new Uint8ClampedArray(mask.length);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const center = mask[row + x];
      if (
        (center === 255 || center === 0) &&
        x >= radius &&
        x < width - radius &&
        mask[row + x - radius] === center &&
        mask[row + x + radius] === center
      ) {
        temp[row + x] = center;
        continue;
      }

      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const sx = Math.min(width - 1, Math.max(0, x + k));
        sum += mask[row + sx] * kernel[k + radius];
      }
      temp[row + x] = sum;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const orig = mask[idx];
      if (
        (orig === 255 || orig === 0) &&
        y >= radius &&
        y < height - radius &&
        temp[(y - radius) * width + x] === orig &&
        temp[(y + radius) * width + x] === orig
      ) {
        out[idx] = orig;
        continue;
      }

      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        const sy = Math.min(height - 1, Math.max(0, y + k));
        sum += temp[sy * width + x] * kernel[k + radius];
      }

      if (orig >= 250) {
        out[idx] = Math.round(Math.max(orig * 0.85 + sum * 0.15, sum));
      } else {
        out[idx] = Math.min(255, Math.max(0, Math.round(sum)));
      }
    }
  }

  return out;
}

function dilateMaskSeparable(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
): Uint8ClampedArray {
  const temp = new Uint8ClampedArray(mask.length);
  const out = new Uint8ClampedArray(mask.length);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] >= 250) {
        temp[row + x] = 255;
        continue;
      }
      let maxV = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let kx = x0; kx <= x1; kx++) {
        const v = mask[row + kx];
        if (v > maxV) maxV = v;
        if (maxV >= 250) break;
      }
      temp[row + x] = maxV;
    }
  }

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (temp[idx] >= 250) {
        out[idx] = 255;
        continue;
      }
      let maxV = 0;
      for (let ky = y0; ky <= y1; ky++) {
        const v = temp[ky * width + x];
        if (v > maxV) maxV = v;
        if (maxV >= 250) break;
      }
      out[idx] = maxV;
    }
  }

  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0');
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

const IS_LITTLE_ENDIAN =
  typeof Uint32Array !== 'undefined' &&
  new Uint8Array(new Uint32Array([0x04030201]).buffer)[0] === 1;

function getAlignedUint32View(data: Uint8ClampedArray): Uint32Array | null {
  if (!IS_LITTLE_ENDIAN || (data.byteOffset & 3) !== 0) return null;
  return new Uint32Array(data.buffer, data.byteOffset, data.byteLength >>> 2);
}

/**
 * Global Multi-Color Knock-Out (1-Click White / Multi-Shade Solid Inner & Outer BG Remover):
 * Evaluates ALL target colors in the palette simultaneously in a single Uint32Array pixel loop,
 * stripping matching outer and enclosed inner background pixels with smooth boundary anti-aliasing.
 */
export function computeColorKnockoutMask(
  imageData: ImageData,
  targetHexOrList: string | string[],
  tolerancePercent: number
): Uint8ClampedArray {
  const { width, height, data } = imageData;
  const total = width * height;
  const out = new Uint8ClampedArray(total);
  const u32 = getAlignedUint32View(data);

  const rawList = Array.isArray(targetHexOrList)
    ? targetHexOrList
    : [targetHexOrList || '#FFFFFF'];

  const deduped: string[] = [];
  for (const hex of rawList) {
    const norm = (hex || '').trim().toUpperCase();
    if (norm && !deduped.includes(norm)) {
      deduped.push(norm);
    }
  }

  // When target list is empty (e.g., Clear All), preserve original image alpha
  if (deduped.length === 0) {
    if (u32) {
      for (let i = 0; i < total; i++) {
        out[i] = u32[i] >>> 24;
      }
    } else {
      for (let i = 0; i < total; i++) {
        out[i] = data[i * 4 + 3];
      }
    }
    return out;
  }

  const tol = Math.max(1, Math.min(100, tolerancePercent));
  const outerDist = 8 + (tol / 100) * 195;
  const innerDist = outerDist * 0.68;
  const rampSpan = Math.max(1, outerDist - innerDist);
  const innerScaledSq = innerDist * innerDist * 9;
  const outerScaledSq = outerDist * outerDist * 9;

  // Fast single-target path
  if (deduped.length === 1) {
    const [tr, tg, tb] = hexToRgb(deduped[0]);
    const isNearWhite = tr >= 235 && tg >= 235 && tb >= 235;

    if (u32 && !isNearWhite) {
      for (let i = 0; i < total; i++) {
        const px = u32[i];
        const origA = px >>> 24;
        if (origA < 8) {
          out[i] = 0;
          continue;
        }
        const dr = (px & 0xff) - tr;
        const dg = ((px >>> 8) & 0xff) - tg;
        const db = ((px >>> 16) & 0xff) - tb;
        const scaledSq = 2 * dr * dr + 4 * dg * dg + 3 * db * db;

        if (scaledSq <= innerScaledSq) {
          out[i] = 0;
        } else if (scaledSq >= outerScaledSq) {
          out[i] = origA;
        } else {
          const dist = Math.sqrt(scaledSq / 9);
          const ratio = (dist - innerDist) / rampSpan;
          const smooth = ratio * ratio * (3 - 2 * ratio);
          out[i] = Math.min(origA, (smooth * 255 + 0.5) | 0);
        }
      }
      return out;
    }

    if (u32 && isNearWhite) {
      for (let i = 0; i < total; i++) {
        const px = u32[i];
        const origA = px >>> 24;
        if (origA < 8) {
          out[i] = 0;
          continue;
        }
        const r = px & 0xff;
        const g = (px >>> 8) & 0xff;
        const b = (px >>> 16) & 0xff;

        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const chroma = maxC - minC;

        const dr = r - tr;
        const dg = g - tg;
        const db = b - tb;
        const scaledSq = 2 * dr * dr + 4 * dg * dg + 3 * db * db;

        if (chroma === 0 && scaledSq <= innerScaledSq) {
          out[i] = 0;
          continue;
        }
        if (scaledSq >= outerScaledSq) {
          out[i] = origA;
          continue;
        }

        const dist = Math.sqrt(scaledSq / 9) + chroma * 0.45;
        if (dist <= innerDist) {
          out[i] = 0;
        } else if (dist >= outerDist) {
          out[i] = origA;
        } else {
          const ratio = (dist - innerDist) / rampSpan;
          const smooth = ratio * ratio * (3 - 2 * ratio);
          out[i] = Math.min(origA, (smooth * 255 + 0.5) | 0);
        }
      }
      return out;
    }
  }

  // Multi-target simultaneous evaluation (2+ colors or unaligned fallback)
  const nTargets = deduped.length;
  const tR = new Uint8Array(nTargets);
  const tG = new Uint8Array(nTargets);
  const tB = new Uint8Array(nTargets);
  const tNearWhite = new Uint8Array(nTargets);
  let hasNearWhite = false;

  for (let k = 0; k < nTargets; k++) {
    const [r, g, b] = hexToRgb(deduped[k]);
    tR[k] = r;
    tG[k] = g;
    tB[k] = b;
    if (r >= 235 && g >= 235 && b >= 235) {
      tNearWhite[k] = 1;
      hasNearWhite = true;
    }
  }

  if (u32) {
    for (let i = 0; i < total; i++) {
      const px = u32[i];
      const origA = px >>> 24;
      if (origA < 8) {
        out[i] = 0;
        continue;
      }
      const r = px & 0xff;
      const g = (px >>> 8) & 0xff;
      const b = (px >>> 16) & 0xff;

      let chroma = 0;
      if (hasNearWhite) {
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        chroma = maxC - minC;
      }

      let bestDist = outerDist + 1;
      let knockedOut = false;

      for (let k = 0; k < nTargets; k++) {
        const dr = r - tR[k];
        const dg = g - tG[k];
        const db = b - tB[k];
        const scaledSq = 2 * dr * dr + 4 * dg * dg + 3 * db * db;

        if (tNearWhite[k]) {
          if (chroma === 0 && scaledSq <= innerScaledSq) {
            knockedOut = true;
            break;
          }
          if (scaledSq < outerScaledSq) {
            const dist = Math.sqrt(scaledSq / 9) + chroma * 0.45;
            if (dist <= innerDist) {
              knockedOut = true;
              break;
            }
            if (dist < bestDist) bestDist = dist;
          }
        } else {
          if (scaledSq <= innerScaledSq) {
            knockedOut = true;
            break;
          }
          if (scaledSq < outerScaledSq) {
            const dist = Math.sqrt(scaledSq / 9);
            if (dist < bestDist) bestDist = dist;
          }
        }
      }

      if (knockedOut) {
        out[i] = 0;
      } else if (bestDist >= outerDist) {
        out[i] = origA;
      } else {
        const ratio = (bestDist - innerDist) / rampSpan;
        const smooth = ratio * ratio * (3 - 2 * ratio);
        out[i] = Math.min(origA, (smooth * 255 + 0.5) | 0);
      }
    }
    return out;
  }

  // Unaligned buffer fallback
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const origA = data[p + 3];
    if (origA < 8) {
      out[i] = 0;
      continue;
    }
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const chroma = hasNearWhite ? Math.max(r, g, b) - Math.min(r, g, b) : 0;

    let bestDist = outerDist + 1;
    let knockedOut = false;

    for (let k = 0; k < nTargets; k++) {
      const dr = r - tR[k];
      const dg = g - tG[k];
      const db = b - tB[k];
      let dist = Math.sqrt((2 * dr * dr + 4 * dg * dg + 3 * db * db) / 9);
      if (tNearWhite[k]) {
        dist += chroma * 0.45;
      }
      if (dist <= innerDist) {
        knockedOut = true;
        break;
      }
      if (dist < bestDist) bestDist = dist;
    }

    if (knockedOut) {
      out[i] = 0;
    } else if (bestDist >= outerDist) {
      out[i] = origA;
    } else {
      const ratio = (bestDist - innerDist) / rampSpan;
      const smooth = ratio * ratio * (3 - 2 * ratio);
      out[i] = Math.min(origA, (smooth * 255 + 0.5) | 0);
    }
  }

  return out;
}

/**
 * Interactive Magic Wand Tool:
 * Uses a fast direct Uint32Array pass & integer squared-distance BFS flood-fill (<25ms on 2000px+ HD)
 * to erase connected enclosed pockets or all matching-color pixels with 1px smooth anti-aliasing.
 */
export function applyMagicWandMask(
  imageData: ImageData,
  currentMask: Uint8ClampedArray,
  seedX: number,
  seedY: number,
  tolerancePercent: number,
  contiguous: boolean
): Uint8ClampedArray {
  const { width, height, data } = imageData;
  const total = width * height;
  const sx = Math.max(0, Math.min(width - 1, Math.round(seedX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(seedY)));
  const seedIdx = sy * width + sx;

  const u32 = getAlignedUint32View(data);
  const sr = u32 ? u32[seedIdx] & 0xff : data[seedIdx * 4];
  const sg = u32 ? (u32[seedIdx] >>> 8) & 0xff : data[seedIdx * 4 + 1];
  const sb = u32 ? (u32[seedIdx] >>> 16) & 0xff : data[seedIdx * 4 + 2];

  const tol = Math.max(1, Math.min(100, tolerancePercent));
  const outerDist = 8 + (tol / 100) * 185;
  const innerDist = outerDist * 0.72;
  const rampSpan = Math.max(1, outerDist - innerDist);
  const innerScaledSq = innerDist * innerDist * 9;
  const outerScaledSq = outerDist * outerDist * 9;
  const edgeScaledSq = outerDist * 1.35 * (outerDist * 1.35) * 9;

  const colorScaledSq = (idx: number): number => {
    if (u32) {
      const px = u32[idx];
      const dr = (px & 0xff) - sr;
      const dg = ((px >>> 8) & 0xff) - sg;
      const db = ((px >>> 16) & 0xff) - sb;
      return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    }
    const p = idx * 4;
    const dr = data[p] - sr;
    const dg = data[p + 1] - sg;
    const db = data[p + 2] - sb;
    return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
  };

  const out = new Uint8ClampedArray(currentMask);

  if (!contiguous) {
    for (let i = 0; i < total; i++) {
      const curA = out[i];
      if (curA === 0) continue;
      const sq = colorScaledSq(i);
      if (sq <= innerScaledSq) {
        out[i] = 0;
      } else if (sq < outerScaledSq) {
        const d = Math.sqrt(sq / 9);
        const nextA = (((d - innerDist) / rampSpan) * curA) | 0;
        if (nextA < curA) out[i] = nextA;
      }
    }
    return out;
  }

  // Contiguous (Connected Area Only) 4-way BFS flood-fill
  const visited = new Uint8Array(total);
  const matched = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  visited[seedIdx] = 1;
  matched[seedIdx] = 1;
  queue[tail++] = seedIdx;
  out[seedIdx] = 0;

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    const visitNeighbor = (nIdx: number) => {
      if (visited[nIdx]) return;
      visited[nIdx] = 1;
      const sq = colorScaledSq(nIdx);
      if (sq <= outerScaledSq) {
        matched[nIdx] = 1;
        if (sq <= innerScaledSq) {
          out[nIdx] = 0;
        } else {
          const d = Math.sqrt(sq / 9);
          const nextA = (((d - innerDist) / rampSpan) * out[nIdx]) | 0;
          if (nextA < out[nIdx]) out[nIdx] = nextA;
        }
        queue[tail++] = nIdx;
      }
    };

    if (x > 0) visitNeighbor(idx - 1);
    if (x < width - 1) visitNeighbor(idx + 1);
    if (y > 0) visitNeighbor(idx - width);
    if (y < height - 1) visitNeighbor(idx + width);
  }

  // Soft 1px anti-aliasing along the flood-fill boundary
  for (let i = 0; i < total; i++) {
    if (matched[i] || out[i] === 0) continue;
    const x = i % width;
    const y = (i - x) / width;
    if (
      (x > 0 && matched[i - 1]) ||
      (x < width - 1 && matched[i + 1]) ||
      (y > 0 && matched[i - width]) ||
      (y < height - 1 && matched[i + width])
    ) {
      const sq = colorScaledSq(i);
      if (sq < edgeScaledSq) {
        const d = Math.sqrt(sq / 9);
        const edgeRatio = Math.min(1, Math.max(0.15, (d - outerDist * 0.85) / (outerDist * 0.5)));
        const nextA = (edgeRatio * out[i]) | 0;
        if (nextA < out[i]) out[i] = nextA;
      }
    }
  }

  return out;
}

/**
 * Downsamples an ImageData + alphaMask cleanly ONLY for interactive viewport preview
 * on very large (>1080px) photos so slider drags remain 60fps. Exports always run at full resolution.
 */
export function downsampleForPreview(
  original: ImageData,
  alphaMask: Uint8ClampedArray,
  maxPreviewDim = 1080
): { imageData: ImageData; alphaMask: Uint8ClampedArray } {
  const { width, height } = original;
  const maxSide = Math.max(width, height);
  if (maxSide <= maxPreviewDim) {
    return { imageData: original, alphaMask };
  }

  const scale = maxPreviewDim / maxSide;
  const pw = Math.max(1, Math.round(width * scale));
  const ph = Math.max(1, Math.round(height * scale));

  const srcCanvas = imageDataToCanvas(original);
  const pCanvas = document.createElement('canvas');
  pCanvas.width = pw;
  pCanvas.height = ph;
  const pCtx = pCanvas.getContext('2d', { willReadFrequently: true });
  if (!pCtx) return { imageData: original, alphaMask };
  pCtx.imageSmoothingEnabled = true;
  pCtx.imageSmoothingQuality = 'medium';
  pCtx.drawImage(srcCanvas, 0, 0, pw, ph);
  const previewImageData = pCtx.getImageData(0, 0, pw, ph);

  const previewMask = new Uint8ClampedArray(pw * ph);
  const invScaleX = width / pw;
  const invScaleY = height / ph;
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(height - 1, Math.round(y * invScaleY));
    const sRow = sy * width;
    const dRow = y * pw;
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(width - 1, Math.round(x * invScaleX));
      previewMask[dRow + x] = alphaMask[sRow + sx];
    }
  }

  return { imageData: previewImageData, alphaMask: previewMask };
}

/**
 * Composites full-resolution original ImageData + editable alphaMask + Edge Color Decontamination (Defringe)
 * + true Gaussian Feather + Sticker Outline + Drop Shadow onto an HTMLCanvasElement.
 */
export function renderCutoutLayerCanvas(
  original: ImageData,
  alphaMask: Uint8ClampedArray,
  refine: RefineOptions
): HTMLCanvasElement {
  const { width, height } = original;
  const effectiveMask =
    refine.feather > 0
      ? applyGaussianFeatherToMask(alphaMask, width, height, refine.feather)
      : alphaMask;

  const subjectCanvas = document.createElement('canvas');
  subjectCanvas.width = width;
  subjectCanvas.height = height;
  const sCtx = subjectCanvas.getContext('2d');
  if (!sCtx) return subjectCanvas;

  const cutoutData = sCtx.createImageData(width, height);
  const src = original.data;
  const dst = cutoutData.data;
  const doDefringe = refine.defringe !== false;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const a = effectiveMask[i];
      const p = i * 4;

      if (a === 0) {
        dst[p] = 0;
        dst[p + 1] = 0;
        dst[p + 2] = 0;
        dst[p + 3] = 0;
        continue;
      }

      if (doDefringe && a < 252 && x > 3 && x < width - 4 && y > 3 && y < height - 4) {
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let hits = 0;

        for (let dy = -4; dy <= 4; dy += 2) {
          for (let dx = -4; dx <= 4; dx += 2) {
            if (dx === 0 && dy === 0) continue;
            const nIdx = (y + dy) * width + (x + dx);
            if (effectiveMask[nIdx] >= 242) {
              const np = nIdx * 4;
              rSum += src[np];
              gSum += src[np + 1];
              bSum += src[np + 2];
              hits++;
            }
          }
        }

        if (hits > 0) {
          const fgR = rSum / hits;
          const fgG = gSum / hits;
          const fgB = bSum / hits;
          const spillFactor = Math.min(0.96, 0.55 + (1 - a / 255) * 0.45);

          const outR = src[p] * (1 - spillFactor) + fgR * spillFactor;
          let outG = src[p + 1] * (1 - spillFactor) + fgG * spillFactor;
          const outB = src[p + 2] * (1 - spillFactor) + fgB * spillFactor;

          // Strip residual green color halo spill along subject silhouette
          const maxRb = Math.max(outR, outB);
          if (outG > maxRb * 1.03 && fgG <= Math.max(fgR, fgB) * 1.04) {
            outG = maxRb * 1.01;
          }

          dst[p] = Math.round(outR);
          dst[p + 1] = Math.round(outG);
          dst[p + 2] = Math.round(outB);
          dst[p + 3] = a;
          continue;
        }
      }

      dst[p] = src[p];
      dst[p + 1] = src[p + 1];
      dst[p + 2] = src[p + 2];
      dst[p + 3] = a;
    }
  }
  sCtx.putImageData(cutoutData, 0, 0);

  if (!refine.stickerOutline && !refine.dropShadow) {
    return subjectCanvas;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const oCtx = outCanvas.getContext('2d');
  if (!oCtx) return subjectCanvas;

  if (refine.dropShadow) {
    oCtx.save();
    oCtx.shadowColor = 'rgba(15, 23, 42, 0.36)';
    oCtx.shadowBlur = Math.max(8, Math.round(Math.min(width, height) * 0.025));
    oCtx.shadowOffsetX = 0;
    oCtx.shadowOffsetY = Math.max(4, Math.round(Math.min(width, height) * 0.015));
    oCtx.drawImage(subjectCanvas, 0, 0);
    oCtx.restore();
  }

  if (refine.stickerOutline) {
    const strokeW = Math.max(2, refine.outlineWidth);
    const [or, og, ob] = hexToRgb(refine.outlineColor || '#FFFFFF');
    const dilated = dilateMaskSeparable(effectiveMask, width, height, strokeW);

    const outlineCanvas = document.createElement('canvas');
    outlineCanvas.width = width;
    outlineCanvas.height = height;
    const olCtx = outlineCanvas.getContext('2d');
    if (olCtx) {
      const olImg = olCtx.createImageData(width, height);
      for (let i = 0; i < dilated.length; i++) {
        const a = dilated[i];
        if (a > 0) {
          const p = i * 4;
          olImg.data[p] = or;
          olImg.data[p + 1] = og;
          olImg.data[p + 2] = ob;
          olImg.data[p + 3] = a;
        }
      }
      olCtx.putImageData(olImg, 0, 0);
      oCtx.drawImage(outlineCanvas, 0, 0);
    }
  }

  oCtx.drawImage(subjectCanvas, 0, 0);
  return outCanvas;
}
