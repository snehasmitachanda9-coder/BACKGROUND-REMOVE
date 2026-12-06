import type { BackgroundState } from '../types/studio';

export interface SolidSwatch {
  id: string;
  label: string;
  hex: string;
}

export interface GradientSwatch {
  id: string;
  label: string;
  css: string;
  colors: [string, string, number];
}

export interface ScenePreset {
  id: string;
  label: string;
  subtitle: string;
  imageUrl: string | null;
  proceduralType?: 'bokeh' | 'tech-wave';
}

export const SOLID_SWATCHES: SolidSwatch[] = [
  { id: 'white', label: 'Pure White', hex: '#FFFFFF' },
  { id: 'black', label: 'Studio Black', hex: '#0F172A' },
  { id: 'crimson', label: 'Crimson Red', hex: '#DC2626' },
  { id: 'royal', label: 'Royal Blue', hex: '#2563EB' },
  { id: 'golden', label: 'Golden Yellow', hex: '#F59E0B' },
  { id: 'emerald', label: 'Emerald Green', hex: '#10B981' },
  { id: 'slate', label: 'Cool Neutral', hex: '#E2E8F0' },
  { id: 'rose', label: 'Blush Studio', hex: '#FB7185' },
];

export const GRADIENT_SWATCHES: GradientSwatch[] = [
  {
    id: 'cobalt-sky',
    label: 'Cobalt Horizon',
    css: 'linear-gradient(135deg, #1D4ED8 0%, #38BDF8 100%)',
    colors: ['#1D4ED8', '#38BDF8', 135],
  },
  {
    id: 'sunset-amber',
    label: 'Warm Sunset',
    css: 'linear-gradient(135deg, #F97316 0%, #FACC15 100%)',
    colors: ['#F97316', '#FACC15', 135],
  },
  {
    id: 'obsidian-slate',
    label: 'Obsidian Depth',
    css: 'linear-gradient(160deg, #0F172A 0%, #334155 100%)',
    colors: ['#0F172A', '#334155', 160],
  },
  {
    id: 'mint-studio',
    label: 'Mint Studio',
    css: 'linear-gradient(135deg, #059669 0%, #6EE7B7 100%)',
    colors: ['#059669', '#6EE7B7', 135],
  },
  {
    id: 'crimson-dusk',
    label: 'Crimson Dusk',
    css: 'linear-gradient(135deg, #BE123C 0%, #FB7185 100%)',
    colors: ['#BE123C', '#FB7185', 135],
  },
  {
    id: 'alabaster-glow',
    label: 'Studio Paper',
    css: 'linear-gradient(180deg, #F8FAFC 0%, #E2E8F0 100%)',
    colors: ['#F8FAFC', '#E2E8F0', 180],
  },
];

export const SCENE_PRESETS: ScenePreset[] = [
  {
    id: 'modern-office',
    label: 'Modern Office',
    subtitle: 'Daylight studio workspace',
    imageUrl: '/src/assets/images/bg_modern_office_1796532266786.jpg',
  },
  {
    id: 'soft-bokeh',
    label: 'Soft Studio Bokeh',
    subtitle: 'Creamy depth-of-field glow',
    imageUrl: null,
    proceduralType: 'bokeh',
  },
  {
    id: 'product-podium',
    label: 'Minimalist Podium',
    subtitle: 'Travertine display plinth',
    imageUrl: '/src/assets/images/bg_product_podium_1796532266159.jpg',
  },
  {
    id: 'tech-wave',
    label: 'Abstract Tech Wave',
    subtitle: 'Precision vector curves',
    imageUrl: null,
    proceduralType: 'tech-wave',
  },
  {
    id: 'nature-sunlight',
    label: 'Nature Sunlight',
    subtitle: 'Botanical golden morning',
    imageUrl: '/src/assets/images/bg_nature_sunlight_1796532265998.jpg',
  },
  {
    id: 'festive-lights',
    label: 'Festive Lights',
    subtitle: 'Warm evening ambient glow',
    imageUrl: '/src/assets/images/bg_festive_lights_1796532267920.jpg',
  },
];

export const DEFAULT_BACKGROUND_STATE: BackgroundState = {
  tab: 'transparent',
  solidColor: '#FFFFFF',
  gradientCss: GRADIENT_SWATCHES[0].css,
  gradientColors: GRADIENT_SWATCHES[0].colors,
  sceneId: 'modern-office',
  customImageUrl: null,
  customFit: 'cover',
  customScale: 1,
  customOffsetX: 0,
  customOffsetY: 0,
};

const imageElementCache = new Map<string, HTMLImageElement>();
const proceduralDataUrlCache = new Map<string, string>();

