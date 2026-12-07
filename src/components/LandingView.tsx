import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Film, Image as ImageIcon, Layers, Paintbrush, ShieldCheck } from 'lucide-react';
import type { StudioTab } from '../types/studio';
import { fileOrUrlToImageData, segmentImageData } from '../utils/segmentation';

interface LandingViewProps {
  onOpenMode: (tab: StudioTab) => void;
  onQuickSamplePhoto: (sampleUrl: string, name: string) => void;
  onQuickSampleGif: (variant: 'mascot' | 'rocket') => void;
}

export const LandingView: React.FC<LandingViewProps> = ({
  onOpenMode,
  onQuickSamplePhoto,
  onQuickSampleGif,
}) => {
  const gifCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sneakerCutoutUrl, setSneakerCutoutUrl] = useState<string | null>(null);

  // Real neural AI cutout preview for Photo B-Remove landing card
  useEffect(() => {
    let cancelled = false;
    void fileOrUrlToImageData('/src/assets/images/sample_product_sneaker_1796532265670.jpg', 480)
      .then(async ({ imageData, width, height }) => {
        if (cancelled) return;
        const seg = await segmentImageData(imageData, {
          preference: 'isnet_quint8',
          maxInferenceDim: 480,
          timeoutMs: 6000,
        });
        if (cancelled) return;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const out = ctx.createImageData(width, height);
        out.data.set(imageData.data);
        for (let i = 0; i < seg.alphaMask.length; i++) {
          out.data[i * 4 + 3] = seg.alphaMask[i];
        }
        ctx.putImageData(out, 0, 0);
        setSneakerCutoutUrl(canvas.toDataURL('image/png'));
      })
      .catch(() => {
        // Keep clean original sneaker photo if model is still warming up
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Subtle animated preview inside GIF B-Remove card showing checkerboard transparency
  useEffect(() => {
    const canvas = gifCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const start = performance.now();

    const draw = (now: number) => {
      const t = ((now - start) / 1000) * 2.8;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Animated bouncing character on transparent canvas
      const bounceY = Math.sin(t) * 12;
      const tilt = Math.sin(t) * 0.08;

      ctx.save();
      ctx.translate(w / 2, h / 2 + 4 - bounceY);
      ctx.rotate(tilt);

      // Soft sticker white border
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(-48, -50, 96, 100, 30);
      ctx.fill();

      ctx.fillStyle = '#2563EB';
      ctx.beginPath();
      ctx.roundRect(-42, -44, 84, 88, 25);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(-15, -10, 9, 0, Math.PI * 2);
      ctx.arc(15, -10, 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(-15 + Math.cos(t) * 2, -10, 4.5, 0, Math.PI * 2);
      ctx.arc(15 + Math.cos(t) * 2, -10, 4.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 8, 14, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <main className="mx-auto max-w-[1280px] px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
      {/* Hero Header */}
      <section className="mx-auto max-w-3xl text-center">
        <p className="text-sm font-semibold text-emerald-700 tracking-tight">
          JIT BACKGROUND REMOVE · Neural AI Segmentation · Zero Server Uploads
        </p>
        <h1
          className="mt-3 font-display text-4xl font-bold tracking-tight text-slate-900 sm:text-5xl lg:text-[3.25rem] lg:leading-[1.12]"
          style={{ textWrap: 'balance' }}
        >
          Remove backgrounds from photos and animated GIFs with neural precision
        </h1>
        <p className="mt-4 text-base leading-relaxed text-slate-600 sm:text-lg">
          Choose your studio mode below to isolate solid, hole-free subjects with ISNet AI segmentation, strip edge fringes, and swap in custom backdrops.
        </p>
      </section>

      {/* Dual-Mode Interactive Cards */}
      <section className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-2 items-stretch">
        {/* Card 1: Photo B-Remove */}
        <article className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm transition-all duration-200 hover:border-emerald-500 hover:shadow-md">
          <div>
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                    <ImageIcon className="h-5 w-5" />
                  </span>
                  <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                    Photo B-Remove
                  </h2>
                </div>
                <p className="mt-3 text-sm sm:text-base leading-relaxed text-slate-600">
                  Remove background from any JPG, PNG, or WebP photo in seconds with hair-level edge precision.
                </p>
              </div>
            </div>

            {/* Visual Preview Stage */}
            <div
              onClick={() => onOpenMode('photo')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenMode('photo');
                }
              }}
              className="mt-6 relative h-56 w-full overflow-hidden rounded-xl border border-slate-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              <div className="grid h-full w-full grid-cols-2">
                <div className="relative h-full overflow-hidden bg-slate-200">
                  <img
                    src="/src/assets/images/sample_portrait_studio_1796532267304.jpg"
                    alt="Original studio portrait before background removal"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover object-top"
                  />
                  <span className="absolute bottom-2.5 left-2.5 rounded-md bg-slate-900/75 px-2 py-0.5 text-xs font-medium text-white backdrop-blur-xs">
                    Before
                  </span>
                </div>
                <div className="relative h-full overflow-hidden checkerboard-bg flex items-center justify-center p-2">
                  <img
                    src={
                      sneakerCutoutUrl ||
                      '/src/assets/images/sample_product_sneaker_1796532265670.jpg'
                    }
                    alt="Transparent product cutout over checkerboard background"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain"
                  />
                  <span className="absolute bottom-2.5 right-2.5 rounded-md bg-emerald-600 px-2 py-0.5 text-xs font-medium text-white">
                    HD Cutout
                  </span>
                </div>
              </div>
              <div className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-sm" />
            </div>
          </div>

          <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={() => onOpenMode('photo')}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-blue-700 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              <span>Open Photo Studio</span>
              <ArrowRight className="h-4 w-4" />
            </button>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="text-slate-400">Try sample:</span>
              <button
                type="button"
                onClick={() =>
                  onQuickSamplePhoto(
                    '/src/assets/images/sample_portrait_studio_1796532267304.jpg',
                    'sample-portrait.jpg'
                  )
                }
                className="font-medium text-slate-700 underline underline-offset-4 hover:text-blue-600 whitespace-nowrap"
              >
                Portrait
              </button>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <button
                type="button"
                onClick={() =>
                  onQuickSamplePhoto(
                    '/src/assets/images/sample_product_sneaker_1796532265670.jpg',
                    'sample-sneaker.jpg'
                  )
                }
                className="font-medium text-slate-700 underline underline-offset-4 hover:text-blue-600 whitespace-nowrap"
              >
                Product Sneaker
              </button>
            </div>
          </div>
        </article>

        {/* Card 2: GIF B-Remove */}
        <article className="group flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm transition-all duration-200 hover:border-blue-400 hover:shadow-md">
          <div>
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
                    <Film className="h-5 w-5" />
                  </span>
                  <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
                    GIF B-Remove
                  </h2>
                </div>
                <p className="mt-3 text-sm sm:text-base leading-relaxed text-slate-600">
                  Remove background frame-by-frame from animated GIFs and export smooth transparent GIFs.
                </p>
              </div>
            </div>

            {/* Live Animated Checkerboard Stage */}
            <div
              onClick={() => onOpenMode('gif')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenMode('gif');
                }
              }}
              className="mt-6 relative h-56 w-full overflow-hidden rounded-xl border border-slate-200 checkerboard-bg flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <canvas
                ref={gifCanvasRef}
                width={320}
                height={180}
                className="h-44 w-auto"
              />
              <span className="absolute bottom-2.5 left-2.5 rounded-md bg-slate-900/75 px-2 py-0.5 text-xs font-medium text-white">
                Frame-by-Frame Alpha
              </span>
              <span className="absolute bottom-2.5 right-2.5 rounded-md bg-blue-600 px-2 py-0.5 text-xs font-medium text-white">
                Looping GIF + WebM
              </span>
            </div>
          </div>

          <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={() => onOpenMode('gif')}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
            >
              <span>Open GIF Studio</span>
              <ArrowRight className="h-4 w-4" />
            </button>

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="text-slate-400">Try sample:</span>
              <button
                type="button"
                onClick={() => onQuickSampleGif('mascot')}
                className="font-medium text-slate-700 underline underline-offset-4 hover:text-blue-600 whitespace-nowrap"
              >
                Bouncing Mascot GIF
              </button>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <button
                type="button"
                onClick={() => onQuickSampleGif('rocket')}
                className="font-medium text-slate-700 underline underline-offset-4 hover:text-blue-600 whitespace-nowrap"
              >
                Rocket Badge GIF
              </button>
            </div>
          </div>
        </article>
      </section>

      {/* Studio Capabilities Row */}
      <section className="mt-10 grid grid-cols-1 gap-6 border-t border-slate-200 pt-8 md:grid-cols-3">
        <div className="flex items-start gap-3.5">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Private On-Device Processing
            </h3>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              ONNX WebAssembly segmentation with automatic smart edge fallback runs directly in your browser.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3.5">
          <Paintbrush className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Magic Brush & Sticker FX
            </h3>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              Erase stray pixels, restore fine hair edges, smooth boundaries, and add sticker borders or shadows.
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3.5">
          <div className="mt-0.5 flex items-center text-blue-600 shrink-0">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Studio Backdrops for Photos & GIFs
            </h3>
            <p className="mt-1 text-sm text-slate-600 leading-relaxed">
              Export transparent cutouts or composite behind solid colors, gradients, built-in studio scenes, or custom uploads.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
};
