import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import type { EnginePreference } from '../types/studio';

const MODEL_CACHE_NAME = 'jit-mediapipe-models-v1';
const IDB_NAME = 'jit-mediapipe-idb';
const IDB_STORE = 'models';

const MEDIAPIPE_WASM_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm';

const MODEL_URLS: Record<EnginePreference, string> = {
  deeplab_v3:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/deeplab_v3/float32/1/deeplab_v3.tflite',
  selfie_multiclass:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
};

interface SegmentRequest {
  id: number;
  type: 'segment';
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  model: EnginePreference;
  maxInferenceDim: number;
  timeoutMs: number;
}

type ModuleFactoryFn = (moduleArg?: Record<string, unknown>) => Promise<unknown>;

const workerSelf = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<SegmentRequest>) => void) | null;
  caches?: CacheStorage;
  location: Location;
  importScripts?: (...urls: string[]) => never;
  ModuleFactory?: ModuleFactoryFn;
  Module?: Record<string, unknown>;
};

interface ResolvedWasmContext {
  wasmBinaryPath: string;
  factory: ModuleFactoryFn;
}

let wasmContextPromise: Promise<ResolvedWasmContext> | null = null;
let creationChain: Promise<unknown> = Promise.resolve();
const modelBufferCache = new Map<EnginePreference, Uint8Array>();
const segmenterCache = new Map<EnginePreference, Promise<ImageSegmenter>>();

