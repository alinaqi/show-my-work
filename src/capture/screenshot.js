export { captureScreenshot, captureVideo, findChrome, CaptureError } from './browser.js';

import { captureScreenshot as shot, captureVideo as vid } from './browser.js';

/**
 * Convenience wrapper matching the P-005 plan naming.
 * Takes a screenshot; `video: true` records instead.
 */
export async function capture(options = {}) {
  if (options.video) {
    return vid(options);
  }
  return shot(options);
}

export default capture;
