import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Pause,
  Play,
  RefreshCw,
  SlidersHorizontal,
  SplitSquareHorizontal,
  UploadCloud,
  X,
} from 'lucide-react';
import type {
  BackgroundState,
  BrushMode,
  CutoutMode,
  EnginePreference,
  GifProject,
  PhotoProject,
  ProcessingProgress,
  RefineOptions,
  StudioTab,
} from '../types/studio';
import {
  DEFAULT_BACKGROUND_STATE,
  SCENE_PRESETS,
  drawBackgroundToCanvas,
  getScenePreviewUrl,
} from '../utils/backgrounds';
import {
  createSampleGifFile,
  decodeGifFile,
  encodeProcessedGifBlob,
  exportGifSpriteSheetBlob,
  exportLosslessAnimatedWebpBlob,
  processGifFrames,
} from '../utils/gifEngine';
import {
  computeColorKnockoutMask,
  downsampleForPreview,
  fileOrUrlToImageData,
  renderCutoutLayerCanvas,
  segmentImageData,
} from '../utils/segmentation';
import { BackgroundStudioPanel } from './BackgroundStudioPanel';
import { BeforeAfterSlider } from './BeforeAfterSlider';
import { BrushCanvasEditor } from './BrushCanvasEditor';
import { RefineControlsPanel } from './RefineControlsPanel';

interface WorkspaceViewProps {
  activeTab: StudioTab;
  onTabChange: (tab: StudioTab) => void;
  focusSection: 'brush' | 'backdrops' | null;
  onClearFocusSection: () => void;
  pendingSamplePhoto: { url: string; name: string } | null;
  onConsumePendingPhoto: () => void;
  pendingSampleGif: 'mascot' | 'rocket' | null;
  onConsumePendingGif: () => void;
}