function ensureModuleWorkerCompatibility(): void {
  // In ES module workers (`type: 'module'`), importScripts is undefined.
  // Keeping a TypeError-throwing stub ensures MediaPipe never touches `document`.
  if (typeof workerSelf.importScripts !== 'function') {
    workerSelf.importScripts = () => {
      throw new TypeError('Module worker uses dynamic ES module import');
    };
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(url: string): Promise<ArrayBuffer | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(url);
      req.onsuccess = () => resolve((req.result as ArrayBuffer) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(url: string, buffer: ArrayBuffer): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(buffer, url);
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchModelBufferCached(
  model: EnginePreference,
  onProgress?: (percent: number, label: string) => void
): Promise<Uint8Array> {
  const mem = modelBufferCache.get(model);
  if (mem) return mem;

  const url = MODEL_URLS[model];

  // 1. Check CacheStorage
  if (workerSelf.caches) {
    try {
      const cache = await workerSelf.caches.open(MODEL_CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        const buf = new Uint8Array(await cached.arrayBuffer());
        modelBufferCache.set(model, buf);
        return buf;
      }
    } catch {
      // Fall through to IndexedDB / network
    }
  }

  // 2. Check IndexedDB
  const idbBuf = await idbGet(url);
  if (idbBuf && idbBuf.byteLength > 0) {
    const buf = new Uint8Array(idbBuf);
    modelBufferCache.set(model, buf);
    return buf;
  }

  // 3. Download once from Google Cloud Storage CDN & cache permanently
  onProgress?.(20, `Downloading MediaPipe AI (${model})...`);
  const resp = await fetch(url, { mode: 'cors', cache: 'force-cache' });
  if (!resp.ok) {
    throw new Error(`Failed to fetch MediaPipe model (${resp.status}).`);
  }

  if (workerSelf.caches) {
    try {
      const cache = await workerSelf.caches.open(MODEL_CACHE_NAME);
      await cache.put(url, resp.clone());
    } catch {
      // Ignore cache write errors
    }
  }

  const arrBuf = await resp.arrayBuffer();
  void idbPut(url, arrBuf);

  const bytes = new Uint8Array(arrBuf);
  modelBufferCache.set(model, bytes);
  return bytes;
}

async function resolveWasmFromBase(baseUrl: string): Promise<ResolvedWasmContext> {
  const fileset = await FilesetResolver.forVisionTasks(baseUrl, true);
  const loaderUrl = fileset.wasmLoaderPath;
  const binaryUrl = fileset.wasmBinaryPath;

  const mod = (await import(/* @vite-ignore */ loaderUrl)) as {
    default?: ModuleFactoryFn;
  };
  const factory = mod?.default ?? workerSelf.ModuleFactory;
  if (typeof factory !== 'function') {
    throw new Error(`MediaPipe ModuleFactory unavailable from ${loaderUrl}`);
  }

  return {
    wasmBinaryPath: binaryUrl,
    factory,
  };
}

async function getWasmContext(): Promise<ResolvedWasmContext> {
  ensureModuleWorkerCompatibility();
  if (!wasmContextPromise) {
    const localBase = `${workerSelf.location.origin}/mediapipe-wasm`;
    wasmContextPromise = resolveWasmFromBase(MEDIAPIPE_WASM_CDN)
      .catch(() => resolveWasmFromBase(localBase))
      .catch((err) => {
        wasmContextPromise = null;
        throw err;
      });
  }
  return wasmContextPromise;
}

function enqueueWasmCreate<T>(task: () => Promise<T>): Promise<T> {
  const next = creationChain.then(task, task);
  creationChain = next.catch(() => undefined);
  return next;
}

async function getSegmenter(
  model: EnginePreference,
  onProgress?: (percent: number, label: string) => void
): Promise<ImageSegmenter> {
  const existing = segmenterCache.get(model);
  if (existing) return existing;

  const loader = (async () => {
    const [wasmCtx, modelBytes] = await Promise.all([
      getWasmContext(),
      fetchModelBufferCached(model, onProgress),
    ]);

    onProgress?.(48, 'Initializing MediaPipe Neural Segmenter...');

    const createWithDelegate = async (delegate: 'GPU' | 'CPU'): Promise<ImageSegmenter> => {
      return enqueueWasmCreate(async () => {
        const workerCanvas =
          typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : undefined;

        // Re-bind cached ModuleFactory before every createFromOptions call because
        // MediaPipe clears `self.ModuleFactory = void 0` after initialization (including before GPU->CPU fallback).
        workerSelf.ModuleFactory = wasmCtx.factory;
        workerSelf.Module = undefined;

        return ImageSegmenter.createFromOptions(
          {
            wasmLoaderPath: '',
            wasmBinaryPath: wasmCtx.wasmBinaryPath,
          },
          {
            baseOptions: {
              // Pass a fresh Uint8Array copy so Emscripten never consumes the cached buffer
              modelAssetBuffer: new Uint8Array(modelBytes),
              delegate,
            },
            canvas: workerCanvas,
            runningMode: 'IMAGE',
            outputConfidenceMasks: true,
            outputCategoryMask: false,
          }
        );
      });
    };

    try {
      return await createWithDelegate('GPU');
    } catch {
      return await createWithDelegate('CPU');
    }
  })().catch((err) => {
    segmenterCache.delete(model);
    throw err;
  });

  segmenterCache.set(model, loader);
  return loader;
}

/**
 * Runs a single MediaPipe ImageSegmenter pass on an OffscreenCanvas/ImageData and returns
 * raw smooth foreground probabilities [0..255] mapped from background confidence (1 - class0).
 */
async function runMediaPipeMask(
  model: EnginePreference,
  source: OffscreenCanvas | ImageData,
  width: number,
  height: number,
  onProgress?: (percent: number, label: string) => void
): Promise<{ rawAlpha: Uint8ClampedArray; fgCoverage: number }> {
  const segmenter = await getSegmenter(model, onProgress);
  onProgress?.(68, `Segmenting subject (${model})...`);

  return new Promise((resolve, reject) => {
    try {
      segmenter.segment(source, (result) => {
        try {
          const confMasks = result.confidenceMasks;
          if (!confMasks || confMasks.length === 0) {
            reject(new Error('MediaPipe returned no confidence masks.'));
            return;
          }

          // Class 0 is ALWAYS background in both DeepLab v3 and Selfie Multiclass
          const bgMask = confMasks[0];
          const maskW = bgMask.width;
          const maskH = bgMask.height;
          const bgFloats = bgMask.getAsFloat32Array();
          const maskLen = maskW * maskH;

          const maskAlpha = new Uint8ClampedArray(maskLen);
          let fgPixels = 0;

          // Map smooth softmax foreground probability (1 - bgProb) cleanly to [0..255]
          const lowCut = 0.16;
          const highCut = 0.62;
          const span = highCut - lowCut;

          for (let i = 0; i < maskLen; i++) {
            const fgProb = 1.0 - bgFloats[i];
            if (fgProb <= lowCut) {
              maskAlpha[i] = 0;
            } else if (fgProb >= highCut) {
              maskAlpha[i] = 255;
              fgPixels++;
            } else {
              const t = (fgProb - lowCut) / span;
              const smooth = t * t * (3 - 2 * t);
              const val = Math.round(smooth * 255);
              maskAlpha[i] = val;
              if (val >= 128) fgPixels++;
            }
          }

          const resized =
            maskW === width && maskH === height
              ? maskAlpha
              : upscaleMaskBilinear(maskAlpha, maskW, maskH, width, height);

          resolve({
            rawAlpha: resized,
            fgCoverage: maskLen > 0 ? fgPixels / maskLen : 0,
          });
        } finally {
          result.close();
        }
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error('MediaPipe inference failed.'));
    }
  });
}

function dilateBinaryOrSoft(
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
      let maxV = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let kx = x0; kx <= x1; kx++) {
        const v = mask[row + kx];
        if (v > maxV) maxV = v;
        if (maxV === 255) break;
      }
      temp[row + x] = maxV;
    }
  }

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      let maxV = 0;
      for (let ky = y0; ky <= y1; ky++) {
        const v = temp[ky * width + x];
        if (v > maxV) maxV = v;
        if (maxV === 255) break;
      }
      out[y * width + x] = maxV;
    }
  }
  return out;
}

