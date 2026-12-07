import React, { useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Eraser,
  Eye,
  Paintbrush,
  Pipette,
  Redo2,
  RotateCcw,
  Sparkles,
  Undo2,
  Wand2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { BrushMode, CutoutMode, RefineOptions } from '../types/studio';

interface RefineControlsPanelProps {
  cutoutMode: CutoutMode;
  onCutoutModeChange: (mode: CutoutMode) => void;
  onOneClickRemoveWhiteBg: () => void;
  knockoutColor: string;
  onKnockoutColorChange: (hex: string) => void;
  knockoutTolerance: number;
  onKnockoutToleranceChange: (tol: number) => void;
  brushMode: BrushMode;
  onBrushModeChange: (mode: BrushMode) => void;
  brushSize: number;
  onBrushSizeChange: (size: number) => void;
  wandTolerance: number;
  onWandToleranceChange: (tol: number) => void;
  wandContiguous: boolean;
  onWandContiguousChange: (contiguous: boolean) => void;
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
  cutoutMode,
  onCutoutModeChange,
  onOneClickRemoveWhiteBg,
  knockoutColor,
  onKnockoutColorChange,
  knockoutTolerance,
  onKnockoutToleranceChange,
  brushMode,
  onBrushModeChange,
  brushSize,
  onBrushSizeChange,
  wandTolerance,
  onWandToleranceChange,
  wandContiguous,
  onWandContiguousChange,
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
  const [localKnockoutTol, setLocalKnockoutTol] = useState(knockoutTolerance);
  const [localWandTol, setLocalWandTol] = useState(wandTolerance);

  const refineRef = useRef(refine);
  refineRef.current = refine;
  const brushRafRef = useRef<number | null>(null);
  const featherRafRef = useRef<number | null>(null);
  const outlineRafRef = useRef<number | null>(null);
  const knockoutTolRafRef = useRef<number | null>(null);
  const wandTolRafRef = useRef<number | null>(null);

  useEffect(() => setLocalBrushSize(brushSize), [brushSize]);
  useEffect(() => setLocalFeather(refine.feather), [refine.feather]);
  useEffect(() => setLocalOutlineWidth(refine.outlineWidth), [refine.outlineWidth]);
  useEffect(() => setLocalKnockoutTol(knockoutTolerance), [knockoutTolerance]);
  useEffect(() => setLocalWandTol(wandTolerance), [wandTolerance]);

  useEffect(() => {
    return () => {
      if (brushRafRef.current !== null) cancelAnimationFrame(brushRafRef.current);
      if (featherRafRef.current !== null) cancelAnimationFrame(featherRafRef.current);
      if (outlineRafRef.current !== null) cancelAnimationFrame(outlineRafRef.current);
      if (knockoutTolRafRef.current !== null) cancelAnimationFrame(knockoutTolRafRef.current);
      if (wandTolRafRef.current !== null) cancelAnimationFrame(wandTolRafRef.current);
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

  const handleKnockoutTolSlider = (val: number) => {
    setLocalKnockoutTol(val);
    if (knockoutTolRafRef.current !== null) cancelAnimationFrame(knockoutTolRafRef.current);
    knockoutTolRafRef.current = requestAnimationFrame(() => {
      knockoutTolRafRef.current = null;
      onKnockoutToleranceChange(val);
    });
  };

  const handleWandTolSlider = (val: number) => {
    setLocalWandTol(val);
    if (wandTolRafRef.current !== null) cancelAnimationFrame(wandTolRafRef.current);
    wandTolRafRef.current = requestAnimationFrame(() => {
      wandTolRafRef.current = null;
      onWandToleranceChange(val);
    });
  };

  return (
    <section
      id="refine-brush-panel"
      aria-label="Cutout Mode, Global Color Knock-Out, and Refine Brush Controls"
      className="rounded-2xl border border-slate-200 bg-white p-5 space-y-5"
    >
      {/* Header + Undo/Redo/Reset */}
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-slate-900">
          Cutout &amp; Refine Tools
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

      {/* Mode Switcher: AI Subject vs 1-Click White / Color Knock-Out */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="grid flex-1 grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => onCutoutModeChange('ai')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                cutoutMode === 'ai'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Cpu className="h-3.5 w-3.5 text-emerald-600" />
              <span>AI Subject</span>
            </button>
            <button
              type="button"
              onClick={() => onCutoutModeChange('knockout')}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                cutoutMode === 'knockout'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Pipette className="h-3.5 w-3.5 text-blue-600" />
              <span>Color Knock-Out</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onOneClickRemoveWhiteBg}
            title="Strip all outer and inner white background pixels (maps, logos, line art)"
            className="inline-flex items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 whitespace-nowrap shrink-0"
          >
            Remove White BG
          </button>
        </div>

        {cutoutMode === 'knockout' && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                  <input
                    type="color"
                    value={knockoutColor}
                    onChange={(e) => onKnockoutColorChange(e.target.value.toUpperCase())}
                    aria-label="Target color to knock out"
                    className="h-6 w-7 cursor-pointer rounded border border-slate-300 bg-transparent p-0"
                  />
                  <span className="font-mono-tabular text-[11px] font-semibold text-slate-800">
                    {knockoutColor}
                  </span>
                </label>
              </div>

              <button
                type="button"
                onClick={() =>
                  onBrushModeChange(brushMode === 'eyedropper' ? 'none' : 'eyedropper')
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  brushMode === 'eyedropper'
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-blue-400 hover:text-blue-700'
                }`}
              >
                <Pipette className="h-3.5 w-3.5" />
                <span>{brushMode === 'eyedropper' ? 'Click Image...' : 'Pick Color to Remove'}</span>
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700">Color Tolerance</span>
                <span className="font-mono-tabular font-semibold text-slate-900">
                  {localKnockoutTol}%
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={100}
                step={1}
                value={localKnockoutTol}
                onChange={(e) => handleKnockoutTolSlider(parseInt(e.target.value, 10))}
                className="mt-1 w-full accent-blue-600"
              />
            </div>
          </div>
        )}
      </div>

      {/* Refine Brush Toolbar: View / Erase / Restore / Magic Wand */}
      <div className="space-y-2.5 border-t border-slate-100 pt-4">
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => onBrushModeChange('none')}
            className={`flex items-center justify-center gap-1 rounded-lg px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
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
            className={`flex items-center justify-center gap-1 rounded-lg px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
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
            className={`flex items-center justify-center gap-1 rounded-lg px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              brushMode === 'restore'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Paintbrush className="h-3.5 w-3.5" />
            <span>Restore</span>
          </button>
          <button
            type="button"
            onClick={() => onBrushModeChange('wand')}
            title="Click any enclosed inner area (map pocket, ring, letter hole) to erase"
            className={`flex items-center justify-center gap-1 rounded-lg px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              brushMode === 'wand'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Wand2 className="h-3.5 w-3.5" />
            <span>Magic Wand</span>
          </button>
        </div>

        {/* Magic Wand Settings when Magic Wand is selected */}
        {brushMode === 'wand' && (
          <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-700">Fill Scope</span>
              <div className="flex rounded-lg bg-white p-0.5 border border-slate-200">
                <button
                  type="button"
                  onClick={() => onWandContiguousChange(true)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    wandContiguous
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Contiguous
                </button>
                <button
                  type="button"
                  onClick={() => onWandContiguousChange(false)}
                  className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    !wandContiguous
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All Matching
                </button>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700">Wand Tolerance</span>
                <span className="font-mono-tabular font-semibold text-slate-900">
                  {localWandTol}%
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={100}
                step={1}
                value={localWandTol}
                onChange={(e) => handleWandTolSlider(parseInt(e.target.value, 10))}
                className="mt-1 w-full accent-blue-600"
              />
            </div>
          </div>
        )}
      </div>

      {/* Brush Size, Edge Feather, Defringe & Zoom */}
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
