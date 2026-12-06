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

const MAX_GIF_DIMENSION = 800;

/**
 * Decodes an animated GIF respecting frame offsets, delays, and disposal types.
 * Automatically scales oversized GIFs (> 800px) so browser memory stays fast and safe.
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

  // Full-size compositor canvas for accurate GIF frame disposal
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

    // Snapshot composited frame at target resolution
    outCtx.clearRect(0, 0, targetWidth, targetHeight);
    outCtx.drawImage(compCanvas, 0, 0, targetWidth, targetHeight);
    const frameImageData = outCtx.getImageData(0, 0, targetWidth, targetHeight);

    frames.push({
      imageData: frameImageData,
      delay: Math.max(20, delay || 80),
    });

    // Apply disposal for next frame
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

/**
 * Processes every decoded GIF frame through background removal with live frame progress.
 */
export async function processGifFrames(
  decoded: DecodedGifResult,
  preference: EnginePreference,
  onFrameProgress: (info: {
    current: number;
    total: number;
    previewDataUrl: string;
    engine: 'ai' | 'smart-fallback';
  }) => void,
  signal?: AbortSignal
): Promise<{ frames: GifFrameItem[]; engineUsed: 'ai' | 'smart-fallback' }> {
  const total = decoded.frames.length;
  const processed: GifFrameItem[] = [];
  let finalEngine: 'ai' | 'smart-fallback' = preference === 'smart-key' ? 'smart-fallback' : 'ai';

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) {
      throw new Error('Cancelled');
    }

    const frame = decoded.frames[i];
    const seg = await segmentImageData(frame.imageData, {
      preference: finalEngine === 'smart-fallback' ? 'smart-key' : preference,
      model: 'isnet_quint8',
      timeoutMs: i === 0 ? 25000 : 18000,
    });

    finalEngine = seg.engineUsed;

    // Build quick preview thumbnail for live UI progress
    const previewData = new ImageData(
      new Uint8ClampedArray(frame.imageData.data),
      frame.imageData.width,
      frame.imageData.height
    );
    for (let p = 0; p < seg.alphaMask.length; p++) {
      previewData.data[p * 4 + 3] = seg.alphaMask[p];
    }

    onFrameProgress({
      current: i + 1,
      total,
      previewDataUrl: imageDataToDataUrl(previewData),
      engine: finalEngine,
    });

    processed.push({
      originalImageData: frame.imageData,
      alphaMask: seg.alphaMask,
      delay: frame.delay,
    });

    // Yield to browser UI thread between frames
    await new Promise((r) => setTimeout(r, 12));
  }

  return { frames: processed, engineUsed: finalEngine };
}