function erodeBinaryOrSoft(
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
      let minV = 255;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      for (let kx = x0; kx <= x1; kx++) {
        const v = mask[row + kx];
        if (v < minV) minV = v;
        if (minV === 0) break;
      }
      temp[row + x] = minV;
    }
  }

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x++) {
      let minV = 255;
      for (let ky = y0; ky <= y1; ky++) {
        const v = temp[ky * width + x];
        if (v < minV) minV = v;
        if (minV === 0) break;
      }
      out[y * width + x] = minV;
    }
  }
  return out;
}

/**
 * Targeted 1.5px Gaussian boundary smoothing that softens outer contours
 * without eroding solid interior foreground cores.
 */
function applyBoundaryFeather15px(
  mask: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  // 5-tap separable Gaussian approximation for sigma ~ 1.15 (~1.5px effective edge feather)
  const k = [0.06136, 0.24477, 0.38774, 0.24477, 0.06136];
  const total = width * height;
  const temp = new Float32Array(total);
  const out = new Uint8ClampedArray(mask);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const c = mask[row + x];
      if (
        (c === 0 || c === 255) &&
        x >= 2 &&
        x < width - 2 &&
        mask[row + x - 2] === c &&
        mask[row + x - 1] === c &&
        mask[row + x + 1] === c &&
        mask[row + x + 2] === c
      ) {
        temp[row + x] = c;
        continue;
      }
      let sum = 0;
      for (let d = -2; d <= 2; d++) {
        const sx = Math.min(width - 1, Math.max(0, x + d));
        sum += mask[row + sx] * k[d + 2];
      }
      temp[row + x] = sum;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const orig = mask[idx];
      if (
        (orig === 0 || orig === 255) &&
        y >= 2 &&
        y < height - 2 &&
        temp[(y - 2) * width + x] === orig &&
        temp[(y - 1) * width + x] === orig &&
        temp[(y + 1) * width + x] === orig &&
        temp[(y + 2) * width + x] === orig
      ) {
        out[idx] = orig;
        continue;
      }
      let sum = 0;
      for (let d = -2; d <= 2; d++) {
        const sy = Math.min(height - 1, Math.max(0, y + d));
        sum += temp[sy * width + x] * k[d + 2];
      }
      if (orig >= 248) {
        out[idx] = Math.round(Math.max(orig * 0.72 + sum * 0.28, sum));
      } else {
        out[idx] = Math.min(255, Math.max(0, Math.round(sum)));
      }
    }
  }

  return out;
}

