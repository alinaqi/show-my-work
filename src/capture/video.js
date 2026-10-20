export { captureVideo, captureScreenshot, findChrome, CaptureError } from './browser.js';

import { captureVideo as vid } from './browser.js';

/** Record a screen video of a page (alias of captureVideo). */
export async function recordVideo(options = {}) {
  return vid(options);
}

export default recordVideo;
