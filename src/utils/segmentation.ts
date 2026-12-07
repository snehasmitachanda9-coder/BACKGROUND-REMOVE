import { preload, removeBackground } from '@imgly/background-removal';
import type { EnginePreference, RefineOptions } from '../types/studio';

export interface SegmentationResult {
  alphaMask: Uint8ClampedArray;
  modelUsed: string;
}

const PHOTO_INFERENCE_MAX_DIM = 768;
const MODEL_INIT_TIMEOUT_MS = 6000;
const MODEL_CACHE_NAME = 'jit-bg-onnx-models-v1';

let preloadStarted = false;
let modelReady = false;
let ortConfigured = false;

/**
 * Installs a persistent CacheStorage interceptor for ONNX / WASM model assets
 * so subsequent visits load in ~0.2s with zero re-downloading.
 */
export function installPersistentModelCache(): void {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  const g = window as unknown as { __jitModelFetchPatched?: boolean };
  if (g.__jitModelFetchPatched) return;
  g.__jitModelFetchPatched = true;

  try {
    const desc = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (desc && desc.configurable === false && !desc.writable) {
      return;
    }

    const originalFetch = window.fetch.bind(window);
    const cachedFetch: typeof window.fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      const isModelAsset =
        urlStr.includes('staticimgly.com') ||
        urlStr.includes('background-removal-data') ||
        urlStr.includes('onnxruntime');

      if (!isModelAsset) {
        return originalFetch(input, init);
      }

      try {
        const cache = await caches.open(MODEL_CACHE_NAME);
        const cached = await cache.match(urlStr);
        if (cached) {
          return cached.clone();
        }
        const networkResp = await originalFetch(input, init);
        if (networkResp.ok) {
          cache.put(urlStr, networkResp.clone()).catch(() => undefined);
        }
        return networkResp;
      } catch {
        return originalFetch(input, init);
      }
    };

    Object.defineProperty(window, 'fetch', {
      value: cachedFetch,
      writable: true,
      configurable: true,
    });
  } catch {
    // Host environment restricts overriding fetch; fetchArgs cache: 'force-cache' still applies
  }
}

/**
 * Configures multi-threaded WASM execution in onnxruntime-web when available.
 */
async function configureOrtThreads(): Promise<void> {
  if (ortConfigured) return;
  ortConfigured = true;
  try {
    const ortMod = await import('onnxruntime-web');
    const ort = ortMod.default ?? ortMod;
    if (ort?.env?.wasm) {
      ort.env.wasm.numThreads = Math.min(8, navigator.hardwareConcurrency || 4);
    }
  } catch {
    // @imgly/background-removal also configures numThreads internally
  }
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
 * Silently pre-warms and caches the quantized neural model (isnet_quint8) on app load.
 * Continues running in the background even if a foreground task hits the 6s timeout.
 */
export function warmupNeuralModel(model: EnginePreference = 'isnet_quint8'): void {
  installPersistentModelCache();
  if (preloadStarted) return;
  preloadStarted = true;

  void configureOrtThreads().then(() =>
    preload({
      model,
      device: 'cpu',
      proxyToWorker: false,
      fetchArgs: { cache: 'force-cache' },
    })
      .then(() => {
        modelReady = true;
      })
      .catch(() => {
        preloadStarted = false;
      })
  );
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
 * Prepares a fast offscreen inference canvas (e.g. max 768px for Photos, 480px for GIFs)
 * solely for computing the alpha mask in ~1-2 seconds.
 */
function prepareFastInferenceCanvas(
  imageData: ImageData,
  maxInferenceDim: number
): {
  canvas: HTMLCanvasElement;
  workImageData: ImageData;
  workWidth: number;
  workHeight: number;
} {
  const { width, height } = imageData;
  const maxSide = Math.max(width, height);
  if (maxSide <= maxInferenceDim) {
    return {
      canvas: imageDataToCanvas(imageData),
      workImageData: imageData,
      workWidth: width,
      workHeight: height,
    };
  }

  const scale = maxInferenceDim / maxSide;
  const workWidth = Math.max(1, Math.round(width * scale));
  const workHeight = Math.max(1, Math.round(height * scale));

  const srcCanvas = imageDataToCanvas(imageData);
  const workCanvas = document.createElement('canvas');
  workCanvas.width = workWidth;
  workCanvas.height = workHeight;
  const wCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!wCtx) {
    return {
      canvas: srcCanvas,
      workImageData: imageData,
      workWidth: width,
      workHeight: height,
    };
  }
  wCtx.imageSmoothingEnabled = true;
  wCtx.imageSmoothingQuality = 'high';
  wCtx.drawImage(srcCanvas, 0, 0, workWidth, workHeight);
  return {
    canvas: workCanvas,
    workImageData: wCtx.getImageData(0, 0, workWidth, workHeight),
    workWidth,
    workHeight,
  };
}

/**
 * Cleans alpha mask:
 * 1. Snaps high-confidence foreground (>=236 -> 255) and clear background (<=10 -> 0).
 * 2. Fills tiny enclosed internal subject pinholes (< 0.35% of area) surrounded by solid foreground.
 */
function refineAlphaIntegrity(
  mask: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const total = width * height;
  const out = new Uint8ClampedArray(mask);

  for (let i = 0; i < total; i++) {
    const a = out[i];
    if (a >= 236) out[i] = 255;
    else if (a <= 10) out[i] = 0;
  }

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx: number) => {
    if (!visited[idx] && out[idx] < 128) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    trySeed(x);
    trySeed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    trySeed(y * width);
    trySeed(y * width + width - 1);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0 && !visited[idx - 1] && out[idx - 1] < 128) {
      visited[idx - 1] = 1;
      queue[tail++] = idx - 1;
    }
    if (x < width - 1 && !visited[idx + 1] && out[idx + 1] < 128) {
      visited[idx + 1] = 1;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && !visited[idx - width] && out[idx - width] < 128) {
      visited[idx - width] = 1;
      queue[tail++] = idx - width;
    }
    if (y < height - 1 && !visited[idx + width] && out[idx + width] < 128) {
      visited[idx + width] = 1;
      queue[tail++] = idx + width;
    }
  }

  const maxPinholeArea = Math.max(64, Math.floor(total * 0.0035));
  const compQueue = new Int32Array(total);

  for (let i = 0; i < total; i++) {
    if (visited[i] || out[i] >= 128) continue;

    let cHead = 0;
    let cTail = 0;
    visited[i] = 1;
    compQueue[cTail++] = i;

    while (cHead < cTail) {
      const idx = compQueue[cHead++];
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0 && !visited[idx - 1] && out[idx - 1] < 128) {
        visited[idx - 1] = 1;
        compQueue[cTail++] = idx - 1;
      }
      if (x < width - 1 && !visited[idx + 1] && out[idx + 1] < 128) {
        visited[idx + 1] = 1;
        compQueue[cTail++] = idx + 1;
      }
      if (y > 0 && !visited[idx - width] && out[idx - width] < 128) {
        visited[idx - width] = 1;
        compQueue[cTail++] = idx - width;
      }
      if (y < height - 1 && !visited[idx + width] && out[idx + width] < 128) {
        visited[idx + width] = 1;
        compQueue[cTail++] = idx + width;
      }
    }

    if (cTail <= maxPinholeArea) {
      for (let k = 0; k < cTail; k++) {
        out[compQueue[k]] = 255;
      }
    }
  }

  return out;
}