/**
 * Studio-Grade Post-Processing Pipeline:
 * 1) Morphological Closing (Dilate -> Erode) to bridge small interior gaps inside soil/objects
 * 2) Interior Hole Filling via border-seeded BFS (100% solid enclosed subjects)
 * 3) Disconnected Floating Speck Removal (discards foreground islands < 1% of image area)
 * 4) 1.5px Smooth Boundary Alpha Matting
 */
function postProcessNeuralMask(
  rawMask: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const total = width * height;
  if (total === 0) return rawMask;

  // Step 1: Morphological closing (radius = 2) on foreground region while keeping soft outer feathering
  const dilated = dilateBinaryOrSoft(rawMask, width, height, 2);
  const closed = erodeBinaryOrSoft(dilated, width, height, 2);
  const out = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i++) {
    // Only fill interior gaps gained from closing; never expand outer halo past small bridges
    out[i] = rawMask[i] >= 240 ? 255 : rawMask[i] <= 10 && closed[i] < 128 ? 0 : Math.max(rawMask[i], closed[i] >= 180 ? 255 : rawMask[i]);
  }

  // Step 2: Fill interior enclosed holes via border-seeded BFS
  const bgVisited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const seedBg = (idx: number) => {
    if (!bgVisited[idx] && out[idx] < 128) {
      bgVisited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    seedBg(x);
    seedBg((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    seedBg(y * width);
    seedBg(y * width + width - 1);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0 && !bgVisited[idx - 1] && out[idx - 1] < 128) {
      bgVisited[idx - 1] = 1;
      queue[tail++] = idx - 1;
    }
    if (x < width - 1 && !bgVisited[idx + 1] && out[idx + 1] < 128) {
      bgVisited[idx + 1] = 1;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && !bgVisited[idx - width] && out[idx - width] < 128) {
      bgVisited[idx - width] = 1;
      queue[tail++] = idx - width;
    }
    if (y < height - 1 && !bgVisited[idx + width] && out[idx + width] < 128) {
      bgVisited[idx + width] = 1;
      queue[tail++] = idx + width;
    }
  }

  // Fill enclosed holes (any background pocket not connected to outer edge, up to 8% of image area)
  const maxHoleFillArea = Math.max(128, Math.floor(total * 0.08));
  const holeQueue = new Int32Array(total);

  for (let i = 0; i < total; i++) {
    if (bgVisited[i] || out[i] >= 128) continue;

    let hHead = 0;
    let hTail = 0;
    bgVisited[i] = 1;
    holeQueue[hTail++] = i;

    while (hHead < hTail) {
      const idx = holeQueue[hHead++];
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0 && !bgVisited[idx - 1] && out[idx - 1] < 128) {
        bgVisited[idx - 1] = 1;
        holeQueue[hTail++] = idx - 1;
      }
      if (x < width - 1 && !bgVisited[idx + 1] && out[idx + 1] < 128) {
        bgVisited[idx + 1] = 1;
        holeQueue[hTail++] = idx + 1;
      }
      if (y > 0 && !bgVisited[idx - width] && out[idx - width] < 128) {
        bgVisited[idx - width] = 1;
        holeQueue[hTail++] = idx - width;
      }
      if (y < height - 1 && !bgVisited[idx + width] && out[idx + width] < 128) {
        bgVisited[idx + width] = 1;
        holeQueue[hTail++] = idx + width;
      }
    }

    if (hTail <= maxHoleFillArea) {
      for (let k = 0; k < hTail; k++) {
        out[holeQueue[k]] = 255;
      }
    }
  }

  // Step 3: Remove disconnected floating specks (< 1% of image area) while keeping primary components
  const fgVisited = new Uint8Array(total);
  const compQueue = new Int32Array(total);
  const components: Array<{ pixels: Int32Array }> = [];
  let maxCompSize = 0;
  let maxCompIdx = -1;

  for (let i = 0; i < total; i++) {
    if (fgVisited[i] || out[i] < 96) continue;

    let cHead = 0;
    let cTail = 0;
    fgVisited[i] = 1;
    compQueue[cTail++] = i;

    while (cHead < cTail) {
      const idx = compQueue[cHead++];
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0 && !fgVisited[idx - 1] && out[idx - 1] >= 96) {
        fgVisited[idx - 1] = 1;
        compQueue[cTail++] = idx - 1;
      }
      if (x < width - 1 && !fgVisited[idx + 1] && out[idx + 1] >= 96) {
        fgVisited[idx + 1] = 1;
        compQueue[cTail++] = idx + 1;
      }
      if (y > 0 && !fgVisited[idx - width] && out[idx - width] >= 96) {
        fgVisited[idx - width] = 1;
        compQueue[cTail++] = idx - width;
      }
      if (y < height - 1 && !fgVisited[idx + width] && out[idx + width] >= 96) {
        fgVisited[idx + width] = 1;
        compQueue[cTail++] = idx + width;
      }
    }

    const pixels = compQueue.slice(0, cTail);
    const compIdx = components.length;
    components.push({ pixels });
    if (cTail > maxCompSize) {
      maxCompSize = cTail;
      maxCompIdx = compIdx;
    }
  }

  const minIslandArea = Math.max(32, Math.floor(total * 0.01));
  for (let c = 0; c < components.length; c++) {
    const comp = components[c];
    if (c !== maxCompIdx && comp.pixels.length < minIslandArea) {
      for (let k = 0; k < comp.pixels.length; k++) {
        out[comp.pixels[k]] = 0;
      }
    }
  }

  // Zero out isolated tiny semi-transparent halos that didn't belong to any retained foreground island
  for (let i = 0; i < total; i++) {
    if (out[i] > 0 && out[i] < 96) {
      const x = i % width;
      const y = (i - x) / width;
      const nearSolid =
        (x > 0 && out[i - 1] >= 96) ||
        (x < width - 1 && out[i + 1] >= 96) ||
        (y > 0 && out[i - width] >= 96) ||
        (y < height - 1 && out[i + width] >= 96);
      if (!nearSolid) {
        out[i] = 0;
      }
    }
  }

  // Step 4: Smooth 1.5px boundary feathering
  return applyBoundaryFeather15px(out, width, height);
}

