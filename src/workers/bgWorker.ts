import { preload, removeBackground } from '@imgly/background-removal';
import type { EnginePreference } from '../types/studio';

const MODEL_CACHE_NAME = 'jit-bg-onnx-models-v1';
const IDB_NAME = 'jit-bg-onnx-idb';
const IDB_STORE = 'assets';

let cacheInstalled = false;
let ortConfigured = false;
let modelReady = false;
let preloadPromise: Promise<void> | null = null;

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

const workerSelf = self as unknown as {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<SegmentRequest>) => void) | null;
  caches?: CacheStorage;
  fetch: typeof fetch;
  crossOriginIsolated?: boolean;
};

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

async function idbGet(url: string): Promise<{ buffer: ArrayBuffer; type: string } | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(url);
      req.onsuccess = () => resolve((req.result as { buffer: ArrayBuffer; type: string }) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(url: string, buffer: ArrayBuffer, type: string): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ buffer, type }, url);
  } catch {
    // Ignore quota errors
  }
}

/**
 * Installs persistent CacheStorage + IndexedDB caching for ONNX/WASM model assets inside the worker.
 */
function installWorkerModelCache(): void {
  if (cacheInstalled) return;
  cacheInstalled = true;

  try {
    const desc = Object.getOwnPropertyDescriptor(workerSelf, 'fetch');
    if (desc && desc.configurable === false && !desc.writable) {
      return;
    }

    const originalFetch = workerSelf.fetch.bind(workerSelf);
    const cachedFetch: typeof fetch = async (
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
        if (workerSelf.caches) {
          const cache = await workerSelf.caches.open(MODEL_CACHE_NAME);
          const cached = await cache.match(urlStr);
          if (cached) {
            return cached.clone();
          }
          const networkResp = await originalFetch(input, init);
          if (networkResp.ok) {
            cache.put(urlStr, networkResp.clone()).catch(() => undefined);
          }
          return networkResp;
        }

        // IndexedDB fallback when CacheStorage is unavailable
        const stored = await idbGet(urlStr);
        if (stored) {
          return new Response(stored.buffer, {
            status: 200,
            headers: { 'Content-Type': stored.type || 'application/octet-stream' },
          });
        }
        const networkResp = await originalFetch(input, init);
        if (networkResp.ok) {
          const copy = networkResp.clone();
          copy
            .arrayBuffer()
            .then((buf) => idbPut(urlStr, buf, copy.headers.get('content-type') || 'application/octet-stream'))
            .catch(() => undefined);
        }
        return networkResp;
      } catch {
        return originalFetch(input, init);
      }
    };

    Object.defineProperty(workerSelf, 'fetch', {
      value: cachedFetch,
      writable: true,
      configurable: true,
    });
  } catch {
    // Host restricts fetch override; fetchArgs force-cache still applies
  }
}

/**
 * Sets numThreads = 1 when SharedArrayBuffer / crossOriginIsolated is absent (e.g. Vercel),
 * preventing ONNX Runtime from stalling on blocked WASM pthread workers.
 */
async function configureOrtThreads(): Promise<void> {
  if (ortConfigured) return;
  ortConfigured = true;
  try {
    const ortMod = await import('onnxruntime-web');
    const ort = ortMod.default ?? ortMod;
    if (ort?.env?.wasm) {
      const canMultiThread =
        typeof SharedArrayBuffer !== 'undefined' && Boolean(workerSelf.crossOriginIsolated);
      ort.env.wasm.numThreads = canMultiThread
        ? Math.min(4, navigator.hardwareConcurrency || 2)
        : 1;
    }
  } catch {
    // Ignore if unavailable
  }
}

function warmupInWorker(model: EnginePreference): void {
  if (preloadPromise) return;
  preloadPromise = configureOrtThreads()
    .then(() =>
      preload({
        model,
        device: 'cpu',
        proxyToWorker: false,
        fetchArgs: { cache: 'force-cache' },
      })
    )
    .then(() => {
      modelReady = true;
    })
    .catch(() => {
      preloadPromise = null;
    });
}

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

