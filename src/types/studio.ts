export type AppView = 'landing' | 'workspace';
export type StudioTab = 'photo' | 'gif';
export type EnginePreference = 'auto' | 'smart-key';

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
  feather: number; // 0 to 12
  stickerOutline: boolean;
  outlineColor: string;
  outlineWidth: number; // 2 to 18
  dropShadow: boolean;
}

export type BrushMode = 'none' | 'erase' | 'restore';

export interface PhotoProject {
  id: string;
  fileName: string;
  width: number;
  height: number;
  originalImageData: ImageData;
  originalDataUrl: string;
  alphaMask: Uint8ClampedArray;
  engineUsed: 'ai' | 'smart-fallback';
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
  engineUsed: 'ai' | 'smart-fallback';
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