function upscaleMaskBilinear(
  workMask: Uint8ClampedArray,
  workW: number,
  workH: number,
  fullW: number,
  fullH: number
): Uint8ClampedArray {
  if (workW === fullW && workH === fullH) {
    return workMask;
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const maskCanvas = new OffscreenCanvas(workW, workH);
    const mCtx = maskCanvas.getContext('2d');
    if (mCtx) {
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

      const outCanvas = new OffscreenCanvas(fullW, fullH);
      const oCtx = outCanvas.getContext('2d', { willReadFrequently: true });
      if (oCtx) {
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
    }
  }

  const fullMask = new Uint8ClampedArray(fullW * fullH);
  const scaleX = workW / fullW;
  const scaleY = workH / fullH;
  for (let y = 0; y < fullH; y++) {
    const sy = Math.min(workH - 1, y * scaleY);
    const y0 = Math.floor(sy);
    const y1 = Math.min(workH - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < fullW; x++) {
      const sx = Math.min(workW - 1, x * scaleX);
      const x0 = Math.floor(sx);
      const x1 = Math.min(workW - 1, x0 + 1);
      const fx = sx - x0;
      const v00 = workMask[y0 * workW + x0];
      const v10 = workMask[y0 * workW + x1];
      const v01 = workMask[y1 * workW + x0];
      const v11 = workMask[y1 * workW + x1];
      const top = v00 + (v10 - v00) * fx;
      const bot = v01 + (v11 - v01) * fx;
      fullMask[y * fullW + x] = Math.round(top + (bot - top) * fy);
    }
  }
  return fullMask;
}

async function runImglyFallback(
  rgbaBytes: Uint8ClampedArray,
  workWidth: number,
  workHeight: number,
  onProgress: (percent: number, label: string) => void
): Promise<Uint8ClampedArray> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error('OffscreenCanvas unavailable for @imgly fallback');
  }

  const workCanvas = new OffscreenCanvas(workWidth, workHeight);
  const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Canvas 2D unavailable');
  }

  const imgData = ctx.createImageData(workWidth, workHeight);
  imgData.data.set(rgbaBytes);
  ctx.putImageData(imgData, 0, 0);
  const inputBlob = await workCanvas.convertToBlob({ type: 'image/png' });

  onProgress(55, 'Switching to backup Neural AI engine...');
  const { removeBackground } = await import('@imgly/background-removal');

  const inferencePromise = removeBackground(inputBlob, {
    model: 'isnet_quint8',
    device: 'cpu',
    proxyToWorker: false,
    fetchArgs: { cache: 'force-cache' },
    output: { format: 'image/png', quality: 1 },
  });

  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('Backup neural engine timeout')), 9000);
  });

  const outBlob = await Promise.race([inferencePromise, timeoutPromise]);
  const bitmap = await createImageBitmap(outBlob);
  try {
    const outCanvas = new OffscreenCanvas(workWidth, workHeight);
    const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (!outCtx) throw new Error('Output canvas unavailable');
    outCtx.drawImage(bitmap, 0, 0, workWidth, workHeight);
    const outBytes = outCtx.getImageData(0, 0, workWidth, workHeight).data;
    const rawAlpha = new Uint8ClampedArray(workWidth * workHeight);
    for (let i = 0; i < rawAlpha.length; i++) {
      rawAlpha[i] = outBytes[i * 4 + 3];
    }
    return rawAlpha;
  } finally {
    bitmap.close();
  }
}

