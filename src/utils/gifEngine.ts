import { parseGIF, decompressFrames } from 'gifuct-js';
import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import type {
  BackgroundState,
  EnginePreference,
  GifFrameItem,
  RefineOptions,
} from '../types/studio';
import { drawBackgroundToCanvas } from './backgrounds';
import {
  imageDataToDataUrl,
  renderCutoutLayerCanvas,
  segmentImageData,
} from './segmentation';

export interface DecodedGifResult {
  width: number;
  height: number;
  originalDimensions: { width: number; height: number };
  wasScaled: boolean;
  frames: Array<{
    imageData: ImageData;
    delay: number;
  }>;
}

const MAX_GIF_DIMENSION = 1920; // Preserve full native resolution up to 1080p

/**
 * Decodes an animated GIF respecting frame offsets, delays, and disposal types.
 * Preserves native GIF resolution up to 1080p (1920px).
 */
export async function decodeGifFile(buffer: ArrayBuffer): Promise<DecodedGifResult> {
  const parsed = parseGIF(buffer);
  const rawFrames = decompressFrames(parsed, true);

  if (!rawFrames || rawFrames.length === 0) {
    throw new Error('No readable frames found inside this GIF file.');
  }

  const srcWidth = parsed.lsd.width || rawFrames[0].dims.width;
  const srcHeight = parsed.lsd.height || rawFrames[0].dims.height;

  const maxSide = Math.max(srcWidth, srcHeight);
  const scale = maxSide > MAX_GIF_DIMENSION ? MAX_GIF_DIMENSION / maxSide : 1;
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const compCanvas = document.createElement('canvas');
  compCanvas.width = srcWidth;
  compCanvas.height = srcHeight;
  const compCtx = compCanvas.getContext('2d', { willReadFrequently: true });

  const patchCanvas = document.createElement('canvas');
  const patchCtx = patchCanvas.getContext('2d');

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetWidth;
  outCanvas.height = targetHeight;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });

  if (!compCtx || !patchCtx || !outCtx) {
    throw new Error('Browser Canvas 2D context is unavailable.');
  }

  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';

  const frames: Array<{ imageData: ImageData; delay: number }> = [];
  let prevState: ImageData | null = null;

  for (const frame of rawFrames) {
    const { dims, patch, disposalType = 0, delay = 100 } = frame;

    if (disposalType === 3) {
      prevState = compCtx.getImageData(0, 0, srcWidth, srcHeight);
    }

    if (patch && dims.width > 0 && dims.height > 0) {
      patchCanvas.width = dims.width;
      patchCanvas.height = dims.height;
      const patchImgData = patchCtx.createImageData(dims.width, dims.height);
      patchImgData.data.set(patch);
      patchCtx.putImageData(patchImgData, 0, 0);
      compCtx.drawImage(patchCanvas, dims.left, dims.top);
    }

    outCtx.clearRect(0, 0, targetWidth, targetHeight);
    outCtx.drawImage(compCanvas, 0, 0, targetWidth, targetHeight);
    const frameImageData = outCtx.getImageData(0, 0, targetWidth, targetHeight);

    frames.push({
      imageData: frameImageData,
      delay: Math.max(20, delay || 80),
    });

    if (disposalType === 2) {
      compCtx.clearRect(dims.left, dims.top, dims.width, dims.height);
    } else if (disposalType === 3 && prevState) {
      compCtx.putImageData(prevState, 0, 0);
    }
  }

  return {
    width: targetWidth,
    height: targetHeight,
    originalDimensions: { width: srcWidth, height: srcHeight },
    wasScaled: scale < 1,
    frames,
  };
}

const GIF_INFERENCE_MAX_DIM = 480;
const GIF_BATCH_SIZE = 3;

/**
 * Processes every decoded GIF frame at 480px fast-inference resolution in concurrent batches,
 * upscaling crisp alpha masks back onto full-resolution GIF frames while showing live progress.
 */