/**
 * Renders a single GIF frame with active RefineOptions and BackgroundState.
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

  if (bg.tab !== 'transparent') {
    await drawBackgroundToCanvas(ctx, width, height, bg);
  }
  ctx.drawImage(cutoutCanvas, 0, 0);
  return outCanvas;
}

/**
 * Encodes all processed GIF frames into a smooth looping Transparent Animated GIF (or with backdrop).
 * Zero jagged black/white halos by pre-thresholding alpha cleanly before palette quantization.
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
      // Crisp 1-bit alpha threshold with zero dark/white fringe contamination
      for (let p = 0; p < rgba.length; p += 4) {
        if (rgba[p + 3] < 128) {
          rgba[p] = 0;
          rgba[p + 1] = 0;
          rgba[p + 2] = 0;
          rgba[p + 3] = 0;
        } else {
          rgba[p + 3] = 255;
        }
      }

      const palette = quantize(rgba, 256, {
        format: 'rgba4444',
        oneBitAlpha: true,
        clearAlpha: true,
        clearAlphaThreshold: 128,
      });

      const transparentIndex = palette.findIndex(
        (c) => (c.length >= 4 && c[3] === 0) || (c[0] === 0 && c[1] === 0 && c[2] === 0)
      );
      const tIndex = transparentIndex >= 0 ? transparentIndex : 0;
      const indexed = applyPalette(rgba, palette, 'rgba4444');

      // Guarantee every transparent pixel maps to tIndex
      for (let px = 0; px < indexed.length; px++) {
        if (rgba[px * 4 + 3] === 0) {
          indexed[px] = tIndex;
        }
      }

      gif.writeFrame(indexed, width, height, {
        palette,
        delay: frame.delay,
        transparent: true,
        transparentIndex: tIndex,
        dispose: 2,
        repeat: 0,
      });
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

/**
 * Generates a genuine animated WebM/WebP-compatible video or animated canvas capture,
 * or encodes high-quality WebP frame pack cleanly in browser.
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

  const supportsWebm = typeof MediaRecorder !== 'undefined' &&
    MediaRecorder.isTypeSupported('video/webm;codecs=vp9');

  if (!supportsWebm) {
    const sprite = await exportGifSpriteSheetBlob(frames, refine, bg);
    return { blob: sprite, ext: 'png' };
  }

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, {
    mimeType: 'video/webm;codecs=vp9',
    videoBitsPerSecond: 4_000_000,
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
  const width = 280;
  const height = 280;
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

    // Clean uniform studio background so both AI and Smart Key segment crisply
    ctx.fillStyle = variant === 'mascot' ? '#E2E8F0' : '#DBEAFE';
    ctx.fillRect(0, 0, width, height);

    if (variant === 'mascot') {
      const bounceY = Math.sin(t) * 22;
      const squash = 1 + Math.cos(t * 2) * 0.04;

      // Shadow
      ctx.fillStyle = 'rgba(15, 23, 42, 0.14)';
      ctx.beginPath();
      ctx.ellipse(width / 2, 236, 52 - bounceY * 0.25, 11, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.translate(width / 2, 146 - bounceY);
      ctx.scale(1 / squash, squash);

      // Vibrant cobalt character body
      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.roundRect(-54, -56, 108, 112, 34);
      ctx.fill();

      // Highlight rim
      ctx.fillStyle = '#3B82F6';
      ctx.beginPath();
      ctx.roundRect(-42, -46, 84, 34, 20);
      ctx.fill();

      // Eyes
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(-20, -10, 12, 0, Math.PI * 2);
      ctx.arc(20, -10, 12, 0, Math.PI * 2);
      ctx.fill();

      const lookX = Math.cos(t) * 3;
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(-20 + lookX, -10, 6, 0, Math.PI * 2);
      ctx.arc(20 + lookX, -10, 6, 0, Math.PI * 2);
      ctx.fill();

      // Smile
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 10, 18, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();

      // Waving side arms
      ctx.fillStyle = '#1D4ED8';
      ctx.save();
      ctx.translate(-56, 8);
      ctx.rotate(Math.sin(t) * 0.45);
      ctx.beginPath();
      ctx.roundRect(-14, -8, 18, 36, 9);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(56, 8);
      ctx.rotate(-Math.sin(t) * 0.45);
      ctx.beginPath();
      ctx.roundRect(-4, -8, 18, 36, 9);
      ctx.fill();
      ctx.restore();

      ctx.restore();
    } else {
      // Animated spinning studio badge / rocket emblem
      const floatY = Math.sin(t) * 16;
      const flame = 1 + Math.sin(t * 4) * 0.25;

      ctx.save();
      ctx.translate(width / 2, height / 2 - 8 + floatY);
      ctx.rotate(Math.sin(t) * 0.09);

      // Flame
      ctx.fillStyle = '#F59E0B';
      ctx.beginPath();
      ctx.moveTo(-18, 46);
      ctx.lineTo(0, 46 + 44 * flame);
      ctx.lineTo(18, 46);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#EF4444';
      ctx.beginPath();
      ctx.moveTo(-10, 46);
      ctx.lineTo(0, 46 + 26 * flame);
      ctx.lineTo(10, 46);
      ctx.closePath();
      ctx.fill();

      // Fins
      ctx.fillStyle = '#DC2626';
      ctx.beginPath();
      ctx.moveTo(-34, 24);
      ctx.lineTo(-56, 56);
      ctx.lineTo(-24, 46);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(34, 24);
      ctx.lineTo(56, 56);
      ctx.lineTo(24, 46);
      ctx.closePath();
      ctx.fill();

      // Fuselage
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.ellipse(0, 0, 36, 68, 0, 0, Math.PI * 2);
      ctx.fill();

      // Nose cone
      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.moveTo(-26, -34);
      ctx.quadraticCurveTo(0, -86, 26, -34);
      ctx.closePath();
      ctx.fill();

      // Window
      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(0, -4, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4;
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