/**
 * Fast local edge-aware segmentation fallback used ONLY when neural model initialization
 * exceeds the 6-second timeout on slow internet while the AI model continues caching in the background.
 */
function fastLocalEdgeAwareMask(imageData: ImageData, tolerance = 34): Uint8ClampedArray {
  const { width, height, data } = imageData;
  const total = width * height;
  const alphaMask = new Uint8ClampedArray(total).fill(255);

  let transparentCount = 0;
  for (let i = 0; i < total; i++) {
    if (data[i * 4 + 3] < 20) transparentCount++;
  }
  if (transparentCount > total * 0.08) {
    for (let i = 0; i < total; i++) {
      alphaMask[i] = data[i * 4 + 3];
    }
    return alphaMask;
  }

  const samples: Array<[number, number, number]> = [];
  const stepX = Math.max(1, Math.floor(width / 36));
  const stepY = Math.max(1, Math.floor(height / 36));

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
      if (palette.length >= 20) break;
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
      if (data[p + 3] < 25) {
        visited[nIdx] = 1;
        bgMask[nIdx] = 1;
        queue[tail++] = nIdx;
        return;
      }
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
 * Smoothly upscales an inference mask back onto the full-resolution HD original image.
 */
function upscaleMaskToFull(
  workMask: Uint8ClampedArray,
  workW: number,
  workH: number,
  fullW: number,
  fullH: number
): Uint8ClampedArray {
  if (workW === fullW && workH === fullH) {
    return workMask;
  }

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = workW;
  maskCanvas.height = workH;
  const mCtx = maskCanvas.getContext('2d');
  if (!mCtx) return new Uint8ClampedArray(fullW * fullH).fill(255);

  const mImg = mCtx.createImageData(workW, workH);
  for (let i = 0; i < workMask.length; i++) {
    const a = workMask[i];
    const p = i * 4;
    mImg.data[p] = a;
    mImg.data[p + 1] = a;
    mImg.data[p + 2] = a;
    mImg.data[p + 3] = 255;
  }
  mCtx.putImageData(mImg, 0, 0);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = fullW;
  outCanvas.height = fullH;
  const oCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!oCtx) return new Uint8ClampedArray(fullW * fullH).fill(255);

  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';
  oCtx.drawImage(maskCanvas, 0, 0, fullW, fullH);
  const upscaledData = oCtx.getImageData(0, 0, fullW, fullH).data;

  const fullMask = new Uint8ClampedArray(fullW * fullH);
  for (let i = 0; i < fullMask.length; i++) {
    fullMask[i] = upscaledData[i * 4];
  }
  return fullMask;
}

