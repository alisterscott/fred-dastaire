// @ts-expect-error: plain JS helper script
import { writeClickTracks } from '../scripts/make-click-track.mjs';

export default function globalSetup() {
  writeClickTracks();
}
