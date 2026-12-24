/**
 * Shared DIP (Dependency Inversion Principle) structural interfaces so
 * `src/storage` and `src/security` never depend directly on `src/ai` (v16.1).
 */

export interface TextEmbedder {
  readonly modelId: string;
  readonly isReady: boolean;
  warmup(): Promise<boolean>;
  embed(text: string, options?: { waitForLoad?: boolean | undefined }): Promise<Float32Array | null>;
  dispose(): Promise<void>;
}

export interface FaceBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
