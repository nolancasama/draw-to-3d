// Anatomical interpretation accuracy against hand-written ground truth (tests/fixtures/anatomy-truth.json).
// Gallery fixtures only: the held-out real drawings take longer and are measured by `npm run anatomy:accuracy`.
// Floors are the measured values (2026-12-22; 2026-12-23 adds the three-quarter and sitting fixtures). Raise them as the engine improves; never lower them to pass.
import { describe, expect, test } from 'vitest';
import { measureAnatomy, sumAccuracy } from '../../tools/anatomy-measurement';

/** Minimum correct answers on the gallery fixtures, per field. */
const GALLERY_FLOOR = { build: 14, role: 90, side: 44, parent: 90, anchor: 89, depth: 8, view: 14 } as const;

describe('anatomy accuracy against ground truth', () => {
  test('gallery fixtures stay at or above the measured floors', () => {
    const totals = sumAccuracy(measureAnatomy('gallery'));
    const correct = Object.fromEntries(Object.keys(GALLERY_FLOOR).map((k) => [k, totals[k as keyof typeof GALLERY_FLOOR].correct]));
    for (const [k, floor] of Object.entries(GALLERY_FLOOR)) expect.soft(correct[k], k).toBeGreaterThanOrEqual(floor);
  }, 120_000);
});
