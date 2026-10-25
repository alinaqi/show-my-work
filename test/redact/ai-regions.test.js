import { describe, it, expect, vi } from 'vitest';
import { normalizeRegions, suggestAiRegions } from '../../src/redact/ai-regions.js';

describe('normalizeRegions', () => {
  it('returns no regions for non-array input', () => {
    for (const raw of [undefined, null, {}, 'not a list']) {
      expect(normalizeRegions(raw, { width: 100, height: 50 })).toEqual([]);
    }
  });

  it('drops malformed entries and non-finite or non-positive extents', () => {
    const invalid = [null, 'box', [], {},
      { x: '1', y: 2, width: 3, height: 4 },
      { x: 1, y: NaN, width: 3, height: 4 },
      { x: Infinity, y: 2, width: 3, height: 4 },
      { x: 1, y: 2, width: 0, height: 4 },
      { x: 1, y: 2, width: 3, height: -1 },
      { x: 1, y: 2, width: Infinity, height: 4 },
    ];
    expect(normalizeRegions(invalid)).toEqual([]);
  });

  it('rounds and clamps coordinates and sizes to image bounds', () => {
    expect(normalizeRegions([
      { x: -2.4, y: 8.6, width: 20.7, height: 9.3, label: ' email ', confidence: 0.8 },
      { x: 99, y: 49, width: 30, height: 20, label: '  ' },
    ], { width: 100, height: 50 })).toEqual([
      { x: 0, y: 9, width: 21, height: 9, label: 'EMAIL', source: 'ai', confidence: 0.8 },
      { x: 99, y: 49, width: 1, height: 1, label: 'PII', source: 'ai' },
    ]);
  });

  it('uses PII for missing labels, omits invalid confidence, and works without image bounds', () => {
    expect(normalizeRegions([
      { x: 1.2, y: 2.1, width: 0.2, height: 0.2, label: 42, confidence: NaN },
    ])).toEqual([
      { x: 1, y: 2, width: 1, height: 1, label: 'PII', source: 'ai' },
    ]);
  });
});

describe('suggestAiRegions', () => {
  const endpoint = 'https://example.test/regions';
  const image = Buffer.from('test image bytes');

  it('does not call fetch or send image pixels when consent is absent or false', async () => {
    const fetch = vi.fn(() => { throw new Error('network must not be reached'); });
    for (const consent of [undefined, false, 0]) {
      expect(await suggestAiRegions({ image, endpoint, consent, fetch })).toEqual({
        consent: false, requested: false, regions: [], reason: 'no-consent',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not call fetch with consent but no valid endpoint', async () => {
    const fetch = vi.fn();
    for (const badEndpoint of [undefined, '', 'file:///tmp/image.png', 123]) {
      expect(await suggestAiRegions({ image, consent: true, endpoint: badEndpoint, fetch })).toEqual({
        consent: true, requested: false, regions: [], reason: 'no-endpoint',
      });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('posts the image only after consent and normalizes endpoint regions', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      regions: [{ x: 9, y: 4, width: 9, height: 9, label: ' email ' }],
    }) });
    expect(await suggestAiRegions({ image, endpoint, consent: true, width: 10, height: 5, fetch })).toEqual({
      consent: true, requested: true,
      regions: [{ x: 9, y: 4, width: 1, height: 1, label: 'EMAIL', source: 'ai' }],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(endpoint);
    expect(options).toMatchObject({ method: 'POST', headers: { 'content-type': 'image/png' }, body: image });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it('reports HTTP and transport failures without returning suggested regions', async () => {
    const httpFetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    expect(await suggestAiRegions({ image, endpoint, consent: true, fetch: httpFetch })).toEqual({
      consent: true, requested: false, regions: [], error: 'AI endpoint returned 503',
    });
    const brokenFetch = vi.fn().mockRejectedValue(new Error('offline'));
    expect(await suggestAiRegions({ image, endpoint, consent: true, fetch: brokenFetch })).toEqual({
      consent: true, requested: true, regions: [], error: 'AI region request failed: offline',
    });
  });
});