export async function processGifFrames(
  decoded: DecodedGifResult,
  preference: EnginePreference,
  onFrameProgress: (info: {
    current: number;
    total: number;
    previewDataUrl: string;
    modelUsed: string;
    detailLabel?: string;
  }) => void,
  signal?: AbortSignal
): Promise<{ frames: GifFrameItem[]; modelUsed: string }> {
  const total = decoded.frames.length;
  const processed: GifFrameItem[] = new Array(total);
  let completed = 0;
  let finalModelLabel: string = preference;

  const processSingleFrame = async (idx: number, timeoutOverrideMs?: number) => {
    const frame = decoded.frames[idx];
    const seg = await segmentImageData(frame.imageData, {
      preference,
      maxInferenceDim: GIF_INFERENCE_MAX_DIM,
      timeoutMs: timeoutOverrideMs ?? 6000,
      onProgress: (_pct, detailLabel) => {
        if (idx === 0 && detailLabel.includes('Caching')) {
          onFrameProgress({
            current: Math.max(1, completed),
            total,
            previewDataUrl: '',
            modelUsed: preference,
            detailLabel,
          });
        }
      },
    });

    finalModelLabel = seg.modelUsed;
    processed[idx] = {
      originalImageData: frame.imageData,
      alphaMask: seg.alphaMask,
      delay: frame.delay,
    };
    completed++;

    const previewData = new ImageData(
      new Uint8ClampedArray(frame.imageData.data),
      frame.imageData.width,
      frame.imageData.height
    );
    for (let p = 0; p < seg.alphaMask.length; p++) {
      previewData.data[p * 4 + 3] = seg.alphaMask[p];
    }

    onFrameProgress({
      current: completed,
      total,
      previewDataUrl: imageDataToDataUrl(previewData),
      modelUsed: seg.modelUsed,
    });
  };

  if (total > 0) {
    if (signal?.aborted) throw new Error('Cancelled');
    // Warm up / execute frame 0 first so all subsequent batched frames share the cached session
    await processSingleFrame(0, 6000);
  }

  const useInstantBudget = finalModelLabel.includes('fast fallback') ? 50 : 6000;

  for (let start = 1; start < total; start += GIF_BATCH_SIZE) {
    if (signal?.aborted) {
      throw new Error('Cancelled');
    }
    const batchIndices: number[] = [];
    for (let j = start; j < Math.min(total, start + GIF_BATCH_SIZE); j++) {
      batchIndices.push(j);
    }
    await Promise.all(batchIndices.map((idx) => processSingleFrame(idx, useInstantBudget)));
    await new Promise((r) => setTimeout(r, 4));
  }

  return { frames: processed, modelUsed: finalModelLabel };
}

/**
 * Renders a single GIF frame at full native resolution with active RefineOptions & BackgroundState.
 */
export async function renderGifFrameComposite(
  frame: GifFrameItem,
  refine: RefineOptions,
  bg: BackgroundState
): Promise<HTMLCanvasElement> {
  const { width, height } = frame.originalImageData;
  const cutoutCanvas = renderCutoutLayerCanvas(frame.originalImageData, frame.alphaMask, refine);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return cutoutCanvas;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (bg.tab !== 'transparent') {
    await drawBackgroundToCanvas(ctx, width, height, bg);
  }
  ctx.drawImage(cutoutCanvas, 0, 0);
  return outCanvas;
}

/**
 * Encodes all processed GIF frames using per-frame adaptive 256-color rgb565 palette quantization
 * with crisp binary-alpha transparency (alpha >= 128) and zero grainy rgba4444 banding or halos.
 */