function offlineBorderFallbackMask(
  data: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const total = width * height;
  const alphaMask = new Uint8ClampedArray(total).fill(255);
  const samples: Array<[number, number, number]> = [];
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));

  for (let x = 0; x < width; x += stepX) {
    const t = x * 4;
    const b = ((height - 1) * width + x) * 4;
    samples.push([data[t], data[t + 1], data[t + 2]]);
    samples.push([data[b], data[b + 1], data[b + 2]]);
  }
  for (let y = 0; y < height; y += stepY) {
    const l = y * width * 4;
    const r = (y * width + width - 1) * 4;
    samples.push([data[l], data[l + 1], data[l + 2]]);
    samples.push([data[r], data[r + 1], data[r + 2]]);
  }

  const palette: Array<[number, number, number]> = [];
  for (const s of samples) {
    if (!palette.some((p) => Math.hypot(s[0] - p[0], s[1] - p[1], s[2] - p[2]) < 22)) {
      palette.push(s);
      if (palette.length >= 16) break;
    }
  }

  const minColorDist = (r: number, g: number, b: number) => {
    let best = 999;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const d = Math.hypot(r - p[0], g - p[1], b - p[2]);
      if (d < best) best = d;
    }
    return best;
  };

  const tol = 32;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const trySeed = (idx: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p = idx * 4;
    if (data[p + 3] < 25 || minColorDist(data[p], data[p + 1], data[p + 2]) <= tol) {
      alphaMask[idx] = 0;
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

    const visit = (nIdx: number) => {
      if (visited[nIdx]) return;
      visited[nIdx] = 1;
      const p = nIdx * 4;
      if (data[p + 3] < 25 || minColorDist(data[p], data[p + 1], data[p + 2]) <= tol) {
        alphaMask[nIdx] = 0;
        queue[tail++] = nIdx;
      }
    };

    if (x > 0) visit(idx - 1);
    if (x < width - 1) visit(idx + 1);
    if (y > 0) visit(idx - width);
    if (y < height - 1) visit(idx + width);
  }

  return alphaMask;
}

