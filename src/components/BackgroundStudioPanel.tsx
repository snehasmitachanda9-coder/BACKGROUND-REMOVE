import React, { useRef } from 'react';
import { Check, Grid, ImagePlus, Palette, Sparkles, Upload } from 'lucide-react';
import type { BackgroundState, BackgroundTab } from '../types/studio';
import {
  GRADIENT_SWATCHES,
  SCENE_PRESETS,
  SOLID_SWATCHES,
  getScenePreviewUrl,
} from '../utils/backgrounds';

interface BackgroundStudioPanelProps {
  bg: BackgroundState;
  onChange: (next: BackgroundState) => void;
}

export const BackgroundStudioPanel: React.FC<BackgroundStudioPanelProps> = React.memo(({
  bg,
  onChange,
}) => {
  const customInputRef = useRef<HTMLInputElement | null>(null);

  const tabs: Array<{ id: BackgroundTab; label: string; icon: React.ReactNode }> = [
    { id: 'transparent', label: 'Transparent', icon: <Grid className="h-3.5 w-3.5" /> },
    { id: 'colors', label: 'Colors', icon: <Palette className="h-3.5 w-3.5" /> },
    { id: 'scenes', label: 'Scenes', icon: <Sparkles className="h-3.5 w-3.5" /> },
    { id: 'custom', label: 'Custom', icon: <ImagePlus className="h-3.5 w-3.5" /> },
  ];

  const handleCustomUpload = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onChange({
          ...bg,
          tab: 'custom',
          customImageUrl: reader.result,
        });
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <section
      id="background-studio-panel"
      aria-label="Background Studio Panel"
      className="rounded-2xl border border-slate-200 bg-white p-5"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-slate-900">
          Background Studio
        </h2>
        <span className="text-xs text-slate-500">Applies to export</span>
      </div>

      {/* 4 Tabs */}
      <div className="mt-3.5 grid grid-cols-4 gap-1 rounded-xl bg-slate-100 p-1">
        {tabs.map((t) => {
          const active = bg.tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onChange({ ...bg, tab: t.id })}
              className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                active
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="mt-4">
        {bg.tab === 'transparent' && (
          <div className="rounded-xl border border-slate-200 p-4">
            <div className="flex items-center gap-3.5">
              <div className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 checkerboard-bg-sm" />
              <div>
                <p className="text-sm font-semibold text-slate-900">
                  Pure Transparent Cutout
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                  Exports alpha-channel PNG for photos or alpha-thresholded looping GIF with clean edges.
                </p>
              </div>
            </div>
          </div>
        )}

        {bg.tab === 'colors' && (
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">Solid Colors</span>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                  <span>Custom:</span>
                  <input
                    type="color"
                    value={bg.solidColor}
                    onChange={(e) =>
                      onChange({
                        ...bg,
                        tab: 'colors',
                        gradientCss: 'solid',
                        solidColor: e.target.value,
                      })
                    }
                    aria-label="Custom solid background color"
                    className="h-6 w-7 cursor-pointer rounded border border-slate-200 bg-transparent p-0"
                  />
                </label>
              </div>
              <div className="mt-2.5 grid grid-cols-4 gap-2">
                {SOLID_SWATCHES.map((swatch) => {
                  const selected =
                    bg.gradientCss === 'solid' &&
                    bg.solidColor.toUpperCase() === swatch.hex.toUpperCase();
                  return (
                    <button
                      key={swatch.id}
                      type="button"
                      title={swatch.label}
                      onClick={() =>
                        onChange({
                          ...bg,
                          tab: 'colors',
                          gradientCss: 'solid',
                          solidColor: swatch.hex,
                        })
                      }
                      className={`group relative flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                        selected
                          ? 'border-blue-600 bg-blue-50/40'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <span
                        className="flex h-7 w-full items-center justify-center rounded border border-slate-200/80"
                        style={{ backgroundColor: swatch.hex }}
                      >
                        {selected && (
                          <Check
                            className={`h-3.5 w-3.5 ${
                              swatch.hex === '#FFFFFF' || swatch.hex === '#E2E8F0'
                                ? 'text-slate-900'
                                : 'text-white'
                            }`}
                          />
                        )}
                      </span>
                      <span className="w-full truncate text-center text-[11px] font-medium text-slate-600">
                        {swatch.label.split(' ')[0]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-slate-100 pt-3">
              <span className="text-xs font-semibold text-slate-700">Modern Gradients</span>
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                {GRADIENT_SWATCHES.map((grad) => {
                  const selected = bg.gradientCss === grad.css;
                  return (
                    <button
                      key={grad.id}
                      type="button"
                      onClick={() =>
                        onChange({
                          ...bg,
                          tab: 'colors',
                          gradientCss: grad.css,
                          gradientColors: grad.colors,
                        })
                      }
                      className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                        selected
                          ? 'border-blue-600 bg-blue-50/40'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <span
                        className="flex h-8 w-full items-center justify-center rounded border border-slate-200/60"
                        style={{ background: grad.css }}
                      >
                        {selected && <Check className="h-3.5 w-3.5 text-white drop-shadow" />}
                      </span>
                      <span className="w-full truncate text-center text-[11px] font-medium text-slate-600">
                        {grad.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {bg.tab === 'scenes' && (
          <div className="grid grid-cols-2 gap-2.5">
            {SCENE_PRESETS.map((scene) => {
              const selected = bg.sceneId === scene.id;
              const previewUrl = getScenePreviewUrl(scene);
              return (
                <button
                  key={scene.id}
                  type="button"
                  onClick={() =>
                    onChange({
                      ...bg,
                      tab: 'scenes',
                      sceneId: scene.id,
                    })
                  }
                  className={`group overflow-hidden rounded-xl border text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    selected
                      ? 'border-blue-600 ring-1 ring-blue-600'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="relative h-20 w-full bg-slate-100">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt={scene.label}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="h-full w-full bg-slate-200" />
                    )}
                    {selected && (
                      <span className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-blue-600 text-white">
                        <Check className="h-3 w-3" />
                      </span>
                    )}
                  </div>
                  <div className="px-2.5 py-2">
                    <p className="truncate text-xs font-semibold text-slate-900">
                      {scene.label}
                    </p>
                    <p className="truncate text-[11px] text-slate-500">
                      {scene.subtitle}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {bg.tab === 'custom' && (
          <div className="space-y-4">
            <input
              ref={customInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => handleCustomUpload(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => customInputRef.current?.click()}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-sm font-medium text-slate-700 transition-colors hover:border-blue-500 hover:bg-blue-50/40 hover:text-blue-700"
            >
              <Upload className="h-4 w-4" />
              <span>{bg.customImageUrl ? 'Replace Custom Background' : 'Upload JPG / PNG Backdrop'}</span>
            </button>

            {bg.customImageUrl && (
              <div className="space-y-3 rounded-xl border border-slate-200 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">Fit Mode</span>
                  <div className="flex rounded-lg bg-slate-100 p-0.5">
                    {(['cover', 'contain'] as const).map((fit) => (
                      <button
                        key={fit}
                        type="button"
                        onClick={() => onChange({ ...bg, customFit: fit })}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                          bg.customFit === fit
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600'
                        }`}
                      >
                        {fit}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-600">Background Scale</span>
                    <span className="font-mono-tabular font-medium text-slate-900">
                      {Math.round(bg.customScale * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2}
                    step={0.05}
                    value={bg.customScale}
                    onChange={(e) =>
                      onChange({ ...bg, customScale: parseFloat(e.target.value) })
                    }
                    className="mt-1.5 w-full accent-blue-600"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">Offset X</span>
                      <span className="font-mono-tabular text-slate-800">{bg.customOffsetX}%</span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={1}
                      value={bg.customOffsetX}
                      onChange={(e) =>
                        onChange({ ...bg, customOffsetX: parseInt(e.target.value, 10) })
                      }
                      className="mt-1 w-full accent-blue-600"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">Offset Y</span>
                      <span className="font-mono-tabular text-slate-800">{bg.customOffsetY}%</span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      step={1}
                      value={bg.customOffsetY}
                      onChange={(e) =>
                        onChange({ ...bg, customOffsetY: parseInt(e.target.value, 10) })
                      }
                      className="mt-1 w-full accent-blue-600"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
});
BackgroundStudioPanel.displayName = 'BackgroundStudioPanel';