/**
 * Fast Neural AI Segmentation Pipeline:
 * 1. Pre-cached quantized model (isnet_quint8 default) with persistent CacheStorage & multi-threaded WASM.
 * 2. Offscreen inference resize (768px Photo / 480px GIF) -> upscaled back to full HD original resolution.
 * 3. Non-blocking 6-second timeout guard: falls back cleanly while model continues caching in background.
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
  installPersistentModelCache();
  await configureOrtThreads();

  const model: EnginePreference = options?.preference ?? 'isnet_quint8';
  const maxDim = options?.maxInferenceDim ?? PHOTO_INFERENCE_MAX_DIM;
  const timeoutMs = options?.timeoutMs ?? MODEL_INIT_TIMEOUT_MS;

  options?.onProgress?.(15, modelReady ? 'Segmenting subject with Neural AI...' : `Loading Neural AI (${model})...`);

  const {
    canvas: workCanvas,
    workImageData,
    workWidth,
    workHeight,
  } = prepareFastInferenceCanvas(fullImageData, maxDim);

  const blob = await new Promise<Blob | null>((resolve) =>
    workCanvas.toBlob(resolve, 'image/png')
  );
  if (!blob) {
    throw new Error('Failed to encode image buffer for segmentation.');
  }

  const runNeural = async (device: 'gpu' | 'cpu'): Promise<Blob> => {
    return removeBackground(blob, {
      model,
      device,
      proxyToWorker: false,
      fetchArgs: { cache: 'force-cache' },
      output: { format: 'image/png', quality: 1 },
      progress: (key: string, current: number, total: number) => {
        if (!options?.onProgress) return;
        const ratio = total > 0 ? Math.min(1, current / total) : 0.5;
        const pct = Math.round(18 + ratio * 68);
        const label = key.includes('fetch')
          ? `Caching Neural AI (${Math.round(ratio * 100)}%)...`
          : `Segmenting subject (${Math.round(ratio * 100)}%)...`;
        options.onProgress(pct, label);
      },
    });
  };

  let workMask: Uint8ClampedArray | null = null;
  let modelUsedLabel: string = model;

  try {
    const inferencePromise = (async () => {
      try {
        return await runNeural('gpu');
      } catch {
        return await runNeural('cpu');
      }
    })();

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Neural initialization timeout (6s)')), timeoutMs);
    });

    const resultBlob = await Promise.race([inferencePromise, timeoutPromise]);
    modelReady = true;

    const url = URL.createObjectURL(resultBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode neural mask.'));
        el.src = url;
      });

      const outCanvas = document.createElement('canvas');
      outCanvas.width = workWidth;
      outCanvas.height = workHeight;
      const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
      if (outCtx) {
        outCtx.drawImage(img, 0, 0, workWidth, workHeight);
        const outData = outCtx.getImageData(0, 0, workWidth, workHeight).data;
        const rawMask = new Uint8ClampedArray(workWidth * workHeight);
        for (let i = 0; i < rawMask.length; i++) {
          rawMask[i] = outData[i * 4 + 3];
        }
        workMask = refineAlphaIntegrity(rawMask, workWidth, workHeight);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    // Keep background preload alive so next run has cached model ready immediately
    warmupNeuralModel(model);
    options?.onProgress?.(82, 'Applying instant local edge-aware cutout...');
    workMask = fastLocalEdgeAwareMask(workImageData, 34);
    modelUsedLabel = `${model} (fast fallback)`;
  }

  if (!workMask) {
    workMask = fastLocalEdgeAwareMask(workImageData, 34);
    modelUsedLabel = `${model} (fast fallback)`;
  }

  options?.onProgress?.(94, 'Upscaling Full-HD mask & defringing edges...');
  const fullAlphaMask = upscaleMaskToFull(
    workMask,
    workWidth,
    workHeight,
    fullImageData.width,
    fullImageData.height
  );

  options?.onProgress?.(100, 'Cutout complete');
  return { alphaMask: fullAlphaMask, modelUsed: modelUsedLabel };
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

/**
 * Composites full-resolution original ImageData + editable alphaMask + Edge Color Decontamination (Defringe)
 * + true Gaussian Feather + Sticker Outline + Drop Shadow onto a full-HD HTMLCanvasElement.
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

          let outR = src[p] * (1 - spillFactor) + fgR * spillFactor;
          let outG = src[p + 1] * (1 - spillFactor) + fgG * spillFactor;
          let outB = src[p + 2] * (1 - spillFactor) + fgB * spillFactor;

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
        const p = i * 4;
        olImg.data[p] = or;
        olImg.data[p + 1] = og;
        olImg.data[p + 2] = ob;
        olImg.data[p + 3] = dilated[i];
      }
      olCtx.putImageData(olImg, 0, 0);
      oCtx.drawImage(outlineCanvas, 0, 0);
    }
  }

  oCtx.drawImage(subjectCanvas, 0, 0);
  return outCanvas;
}