async function handleSegmentRequest(req: SegmentRequest): Promise<void> {
  const { id, rgbaBuffer, width, height, model, maxInferenceDim, timeoutMs } = req;

  const postProgress = (percent: number, label: string) => {
    workerSelf.postMessage({ id, type: 'progress', percent, label });
  };

  postProgress(12, `Preparing MediaPipe AI (${model})...`);

  const fullData = new Uint8ClampedArray(rgbaBuffer);
  const maxSide = Math.max(width, height);
  const scale = maxSide > maxInferenceDim ? maxInferenceDim / maxSide : 1;
  const workWidth = Math.max(1, Math.round(width * scale));
  const workHeight = Math.max(1, Math.round(height * scale));

  let workBytes: Uint8ClampedArray = fullData;
  let inferenceSource: OffscreenCanvas | ImageData;

  if (typeof OffscreenCanvas !== 'undefined') {
    const fullCanvas = new OffscreenCanvas(width, height);
    const fCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
    if (fCtx) {
      const imgData = fCtx.createImageData(width, height);
      imgData.data.set(fullData);
      fCtx.putImageData(imgData, 0, 0);

      if (workWidth === width && workHeight === height) {
        inferenceSource = fullCanvas;
      } else {
        const workCanvas = new OffscreenCanvas(workWidth, workHeight);
        const wCtx = workCanvas.getContext('2d', { willReadFrequently: true });
        if (wCtx) {
          wCtx.imageSmoothingEnabled = true;
          wCtx.imageSmoothingQuality = 'high';
          wCtx.drawImage(fullCanvas, 0, 0, workWidth, workHeight);
          workBytes = wCtx.getImageData(0, 0, workWidth, workHeight).data;
          inferenceSource = workCanvas;
        } else {
          inferenceSource = fullCanvas;
        }
      }
    } else {
      inferenceSource = new ImageData(fullData, width, height);
    }
  } else {
    inferenceSource = new ImageData(fullData, width, height);
  }

  let activeModelLabel: string = model;
  let rawMask: Uint8ClampedArray;

  try {
    const runMediaPipeWithTimeout = async () => {
      let currentModel: EnginePreference = model;
      let primary = await runMediaPipeMask(
        currentModel,
        inferenceSource,
        workWidth,
        workHeight,
        postProgress
      );

      // If general DeepLab v3 finds nearly empty foreground (e.g. tight close-up selfie), cross-check with Selfie Multiclass
      if (currentModel === 'deeplab_v3' && primary.fgCoverage < 0.015) {
        postProgress(74, 'Checking portrait segmentation precision...');
        const selfie = await runMediaPipeMask(
          'selfie_multiclass',
          inferenceSource,
          workWidth,
          workHeight,
          postProgress
        );
        if (selfie.fgCoverage > primary.fgCoverage && selfie.fgCoverage > 0.02) {
          primary = selfie;
          currentModel = 'selfie_multiclass';
        }
      }

      activeModelLabel = currentModel;
      return primary.rawAlpha;
    };

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(
        () => reject(new Error('MediaPipe initialization timeout')),
        Math.max(8000, timeoutMs)
      );
    });

    rawMask = await Promise.race([runMediaPipeWithTimeout(), timeoutPromise]);
  } catch {
    // Automatic fallback 1: @imgly/background-removal neural AI
    try {
      rawMask = await runImglyFallback(workBytes, workWidth, workHeight, postProgress);
      activeModelLabel = 'isnet_quint8 (fallback)';
    } catch {
      // Automatic fallback 2: Local smart border-flood cutout so user never hits an error
      postProgress(76, 'Applying smart edge cutout fallback...');
      rawMask = offlineBorderFallbackMask(workBytes, workWidth, workHeight);
      activeModelLabel = 'smart_edge (offline fallback)';
    }
  }

  postProgress(86, 'Filling holes & removing floating specks...');
  const cleanWorkMask = postProcessNeuralMask(rawMask, workWidth, workHeight);

  postProgress(95, 'Upscaling Full-HD mask & smoothing edges...');
  const fullAlphaMask = upscaleMaskBilinear(cleanWorkMask, workWidth, workHeight, width, height);

  postProgress(100, 'Cutout complete');
  const alphaBuffer = fullAlphaMask.buffer;
  workerSelf.postMessage(
    {
      id,
      type: 'result',
      alphaBuffer,
      modelUsed: activeModelLabel,
    },
    [alphaBuffer]
  );
}

workerSelf.onmessage = (ev: MessageEvent<SegmentRequest>) => {
  const req = ev.data;
  if (!req || req.type !== 'segment') return;
  void handleSegmentRequest(req).catch((err) => {
    workerSelf.postMessage({
      id: req.id,
      type: 'error',
      message: err instanceof Error ? err.message : 'MediaPipe worker segmentation failed.',
    });
  });
};
