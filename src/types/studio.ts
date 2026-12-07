export type AppView = 'landing' | 'workspace';
export type StudioTab = 'photo' | 'gif';
export type EnginePreference = 'isnet_quint8' | 'isnet_fp16' | 'isnet';
export type CutoutMode = 'ai' | 'knockout';

export type BackgroundTab = 'transparent' | 'colors' | 'scenes' | 'custom';

export interface BackgroundState {
  tab: BackgroundTab;
  solidColor: string;
  gradientCss: string;
  gradientColors: [string, string, number]; // [start, end, angleDeg]
  sceneId: string;
  customImageUrl: string | null;
  customFit: 'cover' | 'contain';
  customScale: number; // 0.5 to 2.0
  customOffsetX: number; // -50 to 50 %
  customOffsetY: number; // -50 to 50 %
}

export interface RefineOptions {
  feather: number; // 0 to 12 (true Gaussian alpha smoothing)
  defringe: boolean; // Edge color decontamination
  stickerOutline: boolean;
  outlineColor: string;
  outlineWidth: number; // 2 to 18
  dropShadow: boolean;
}

export type BrushMode = 'none' | 'erase' | 'restore' | 'wand' | 'eyedropper';

export interface PhotoProject {
  id: string;
  fileName: string;
  width: number;
  height: number;
  originalImageData: ImageData;
  originalDataUrl: string;
  alphaMask: Uint8ClampedArray;
  modelUsed: string;
}

export interface GifFrameItem {
  originalImageData: ImageData;
  alphaMask: Uint8ClampedArray;
  delay: number;
}

export interface GifProject {
  id: string;
  fileName: string;
  width: number;
  height: number;
  frames: GifFrameItem[];
  originalDataUrl: string;
  modelUsed: string;
  wasScaled: boolean;
  originalDimensions: { width: number; height: number };
}

export interface ProcessingProgress {
  active: boolean;
  stageLabel: string;
  percent: number;
  currentFrame?: number;
  totalFrames?: number;
  previewDataUrl?: string | null;
}