export function getProceduralSceneDataUrl(type: 'bokeh' | 'tech-wave', width = 1280, height = 720): string {
  const key = `${type}-${width}x${height}`;
  const cached = proceduralDataUrlCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  if (type === 'bokeh') {
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#1E293B');
    bgGrad.addColorStop(0.5, '#0F172A');
    bgGrad.addColorStop(1, '#1E1B4B');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const orbs = [
      { x: 0.18, y: 0.28, r: 0.18, color: 'rgba(56, 189, 248, 0.22)' },
      { x: 0.78, y: 0.22, r: 0.22, color: 'rgba(251, 191, 36, 0.18)' },
      { x: 0.45, y: 0.65, r: 0.25, color: 'rgba(99, 102, 241, 0.22)' },
      { x: 0.85, y: 0.78, r: 0.19, color: 'rgba(14, 165, 233, 0.20)' },
      { x: 0.24, y: 0.82, r: 0.15, color: 'rgba(244, 114, 182, 0.15)' },
      { x: 0.62, y: 0.36, r: 0.11, color: 'rgba(255, 255, 255, 0.14)' },
      { x: 0.36, y: 0.42, r: 0.08, color: 'rgba(186, 230, 253, 0.18)' },
    ];

    for (const orb of orbs) {
      const cx = orb.x * width;
      const cy = orb.y * height;
      const rad = orb.r * Math.max(width, height);
      const grad = ctx.createRadialGradient(cx, cy, rad * 0.1, cx, cy, rad);
      grad.addColorStop(0, orb.color);
      grad.addColorStop(0.75, orb.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, '#090E1A');
    bgGrad.addColorStop(0.6, '#0F172A');
    bgGrad.addColorStop(1, '#172554');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    // Precision grid
    ctx.strokeStyle = 'rgba(59, 130, 246, 0.08)';
    ctx.lineWidth = 1;
    const step = Math.round(width / 24);
    for (let x = 0; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Layered tech wave curves
    const waves = [
      { amp: 0.11, freq: 2.1, phase: 0.4, yBase: 0.62, color: 'rgba(37, 99, 235, 0.35)' },
      { amp: 0.09, freq: 2.6, phase: 1.5, yBase: 0.68, color: 'rgba(14, 165, 233, 0.28)' },
      { amp: 0.07, freq: 3.1, phase: 2.4, yBase: 0.74, color: 'rgba(99, 102, 241, 0.25)' },
    ];
    for (const w of waves) {
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let x = 0; x <= width; x += 8) {
        const t = x / width;
        const y =
          height * w.yBase +
          Math.sin(t * Math.PI * w.freq + w.phase) * (height * w.amp) +
          Math.cos(t * Math.PI * 1.2) * (height * 0.04);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fillStyle = w.color;
      ctx.fill();

      ctx.strokeStyle = 'rgba(147, 197, 253, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  const url = canvas.toDataURL('image/jpeg', 0.92);
  proceduralDataUrlCache.set(key, url);
  return url;
}

export function getScenePreviewUrl(preset: ScenePreset): string {
  if (preset.imageUrl) return preset.imageUrl;
  if (preset.proceduralType) return getProceduralSceneDataUrl(preset.proceduralType, 640, 360);
  return '';
}

export async function loadImageElement(src: string): Promise<HTMLImageElement> {
  const existing = imageElementCache.get(src);
  if (existing && existing.complete && existing.naturalWidth > 0) {
    return existing;
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageElementCache.set(src, img);
      resolve(img);
    };
    img.onerror = () => reject(new Error(`Failed to load background image: ${src}`));
    img.src = src;
  });
}

function drawImageFitted(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  fit: 'cover' | 'contain',
  scale = 1,
  offsetXPct = 0,
  offsetYPct = 0
) {
  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const targetRatio = targetW / Math.max(1, targetH);

  let baseW = targetW;
  let baseH = targetH;

  if (fit === 'cover') {
    if (imgRatio > targetRatio) {
      baseH = targetH;
      baseW = targetH * imgRatio;
    } else {
      baseW = targetW;
      baseH = targetW / imgRatio;
    }
  } else {
    if (imgRatio > targetRatio) {
      baseW = targetW;
      baseH = targetW / imgRatio;
    } else {
      baseH = targetH;
      baseW = targetH * imgRatio;
    }
  }

  const drawW = baseW * scale;
  const drawH = baseH * scale;
  const dx = (targetW - drawW) / 2 + (offsetXPct / 100) * targetW;
  const dy = (targetH - drawH) / 2 + (offsetYPct / 100) * targetH;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, dx, dy, drawW, drawH);
}

export async function drawBackgroundToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  bg: BackgroundState
): Promise<void> {
  ctx.clearRect(0, 0, width, height);

  if (bg.tab === 'transparent') {
    return;
  }

  if (bg.tab === 'colors') {
    if (bg.gradientCss && bg.gradientCss !== 'solid') {
      const [c1, c2, angleDeg] = bg.gradientColors;
      const rad = ((angleDeg - 90) * Math.PI) / 180;
      const cx = width / 2;
      const cy = height / 2;
      const halfLen = Math.hypot(width, height) / 2;
      const x1 = cx - Math.cos(rad) * halfLen;
      const y1 = cy - Math.sin(rad) * halfLen;
      const x2 = cx + Math.cos(rad) * halfLen;
      const y2 = cy + Math.sin(rad) * halfLen;
      const grad = ctx.createLinearGradient(x1, y1, x2, y2);
      grad.addColorStop(0, c1);
      grad.addColorStop(1, c2);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    } else {
      ctx.fillStyle = bg.solidColor || '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
    }
    return;
  }

  if (bg.tab === 'scenes') {
    const preset = SCENE_PRESETS.find((s) => s.id === bg.sceneId) ?? SCENE_PRESETS[0];
    const url = getScenePreviewUrl(preset);
    if (url) {
      try {
        const img = await loadImageElement(url);
        drawImageFitted(ctx, img, width, height, 'cover');
      } catch {
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(0, 0, width, height);
      }
    }
    return;
  }

  if (bg.tab === 'custom') {
    if (bg.customImageUrl) {
      try {
        const img = await loadImageElement(bg.customImageUrl);
        if (bg.customFit === 'contain') {
          ctx.fillStyle = '#0F172A';
          ctx.fillRect(0, 0, width, height);
        }
        drawImageFitted(
          ctx,
          img,
          width,
          height,
          bg.customFit,
          bg.customScale,
          bg.customOffsetX,
          bg.customOffsetY
        );
      } catch {
        ctx.fillStyle = '#E2E8F0';
        ctx.fillRect(0, 0, width, height);
      }
    }
  }
}