const DEFAULT_REFINE: RefineOptions = {
  feather: 0,
  defringe: true,
  stickerOutline: false,
  outlineColor: '#FFFFFF',
  outlineWidth: 6,
  dropShadow: false,
};

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function baseFileName(name: string): string {
  return name.replace(/\.[^/.]+$/, '') || 'jit-background-remove';
}

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({
  activeTab,
  onTabChange,
  focusSection,
  onClearFocusSection,
  pendingSamplePhoto,
  onConsumePendingPhoto,
  pendingSampleGif,
  onConsumePendingGif,
}) => {
  const [enginePref, setEnginePref] = useState<EnginePreference>('deeplab_v3');
  const [cutoutMode, setCutoutMode] = useState<CutoutMode>('ai');
  const [knockoutColors, setKnockoutColors] = useState<string[]>(['#FFFFFF']);
  const [continuousPick, setContinuousPick] = useState<boolean>(true);
  const [knockoutTolerance, setKnockoutTolerance] = useState<number>(22);
  const [background, setBackground] = useState<BackgroundState>(DEFAULT_BACKGROUND_STATE);
  const [refine, setRefine] = useState<RefineOptions>(DEFAULT_REFINE);
  const [brushMode, setBrushMode] = useState<BrushMode>('none');
  const [brushSize, setBrushSize] = useState<number>(28);
  const [wandTolerance, setWandTolerance] = useState<number>(22);
  const [wandContiguous, setWandContiguous] = useState<boolean>(true);
  const [zoom, setZoom] = useState<number>(1);
  const [photoViewMode, setPhotoViewMode] = useState<'slider' | 'brush'>('slider');

  const [photoProject, setPhotoProject] = useState<PhotoProject | null>(null);
  const [initialPhotoMask, setInitialPhotoMask] = useState<Uint8ClampedArray | null>(null);
  const [photoUndoStack, setPhotoUndoStack] = useState<Uint8ClampedArray[]>([]);
  const [photoRedoStack, setPhotoRedoStack] = useState<Uint8ClampedArray[]>([]);

  const [gifProject, setGifProject] = useState<GifProject | null>(null);
  const [initialGifMasks, setInitialGifMasks] = useState<Uint8ClampedArray[]>([]);
  const [activeFrameIdx, setActiveFrameIdx] = useState<number>(0);
  const [isGifPlaying, setIsGifPlaying] = useState<boolean>(true);
  const [gifUndoStack, setGifUndoStack] = useState<
    Array<{ frameIdx: number; mask: Uint8ClampedArray }>
  >([]);
  const [gifRedoStack, setGifRedoStack] = useState<
    Array<{ frameIdx: number; mask: Uint8ClampedArray }>
  >([]);

  const [progress, setProgress] = useState<ProcessingProgress>({
    active: false,
    stageLabel: '',
    percent: 0,
  });
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const photoProjectRef = useRef<PhotoProject | null>(null);
  const gifProjectRef = useRef<GifProject | null>(null);
  const knockoutColorsRef = useRef<string[]>(knockoutColors);
  photoProjectRef.current = photoProject;
  gifProjectRef.current = gifProject;
  knockoutColorsRef.current = knockoutColors;

  // Scroll smoothly when user clicks Refine Brush or Backdrops from top nav
  useEffect(() => {
    if (!focusSection) return;
    const targetId =
      focusSection === 'brush' ? 'refine-brush-panel' : 'background-studio-panel';
    const el = document.getElementById(targetId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (focusSection === 'brush' && activeTab === 'photo' && photoProject) {
      setPhotoViewMode('brush');
      setBrushMode('erase');
    }
    onClearFocusSection();
  }, [focusSection, activeTab, photoProject, onClearFocusSection]);

  // GIF playback timer
  useEffect(() => {
    if (activeTab !== 'gif' || !gifProject || !isGifPlaying || brushMode !== 'none') {
      return;
    }
    const frames = gifProject.frames;
    if (frames.length <= 1) return;
    const currentDelay = frames[activeFrameIdx]?.delay ?? 80;
    const timer = window.setTimeout(() => {
      setActiveFrameIdx((prev) => (prev + 1) % frames.length);
    }, currentDelay);
    return () => window.clearTimeout(timer);
  }, [activeTab, gifProject, isGifPlaying, brushMode, activeFrameIdx]);

  // Process Photo Input with Google MediaPipe Neural AI (never auto-thresholds backgrounds)
  const processPhotoInput = useCallback(
    async (source: File | string, fileName?: string) => {
      setErrorMsg(null);
      setBrushMode('none');
      setCutoutMode('ai');
      setZoom(1);
      setPhotoViewMode('slider');
      setProgress({
        active: true,
        stageLabel: 'Preparing MediaPipe Neural AI...',
        percent: 8,
      });

      try {
        await new Promise((r) => setTimeout(r, 12));
        const decoded = await fileOrUrlToImageData(source);

        setProgress({
          active: true,
          stageLabel: `Segmenting subject (${enginePref})...`,
          percent: 16,
        });
        const seg = await segmentImageData(decoded.imageData, {
          preference: enginePref,
          timeoutMs: 18000,
          onProgress: (pct, label) => {
            setProgress({
              active: true,
              stageLabel: label,
              percent: Math.max(10, Math.min(99, pct)),
            });
          },
        });

        const project: PhotoProject = {
          id: `${Date.now()}`,
          fileName: fileName || (typeof source === 'string' ? 'sample-photo.jpg' : source.name),
          width: decoded.width,
          height: decoded.height,
          originalImageData: decoded.imageData,
          originalDataUrl: decoded.dataUrl,
          alphaMask: seg.alphaMask,
          modelUsed: seg.modelUsed,
        };

        setPhotoProject((prev) => {
          if (prev?.originalDataUrl.startsWith('blob:')) {
            URL.revokeObjectURL(prev.originalDataUrl);
          }
          return project;
        });
        setInitialPhotoMask(new Uint8ClampedArray(seg.alphaMask));
        setPhotoUndoStack([]);
        setPhotoRedoStack([]);
        setProgress({ active: false, stageLabel: '', percent: 100 });
      } catch (err) {
        setProgress({ active: false, stageLabel: '', percent: 0 });
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Background removal failed. Please try again.'
        );
      }
    },
    [enginePref]
  );

  // Process Animated GIF Input frame-by-frame with Google MediaPipe Neural AI
  const processGifInput = useCallback(
    async (file: File) => {
      setErrorMsg(null);
      setBrushMode('none');
      setCutoutMode('ai');
      setZoom(1);
      setActiveFrameIdx(0);
      setIsGifPlaying(true);

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setProgress({
        active: true,
        stageLabel: 'Decoding animated GIF frames...',
        percent: 5,
      });

      try {
        const buffer = await file.arrayBuffer();
        const decoded = await decodeGifFile(buffer);
        const total = decoded.frames.length;

        setProgress({
          active: true,
          stageLabel: `Frame 1/${total}...`,
          percent: 10,
          currentFrame: 1,
          totalFrames: total,
        });

        const result = await processGifFrames(
          decoded,
          enginePref,
          ({ current, total: totalCount, previewDataUrl, detailLabel }) => {
            setProgress({
              active: true,
              stageLabel: detailLabel || `Frame ${current}/${totalCount}...`,
              percent: Math.round((current / totalCount) * 100),
              currentFrame: current,
              totalFrames: totalCount,
              previewDataUrl: previewDataUrl || null,
            });
          },
          controller.signal
        );

        const project: GifProject = {
          id: `${Date.now()}`,
          fileName: file.name,
          width: decoded.width,
          height: decoded.height,
          frames: result.frames,
          originalDataUrl: URL.createObjectURL(file),
          modelUsed: result.modelUsed,
          wasScaled: decoded.wasScaled,
          originalDimensions: decoded.originalDimensions,
        };

        setGifProject((prev) => {
          if (prev?.originalDataUrl.startsWith('blob:')) {
            URL.revokeObjectURL(prev.originalDataUrl);
          }
          return project;
        });
        setInitialGifMasks(result.frames.map((f) => new Uint8ClampedArray(f.alphaMask)));
        setGifUndoStack([]);
        setGifRedoStack([]);
        setActiveFrameIdx(0);
        setProgress({ active: false, stageLabel: '', percent: 100 });
      } catch (err) {
        setProgress({ active: false, stageLabel: '', percent: 0 });
        if (err instanceof Error && err.message === 'Cancelled') {
          return;
        }
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Unable to process this GIF. Please try again.'
        );
      }
    },
    [enginePref]
  );

  // Trigger pending sample photo/gif from landing page
  useEffect(() => {
    if (pendingSamplePhoto && activeTab === 'photo') {
      const sample = pendingSamplePhoto;
      onConsumePendingPhoto();
      void processPhotoInput(sample.url, sample.name);
    }
  }, [pendingSamplePhoto, activeTab, onConsumePendingPhoto, processPhotoInput]);

  useEffect(() => {
    if (pendingSampleGif && activeTab === 'gif') {
      const variant = pendingSampleGif;
      onConsumePendingGif();
      const sampleFile = createSampleGifFile(variant);
      void processGifInput(sampleFile);
    }
  }, [pendingSampleGif, activeTab, onConsumePendingGif, processGifInput]);

  // Handle files dropped or selected
  const handleSelectedFile = (file: File | undefined) => {
    if (!file) return;
    const isGif = file.type === 'image/gif' || file.name.toLowerCase().endsWith('.gif');
    if (activeTab === 'gif') {
      if (!isGif) {
        setErrorMsg('Please select an animated .gif file in GIF B-Remove mode.');
        return;
      }
      void processGifInput(file);
    } else {
      if (isGif) {
        onTabChange('gif');
        void processGifInput(file);
        return;
      }
      void processPhotoInput(file, file.name);
    }
  };

  // Fast interactive preview downsampled to max 1080px for 60fps slider drags (export stays 100% Full-HD)
  const photoPreviewSource = useMemo(() => {
    if (!photoProject) return null;
    return downsampleForPreview(
      photoProject.originalImageData,
      photoProject.alphaMask,
      1080
    );
  }, [photoProject]);

  // Build composited photo canvas for Before/After Slider
  const photoCutoutCanvas = useMemo(() => {
    if (!photoPreviewSource) return null;
    return renderCutoutLayerCanvas(
      photoPreviewSource.imageData,
      photoPreviewSource.alphaMask,
      refine
    );
  }, [photoPreviewSource, refine]);

  // CSS background preview style for BeforeAfterSlider container
  const sliderBackgroundStyle = useMemo<React.CSSProperties>(() => {
    if (background.tab === 'colors') {
      if (background.gradientCss && background.gradientCss !== 'solid') {
        return { background: background.gradientCss };
      }
      return { backgroundColor: background.solidColor };
    }
    if (background.tab === 'scenes') {
      const preset =
        SCENE_PRESETS.find((s) => s.id === background.sceneId) ?? SCENE_PRESETS[0];
      const url = getScenePreviewUrl(preset);
      return {
        backgroundImage: `url(${url})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      };
    }
    if (background.tab === 'custom' && background.customImageUrl) {
      const sizeValue =
        background.customFit === 'contain'
          ? `${Math.round(background.customScale * 100)}% auto`
          : `${Math.round(background.customScale * 100)}%`;
      return {
        backgroundImage: `url(${background.customImageUrl})`,
        backgroundSize: background.customScale === 1 ? background.customFit : sizeValue,
        backgroundPosition: `${50 + background.customOffsetX}% ${50 + background.customOffsetY}%`,
        backgroundRepeat: 'no-repeat',
      };
    }
    return {};
  }, [background]);

  // Brush Undo/Redo handlers
  const handlePhotoStrokeStart = useCallback(() => {
    const current = photoProjectRef.current;
    if (!current) return;
    setPhotoUndoStack((prev) => [
      ...prev.slice(-19),
      new Uint8ClampedArray(current.alphaMask),
    ]);
    setPhotoRedoStack([]);
  }, []);

  const handlePhotoMaskChange = useCallback((nextMask: Uint8ClampedArray) => {
    setPhotoProject((prev) => (prev ? { ...prev, alphaMask: nextMask } : null));
  }, []);

  const handleGifStrokeStart = useCallback(() => {
    setIsGifPlaying(false);
    const frame = gifProjectRef.current?.frames[activeFrameIdx];
    if (!frame) return;
    setGifUndoStack((prev) => [
      ...prev.slice(-19),
      { frameIdx: activeFrameIdx, mask: new Uint8ClampedArray(frame.alphaMask) },
    ]);
    setGifRedoStack([]);
  }, [activeFrameIdx]);

  const handleGifMaskChange = useCallback(
    (nextMask: Uint8ClampedArray) => {
      setGifProject((prev) => {
        if (!prev) return null;
        const updatedFrames = prev.frames.map((f, idx) =>
          idx === activeFrameIdx ? { ...f, alphaMask: nextMask } : f
        );
        return { ...prev, frames: updatedFrames };
      });
    },
    [activeFrameIdx]
  );

  const handleBrushModeChange = useCallback(
    (mode: BrushMode) => {
      setBrushMode(mode);
      if (mode !== 'none') {
        if (activeTab === 'photo') setPhotoViewMode('brush');
        if (activeTab === 'gif') setIsGifPlaying(false);
      }
    },
    [activeTab]
  );

  const applyGlobalKnockout = useCallback(
    (targetHexList: string[], tol: number, pushUndo: boolean) => {
      if (activeTab === 'photo') {
        const current = photoProjectRef.current;
        if (!current) return;
        if (pushUndo) {
          setPhotoUndoStack((prev) => [
            ...prev.slice(-19),
            new Uint8ClampedArray(current.alphaMask),
          ]);
          setPhotoRedoStack([]);
        }
        const nextMask = computeColorKnockoutMask(
          current.originalImageData,
          targetHexList,
          tol
        );
        setPhotoProject((prev) => (prev ? { ...prev, alphaMask: nextMask } : null));
      } else {
        const currentGif = gifProjectRef.current;
        if (!currentGif) return;
        if (pushUndo) {
          const activeFrame = currentGif.frames[activeFrameIdx];
          if (activeFrame) {
            setGifUndoStack((prev) => [
              ...prev.slice(-19),
              { frameIdx: activeFrameIdx, mask: new Uint8ClampedArray(activeFrame.alphaMask) },
            ]);
            setGifRedoStack([]);
          }
        }
        setGifProject((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            frames: prev.frames.map((frame) => ({
              ...frame,
              alphaMask: computeColorKnockoutMask(
                frame.originalImageData,
                targetHexList,
                tol
              ),
            })),
          };
        });
      }
    },
    [activeTab, activeFrameIdx]
  );

  const handleCutoutModeChange = useCallback(
    async (nextMode: CutoutMode) => {
      setCutoutMode(nextMode);
      if (nextMode === 'ai') {
        if (activeTab === 'photo') {
          const current = photoProjectRef.current;
          if (!current) return;
          if (initialPhotoMask) {
            handlePhotoStrokeStart();
            setPhotoProject((prev) =>
              prev
                ? { ...prev, alphaMask: new Uint8ClampedArray(initialPhotoMask), modelUsed: enginePref }
                : null
            );
          } else {
            // On-demand Neural AI segmentation when upload used instant auto-knockout
            setProgress({
              active: true,
              stageLabel: `Segmenting subject (${enginePref})...`,
              percent: 18,
            });
            try {
              const seg = await segmentImageData(current.originalImageData, {
                preference: enginePref,
                timeoutMs: 18000,
                onProgress: (pct, label) => {
                  setProgress({
                    active: true,
                    stageLabel: label,
                    percent: Math.max(12, Math.min(99, pct)),
                  });
                },
              });
              handlePhotoStrokeStart();
              setInitialPhotoMask(new Uint8ClampedArray(seg.alphaMask));
              setPhotoProject((prev) =>
                prev
                  ? { ...prev, alphaMask: seg.alphaMask, modelUsed: seg.modelUsed }
                  : null
              );
              setProgress({ active: false, stageLabel: '', percent: 100 });
            } catch {
              setProgress({ active: false, stageLabel: '', percent: 0 });
            }
          }
        } else if (activeTab === 'gif') {
          const currentGif = gifProjectRef.current;
          if (!currentGif) return;
          if (initialGifMasks.length === currentGif.frames.length) {
            setGifProject((prev) =>
              prev
                ? {
                    ...prev,
                    modelUsed: enginePref,
                    frames: prev.frames.map((f, idx) => ({
                      ...f,
                      alphaMask: new Uint8ClampedArray(initialGifMasks[idx]),
                    })),
                  }
                : prev
            );
          } else {
            // On-demand Neural AI segmentation for GIF frames
            const total = currentGif.frames.length;
            setProgress({
              active: true,
              stageLabel: `Frame 1/${total}...`,
              percent: 10,
              currentFrame: 1,
              totalFrames: total,
            });
            try {
              const result = await processGifFrames(
                {
                  width: currentGif.width,
                  height: currentGif.height,
                  originalDimensions: currentGif.originalDimensions,
                  wasScaled: currentGif.wasScaled,
                  frames: currentGif.frames.map((f) => ({
                    imageData: f.originalImageData,
                    delay: f.delay,
                  })),
                },
                enginePref,
                ({ current, total: totalCount, previewDataUrl, detailLabel }) => {
                  setProgress({
                    active: true,
                    stageLabel: detailLabel || `Frame ${current}/${totalCount}...`,
                    percent: Math.round((current / totalCount) * 100),
                    currentFrame: current,
                    totalFrames: totalCount,
                    previewDataUrl: previewDataUrl || null,
                  });
                }
              );
              setInitialGifMasks(result.frames.map((f) => new Uint8ClampedArray(f.alphaMask)));
              setGifProject((prev) =>
                prev ? { ...prev, frames: result.frames, modelUsed: result.modelUsed } : null
              );
              setProgress({ active: false, stageLabel: '', percent: 100 });
            } catch {
              setProgress({ active: false, stageLabel: '', percent: 0 });
            }
          }
        }
      } else {
        applyGlobalKnockout(knockoutColorsRef.current, knockoutTolerance, true);
      }
    },
    [
      activeTab,
      enginePref,
      initialPhotoMask,
      initialGifMasks,
      handlePhotoStrokeStart,
      applyGlobalKnockout,
      knockoutTolerance,
    ]
  );

  const handleOneClickRemoveWhiteBg = useCallback(() => {
    const curColors = knockoutColorsRef.current;
    const nextColors =
      cutoutMode === 'knockout'
        ? curColors.includes('#FFFFFF')
          ? curColors
          : [...curColors, '#FFFFFF']
        : ['#FFFFFF'];
    const tol = curColors.includes('#FFFFFF') ? knockoutTolerance : 22;
    setCutoutMode('knockout');
    setKnockoutColors(nextColors);
    setKnockoutTolerance(tol);
    applyGlobalKnockout(nextColors, tol, true);
  }, [cutoutMode, knockoutTolerance, applyGlobalKnockout]);

  const handleAddKnockoutColor = useCallback(
    (hex: string) => {
      const normalized = hex.trim().toUpperCase();
      if (!normalized) return;
      const curColors = knockoutColorsRef.current;
      const nextColors = curColors.includes(normalized)
        ? curColors
        : [...curColors, normalized];
      setCutoutMode('knockout');
      setKnockoutColors(nextColors);
      applyGlobalKnockout(nextColors, knockoutTolerance, true);
    },
    [knockoutTolerance, applyGlobalKnockout]
  );

  const handleRemoveKnockoutColor = useCallback(
    (hex: string) => {
      const normalized = hex.trim().toUpperCase();
      const nextColors = knockoutColorsRef.current.filter((c) => c !== normalized);
      setCutoutMode('knockout');
      setKnockoutColors(nextColors);
      applyGlobalKnockout(nextColors, knockoutTolerance, true);
    },
    [knockoutTolerance, applyGlobalKnockout]
  );

  const handleClearKnockoutColors = useCallback(() => {
    setCutoutMode('knockout');
    setKnockoutColors([]);
    applyGlobalKnockout([], knockoutTolerance, true);
  }, [knockoutTolerance, applyGlobalKnockout]);

  const handleKnockoutToleranceChange = useCallback(
    (tol: number) => {
      setKnockoutTolerance(tol);
      if (cutoutMode === 'knockout') {
        applyGlobalKnockout(knockoutColorsRef.current, tol, false);
      }
    },
    [cutoutMode, applyGlobalKnockout]
  );

  const handlePickKnockoutColor = useCallback(
    (hex: string) => {
      handleAddKnockoutColor(hex);
      if (!continuousPick) {
        setBrushMode('none');
      }
    },
    [handleAddKnockoutColor, continuousPick]
  );

  const handleUndo = () => {
    if (activeTab === 'photo' && photoProject && photoUndoStack.length > 0) {
      const previous = photoUndoStack[photoUndoStack.length - 1];
      setPhotoRedoStack((prev) => [...prev, new Uint8ClampedArray(photoProject.alphaMask)]);
      setPhotoUndoStack((prev) => prev.slice(0, -1));
      setPhotoProject({ ...photoProject, alphaMask: previous });
    } else if (activeTab === 'gif' && gifProject && gifUndoStack.length > 0) {
      const entry = gifUndoStack[gifUndoStack.length - 1];
      const curFrame = gifProject.frames[entry.frameIdx];
      if (!curFrame) return;
      setGifRedoStack((prev) => [
        ...prev,
        { frameIdx: entry.frameIdx, mask: new Uint8ClampedArray(curFrame.alphaMask) },
      ]);
      setGifUndoStack((prev) => prev.slice(0, -1));
      setActiveFrameIdx(entry.frameIdx);
      setGifProject({
        ...gifProject,
        frames: gifProject.frames.map((f, idx) =>
          idx === entry.frameIdx ? { ...f, alphaMask: entry.mask } : f
        ),
      });
    }
  };

  const handleRedo = () => {
    if (activeTab === 'photo' && photoProject && photoRedoStack.length > 0) {
      const next = photoRedoStack[photoRedoStack.length - 1];
      setPhotoUndoStack((prev) => [...prev, new Uint8ClampedArray(photoProject.alphaMask)]);
      setPhotoRedoStack((prev) => prev.slice(0, -1));
      setPhotoProject({ ...photoProject, alphaMask: next });
    } else if (activeTab === 'gif' && gifProject && gifRedoStack.length > 0) {
      const entry = gifRedoStack[gifRedoStack.length - 1];
      const curFrame = gifProject.frames[entry.frameIdx];
      if (!curFrame) return;
      setGifUndoStack((prev) => [
        ...prev,
        { frameIdx: entry.frameIdx, mask: new Uint8ClampedArray(curFrame.alphaMask) },
      ]);
      setGifRedoStack((prev) => prev.slice(0, -1));
      setActiveFrameIdx(entry.frameIdx);
      setGifProject({
        ...gifProject,
        frames: gifProject.frames.map((f, idx) =>
          idx === entry.frameIdx ? { ...f, alphaMask: entry.mask } : f
        ),
      });
    }
  };

  const handleResetMask = () => {
    if (activeTab === 'photo' && photoProject) {
      handlePhotoStrokeStart();
      if (initialPhotoMask) {
        setCutoutMode('ai');
        setPhotoProject({ ...photoProject, alphaMask: new Uint8ClampedArray(initialPhotoMask) });
      } else {
        setCutoutMode('knockout');
        setPhotoProject({
          ...photoProject,
          alphaMask: computeColorKnockoutMask(
            photoProject.originalImageData,
            knockoutColorsRef.current,
            knockoutTolerance
          ),
        });
      }
    } else if (activeTab === 'gif' && gifProject) {
      if (initialGifMasks.length === gifProject.frames.length) {
        setCutoutMode('ai');
        setGifProject({
          ...gifProject,
          frames: gifProject.frames.map((f, idx) => ({
            ...f,
            alphaMask: new Uint8ClampedArray(initialGifMasks[idx]),
          })),
        });
      } else {
        setCutoutMode('knockout');
        setGifProject({
          ...gifProject,
          frames: gifProject.frames.map((f) => ({
            ...f,
            alphaMask: computeColorKnockoutMask(
              f.originalImageData,
              knockoutColorsRef.current,
              knockoutTolerance
            ),
          })),
        });
      }
    }
  };

  const handleApplyMaskToAllFrames = () => {
    if (!gifProject) return;
    const current = gifProject.frames[activeFrameIdx];
    if (!current) return;
    setGifProject({
      ...gifProject,
      frames: gifProject.frames.map((f) => ({
        ...f,
        alphaMask: new Uint8ClampedArray(current.alphaMask),
      })),
    });
  };

  // Export Photo PNG or JPEG at exact original full HD/4K resolution
  const handleExportPhoto = async (format: 'png' | 'jpeg') => {
    if (!photoProject) return;
    setExportStatus(`Rendering Full-HD ${format.toUpperCase()}...`);
    try {
      const { width, height } = photoProject;
      const outCanvas = document.createElement('canvas');
      outCanvas.width = width;
      outCanvas.height = height;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable.');

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      if (background.tab !== 'transparent') {
        await drawBackgroundToCanvas(ctx, width, height, background);
      } else if (format === 'jpeg') {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
      }

      const cutout = renderCutoutLayerCanvas(
        photoProject.originalImageData,
        photoProject.alphaMask,
        refine
      );
      ctx.drawImage(cutout, 0, 0);

      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      const blob = await new Promise<Blob | null>((resolve) =>
        outCanvas.toBlob(resolve, mime, 1.0)
      );
      if (!blob) throw new Error('Export failed.');
      downloadBlob(
        blob,
        `${baseFileName(photoProject.fileName)}-jitbg.${format}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExportStatus(null);
    }
  };

  // Export Animated GIF, Lossless Animated WebP, or Sprite Sheet
  const handleExportGif = async (format: 'gif' | 'webp' | 'sprite') => {
    if (!gifProject) return;
    try {
      if (format === 'gif') {
        setExportStatus('Encoding HD GIF (0%)...');
        const blob = await encodeProcessedGifBlob(
          gifProject.frames,
          refine,
          background,
          (pct) => setExportStatus(`Encoding HD GIF (${pct}%)...`)
        );
        downloadBlob(blob, `${baseFileName(gifProject.fileName)}-jitbg.gif`);
      } else if (format === 'webp') {
        setExportStatus('Encoding Lossless Animated WebP (0%)...');
        const { blob, ext } = await exportLosslessAnimatedWebpBlob(
          gifProject.frames,
          refine,
          background,
          (pct) => setExportStatus(`Encoding Lossless Animated WebP (${pct}%)...`)
        );
        downloadBlob(blob, `${baseFileName(gifProject.fileName)}-jitbg.${ext}`);
      } else {
        setExportStatus('Building PNG Sprite Sheet...');
        const blob = await exportGifSpriteSheetBlob(gifProject.frames, refine, background);
        downloadBlob(blob, `${baseFileName(gifProject.fileName)}-jitbg-spritesheet.png`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'GIF export failed.');
    } finally {
      setExportStatus(null);
    }
  };

  const handleProcessAnother = () => {
    if (activeTab === 'photo') {
      setPhotoProject(null);
      setPhotoUndoStack([]);
      setPhotoRedoStack([]);
    } else {
      setGifProject(null);
      setGifUndoStack([]);
      setGifRedoStack([]);
    }
    setErrorMsg(null);
    setBrushMode('none');
  };

  const hasActiveMedia = activeTab === 'photo' ? Boolean(photoProject) : Boolean(gifProject);
  const currentGifFrame = gifProject?.frames[activeFrameIdx] ?? null;

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Workspace Mode & Engine Toolbar */}
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 rounded-xl bg-slate-200/70 p-1 w-fit">
          <button
            type="button"
            onClick={() => {
              onTabChange('photo');
              setBrushMode('none');
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'photo'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ImageIcon className="h-4 w-4" />
            <span>Photo B-Remove</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onTabChange('gif');
              setBrushMode('none');
            }}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-all whitespace-nowrap shrink-0 ${
              activeTab === 'gif'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Film className="h-4 w-4" />
            <span>GIF B-Remove</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
            <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
            <span>AI Model:</span>
            <select
              value={enginePref}
              onChange={(e) => setEnginePref(e.target.value as EnginePreference)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
            >
              <option value="deeplab_v3">General Objects &amp; Portraits (MediaPipe DeepLab v3 · Default)</option>
              <option value="selfie_multiclass">Portrait &amp; Hair Precision (MediaPipe Selfie 256)</option>
            </select>
          </label>

          {hasActiveMedia && (
            <button
              type="button"
              onClick={handleProcessAnother}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Process Another File</span>
            </button>
          )}
        </div>
      </div>

      {/* Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="rounded p-1 hover:bg-rose-100"
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        accept={
          activeTab === 'photo'
            ? 'image/jpeg,image/png,image/webp,image/bmp'
            : 'image/gif'
        }
        className="hidden"
        onChange={(e) => {
          handleSelectedFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Processing Progress Overlay */}
      {progress.active && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 sm:p-10 text-center shadow-xs">
          <div className="mx-auto max-w-md space-y-4">
            {progress.previewDataUrl && (
              <div className="mx-auto h-36 w-36 overflow-hidden rounded-xl border border-slate-200 checkerboard-bg-sm">
                <img
                  src={progress.previewDataUrl}
                  alt="Live frame cutout preview"
                  className="h-full w-full object-contain"
                />
              </div>
            )}
            <div>
              <p className="font-display text-lg font-bold text-slate-900">
                {progress.stageLabel}
              </p>
              {progress.totalFrames && (
                <p className="mt-1 font-mono-tabular text-xs text-slate-500">
                  Frame {progress.currentFrame} of {progress.totalFrames} · {progress.percent}%
                </p>
              )}
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full bg-blue-600 transition-all duration-200"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
            {activeTab === 'gif' && (
              <button
                type="button"
                onClick={() => abortControllerRef.current?.abort()}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                Cancel Processing
              </button>
            )}
          </div>
        </section>
      )}

      {/* Upload Dropzone State */}
      {!progress.active && !hasActiveMedia && (
        <section className="mt-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragOver(false);
              handleSelectedFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`flex min-h-[360px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              isDragOver
                ? 'border-blue-600 bg-blue-50/60'
                : 'border-slate-300 bg-white hover:border-blue-400 hover:bg-slate-50/50'
            }`}
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-blue-600">
              <UploadCloud className="h-7 w-7" />
            </div>
            <h2 className="mt-4 font-display text-2xl font-bold text-slate-900">
              {activeTab === 'photo'
                ? 'Drop a Photo to Remove Background'
                : 'Drop an Animated GIF to Remove Background'}
            </h2>
            <p className="mt-2 max-w-md text-sm text-slate-600">
              {activeTab === 'photo'
                ? 'Supports JPG, PNG, WebP, and BMP files at full native HD/4K resolution with zero downscaling.'
                : 'Supports any animated .gif file up to 1080p native resolution, preserving exact frame timing and crisp edges.'}
            </p>
            <span className="mt-5 inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs">
              Select {activeTab === 'photo' ? 'Photo File' : 'Animated GIF'}
            </span>
          </div>

          {/* 1-Click Sample Demos */}
          <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900">
                  No file handy? Test with one click
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {activeTab === 'photo'
                    ? 'Load a high-resolution studio portrait or product shot to inspect edge segmentation.'
                    : 'Generate a real multi-frame animated GIF sample and run frame-by-frame cutout.'}
                </p>
              </div>

              {activeTab === 'photo' ? (
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      void processPhotoInput(
                        '/src/assets/images/sample_portrait_studio_1796532267304.jpg',
                        'studio-portrait.jpg'
                      )
                    }
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:border-blue-400 hover:bg-blue-50"
                  >
                    <img
                      src="/src/assets/images/sample_portrait_studio_1796532267304.jpg"
                      alt=""
                      className="h-6 w-6 rounded object-cover"
                    />
                    <span>Studio Portrait</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void processPhotoInput(
                        '/src/assets/images/sample_product_sneaker_1796532265670.jpg',
                        'product-sneaker.jpg'
                      )
                    }
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-800 hover:border-blue-400 hover:bg-blue-50"
                  >
                    <img
                      src="/src/assets/images/sample_product_sneaker_1796532265670.jpg"
                      alt=""
                      className="h-6 w-6 rounded object-cover"
                    />
                    <span>Product Sneaker</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => void processGifInput(createSampleGifFile('mascot'))}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-800 hover:border-blue-400 hover:bg-blue-50"
                  >
                    <Film className="h-4 w-4 text-blue-600" />
                    <span>Bouncing Mascot GIF (16 frames)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void processGifInput(createSampleGifFile('rocket'))}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-800 hover:border-blue-400 hover:bg-blue-50"
                  >
                    <Film className="h-4 w-4 text-blue-600" />
                    <span>Rocket Badge GIF (16 frames)</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Active Studio Workspace (Canvas + Sidebars) */}
      {!progress.active && hasActiveMedia && (
        <section className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
          {/* Left / Center Primary Viewport */}
          <div className="lg:col-span-7 xl:col-span-8 space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              {/* Viewport Header Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <p className="truncate font-display text-sm font-bold text-slate-900">
                    {activeTab === 'photo' ? photoProject?.fileName : gifProject?.fileName}
                  </p>
                  <p className="mt-0.5 font-mono-tabular text-xs text-slate-500">
                    {activeTab === 'photo' && photoProject ? (
                      <>
                        {photoProject.width} × {photoProject.height} px
                        <span aria-hidden="true"> · </span>
                        {photoProject.modelUsed.startsWith('Auto Knock-Out')
                          ? photoProject.modelUsed
                          : `Neural AI (${photoProject.modelUsed})`}
                      </>
                    ) : gifProject ? (
                      <>
                        {gifProject.width} × {gifProject.height} px
                        <span aria-hidden="true"> · </span>
                        {gifProject.frames.length} frames
                        {gifProject.wasScaled ? ' · Auto-optimized' : ''}
                      </>
                    ) : null}
                  </p>
                </div>

                {/* Mode Switch inside Photo / Playback inside GIF */}
                {activeTab === 'photo' ? (
                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoViewMode('slider');
                        setBrushMode('none');
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        photoViewMode === 'slider'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <SplitSquareHorizontal className="h-3.5 w-3.5" />
                      <span>Before / After</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPhotoViewMode('brush')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        photoViewMode === 'brush'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Layers className="h-3.5 w-3.5" />
                      <span>Studio Canvas</span>
                    </button>
                  </div>
                ) : (
                  gifProject && (
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (!isGifPlaying) setBrushMode('none');
                          setIsGifPlaying((p) => !p);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                      >
                        {isGifPlaying && brushMode === 'none' ? (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            <span>Pause</span>
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            <span>Play</span>
                          </>
                        )}
                      </button>
                      <span className="font-mono-tabular text-xs font-medium text-slate-600">
                        Frame {activeFrameIdx + 1} / {gifProject.frames.length}
                      </span>
                    </div>
                  )
                )}
              </div>

              {/* Canvas Area */}
              <div className="bg-slate-50/70">
                {activeTab === 'photo' && photoProject && (
                  photoViewMode === 'slider' && brushMode === 'none' ? (
                    <BeforeAfterSlider
                      beforeSrc={photoProject.originalDataUrl}
                      afterCanvas={photoCutoutCanvas}
                      width={photoProject.width}
                      height={photoProject.height}
                      backgroundStyle={sliderBackgroundStyle}
                      isTransparentBackground={background.tab === 'transparent'}
                    />
                  ) : (
                    <BrushCanvasEditor
                      originalImageData={photoProject.originalImageData}
                      alphaMask={photoProject.alphaMask}
                      width={photoProject.width}
                      height={photoProject.height}
                      brushMode={brushMode}
                      brushSize={brushSize}
                      wandTolerance={wandTolerance}
                      wandContiguous={wandContiguous}
                      zoom={zoom}
                      refine={refine}
                      background={background}
                      onMaskStrokeStart={handlePhotoStrokeStart}
                      onMaskChange={handlePhotoMaskChange}
                      onPickKnockoutColor={handlePickKnockoutColor}
                    />
                  )
                )}

                {activeTab === 'gif' && gifProject && currentGifFrame && (
                  <>
                    <BrushCanvasEditor
                      originalImageData={currentGifFrame.originalImageData}
                      alphaMask={currentGifFrame.alphaMask}
                      width={gifProject.width}
                      height={gifProject.height}
                      brushMode={brushMode}
                      brushSize={brushSize}
                      wandTolerance={wandTolerance}
                      wandContiguous={wandContiguous}
                      zoom={zoom}
                      refine={refine}
                      background={background}
                      onMaskStrokeStart={handleGifStrokeStart}
                      onMaskChange={handleGifMaskChange}
                      onPickKnockoutColor={handlePickKnockoutColor}
                    />
                    {/* Frame Scrubber Strip */}
                    {gifProject.frames.length > 1 && (
                      <div className="border-t border-slate-200 bg-white px-4 py-3 flex items-center gap-3">
                        <span className="text-xs font-medium text-slate-600 whitespace-nowrap">
                          Timeline
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={gifProject.frames.length - 1}
                          value={activeFrameIdx}
                          onChange={(e) => {
                            setIsGifPlaying(false);
                            setActiveFrameIdx(parseInt(e.target.value, 10));
                          }}
                          aria-label="GIF frame scrubber"
                          className="w-full accent-blue-600"
                        />
                        <span className="font-mono-tabular text-xs text-slate-500 whitespace-nowrap">
                          {currentGifFrame.delay}ms
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Export Action Bar */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900">
                  {exportStatus ? exportStatus : 'Ready to Export'}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  {activeTab === 'photo'
                    ? background.tab === 'transparent'
                      ? 'Exports lossless alpha-channel PNG at full studio quality.'
                      : 'Exports full-resolution composite with your selected backdrop.'
                    : background.tab === 'transparent'
                      ? 'Exports smooth looping transparent GIF with clean alpha edges.'
                      : 'Exports smooth looping animated GIF with your selected backdrop.'}
                </p>
              </div>

              {activeTab === 'photo' ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={Boolean(exportStatus)}
                    onClick={() => void handleExportPhoto('png')}
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {background.tab === 'transparent'
                        ? 'Download HD Transparent PNG'
                        : 'Download HD PNG'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportStatus)}
                    onClick={() => void handleExportPhoto('jpeg')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <span>JPG</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={Boolean(exportStatus)}
                    onClick={() => void handleExportGif('gif')}
                    className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-4 w-4" />
                    <span>
                      {background.tab === 'transparent'
                        ? 'Download HD Transparent GIF'
                        : 'Download HD Animated GIF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportStatus)}
                    onClick={() => void handleExportGif('webp')}
                    className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-xs sm:text-sm font-semibold text-white shadow-xs transition-colors hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <Download className="h-4 w-4" />
                    <span>Download Lossless Animated WebP (Ultra-HD)</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exportStatus)}
                    onClick={() => void handleExportGif('sprite')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    <span>PNG Sprite</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Right Studio Panels (Brush Refine + Background Studio) */}
          <aside className="lg:col-span-5 xl:col-span-4 space-y-5">
            <RefineControlsPanel
              cutoutMode={cutoutMode}
              onCutoutModeChange={handleCutoutModeChange}
              onOneClickRemoveWhiteBg={handleOneClickRemoveWhiteBg}
              knockoutColors={knockoutColors}
              onAddKnockoutColor={handleAddKnockoutColor}
              onRemoveKnockoutColor={handleRemoveKnockoutColor}
              onClearKnockoutColors={handleClearKnockoutColors}
              continuousPick={continuousPick}
              onContinuousPickChange={setContinuousPick}
              knockoutTolerance={knockoutTolerance}
              onKnockoutToleranceChange={handleKnockoutToleranceChange}
              brushMode={brushMode}
              onBrushModeChange={handleBrushModeChange}
              brushSize={brushSize}
              onBrushSizeChange={setBrushSize}
              wandTolerance={wandTolerance}
              onWandToleranceChange={setWandTolerance}
              wandContiguous={wandContiguous}
              onWandContiguousChange={setWandContiguous}
              zoom={zoom}
              onZoomChange={setZoom}
              canUndo={
                activeTab === 'photo'
                  ? photoUndoStack.length > 0
                  : gifUndoStack.length > 0
              }
              canRedo={
                activeTab === 'photo'
                  ? photoRedoStack.length > 0
                  : gifRedoStack.length > 0
              }
              onUndo={handleUndo}
              onRedo={handleRedo}
              onResetMask={handleResetMask}
              refine={refine}
              onRefineChange={setRefine}
              isGifMode={activeTab === 'gif'}
              onApplyMaskToAllFrames={handleApplyMaskToAllFrames}
            />

            <BackgroundStudioPanel bg={background} onChange={setBackground} />
          </aside>
        </section>
      )}
    </main>
  );
};
