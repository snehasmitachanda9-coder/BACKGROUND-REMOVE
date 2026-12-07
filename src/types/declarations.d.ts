declare module 'gifuct-js' {
  export interface ParsedGifFrame {
    image?: {
      descriptor: {
        left: number;
        top: number;
        width: number;
        height: number;
        lct: {
          exists: boolean;
          interlaced: boolean;
          size: number;
        };
      };
      lct?: number[][];
      data: {
        minCodeSize: number;
        blocks: Uint8Array[];
      };
    };
    gce?: {
      delay: number;
      transparentColorIndex: number;
      extras: {
        disposal: number;
        transparentColorGiven: boolean;
      };
    };
  }

  export interface ParsedGif {
    lsd: {
      width: number;
      height: number;
      gct: {
        exists: boolean;
        size: number;
      };
      backgroundColorIndex: number;
    };
    gct: number[][];
    frames: ParsedGifFrame[];
  }

  export interface DecompressedFrame {
    pixels: Uint8Array;
    dims: {
      top: number;
      left: number;
      width: number;
      height: number;
    };
    colorTable: number[][];
    delay?: number;
    disposalType?: number;
    transparentIndex?: number;
    patch?: Uint8ClampedArray;
  }

  export function parseGIF(arrayBuffer: ArrayBuffer): ParsedGif;
  export function decompressFrames(parsedGif: ParsedGif, buildImagePatches?: boolean): DecompressedFrame[];
}

declare module 'gifenc' {
  export interface GIFEncoderInstance {
    reset(): void;
    finish(): void;
    bytes(): Uint8Array;
    bytesView(): Uint8Array;
    writeHeader(): void;
    writeFrame(
      index: Uint8Array | Uint8ClampedArray,
      width: number,
      height: number,
      opts?: {
        transparent?: boolean;
        transparentIndex?: number;
        delay?: number;
        palette?: number[][] | null;
        repeat?: number;
        colorDepth?: number;
        dispose?: number;
        first?: boolean;
      }
    ): void;
  }

  export function GIFEncoder(opts?: { initialCapacity?: number; auto?: boolean }): GIFEncoderInstance;
  export function quantize(
    rgba: Uint8Array | Uint8ClampedArray,
    maxColors: number,
    opts?: {
      format?: 'rgb565' | 'rgb444' | 'rgba4444';
      clearAlpha?: boolean;
      clearAlphaThreshold?: number;
      clearAlphaColor?: number;
      oneBitAlpha?: boolean | number;
    }
  ): number[][];
  export function applyPalette(
    rgba: Uint8Array | Uint8ClampedArray,
    palette: number[][],
    format?: 'rgb565' | 'rgb444' | 'rgba4444'
  ): Uint8Array;
  export function nearestColorIndex(palette: number[][], pixel: number[]): number;
}

declare module 'onnxruntime-web' {
  export interface OrtEnv {
    wasm?: {
      numThreads?: number;
      simd?: boolean;
      wasmPaths?: string | Record<string, string>;
    };
  }
  export const env: OrtEnv;
  const ortDefault: {
    env: OrtEnv;
  };
  export default ortDefault;
}

