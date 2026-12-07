import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import type { BackgroundState, BrushMode, RefineOptions } from '../types/studio';
import { drawBackgroundToCanvas } from '../utils/backgrounds';
import {
  applyMagicWandMask,
  downsampleForPreview,
  renderCutoutLayerCanvas,
  rgbToHex,
} from '../utils/segmentation';

interface BrushCanvasEditorProps {
  originalImageData: ImageData;
  alphaMask: Uint8ClampedArray;
  width: number;
  height: number;
  brushMode: BrushMode;
  brushSize: number;
  wandTolerance: number;
  wandContiguous: boolean;
  zoom: number;
  refine: RefineOptions;
  background: BackgroundState;
  onMaskStrokeStart: () => void;
  onMaskChange: (nextMask: Uint8ClampedArray) => void;
  onPickKnockoutColor: (hex: string) => void;
}

export const BrushCanvasEditor: React.FC<BrushCanvasEditorProps> = React.memo(({
  originalImageData,
  alphaMask,
  width,
  height,
  brushMode,
  brushSize,
  wandTolerance,
  wandContiguous,
  zoom,
  refine,
  background,
  onMaskStrokeStart,
  onMaskChange,
  onPickKnockoutColor,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ghostCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorRingRef = useRef<HTMLDivElement | null>(null);
  const workingMaskRef = useRef<Uint8ClampedArray>(alphaMask);
  const isDrawingRef = useRef(false);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const rafCompositeRef = useRef<number | null>(null);

  useEffect(() => {
    workingMaskRef.current = alphaMask;
  }, [alphaMask]);

  // Pre-build ghost hint canvas once per image instead of allocating on every frame
  useMemo(() => {
    if (typeof document === 'undefined') return null;
    const ghost = document.createElement('canvas');
    ghost.width = width;
    ghost.height = height;
    const gCtx = ghost.getContext('2d');
    if (gCtx) {
      gCtx.putImageData(originalImageData, 0, 0);
    }
    ghostCanvasRef.current = ghost;
    return ghost;
  }, [originalImageData, width, height]);

  // Render background layer whenever background state or dimensions change
  const renderBackgroundLayer = useCallback(async () => {
    let bgCanvas = bgCanvasRef.current;
    if (!bgCanvas) {
      bgCanvas = document.createElement('canvas');
      bgCanvasRef.current = bgCanvas;
    }
    bgCanvas.width = width;
    bgCanvas.height = height;
    const ctx = bgCanvas.getContext('2d');
    if (!ctx) return;
    await drawBackgroundToCanvas(ctx, width, height, background);
  }, [width, height, background]);

  const compositeDisplay = useCallback(
    (maskToRender: Uint8ClampedArray) => {
      const canvas = displayCanvasRef.current;
      if (!canvas) return;
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, width, height);

      if (background.tab !== 'transparent' && bgCanvasRef.current) {
        ctx.drawImage(bgCanvasRef.current, 0, 0);
      }

      if (brushMode === 'restore' && ghostCanvasRef.current) {
        ctx.save();
        ctx.globalAlpha = 0.18;
        ctx.drawImage(ghostCanvasRef.current, 0, 0);
        ctx.restore();
      }

      // Use fast 1080px preview scaling for interactive display on >1080p photos; full-res export stays untouched
      const preview = downsampleForPreview(originalImageData, maskToRender, 1080);
      const cutoutLayer = renderCutoutLayerCanvas(preview.imageData, preview.alphaMask, refine);
      ctx.drawImage(cutoutLayer, 0, 0, width, height);
    },
    [width, height, background.tab, brushMode, originalImageData, refine]
  );

  // Schedule display recomposition via requestAnimationFrame to throttle rapid slider/brush updates
  const scheduleComposite = useCallback(
    (maskToRender: Uint8ClampedArray) => {
      if (rafCompositeRef.current !== null) {
        cancelAnimationFrame(rafCompositeRef.current);
      }
      rafCompositeRef.current = requestAnimationFrame(() => {
        rafCompositeRef.current = null;
        compositeDisplay(maskToRender);
      });
    },
    [compositeDisplay]
  );

  useEffect(() => {
    return () => {
      if (rafCompositeRef.current !== null) {
        cancelAnimationFrame(rafCompositeRef.current);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void renderBackgroundLayer().then(() => {
      if (!cancelled) {
        scheduleComposite(alphaMask);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [renderBackgroundLayer, scheduleComposite, alphaMask]);

  const getCanvasCoordinates = (clientX: number, clientY: number) => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * height;
    return { x, y };
  };

  const isStrokeBrush = brushMode === 'erase' || brushMode === 'restore';

  // Update brush ring cursor directly on DOM without triggering React state re-renders
  const updateCursorRing = (clientX: number, clientY: number, visible: boolean) => {
    const ring = cursorRingRef.current;
    const canvas = displayCanvasRef.current;
    if (!ring || !canvas) return;
    if (!visible || !isStrokeBrush) {
      ring.style.display = 'none';
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / Math.max(1, width);
    const diameter = Math.max(6, brushSize * scale);
    ring.style.display = 'block';
    ring.style.left = `${clientX - rect.left}px`;
    ring.style.top = `${clientY - rect.top}px`;
    ring.style.width = `${diameter}px`;
    ring.style.height = `${diameter}px`;
  };

  const paintBrushCircle = (
    mask: Uint8ClampedArray,
    cx: number,
    cy: number,
    mode: 'erase' | 'restore',
    radius: number
  ) => {
    const xMin = Math.max(0, Math.floor(cx - radius));
    const xMax = Math.min(width - 1, Math.ceil(cx + radius));
    const yMin = Math.max(0, Math.floor(cy - radius));
    const yMax = Math.min(height - 1, Math.ceil(cy + radius));
    const rSq = radius * radius;
    const innerR = radius * 0.65;

    for (let y = yMin; y <= yMax; y++) {
      const dy = y - cy;
      for (let x = xMin; x <= xMax; x++) {
        const dx = x - cx;
        const dSq = dx * dx + dy * dy;
        if (dSq > rSq) continue;

        const dist = Math.sqrt(dSq);
        const strength =
          dist <= innerR ? 1 : Math.max(0, 1 - (dist - innerR) / Math.max(1, radius - innerR));
        const idx = y * width + x;
        const cur = mask[idx];

        if (mode === 'erase') {
          const target = Math.round(cur * (1 - strength));
          if (target < cur) mask[idx] = target;
        } else {
          const target = Math.round(cur + (255 - cur) * strength);
          if (target > cur) mask[idx] = target;
        }
      }
    }
  };

  const paintLine = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    if (brushMode !== 'erase' && brushMode !== 'restore') return;
    const radius = Math.max(2, brushSize / 2);
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const step = Math.max(1, radius * 0.25);
    const steps = Math.max(1, Math.ceil(dist / step));

    const nextMask =
      workingMaskRef.current === alphaMask
        ? new Uint8ClampedArray(workingMaskRef.current)
        : workingMaskRef.current;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = from.x + (to.x - from.x) * t;
      const py = from.y + (to.y - from.y) * t;
      paintBrushCircle(nextMask, px, py, brushMode, radius);
    }
    workingMaskRef.current = nextMask;
    scheduleComposite(nextMask);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushMode === 'none') return;

    const pt = getCanvasCoordinates(e.clientX, e.clientY);

    if (brushMode === 'eyedropper') {
      const sx = Math.max(0, Math.min(width - 1, Math.round(pt.x)));
      const sy = Math.max(0, Math.min(height - 1, Math.round(pt.y)));
      const p = (sy * width + sx) * 4;
      const hex = rgbToHex(
        originalImageData.data[p],
        originalImageData.data[p + 1],
        originalImageData.data[p + 2]
      );
      onPickKnockoutColor(hex);
      return;
    }

    if (brushMode === 'wand') {
      onMaskStrokeStart();
      const nextMask = applyMagicWandMask(
        originalImageData,
        workingMaskRef.current,
        pt.x,
        pt.y,
        wandTolerance,
        wandContiguous
      );
      workingMaskRef.current = nextMask;
      scheduleComposite(nextMask);
      onMaskChange(nextMask);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    onMaskStrokeStart();
    isDrawingRef.current = true;
    lastPosRef.current = pt;
    paintLine(pt, pt);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    updateCursorRing(e.clientX, e.clientY, isStrokeBrush);

    if (!isDrawingRef.current || !isStrokeBrush) return;
    const pt = getCanvasCoordinates(e.clientX, e.clientY);
    paintLine(lastPosRef.current ?? pt, pt);
    lastPosRef.current = pt;
  };

  const finishStroke = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    lastPosRef.current = null;
    onMaskChange(new Uint8ClampedArray(workingMaskRef.current));
  };

  const cursorClass =
    brushMode === 'none'
      ? 'cursor-default'
      : brushMode === 'wand' || brushMode === 'eyedropper'
        ? 'cursor-crosshair'
        : 'cursor-none';

  return (
    <div className="relative flex min-h-[380px] max-h-[560px] w-full items-center justify-center overflow-auto p-4 sm:p-6">
      <div
        className={`relative inline-block overflow-hidden rounded-xl border border-slate-200 shadow-sm ${
          background.tab === 'transparent' ? 'checkerboard-bg' : 'bg-slate-900'
        }`}
        style={{
          width: `${Math.round(zoom * 100)}%`,
          maxWidth: zoom <= 1 ? '640px' : 'none',
        }}
      >
        <canvas
          ref={displayCanvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onPointerLeave={() => {
            if (cursorRingRef.current) {
              cursorRingRef.current.style.display = 'none';
            }
          }}
          className={`block h-auto w-full touch-none select-none ${cursorClass}`}
        />

        {/* Contextual Hint Bar when Magic Wand or Eyedropper is active */}
        {(brushMode === 'wand' || brushMode === 'eyedropper') && (
          <div className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 rounded-md bg-slate-900/90 px-3 py-1 text-[11px] font-medium text-white whitespace-nowrap">
            {brushMode === 'wand'
              ? `Magic Wand: Click any inner area to erase (${wandContiguous ? 'Connected Area' : 'All Matching'})`
              : 'Eyedropper: Click background shades to add to Knock-Out palette'}
          </div>
        )}

        {/* Live Brush Ring positioned via direct DOM ref (0 React re-renders on hover/paint) */}
        <div
          ref={cursorRingRef}
          style={{ display: 'none' }}
          className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-xs ${
            brushMode === 'erase'
              ? 'border-rose-500 bg-rose-500/15'
              : 'border-emerald-500 bg-emerald-500/15'
          }`}
        />
      </div>
    </div>
  );
});
BrushCanvasEditor.displayName = 'BrushCanvasEditor';
