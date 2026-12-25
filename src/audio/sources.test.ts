import { afterEach, describe, expect, it, vi } from 'vitest';
import { openTabAudio, stayInFront } from './sources';

/** A fake browser for tab sharing: records what was asked of the CaptureController, and when. */
function fakeSharing({ refuse = false } = {}) {
  const events: string[] = [];
  class FakeController {
    setFocusBehavior(b: string) {
      if (refuse) throw new DOMException('A whole screen was shared', 'InvalidStateError');
      events.push(`focus: ${b}`);
    }
  }
  const track = (kind: string) => ({ kind, label: `Fake ${kind}`, stop: () => events.push(`stop ${kind}`), addEventListener() {} });
  let passed: unknown;
  vi.stubGlobal('CaptureController', FakeController);
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getDisplayMedia: async (opts: { controller?: unknown }) => {
        passed = opts.controller;
        events.push('shared');
        return { getAudioTracks: () => [track('audio')], getVideoTracks: () => [track('video')], getTracks: () => [] };
      },
    },
  });
  const ctx = { createMediaStreamSource: () => ({ disconnect() {} }) } as unknown as AudioContext;
  return { events, ctx, controllerPassed: () => passed instanceof FakeController };
}

afterEach(() => vi.unstubAllGlobals());

describe('sharing tab audio', () => {
  it('asks Chrome to stay on this page instead of switching to the shared tab, as soon as sharing starts', async () => {
    const { events, ctx, controllerPassed } = fakeSharing();
    const src = await openTabAudio(ctx);
    expect(src.kind).toBe('tab');
    expect(controllerPassed()).toBe(true);
    // At once: before anything else is done with the stream (later, Chrome ignores or refuses it).
    expect(events.slice(0, 2)).toEqual(['shared', 'focus: no-focus-change']);
  });

  it('carries on when the request is refused (a whole screen was shared)', async () => {
    const { ctx } = fakeSharing({ refuse: true });
    await expect(openTabAudio(ctx)).resolves.toMatchObject({ kind: 'tab' });
  });

  it('does nothing in browsers without the choice', () => {
    expect(() => stayInFront(undefined)).not.toThrow();
    expect(() => stayInFront({} as CaptureController)).not.toThrow();
  });
});