export async function encodeProcessedGifBlob(
  frames: GifFrameItem[],
  refine: RefineOptions,
  bg: BackgroundState,
  onEncodeProgress?: (pct: number) => void
): Promise<Blob> {
  const isTransparent = bg.tab === 'transparent';
  const gif = GIFEncoder();

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const canvas = await renderGifFrameComposite(frame, refine, bg);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) continue;

    const { width, height } = canvas;
    const imgData = ctx.getImageData(0, 0, width, height);
    const rgba = imgData.data;

    if (isTransparent) {
      const pixelCount = width * height;
      const isOpaque = new Uint8Array(pixelCount);
      let opaqueCount = 0;

      for (let px = 0; px < pixelCount; px++) {
        if (rgba[px * 4 + 3] >= 128) {
          isOpaque[px] = 1;
          opaqueCount++;
        }
      }

      if (opaqueCount === 0) {
        const emptyPalette: number[][] = [
          [0, 0, 0],
          [0, 0, 0],
        ];
        const indexed = new Uint8Array(pixelCount);
        gif.writeFrame(indexed, width, height, {
          palette: emptyPalette,
          delay: frame.delay,
          transparent: true,
          transparentIndex: 0,
          dispose: 2,
          repeat: 0,
        });
      } else {
        // Pack only opaque pixels into rgb565 quantizer for full 5-6-5 color sharpness
        const opaqueRgba = new Uint8ClampedArray(opaqueCount * 4);
        let writePos = 0;
        for (let px = 0; px < pixelCount; px++) {
          if (isOpaque[px]) {
            const p = px * 4;
            opaqueRgba[writePos++] = rgba[p];
            opaqueRgba[writePos++] = rgba[p + 1];
            opaqueRgba[writePos++] = rgba[p + 2];
            opaqueRgba[writePos++] = 255;
          }
        }

        const opaquePalette = quantize(opaqueRgba, 255, { format: 'rgb565' });
        const opaqueIndexed = applyPalette(opaqueRgba, opaquePalette, 'rgb565');

        // Reserve palette index 0 exclusively for transparency
        const fullPalette: number[][] = [[0, 0, 0], ...opaquePalette];
        const indexed = new Uint8Array(pixelCount);
        let readPos = 0;
        for (let px = 0; px < pixelCount; px++) {
          if (isOpaque[px]) {
            indexed[px] = opaqueIndexed[readPos++] + 1;
          } else {
            indexed[px] = 0;
          }
        }

        gif.writeFrame(indexed, width, height, {
          palette: fullPalette,
          delay: frame.delay,
          transparent: true,
          transparentIndex: 0,
          dispose: 2,
          repeat: 0,
        });
      }
    } else {
      const palette = quantize(rgba, 256, { format: 'rgb565' });
      const indexed = applyPalette(rgba, palette, 'rgb565');
      gif.writeFrame(indexed, width, height, {
        palette,
        delay: frame.delay,
        transparent: false,
        dispose: 1,
        repeat: 0,
      });
    }

    onEncodeProgress?.(Math.round(((i + 1) / frames.length) * 100));
    if (i % 4 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  gif.finish();
  return new Blob([new Uint8Array(gif.bytes())], { type: 'image/gif' });
}

/**
 * Generates a high-resolution transparent PNG Sprite Sheet of all GIF frames.
 */
export async function exportGifSpriteSheetBlob(
  frames: GifFrameItem[],
  refine: RefineOptions,
  bg: BackgroundState
): Promise<Blob> {
  if (frames.length === 0) throw new Error('No frames to export.');
  const { width, height } = frames[0].originalImageData;
  const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(frames.length))));
  const rows = Math.ceil(frames.length / cols);

  const sheet = document.createElement('canvas');
  sheet.width = cols * width;
  sheet.height = rows * height;
  const ctx = sheet.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');

  for (let i = 0; i < frames.length; i++) {
    const c = await renderGifFrameComposite(frames[i], refine, bg);
    const col = i % cols;
    const row = Math.floor(i / cols);
    ctx.drawImage(c, col * width, row * height);
  }

  return new Promise<Blob>((resolve, reject) => {
    sheet.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to encode PNG sprite sheet.'));
    }, 'image/png');
  });
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function writeAscii(bytes: Uint8Array, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    bytes[offset + i] = text.charCodeAt(i);
  }
}

