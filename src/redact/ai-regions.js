// AI region suggester for show-my-work (P-020).
//
// PRIVACY RULE (enforced structurally): pixels are never sent anywhere unless
// the caller passes an explicit consent: true. Without consent the function
// short-circuits before any network I/O and explains why.

/**
 * Validate and clamp a raw list of AI-suggested regions to image bounds.
 * Invalid entries (non-objects, non-numeric or non-positive extents) are
 * dropped; well-formed entries are clamped into [0, width] x [0, height].
 */
export function normalizeRegions(raw, { width, height } = {}) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;

    const { x, y, width: w, height: h } = entry;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;

    const region = {
      x: Math.max(0, Math.round(x)),
      y: Math.max(0, Math.round(y)),
      width: Math.max(1, Math.round(w)),
      height: Math.max(1, Math.round(h)),
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim().toUpperCase() : 'PII',
      source: 'ai',
    };
    if (typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)) {
      region.confidence = entry.confidence;
    }

    // Clamp to image bounds when dimensions are known.
    if (Number.isFinite(width) && Number.isFinite(height)) {
      region.x = Math.min(region.x, Math.max(0, width - 1));
      region.y = Math.min(region.y, Math.max(0, height - 1));
      region.width = Math.min(region.width, width - region.x);
      region.height = Math.min(region.height, height - region.y);
      if (region.width <= 0 || region.height <= 0) continue;
    }

    out.push(region);
  }
  return out;
}

/**
 * Ask an AI endpoint for PII regions in an image. Consent-gated.
 *
 * @returns {Promise<{consent: boolean, requested: boolean, regions: Array, error?: string, reason?: string}>}
 */
export async function suggestAiRegions({
  image,
  endpoint,
  consent = false,
  width,
  height,
  timeoutMs = 30_000,
  fetch: fetchImpl = globalThis.fetch,
} = {}) {
  const base = { consent: Boolean(consent), requested: false, regions: [] };

  // The privacy gate: no consent, no network — ever.
  if (!consent) {
    return { ...base, reason: 'no-consent' };
  }
  if (!endpoint || typeof endpoint !== 'string' || !/^https?:\/\//i.test(endpoint)) {
    return { ...base, reason: 'no-endpoint' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: image,
      signal: controller.signal,
    });

    if (!res.ok) {
      return { ...base, error: `AI endpoint returned ${res.status}` };
    }

    const payload = await res.json();
    const regions = normalizeRegions(payload?.regions, { width, height });
    return { ...base, requested: true, regions };
  } catch (err) {
    return { ...base, requested: true, error: `AI region request failed: ${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

export default { normalizeRegions, suggestAiRegions };
