import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MoveHorizontal } from 'lucide-react';

interface BeforeAfterSliderProps {
  beforeSrc: string;
  afterCanvas: HTMLCanvasElement | null;
  width: number;
  height: number;
  backgroundStyle?: React.CSSProperties;
  isTransparentBackground: boolean;
}

export const BeforeAfterSlider: React.FC<BeforeAfterSliderProps> = React.memo(({
  beforeSrc,
  afterCanvas,
  width,
  height,
  backgroundStyle,
  isTransparentBackground,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const afterPreviewRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const [sliderPos, setSliderPos] = useState(50);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (!afterCanvas || !afterPreviewRef.current) return;
    const target = afterPreviewRef.current;
    target.width = afterCanvas.width;
    target.height = afterCanvas.height;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(afterCanvas, 0, 0);
  }, [afterCanvas]);

  const updateFromClientX = useCallback((clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
    const clamped = Math.min(100, Math.max(0, pct));
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setSliderPos(clamped);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isDragging) return;
    const onMove = (e: PointerEvent) => updateFromClientX(e.clientX);
    const onUp = () => setIsDragging(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [isDragging, updateFromClientX]);

  const aspectRatio = `${width} / ${height}`;

  return (
    <div className="flex w-full items-center justify-center p-3 sm:p-5">
      <div
        ref={containerRef}
        onPointerDown={(e) => {
          setIsDragging(true);
          updateFromClientX(e.clientX);
        }}
        role="slider"
        aria-label="Before and after comparison slider"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(sliderPos)}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setSliderPos((p) => Math.max(0, p - 4));
          if (e.key === 'ArrowRight') setSliderPos((p) => Math.min(100, p + 4));
        }}
        style={{ aspectRatio }}
        className="relative max-h-[540px] w-auto max-w-full select-none overflow-hidden rounded-xl border border-slate-200 shadow-sm cursor-ew-resize touch-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      >
        {/* After Layer (Full Background + Cutout) */}
        <div
          className={`absolute inset-0 ${isTransparentBackground ? 'checkerboard-bg' : ''}`}
          style={!isTransparentBackground ? backgroundStyle : undefined}
        />
        <canvas
          ref={afterPreviewRef}
          className="relative block h-full w-full object-contain"
        />

        {/* Before Layer (Clipped to sliderPos%) */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={{ clipPath: `inset(0 ${100 - sliderPos}% 0 0)` }}
        >
          <img
            src={beforeSrc}
            alt="Original source photo"
            draggable={false}
            className="h-full w-full object-contain bg-slate-100"
          />
        </div>

        {/* Labels (solid translucent without heavy backdrop-blur) */}
        <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-slate-900/90 px-2.5 py-1 text-xs font-medium text-white">
          Original
        </span>
        <span className="pointer-events-none absolute top-3 right-3 rounded-md bg-blue-600/95 px-2.5 py-1 text-xs font-medium text-white">
          Cutout
        </span>

        {/* Divider Line & Handle */}
        <div
          className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_6px_rgba(15,23,42,0.45)]"
          style={{ left: `${sliderPos}%` }}
        >
          <div className="absolute top-1/2 left-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 shadow-md">
            <MoveHorizontal className="h-4 w-4" />
          </div>
        </div>
      </div>
    </div>
  );
});
BeforeAfterSlider.displayName = 'BeforeAfterSlider';
