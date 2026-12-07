import type { EnginePreference, RefineOptions } from '../types/studio';

export interface SegmentationResult {
  alphaMask: Uint8ClampedArray;
  modelUsed: string;
}

const PHOTO_INFERENCE_MAX_DIM = 768;
const MODEL_INIT_TIMEOUT_MS = 6000;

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
          modelUsed: msg.modelUsed ?? 'isnet_quint8',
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
 * Lightweight (<3ms) edge-aware flood-fill for instant static preview thumbnails
 * without loading any AI models or Web Workers.
 */
export function fastLocalEdgeCutout(imageData: ImageData, tolerance = 34): Uint8ClampedArray {
  const { width, height, data } = imageData;
  const total = width * height;
  const alphaMask = new Uint8ClampedArray(total).fill(255);

  const samples: Array<[number, number, number]> = [];
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));

  for (let x = 0; x < width; x += stepX) {
    const topIdx = x * 4;
    const botIdx = ((height - 1) * width + x) * 4;
    samples.push([data[topIdx], data[topIdx + 1], data[topIdx + 2]]);
    samples.push([data[botIdx], data[botIdx + 1], data[botIdx + 2]]);
  }
  for (let y = 0; y < height; y += stepY) {
    const leftIdx = y * width * 4;
    const rightIdx = (y * width + width - 1) * 4;
    samples.push([data[leftIdx], data[leftIdx + 1], data[leftIdx + 2]]);
    samples.push([data[rightIdx], data[rightIdx + 1], data[rightIdx + 2]]);
  }

  const palette: Array<[number, number, number]> = [];
  for (const s of samples) {
    if (!palette.some((p) => Math.hypot(s[0] - p[0], s[1] - p[1], s[2] - p[2]) < 20)) {
      palette.push(s);
      if (palette.length >= 16) break;
    }
  }

  const minColorDist = (r: number, g: number, b: number): number => {
    let best = 999;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const d = Math.hypot(r - p[0], g - p[1], b - p[2]);
      if (d < best) best = d;
    }
    return best;
  };

  const visited = new Uint8Array(total);
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (idx: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p = idx * 4;
    if (data[p + 3] < 25 || minColorDist(data[p], data[p + 1], data[p + 2]) <= tolerance) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    tryEnqueue(x);
    tryEnqueue((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    tryEnqueue(y * width);
    tryEnqueue(y * width + width - 1);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    const pCur = idx * 4;
    const cr = data[pCur];
    const cg = data[pCur + 1];
    const cb = data[pCur + 2];

    const checkNeighbor = (nIdx: number) => {
      if (visited[nIdx]) return;
      const p = nIdx * 4;
      const distPalette = minColorDist(data[p], data[p + 1], data[p + 2]);
      const distLocal = Math.hypot(data[p] - cr, data[p + 1] - cg, data[p + 2] - cb);
      if (distPalette <= tolerance || (distPalette <= tolerance * 1.45 && distLocal <= 14)) {
        visited[nIdx] = 1;
        bgMask[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    };

    if (x > 0) checkNeighbor(idx - 1);
    if (x < width - 1) checkNeighbor(idx + 1);
    if (y > 0) checkNeighbor(idx - width);
    if (y < height - 1) checkNeighbor(idx + width);
  }

  for (let i = 0; i < total; i++) {
    if (bgMask[i]) {
      alphaMask[i] = 0;
    } else {
      const x = i % width;
      const y = (i - x) / width;
      let bgNeighbors = 0;
      if (x > 0 && bgMask[i - 1]) bgNeighbors++;
      if (x < width - 1 && bgMask[i + 1]) bgNeighbors++;
      if (y > 0 && bgMask[i - width]) bgNeighbors++;
      if (y < height - 1 && bgMask[i + width]) bgNeighbors++;
      if (bgNeighbors > 0) {
        const p = i * 4;
        const dist = minColorDist(data[p], data[p + 1], data[p + 2]);
        const ratio = Math.min(1, Math.max(0, (dist - tolerance * 0.55) / (tolerance * 0.85)));
        alphaMask[i] = Math.round(ratio * 240);
      }
    }
  }

  return alphaMask;
}

/**
 * Offloads ALL Neural AI ONNX WebAssembly segmentation and pixel processing to the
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
  const model: EnginePreference = options?.preference ?? 'isnet_quint8';
  const maxInferenceDim = options?.maxInferenceDim ?? PHOTO_INFERENCE_MAX_DIM;
  const timeoutMs = options?.timeoutMs ?? MODEL_INIT_TIMEOUT_MS;

  const worker = getBgWorker();
  if (!worker) {
    options?.onProgress?.(80, 'Applying fast local cutout...');
    const alphaMask = fastLocalEdgeCutout(fullImageData, 34);
    options?.onProgress?.(100, 'Cutout complete');
    return { alphaMask, modelUsed: `${model} (local)` };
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

/**
 * Global Color Knock-Out (1-Click White / Solid Inner & Outer BG Remover):
 * Strips ALL matching target-color pixels across the entire image—both outside AND inside
 * enclosed regions (maps, continents, letters, stamps, handles)—with smooth anti-aliased edges.
 */
export function computeColorKnockoutMask(
  imageData: ImageData,
  targetHex: string,
  tolerancePercent: number
): Uint8ClampedArray {
  const { width, height, data } = imageData;
  const total = width * height;
  const out = new Uint8ClampedArray(total);
  const [tr, tg, tb] = hexToRgb(targetHex || '#FFFFFF');

  const tol = Math.max(1, Math.min(100, tolerancePercent));
  // Weighted perceptual color radius (max distance in weighted space ~255)
  const outerDist = 8 + (tol / 100) * 195;
  const innerDist = outerDist * 0.68;
  const rampSpan = Math.max(1, outerDist - innerDist);
  const isNearWhite = tr >= 235 && tg >= 235 && tb >= 235;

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

    const dr = r - tr;
    const dg = g - tg;
    const db = b - tb;
    // Perceptual RGB distance
    let dist = Math.sqrt((2 * dr * dr + 4 * dg * dg + 3 * db * db) / 9);

    // For near-white knockouts, preserve tinted/colored lines even at higher tolerance
    if (isNearWhite) {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const chroma = maxC - minC;
      dist += chroma * 0.45;
    }

    if (dist <= innerDist) {
      out[i] = 0;
    } else if (dist >= outerDist) {
      out[i] = origA;
    } else {
      const ratio = (dist - innerDist) / rampSpan;
      const smooth = ratio * ratio * (3 - 2 * ratio); // smoothstep anti-aliasing
      out[i] = Math.min(origA, Math.round(smooth * 255));
    }
  }

  return out;
}

/**
 * Interactive Magic Wand Tool:
 * Erases either a connected enclosed pocket (Contiguous BFS flood-fill) or all matching-color
 * pixels across the canvas, with smooth 1px edge anti-aliasing and full Undo/Redo support.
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
  const seedP = seedIdx * 4;

  const sr = data[seedP];
  const sg = data[seedP + 1];
  const sb = data[seedP + 2];

  const tol = Math.max(1, Math.min(100, tolerancePercent));
  const outerDist = 8 + (tol / 100) * 185;
  const innerDist = outerDist * 0.72;
  const rampSpan = Math.max(1, outerDist - innerDist);

  const colorDist = (idx: number): number => {
    const p = idx * 4;
    const dr = data[p] - sr;
    const dg = data[p + 1] - sg;
    const db = data[p + 2] - sb;
    return Math.sqrt((2 * dr * dr + 4 * dg * dg + 3 * db * db) / 9);
  };

  const out = new Uint8ClampedArray(currentMask);

  if (!contiguous) {
    for (let i = 0; i < total; i++) {
      if (out[i] === 0) continue;
      const d = colorDist(i);
      if (d <= innerDist) {
        out[i] = 0;
      } else if (d < outerDist) {
        const ratio = (d - innerDist) / rampSpan;
        const nextA = Math.round(ratio * out[i]);
        if (nextA < out[i]) out[i] = nextA;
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
      const d = colorDist(nIdx);
      if (d <= outerDist) {
        matched[nIdx] = 1;
        if (d <= innerDist) {
          out[nIdx] = 0;
        } else {
          const ratio = (d - innerDist) / rampSpan;
          const nextA = Math.round(ratio * out[nIdx]);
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

  // Soft 1px anti-aliasing along the flood-fill boundary to eliminate jagged stair-steps
  for (let i = 0; i < total; i++) {
    if (matched[i] || out[i] === 0) continue;
    const x = i % width;
    const y = (i - x) / width;
    const touchesErased =
      (x > 0 && matched[i - 1]) ||
      (x < width - 1 && matched[i + 1]) ||
      (y > 0 && matched[i - width]) ||
      (y < height - 1 && matched[i + width]);
    if (touchesErased) {
      const d = colorDist(i);
      if (d < outerDist * 1.35) {
        const edgeRatio = Math.min(1, Math.max(0.15, (d - outerDist * 0.85) / (outerDist * 0.5)));
        out[i] = Math.min(out[i], Math.round(edgeRatio * out[i]));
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

      if (doDefringe && a < 248 && x > 2 && x < width - 3 && y > 2 && y < height - 3) {
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let hits = 0;

        for (let dy = -3; dy <= 3; dy += 2) {
          for (let dx = -3; dx <= 3; dx += 2) {
            if (dx === 0 && dy === 0) continue;
            const nIdx = (y + dy) * width + (x + dx);
            if (effectiveMask[nIdx] >= 244) {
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
          const spillFactor = Math.min(0.92, 0.45 + (1 - a / 255) * 0.55);

          const outR = src[p] * (1 - spillFactor) + fgR * spillFactor;
          let outG = src[p + 1] * (1 - spillFactor) + fgG * spillFactor;
          const outB = src[p + 2] * (1 - spillFactor) + fgB * spillFactor;

          const maxRb = Math.max(outR, outB);
          if (outG > maxRb * 1.06 && fgG <= Math.max(fgR, fgB) * 1.05) {
            outG = maxRb * 1.02;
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
