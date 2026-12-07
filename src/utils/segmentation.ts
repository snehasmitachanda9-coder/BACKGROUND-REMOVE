import { preload, removeBackground } from '@imgly/background-removal';
import type { EnginePreference, RefineOptions } from '../types/studio';

export interface SegmentationResult {
  alphaMask: Uint8ClampedArray;
  modelUsed: EnginePreference;
}

const NEURAL_INPUT_MAX_DIM = 1536;
let preloadStarted = false;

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
 * Warms up the @imgly/background-removal neural model (isnet_fp16) in the background.
 */
export function warmupNeuralModel(model: EnginePreference = 'isnet_fp16'): void {
  if (preloadStarted) return;
  preloadStarted = true;
  void preload({
    model,
    device: 'cpu',
    proxyToWorker: false,
  }).catch(() => {
    preloadStarted = false;
  });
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
 * Prepares a high-detail working buffer (up to 1536px) for neural ISNet inference
 * so 4K/8K photos don't stall on PNG serialization while preserving full 1024px+ neural fidelity.
 */
function prepareNeuralInputCanvas(imageData: ImageData): {
  canvas: HTMLCanvasElement;
  workWidth: number;
  workHeight: number;
} {
  const { width, height } = imageData;
  const maxSide = Math.max(width, height);
  if (maxSide <= NEURAL_INPUT_MAX_DIM) {
    return {
      canvas: imageDataToCanvas(imageData),
      workWidth: width,
      workHeight: height,
    };
  }

  const scale = NEURAL_INPUT_MAX_DIM / maxSide;
  const workWidth = Math.max(1, Math.round(width * scale));
  const workHeight = Math.max(1, Math.round(height * scale));

  const srcCanvas = imageDataToCanvas(imageData);
  const workCanvas = document.createElement('canvas');
  workCanvas.width = workWidth;
  workCanvas.height = workHeight;
  const wCtx = workCanvas.getContext('2d');
  if (wCtx) {
    wCtx.imageSmoothingEnabled = true;
    wCtx.imageSmoothingQuality = 'high';
    wCtx.drawImage(srcCanvas, 0, 0, workWidth, workHeight);
  }
  return { canvas: workCanvas, workWidth, workHeight };
}

/**
 * Cleans neural alpha mask:
 * 1. Snaps ultra-high confidence foreground (>=236 -> 255) and clear background (<=10 -> 0).
 * 2. Fills tiny enclosed internal subject pinholes (< 0.35% of area) surrounded by solid foreground,
 *    keeping real background cutouts (arms, handles, arches) completely transparent.
 */
function refineNeuralAlphaIntegrity(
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

  // Mark exterior transparent regions reachable from borders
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

  // Inspect remaining unvisited low-alpha components (enclosed inside foreground)
  // Fill only small pinhole speckles (< 0.35% of image area) so soil/coins/glass stay 100% solid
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
 * Upscales neural alpha mask to exact full HD/4K dimensions with high-quality bicubic/bilinear smoothing.
 */
function upscaleNeuralMaskToFull(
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
 * Runs genuine Neural AI Segmentation via @imgly/background-removal (isnet_fp16 / isnet / isnet_quint8).
 * Tries WebGL/WebGPU first and automatically falls back to WASM CPU execution if WebGPU is unavailable,
 * with zero cheap corner-color threshold fallbacks.
 */
export async function segmentImageData(
  fullImageData: ImageData,
  options?: {
    preference?: EnginePreference;
    onProgress?: (percent: number, label: string) => void;
  }
): Promise<SegmentationResult> {
  const model: EnginePreference = options?.preference ?? 'isnet_fp16';

  options?.onProgress?.(10, `Initializing Neural AI (${model})...`);
  const { canvas: workCanvas, workWidth, workHeight } = prepareNeuralInputCanvas(fullImageData);
  const blob = await new Promise<Blob | null>((resolve) =>
    workCanvas.toBlob(resolve, 'image/png')
  );
  if (!blob) {
    throw new Error('Failed to encode image buffer for neural AI segmentation.');
  }

  const runWithDevice = async (device: 'gpu' | 'cpu'): Promise<Blob> => {
    return removeBackground(blob, {
      model,
      device,
      proxyToWorker: false,
      output: {
        format: 'image/png',
        quality: 1,
      },
      progress: (key: string, current: number, total: number) => {
        if (!options?.onProgress) return;
        const ratio = total > 0 ? Math.min(1, current / total) : 0.5;
        const pct = Math.round(12 + ratio * 76);
        const label = key.includes('fetch')
          ? `Downloading Neural AI Model (${Math.round(ratio * 100)}%)...`
          : `Running Neural AI Segmentation (${Math.round(ratio * 100)}%)...`;
        options.onProgress(pct, label);
      },
    });
  };

  let resultBlob: Blob;
  try {
    resultBlob = await runWithDevice('gpu');
  } catch {
    options?.onProgress?.(25, `Running Neural AI on WebAssembly CPU (${model})...`);
    resultBlob = await runWithDevice('cpu');
  }

  options?.onProgress?.(92, 'Refining edges and full-HD alpha mask...');
  const url = URL.createObjectURL(resultBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode neural segmentation mask.'));
      el.src = url;
    });

    const outCanvas = document.createElement('canvas');
    outCanvas.width = workWidth;
    outCanvas.height = workHeight;
    const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (!outCtx) throw new Error('Canvas 2D context unavailable.');
    outCtx.drawImage(img, 0, 0, workWidth, workHeight);
    const outData = outCtx.getImageData(0, 0, workWidth, workHeight).data;

    const rawWorkMask = new Uint8ClampedArray(workWidth * workHeight);
    for (let i = 0; i < rawWorkMask.length; i++) {
      rawWorkMask[i] = outData[i * 4 + 3];
    }

    const solidWorkMask = refineNeuralAlphaIntegrity(rawWorkMask, workWidth, workHeight);
    const fullAlphaMask = upscaleNeuralMaskToFull(
      solidWorkMask,
      workWidth,
      workHeight,
      fullImageData.width,
      fullImageData.height
    );

    options?.onProgress?.(100, 'Cutout complete');
    return { alphaMask: fullAlphaMask, modelUsed: model };
  } finally {
    URL.revokeObjectURL(url);
  }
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

  // Horizontal Gaussian pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const center = mask[row + x];
      // Fast skip if deep interior or deep exterior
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

  // Vertical Gaussian pass (preserve solid subject core by keeping max of core or smoothed transition)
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

      // Prevent Gaussian blur from eroding solid interior subject pixels:
      // only soften outer drop-off pixels where original alpha < 250 or blurred alpha drops slightly near edge
      if (orig >= 250) {
        // Keep deep interior solid while allowing 1-2px gentle outer anti-aliasing
        out[idx] = Math.round(Math.max(orig * 0.85 + sum * 0.15, sum));
      } else {
        out[idx] = Math.min(255, Math.max(0, Math.round(sum)));
      }
    }
  }

  return out;
}

/**
 * Fast separable morphological dilation for crisp Sticker Outline even at 4K resolution.
 */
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

      // Edge Color Decontamination (Defringe): strips green/background color spill on boundary fringes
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

          // Additional green-spill neutralization if edge pixel still has excess green over foreground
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
