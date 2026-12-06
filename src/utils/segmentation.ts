import { removeBackground } from '@imgly/background-removal';
import type { EnginePreference, RefineOptions } from '../types/studio';

export interface SegmentationResult {
  alphaMask: Uint8ClampedArray;
  engineUsed: 'ai' | 'smart-fallback';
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

export async function fileOrUrlToImageData(
  source: File | Blob | string,
  maxDimension = 1800
): Promise<{
  imageData: ImageData;
  width: number;
  height: number;
  dataUrl: string;
}> {
  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = url;
    });

    let width = img.naturalWidth;
    let height = img.naturalHeight;
    if (Math.max(width, height) > maxDimension) {
      const scale = maxDimension / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable.');
    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/png');

    return { imageData, width, height, dataUrl };
  } finally {
    if (typeof source !== 'string') {
      URL.revokeObjectURL(url);
    }
  }
}

/**
 * Automatic smart edge-flood-fill + color-distance + soft edge feathering fallback engine.
 * Works 100% offline/instantaneously with zero external model fetches.
 */
export function smartEdgeRemoveBackground(
  imageData: ImageData,
  tolerance = 36
): Uint8ClampedArray {
  const { width, height, data } = imageData;
  const total = width * height;
  const alphaMask = new Uint8ClampedArray(total);
  alphaMask.fill(255);

  // If image already contains strong alpha transparency, respect existing alpha and clean edges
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

  // Sample border ring pixels to build a multi-cluster background palette
  const samples: Array<[number, number, number]> = [];
  const stepX = Math.max(1, Math.floor(width / 32));
  const stepY = Math.max(1, Math.floor(height / 32));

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

  // Deduplicate/cluster border samples into representative colors
  const palette: Array<[number, number, number]> = [];
  for (const s of samples) {
    let found = false;
    for (const p of palette) {
      const dist = Math.hypot(s[0] - p[0], s[1] - p[1], s[2] - p[2]);
      if (dist < 22) {
        found = true;
        break;
      }
    }
    if (!found && palette.length < 18) {
      palette.push(s);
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

  // BFS Flood fill from all 4 outer borders
  const visited = new Uint8Array(total);
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (idx: number) => {
    if (visited[idx]) return;
    visited[idx] = 1;
    const p = idx * 4;
    if (data[p + 3] < 25) {
      bgMask[idx] = 1;
      queue[tail++] = idx;
      return;
    }
    const d = minColorDist(data[p], data[p + 1], data[p + 2]);
    if (d <= tolerance) {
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

    const neighbors: number[] = [];
    if (x > 0) neighbors.push(idx - 1);
    if (x < width - 1) neighbors.push(idx + 1);
    if (y > 0) neighbors.push(idx - width);
    if (y < height - 1) neighbors.push(idx + width);

    const pCur = idx * 4;
    const cr = data[pCur];
    const cg = data[pCur + 1];
    const cb = data[pCur + 2];

    for (let i = 0; i < neighbors.length; i++) {
      const nIdx = neighbors[i];
      if (visited[nIdx]) continue;
      const p = nIdx * 4;
      if (data[p + 3] < 25) {
        visited[nIdx] = 1;
        bgMask[nIdx] = 1;
        queue[tail++] = nIdx;
        continue;
      }
      const distPalette = minColorDist(data[p], data[p + 1], data[p + 2]);
      const distLocal = Math.hypot(data[p] - cr, data[p + 1] - cg, data[p + 2] - cb);
      if (distPalette <= tolerance || (distPalette <= tolerance * 1.45 && distLocal <= 14)) {
        visited[nIdx] = 1;
        bgMask[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }

  // Soft edge feathering around flood-fill boundary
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
        const ratio = Math.min(1, Math.max(0, (dist - tolerance * 0.65) / (tolerance * 0.9)));
        alphaMask[i] = Math.round(ratio * 225);
      }
    }
  }

  return alphaMask;
}

/**
 * Runs primary @imgly/background-removal AI segmentation with timeout + automatic fallback.
 */
export async function segmentImageData(
  imageData: ImageData,
  options?: {
    preference?: EnginePreference;
    model?: 'isnet_fp16' | 'isnet_quint8';
    timeoutMs?: number;
    onProgress?: (percent: number, label: string) => void;
  }
): Promise<SegmentationResult> {
  const preference = options?.preference ?? 'auto';
  if (preference === 'smart-key') {
    options?.onProgress?.(65, 'Applying smart edge segmentation...');
    const mask = smartEdgeRemoveBackground(imageData, 36);
    options?.onProgress?.(100, 'Complete');
    return { alphaMask: mask, engineUsed: 'smart-fallback' };
  }

  const canvas = imageDataToCanvas(imageData);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    return {
      alphaMask: smartEdgeRemoveBackground(imageData, 36),
      engineUsed: 'smart-fallback',
    };
  }

  const timeoutMs = options?.timeoutMs ?? 28000;

  try {
    const aiPromise = removeBackground(blob, {
      model: options?.model ?? 'isnet_quint8',
      proxyToWorker: true,
      output: {
        format: 'image/png',
        quality: 1,
      },
      progress: (key: string, current: number, total: number) => {
        if (!options?.onProgress) return;
        const ratio = total > 0 ? Math.min(1, current / total) : 0.4;
        const pct = Math.round(ratio * 100);
        const label = key.includes('fetch')
          ? `Loading AI segmentation model (${pct}%)...`
          : `Segmenting subject (${pct}%)...`;
        options.onProgress(pct, label);
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('AI segmentation timed out')), timeoutMs);
    });

    const resultBlob = await Promise.race([aiPromise, timeoutPromise]);
    const url = URL.createObjectURL(resultBlob);

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode AI output'));
        el.src = url;
      });

      const outCanvas = document.createElement('canvas');
      outCanvas.width = imageData.width;
      outCanvas.height = imageData.height;
      const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
      if (!outCtx) throw new Error('Canvas context error');
      outCtx.drawImage(img, 0, 0, imageData.width, imageData.height);
      const outData = outCtx.getImageData(0, 0, imageData.width, imageData.height).data;

      const alphaMask = new Uint8ClampedArray(imageData.width * imageData.height);
      for (let i = 0; i < alphaMask.length; i++) {
        alphaMask[i] = outData[i * 4 + 3];
      }

      return { alphaMask, engineUsed: 'ai' };
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    options?.onProgress?.(75, 'Switching to instant smart edge segmentation...');
    const fallbackMask = smartEdgeRemoveBackground(imageData, 36);
    options?.onProgress?.(100, 'Complete');
    return { alphaMask: fallbackMask, engineUsed: 'smart-fallback' };
  }
}