function writeU32LE(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function writeU24LE(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
}

function writeU16LE(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/**
 * Extracts ALPH + VP8/VP8L frame bitstream chunks from a single-frame WebP file buffer.
 */
function extractWebpBitstreamChunks(webpBytes: Uint8Array): Uint8Array[] {
  if (
    webpBytes.length < 16 ||
    readAscii(webpBytes, 0, 4) !== 'RIFF' ||
    readAscii(webpBytes, 8, 4) !== 'WEBP'
  ) {
    return [];
  }

  const chunks: Uint8Array[] = [];
  let offset = 12;
  while (offset + 8 <= webpBytes.length) {
    const fourCC = readAscii(webpBytes, offset, 4);
    const size = readU32LE(webpBytes, offset + 4);
    const paddedSize = size + (size & 1);
    const end = offset + 8 + paddedSize;
    if (end > webpBytes.length) break;

    if (fourCC === 'ALPH' || fourCC === 'VP8 ' || fourCC === 'VP8L') {
      chunks.push(webpBytes.slice(offset, end));
    }
    offset = end;
  }
  return chunks;
}

/**
 * Encodes a genuine 24-bit True-Color + 8-bit Alpha Lossless Animated WebP (RIFF/VP8X/ANIM/ANMF)
 * directly in the browser with zero GIF 256-color banding.
 */
export async function exportLosslessAnimatedWebpBlob(
  frames: GifFrameItem[],
  refine: RefineOptions,
  bg: BackgroundState,
  onProgress?: (pct: number) => void
): Promise<{ blob: Blob; ext: 'webp' | 'webm' | 'png' }> {
  if (frames.length === 0) throw new Error('No frames to export.');
  const { width, height } = frames[0].originalImageData;

  const anmfChunks: Uint8Array[] = [];
  let webpSupported = true;

  for (let i = 0; i < frames.length; i++) {
    const canvas = await renderGifFrameComposite(frames[i], refine, bg);
    const frameBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', 1.0)
    );

    if (!frameBlob || frameBlob.type !== 'image/webp') {
      webpSupported = false;
      break;
    }

    const buf = new Uint8Array(await frameBlob.arrayBuffer());
    const subChunks = extractWebpBitstreamChunks(buf);
    if (subChunks.length === 0) {
      webpSupported = false;
      break;
    }

    const payloadLen = subChunks.reduce((acc, c) => acc + c.length, 0);
    const anmfDataLen = 16 + payloadLen;
    const paddedDataLen = anmfDataLen + (anmfDataLen & 1);
    const anmf = new Uint8Array(8 + paddedDataLen);

    writeAscii(anmf, 0, 'ANMF');
    writeU32LE(anmf, 4, anmfDataLen);
    writeU24LE(anmf, 8, 0); // Frame X / 2
    writeU24LE(anmf, 11, 0); // Frame Y / 2
    writeU24LE(anmf, 14, width - 1);
    writeU24LE(anmf, 17, height - 1);
    writeU24LE(anmf, 20, Math.max(20, frames[i].delay));
    // Bit 0: disposal (1 = dispose to background), Bit 1: blending (1 = do not blend) -> 0x03
    anmf[23] = 0x03;

    let writePtr = 24;
    for (const sc of subChunks) {
      anmf.set(sc, writePtr);
      writePtr += sc.length;
    }

    anmfChunks.push(anmf);
    onProgress?.(Math.round(((i + 1) / frames.length) * 100));
    if (i % 4 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (!webpSupported || anmfChunks.length === 0) {
    // Graceful fallback if browser lacks WebP canvas encoding
    return exportAnimatedWebpOrVideoBlob(frames, refine, bg);
  }

  const vp8xSize = 18; // 8 + 10
  const animSize = 14; // 8 + 6
  const framesTotalSize = anmfChunks.reduce((acc, c) => acc + c.length, 0);
  const totalBytes = 12 + vp8xSize + animSize + framesTotalSize;
  const out = new Uint8Array(totalBytes);

  // RIFF Header
  writeAscii(out, 0, 'RIFF');
  writeU32LE(out, 4, totalBytes - 8);
  writeAscii(out, 8, 'WEBP');

  // VP8X Chunk (Alpha = 0x10, Animation = 0x02 => 0x12)
  writeAscii(out, 12, 'VP8X');
  writeU32LE(out, 16, 10);
  out[20] = 0x12;
  out[21] = 0;
  out[22] = 0;
  out[23] = 0;
  writeU24LE(out, 24, width - 1);
  writeU24LE(out, 27, height - 1);

  // ANIM Chunk
  writeAscii(out, 30, 'ANIM');
  writeU32LE(out, 34, 6);
  writeU32LE(out, 38, 0); // Transparent background BGRA
  writeU16LE(out, 42, 0); // Loop forever

  let ptr = 44;
  for (const chunk of anmfChunks) {
    out.set(chunk, ptr);
    ptr += chunk.length;
  }

  return {
    blob: new Blob([out], { type: 'image/webp' }),
    ext: 'webp',
  };
}

/**
 * Generates an Animated WebM video (or PNG Sprite Sheet fallback).
 */
export async function exportAnimatedWebpOrVideoBlob(
  frames: GifFrameItem[],
  refine: RefineOptions,
  bg: BackgroundState
): Promise<{ blob: Blob; ext: 'webm' | 'png' }> {
  if (frames.length === 0) throw new Error('No frames.');
  const { width, height } = frames[0].originalImageData;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');

  const supportsWebm =
    typeof MediaRecorder !== 'undefined' &&
    MediaRecorder.isTypeSupported('video/webm;codecs=vp9');

  if (!supportsWebm) {
    const sprite = await exportGifSpriteSheetBlob(frames, refine, bg);
    return { blob: sprite, ext: 'png' };
  }

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, {
    mimeType: 'video/webm;codecs=vp9',
    videoBitsPerSecond: 6_000_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const done = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
  });

  recorder.start();
  for (let loop = 0; loop < 2; loop++) {
    for (const frame of frames) {
      const rendered = await renderGifFrameComposite(frame, refine, bg);
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(rendered, 0, 0);
      await new Promise((r) => setTimeout(r, frame.delay));
    }
  }
  recorder.stop();
  const blob = await done;
  return { blob, ext: 'webm' };
}

/**
 * Generates a real multi-frame animated .gif sample file in-memory for 1-click GIF B-Remove testing.
 */
export function createSampleGifFile(variant: 'mascot' | 'rocket'): File {
  const width = 320;
  const height = 320;
  const totalFrames = 16;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const gif = GIFEncoder();

  if (!ctx) {
    throw new Error('Canvas unavailable');
  }

  for (let f = 0; f < totalFrames; f++) {
    const t = (f / totalFrames) * Math.PI * 2;

    ctx.fillStyle = variant === 'mascot' ? '#E2E8F0' : '#DBEAFE';
    ctx.fillRect(0, 0, width, height);

    if (variant === 'mascot') {
      const bounceY = Math.sin(t) * 24;
      const squash = 1 + Math.cos(t * 2) * 0.04;

      ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
      ctx.beginPath();
      ctx.ellipse(width / 2, 268, 58 - bounceY * 0.25, 12, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(width / 2, 166 - bounceY);
      ctx.scale(1 / squash, squash);

      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.roundRect(-60, -62, 120, 124, 38);
      ctx.fill();

      ctx.fillStyle = '#3B82F6';
      ctx.beginPath();
      ctx.roundRect(-48, -50, 96, 38, 22);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(-22, -12, 13, 0, Math.PI * 2);
      ctx.arc(22, -12, 13, 0, Math.PI * 2);
      ctx.fill();

      const lookX = Math.cos(t) * 3.5;
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(-22 + lookX, -12, 6.5, 0, Math.PI * 2);
      ctx.arc(22 + lookX, -12, 6.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 5.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 12, 20, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();

      ctx.fillStyle = '#1D4ED8';
      ctx.save();
      ctx.translate(-62, 10);
      ctx.rotate(Math.sin(t) * 0.45);
      ctx.beginPath();
      ctx.roundRect(-16, -9, 20, 40, 10);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(62, 10);
      ctx.rotate(-Math.sin(t) * 0.45);
      ctx.beginPath();
      ctx.roundRect(-4, -9, 20, 40, 10);
      ctx.fill();
      ctx.restore();

      ctx.restore();
    } else {
      const floatY = Math.sin(t) * 18;
      const flame = 1 + Math.sin(t * 4) * 0.25;

      ctx.save();
      ctx.translate(width / 2, height / 2 - 10 + floatY);
      ctx.rotate(Math.sin(t) * 0.09);

      ctx.fillStyle = '#F59E0B';
      ctx.beginPath();
      ctx.moveTo(-20, 52);
      ctx.lineTo(0, 52 + 48 * flame);
      ctx.lineTo(20, 52);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#EF4444';
      ctx.beginPath();
      ctx.moveTo(-11, 52);
      ctx.lineTo(0, 52 + 28 * flame);
      ctx.lineTo(11, 52);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#DC2626';
      ctx.beginPath();
      ctx.moveTo(-38, 28);
      ctx.lineTo(-62, 62);
      ctx.lineTo(-26, 52);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(38, 28);
      ctx.lineTo(62, 62);
      ctx.lineTo(26, 52);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.ellipse(0, 0, 40, 74, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.moveTo(-29, -38);
      ctx.quadraticCurveTo(0, -94, 29, -38);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(0, -4, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4.5;
      ctx.stroke();

      ctx.restore();
    }

    const rgba = ctx.getImageData(0, 0, width, height).data;
    const palette = quantize(rgba, 256, { format: 'rgb565' });
    const indexed = applyPalette(rgba, palette, 'rgb565');
    gif.writeFrame(indexed, width, height, {
      palette,
      delay: 70,
      repeat: 0,
      dispose: 1,
    });
  }

  gif.finish();
  const blob = new Blob([new Uint8Array(gif.bytes())], { type: 'image/gif' });
  return new File([blob], variant === 'mascot' ? 'sample-bouncing-bot.gif' : 'sample-rocket-badge.gif', {
    type: 'image/gif',
  });
}
