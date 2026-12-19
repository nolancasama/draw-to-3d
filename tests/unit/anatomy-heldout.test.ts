// Real-drawing regression for the quadruped anatomy analysis: 43 held-out Quick, Draw! dogs, cats and
// horses (tests/fixtures/quickdraw-animals.json), hand-labelled body / face / fragment. A body should
// build (confidence >= ANATOMY_MIN_CONFIDENCE, a head and at least two legs); a face must never be given
// legs. The floor is the score measured when this was tuned (2026-12-19, NolanPC); raise it as it improves.
import { describe, expect, test } from 'vitest';
import { analyzeAnatomyDetailed, prepareAnatomyInput } from '../../src/engine/anatomy/analyze';
import { ANATOMY_MIN_CONFIDENCE } from '../../src/engine/anatomy/layout';
import { quickdrawDocument } from '../../src/engine/gallery';
import { defaultSettings } from '../../src/engine/settings';
import drawings from '../fixtures/quickdraw-animals.json';
import truth from '../fixtures/quickdraw-animals-labels.json';

const BODY_FLOOR = 13;

function analyse(id: string) {
  const [, label, n] = id.match(/^qdh-(\w+)-(\d+)$/)!;
  const strokes = (drawings as unknown as Record<string, [number[], number[]][][]>)[label][Number(n) - 1];
  const input = prepareAnatomyInput({ drawing: quickdrawDocument(strokes), settings: defaultSettings('assisted', 'medium') });
  return analyzeAnatomyDetailed(input);
}

describe('anatomy on held-out real drawings', () => {
  test(`at least ${BODY_FLOOR}/${truth.body.length} whole animals build with a head and two legs`, () => {
    const built = truth.body.filter((id) => {
      const { layout } = analyse(id);
      return !!layout && layout.confidence >= ANATOMY_MIN_CONFIDENCE
        && layout.parts.some((p) => p.role === 'head') && layout.parts.filter((p) => p.role === 'leg').length >= 2;
    });
    expect(built.length).toBeGreaterThanOrEqual(BODY_FLOOR);
  }, 120_000);

  test('a face-only drawing is never given legs', () => {
    const withLegs = truth.face.filter((id) => {
      const { layout } = analyse(id);
      return !!layout && layout.confidence >= ANATOMY_MIN_CONFIDENCE && layout.parts.some((p) => p.role === 'leg');
    });
    expect(withLegs).toEqual([]);
  }, 120_000);

  test('every drawing that does not build says why', () => {
    for (const id of [...truth.body, ...truth.face, ...truth.fragment]) {
      const { layout, reason } = analyse(id);
      if (!layout) expect(reason, id).toBeTruthy();
      else if (layout.confidence < ANATOMY_MIN_CONFIDENCE) expect(layout.notes.length, id).toBeGreaterThan(0);
    }
  }, 120_000);
});