/**
 * Applies fast edge-aware feathering only around alpha transition zones.
 */
export function applyFeatherToMask(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
): Uint8ClampedArray {
  if (radius <= 0) return mask;
  const r = Math.min(8, Math.max(1, Math.round(radius / 2)));
  const temp = new Uint8ClampedArray(mask.length);
  const out = new Uint8ClampedArray(mask.length);

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const cur = mask[row + x];
      // Preserve solid interior and clear exterior if not near boundary
      let sum = 0;
      let count = 0;
      const xStart = Math.max(0, x - r);
      const xEnd = Math.min(width - 1, x + r);
      for (let k = xStart; k <= xEnd; k++) {
        sum += mask[row + k];
        count++;
      }
      const avg = sum / count;
      temp[row + x] = cur === 255 && avg === 255 ? 255 : cur === 0 && avg === 0 ? 0 : Math.round(avg);
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y++) {
    const yStart = Math.max(0, y - r);
    const yEnd = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let k = yStart; k <= yEnd; k++) {
        sum += temp[k * width + x];
        count++;
      }
      out[y * width + x] = Math.round(sum / count);
    }
  }

  return out;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0');
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

/**
 * Composites original ImageData + editable alphaMask + feather + sticker outline + drop shadow
 * onto a new offscreen HTMLCanvasElement (transparent background, ready to layer over any backdrop).
 */
export function renderCutoutLayerCanvas(
  original: ImageData,
  alphaMask: Uint8ClampedArray,
  refine: RefineOptions
): HTMLCanvasElement {
  const { width, height } = original;
  const effectiveMask = refine.feather > 0
    ? applyFeatherToMask(alphaMask, width, height, refine.feather)
    : alphaMask;

  // Base cutout canvas
  const subjectCanvas = document.createElement('canvas');
  subjectCanvas.width = width;
  subjectCanvas.height = height;
  const sCtx = subjectCanvas.getContext('2d');
  if (!sCtx) return subjectCanvas;

  const cutoutData = sCtx.createImageData(width, height);
  const src = original.data;
  const dst = cutoutData.data;
  for (let i = 0; i < effectiveMask.length; i++) {
    const p = i * 4;
    dst[p] = src[p];
    dst[p + 1] = src[p + 1];
    dst[p + 2] = src[p + 2];
    dst[p + 3] = effectiveMask[i];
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

    // Fast morphological dilation on alpha channel for crisp sticker border
    const dilated = new Uint8ClampedArray(effectiveMask.length);
    const r = strokeW;
    const rSq = r * r;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (effectiveMask[idx] > 200) {
          dilated[idx] = 255;
          continue;
        }
        let maxA = 0;
        const yMin = Math.max(0, y - r);
        const yMax = Math.min(height - 1, y + r);
        const xMin = Math.max(0, x - r);
        const xMax = Math.min(width - 1, x + r);
        for (let ny = yMin; ny <= yMax; ny++) {
          const dy = ny - y;
          for (let nx = xMin; nx <= xMax; nx++) {
            const dx = nx - x;
            if (dx * dx + dy * dy <= rSq) {
              const a = effectiveMask[ny * width + nx];
              if (a > maxA) maxA = a;
              if (maxA >= 250) break;
            }
          }
          if (maxA >= 250) break;
        }
        dilated[idx] = maxA;
      }
    }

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
