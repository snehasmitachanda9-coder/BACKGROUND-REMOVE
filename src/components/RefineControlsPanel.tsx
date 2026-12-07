import React, { useEffect, useRef, useState } from 'react';
import {
  Eraser,
  Eye,
  Paintbrush,
  Redo2,
  RotateCcw,
  Sparkles,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { BrushMode, RefineOptions } from '../types/studio';

interface RefineControlsPanelProps {
  brushMode: BrushMode;
  onBrushModeChange: (mode: BrushMode) => void;
  brushSize: number;
  onBrushSizeChange: (size: number) => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetMask: () => void;
  refine: RefineOptions;
  onRefineChange: (next: RefineOptions) => void;
  isGifMode: boolean;
  onApplyMaskToAllFrames?: () => void;
}

export const RefineControlsPanel: React.FC<RefineControlsPanelProps> = React.memo(({
  brushMode,
  onBrushModeChange,
  brushSize,
  onBrushSizeChange,
  zoom,
  onZoomChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onResetMask,
  refine,
  onRefineChange,
  isGifMode,
  onApplyMaskToAllFrames,
}) => {
  // Local immediate slider values + rAF-throttled parent updates so drags stay 60fps
  const [localBrushSize, setLocalBrushSize] = useState(brushSize);
  const [localFeather, setLocalFeather] = useState(refine.feather);
  const [localOutlineWidth, setLocalOutlineWidth] = useState(refine.outlineWidth);

  const refineRef = useRef(refine);
  refineRef.current = refine;
  const brushRafRef = useRef<number | null>(null);
  const featherRafRef = useRef<number | null>(null);
  const outlineRafRef = useRef<number | null>(null);

  useEffect(() => setLocalBrushSize(brushSize), [brushSize]);
  useEffect(() => setLocalFeather(refine.feather), [refine.feather]);
  useEffect(() => setLocalOutlineWidth(refine.outlineWidth), [refine.outlineWidth]);

  useEffect(() => {
    return () => {
      if (brushRafRef.current !== null) cancelAnimationFrame(brushRafRef.current);
      if (featherRafRef.current !== null) cancelAnimationFrame(featherRafRef.current);
      if (outlineRafRef.current !== null) cancelAnimationFrame(outlineRafRef.current);
    };
  }, []);

  const handleBrushSlider = (val: number) => {
    setLocalBrushSize(val);
    if (brushRafRef.current !== null) cancelAnimationFrame(brushRafRef.current);
    brushRafRef.current = requestAnimationFrame(() => {
      brushRafRef.current = null;
      onBrushSizeChange(val);
    });
  };

  const handleFeatherSlider = (val: number) => {
    setLocalFeather(val);
    if (featherRafRef.current !== null) cancelAnimationFrame(featherRafRef.current);
    featherRafRef.current = requestAnimationFrame(() => {
      featherRafRef.current = null;
      onRefineChange({ ...refineRef.current, feather: val });
    });
  };

  const handleOutlineSlider = (val: number) => {
    setLocalOutlineWidth(val);
    if (outlineRafRef.current !== null) cancelAnimationFrame(outlineRafRef.current);
    outlineRafRef.current = requestAnimationFrame(() => {
      outlineRafRef.current = null;
      onRefineChange({ ...refineRef.current, outlineWidth: val });
    });
  };

  return (
    <section
      id="refine-brush-panel"
      aria-label="Manual Refine and Magic Brush Controls"
      className="rounded-2xl border border-slate-200 bg-white p-5 space-y-5"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-slate-900">
          Magic Brush &amp; Edge Refine
        </h2>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo stroke"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo stroke"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onResetMask}
            title="Reset manual edits"
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Tool Selector */}
      <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1">
        <button
          type="button"
          onClick={() => onBrushModeChange('none')}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            brushMode === 'none'
              ? 'bg-white text-slate-900 shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Eye className="h-3.5 w-3.5" />
          <span>View</span>
        </button>
        <button
          type="button"
          onClick={() => onBrushModeChange('erase')}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            brushMode === 'erase'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Eraser className="h-3.5 w-3.5" />
          <span>Erase</span>
        </button>
        <button
          type="button"
          onClick={() => onBrushModeChange('restore')}
          className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            brushMode === 'restore'
              ? 'bg-emerald-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Paintbrush className="h-3.5 w-3.5" />
          <span>Restore</span>
        </button>
      </div>

      {/* Brush Size & Zoom */}
      <div className="space-y-3.5">
        <div>
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700">Brush Size</span>
            <span className="font-mono-tabular font-semibold text-slate-900">{localBrushSize} px</span>
          </div>
          <input
            type="range"
            min={4}
            max={96}
            step={2}
            value={localBrushSize}
            onChange={(e) => handleBrushSlider(parseInt(e.target.value, 10))}
            className="mt-1.5 w-full accent-blue-600"
          />
        </div>

        <div>
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700">Edge Feather / Smoothness</span>
            <span className="font-mono-tabular font-semibold text-slate-900">
              {localFeather === 0 ? 'Sharp' : `${localFeather} px Gaussian`}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={12}
            step={1}
            value={localFeather}
            onChange={(e) => handleFeatherSlider(parseInt(e.target.value, 10))}
            className="mt-1.5 w-full accent-blue-600"
          />
        </div>

        {/* Edge Color Decontamination (Defringe) */}
        <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
          <div>
            <span className="block text-xs font-semibold text-slate-800">
              Edge Color Defringe
            </span>
            <span className="block text-[11px] text-slate-500">
              Strips green &amp; backdrop color halos
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={refine.defringe}
            onClick={() =>
              onRefineChange({ ...refine, defringe: !refine.defringe })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              refine.defringe ? 'bg-emerald-600' : 'bg-slate-200'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                refine.defringe ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2">
          <span className="text-xs font-medium text-slate-700">Canvas Zoom</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onZoomChange(Math.max(0.5, Number((zoom - 0.25).toFixed(2))))}
              aria-label="Zoom out"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onZoomChange(1)}
              className="min-w-[48px] text-center font-mono-tabular text-xs font-semibold text-slate-900 hover:text-blue-600"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => onZoomChange(Math.min(3, Number((zoom + 0.25).toFixed(2))))}
              aria-label="Zoom in"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Sticker Outline & Drop Shadow */}
      <div className="space-y-3 border-t border-slate-100 pt-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-600" />
            <span className="text-xs font-semibold text-slate-800">
              Sticker Outline Border
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={refine.stickerOutline}
            onClick={() =>
              onRefineChange({ ...refine, stickerOutline: !refine.stickerOutline })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              refine.stickerOutline ? 'bg-blue-600' : 'bg-slate-200'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                refine.stickerOutline ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {refine.stickerOutline && (
          <div className="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-600 shrink-0">
              <span>Color</span>
              <input
                type="color"
                value={refine.outlineColor}
                onChange={(e) =>
                  onRefineChange({ ...refine, outlineColor: e.target.value })
                }
                className="h-6 w-7 cursor-pointer rounded border border-slate-200 bg-transparent p-0"
              />
            </label>
            <div className="flex-1">
              <div className="flex items-center justify-between text-[11px] text-slate-600">
                <span>Thickness</span>
                <span className="font-mono-tabular font-medium">{localOutlineWidth}px</span>
              </div>
              <input
                type="range"
                min={2}
                max={18}
                step={1}
                value={localOutlineWidth}
                onChange={(e) => handleOutlineSlider(parseInt(e.target.value, 10))}
                className="mt-1 w-full accent-blue-600"
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-800">Drop Shadow</span>
          <button
            type="button"
            role="switch"
            aria-checked={refine.dropShadow}
            onClick={() =>
              onRefineChange({ ...refine, dropShadow: !refine.dropShadow })
            }
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              refine.dropShadow ? 'bg-blue-600' : 'bg-slate-200'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                refine.dropShadow ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {isGifMode && onApplyMaskToAllFrames && (
          <button
            type="button"
            onClick={onApplyMaskToAllFrames}
            className="mt-2 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700"
          >
            Apply Current Frame Mask to All Frames
          </button>
        )}
      </div>
    </section>
  );
});
RefineControlsPanel.displayName = 'RefineControlsPanel';
