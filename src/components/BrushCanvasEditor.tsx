import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { BackgroundState, BrushMode, RefineOptions } from '../types/studio';
import { drawBackgroundToCanvas } from '../utils/backgrounds';
import { renderCutoutLayerCanvas } from '../utils/segmentation';

interface BrushCanvasEditorProps {
  originalImageData: ImageData;
  alphaMask: Uint8ClampedArray;
  width: number;
  height: number;
  brushMode: BrushMode;
  brushSize: number;
  zoom: number;
  refine: RefineOptions;
  background: BackgroundState;
  onMaskStrokeStart: () => void;
  onMaskChange: (nextMask: Uint8ClampedArray) => void;
}

export const BrushCanvasEditor: React.FC<BrushCanvasEditorProps> = ({
  originalImageData,
  alphaMask,
  width,
  height,
  brushMode,
  brushSize,
  zoom,
  refine,
  background,
  onMaskStrokeStart,
  onMaskChange,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const workingMaskRef = useRef<Uint8ClampedArray>(alphaMask);
  const isDrawingRef = useRef(false);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const [cursorInfo, setCursorInfo] = useState<{
    x: number;
    y: number;
    visible: boolean;
  }>({ x: 0, y: 0, visible: false });

  useEffect(() => {
    workingMaskRef.current = alphaMask;
  }, [alphaMask]);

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

      // Faint ghost hint of original image while Restore Brush is active
      if (brushMode === 'restore') {
        const ghostCanvas = document.createElement('canvas');
        ghostCanvas.width = width;
        ghostCanvas.height = height;
        const gCtx = ghostCanvas.getContext('2d');
        if (gCtx) {
          gCtx.putImageData(originalImageData, 0, 0);
          ctx.save();
          ctx.globalAlpha = 0.18;
          ctx.drawImage(ghostCanvas, 0, 0);
          ctx.restore();
        }
      }

      const cutoutLayer = renderCutoutLayerCanvas(originalImageData, maskToRender, refine);
      ctx.drawImage(cutoutLayer, 0, 0);
    },
    [width, height, background.tab, brushMode, originalImageData, refine]
  );

  useEffect(() => {
    let cancelled = false;
    void renderBackgroundLayer().then(() => {
      if (!cancelled) {
        compositeDisplay(alphaMask);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [renderBackgroundLayer, compositeDisplay, alphaMask]);

  const getCanvasCoordinates = (clientX: number, clientY: number) => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * height;
    return { x, y };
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
    if (brushMode === 'none') return;
    const radius = Math.max(2, brushSize / 2);
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const step = Math.max(1, radius * 0.25);
    const steps = Math.max(1, Math.ceil(dist / step));

    const nextMask = new Uint8ClampedArray(workingMaskRef.current);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const px = from.x + (to.x - from.x) * t;
      const py = from.y + (to.y - from.y) * t;
      paintBrushCircle(nextMask, px, py, brushMode, radius);
    }
    workingMaskRef.current = nextMask;
    compositeDisplay(nextMask);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (brushMode === 'none') return;
    e.currentTarget.setPointerCapture(e.pointerId);
    onMaskStrokeStart();
    isDrawingRef.current = true;
    const pt = getCanvasCoordinates(e.clientX, e.clientY);
    lastPosRef.current = pt;
    paintLine(pt, pt);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = displayCanvasRef.current;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      setCursorInfo({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        visible: brushMode !== 'none',
      });
    }

    if (!isDrawingRef.current || brushMode === 'none') return;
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

  // Calculate visual diameter of brush cursor scaled to displayed canvas CSS size
  const displayedCursorDiameter = (() => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return brushSize * zoom;
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / Math.max(1, width);
    return Math.max(6, brushSize * scale);
  })();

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
            setCursorInfo((prev) => ({ ...prev, visible: false }));
          }}
          className={`block h-auto w-full touch-none select-none ${
            brushMode === 'none' ? 'cursor-default' : 'cursor-none'
          }`}
        />

        {/* Live Brush Ring */}
        {cursorInfo.visible && brushMode !== 'none' && (
          <div
            className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-xs ${
              brushMode === 'erase'
                ? 'border-rose-500 bg-rose-500/15'
                : 'border-emerald-500 bg-emerald-500/15'
            }`}
            style={{
              left: cursorInfo.x,
              top: cursorInfo.y,
              width: displayedCursorDiameter,
              height: displayedCursorDiameter,
            }}
          />
        )}
      </div>
    </div>
  );
};