function fastLocalEdgeAwareMask(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 34
): Uint8ClampedArray {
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

  // Pure math bilinear upscaling fallback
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

async function handleSegmentRequest(req: SegmentRequest): Promise<void> {
  const { id, rgbaBuffer, width, height, model, maxInferenceDim, timeoutMs } = req;

  const postProgress = (percent: number, label: string) => {
    workerSelf.postMessage({ id, type: 'progress', percent, label });
  };

  installWorkerModelCache();
  await configureOrtThreads();

  postProgress(
    15,
    modelReady ? 'Segmenting subject with Neural AI...' : `Loading Neural AI (${model})...`
  );

  const fullData = new Uint8ClampedArray(rgbaBuffer);
  const maxSide = Math.max(width, height);
  const scale = maxSide > maxInferenceDim ? maxInferenceDim / maxSide : 1;
  const workWidth = Math.max(1, Math.round(width * scale));
  const workHeight = Math.max(1, Math.round(height * scale));

  let workImageDataBytes: Uint8ClampedArray;
  let inputBlob: Blob | null = null;

  if (typeof OffscreenCanvas !== 'undefined') {
    const fullCanvas = new OffscreenCanvas(width, height);
    const fCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
    if (fCtx) {
      const imgData = fCtx.createImageData(width, height);
      imgData.data.set(fullData);
      fCtx.putImageData(imgData, 0, 0);

      if (workWidth === width && workHeight === height) {
        workImageDataBytes = fullData;
        inputBlob = await fullCanvas.convertToBlob({ type: 'image/png' });
      } else {
        const workCanvas = new OffscreenCanvas(workWidth, workHeight);
        const wCtx = workCanvas.getContext('2d', { willReadFrequently: true });
        if (wCtx) {
          wCtx.imageSmoothingEnabled = true;
          wCtx.imageSmoothingQuality = 'high';
          wCtx.drawImage(fullCanvas, 0, 0, workWidth, workHeight);
          workImageDataBytes = wCtx.getImageData(0, 0, workWidth, workHeight).data;
          inputBlob = await workCanvas.convertToBlob({ type: 'image/png' });
        } else {
          workImageDataBytes = fullData;
        }
      }
    } else {
      workImageDataBytes = fullData;
    }
  } else {
    workImageDataBytes = fullData;
  }

  let workMask: Uint8ClampedArray | null = null;
  let modelUsedLabel: string = model;

  if (inputBlob) {
    const runNeural = async (device: 'gpu' | 'cpu'): Promise<Blob> => {
      return removeBackground(inputBlob as Blob, {
        model,
        device,
        proxyToWorker: false,
        fetchArgs: { cache: 'force-cache' },
        output: { format: 'image/png', quality: 1 },
        progress: (key: string, current: number, total: number) => {
          const ratio = total > 0 ? Math.min(1, current / total) : 0.5;
          const pct = Math.round(18 + ratio * 68);
          const label = key.includes('fetch')
            ? `Caching Neural AI (${Math.round(ratio * 100)}%)...`
            : `Segmenting subject (${Math.round(ratio * 100)}%)...`;
          postProgress(pct, label);
        },
      });
    };

    try {
      const hasGpuAdapter = await (async () => {
        try {
          const nav = navigator as unknown as {
            gpu?: { requestAdapter?: () => Promise<unknown | null> };
          };
          if (!nav.gpu?.requestAdapter) return false;
          const adapter = await nav.gpu.requestAdapter();
          return Boolean(adapter);
        } catch {
          return false;
        }
      })();

      const inferencePromise = (async () => {
        if (hasGpuAdapter && model !== 'isnet_quint8') {
          try {
            return await runNeural('gpu');
          } catch {
            return await runNeural('cpu');
          }
        }
        return await runNeural('cpu');
      })();

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Neural initialization timeout')), timeoutMs);
      });

      const resultBlob = await Promise.race([inferencePromise, timeoutPromise]);
      modelReady = true;

      if (typeof createImageBitmap !== 'undefined' && typeof OffscreenCanvas !== 'undefined') {
        const bitmap = await createImageBitmap(resultBlob);
        try {
          const outCanvas = new OffscreenCanvas(workWidth, workHeight);
          const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
          if (outCtx) {
            outCtx.drawImage(bitmap, 0, 0, workWidth, workHeight);
            const outData = outCtx.getImageData(0, 0, workWidth, workHeight).data;
            const rawMask = new Uint8ClampedArray(workWidth * workHeight);
            for (let i = 0; i < rawMask.length; i++) {
              rawMask[i] = outData[i * 4 + 3];
            }
            workMask = refineAlphaIntegrity(rawMask, workWidth, workHeight);
          }
        } finally {
          bitmap.close();
        }
      }
    } catch {
      warmupInWorker(model);
      postProgress(82, 'Applying instant local edge-aware cutout...');
      workMask = fastLocalEdgeAwareMask(workImageDataBytes, workWidth, workHeight, 34);
      modelUsedLabel = `${model} (fast fallback)`;
    }
  }

  if (!workMask) {
    workMask = fastLocalEdgeAwareMask(workImageDataBytes, workWidth, workHeight, 34);
    modelUsedLabel = `${model} (fast fallback)`;
  }

  postProgress(94, 'Upscaling Full-HD mask & defringing edges...');
  const fullAlphaMask = upscaleMaskBilinear(workMask, workWidth, workHeight, width, height);

  postProgress(100, 'Cutout complete');
  const alphaBuffer = fullAlphaMask.buffer;
  workerSelf.postMessage(
    {
      id,
      type: 'result',
      alphaBuffer,
      modelUsed: modelUsedLabel,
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
      message: err instanceof Error ? err.message : 'Worker segmentation failed.',
    });
  });
};
