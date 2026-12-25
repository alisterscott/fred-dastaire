/** Chrome's Conditional Focus (Chrome and Edge 109+), not yet in TypeScript's DOM types. */
interface CaptureController {
  setFocusBehavior(behavior: 'focus-captured-surface' | 'no-focus-change'): void;
}
declare var CaptureController: { prototype: CaptureController; new (): CaptureController } | undefined;
interface DisplayMediaStreamOptions {
  controller?: CaptureController;
}
