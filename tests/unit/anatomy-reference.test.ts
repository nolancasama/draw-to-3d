// Reference-guided anatomy (contract v10, DESIGN_DECISIONS 2026-12-23): the quadruped body plan, its
// projected views, the viewpoint/pose fit, and what the build takes from it.
import { describe, expect, test } from 'vitest';
import { item, sameBytes, settingsFor } from './helpers';
import { reconstruct } from '../../src/engine/reconstruct';
import { analyzeAnatomyDetailed, prepareAnatomyInput } from '../../src/engine/anatomy/analyze';
import { quickdrawDocument } from '../../src/engine/gallery';
import { defaultSettings } from '../../src/engine/settings';
import { jointFor } from '../../src/engine/anatomy/build';
import { fitReference } from '../../src/engine/anatomy/reference/fit';
import { QUADRUPED_PLAN } from '../../src/engine/anatomy/reference/quadruped';
import { projectSkeleton, REFERENCE_VIEWS, viewClass } from '../../src/engine/anatomy/reference/plan';
import type { AnatomyControls, AnatomyOverrides, AnatomyRole, ConversionResult, MeshPart } from '../../src/engine/types';
import drawings from '../fixtures/quickdraw-animals.json';
import truth from '../fixtures/quickdraw-animals-labels.json';

function run(id: string, opts: { anatomy?: Partial<AnatomyControls>; overrides?: AnatomyOverrides; maxTriangles?: number; inferHiddenLegs?: boolean } = {}): ConversionResult {
  const g = item(id), s = settingsFor(g);
  s.anatomy = { ...s.anatomy!, ...opts.anatomy };
  if (opts.overrides) s.anatomyOverrides = opts.overrides;
  if (opts.maxTriangles) s.limits = { ...s.limits, maxTriangles: opts.maxTriangles };
  const r = reconstruct({ drawing: g.document, assets: g.assets, settings: s, category: g.category, debug: true, inferHiddenLegs: opts.inferHiddenLegs });
  expect(r.reconstruction?.anatomy, `${id}: ${r.diagnostics.messages.map((m) => m.message).join(' ')}`).toBe('built');
  return r;
}
const mesh = (r: ConversionResult, id: string): MeshPart => r.parts.find((m) => m.anatomyId === id)!;
const zMid = (m: MeshPart) => (m.properties.bounds.min[2] + m.properties.bounds.max[2]) / 2;

describe('quadruped body plan', () => {
  test('one deformable plan covers a horse, a cat and a dachshund', () => {
    const horse = QUADRUPED_PLAN.build({ legLength: 2, neckLength: 0.9, headSize: 0.6, torsoLength: 2.2 }, 'standing');
    const cat = QUADRUPED_PLAN.build({}, 'standing');
    const dachshund = QUADRUPED_PLAN.build({ legLength: 0.25, torsoLength: 3.4 }, 'standing');
    const height = (s: typeof cat) => s.joints.get('neck-base')![1];
    const length = (s: typeof cat) => s.joints.get('shoulder-left')![0] - s.joints.get('hip-left')![0];
    expect(height(horse)).toBeGreaterThan(height(cat));
    expect(height(dachshund)).toBeLessThan(height(cat));
    expect(length(dachshund)).toBeGreaterThan(length(horse));
    for (const s of [horse, cat, dachshund]) {
      // The same parts and attachments: four legs, a tail at the rump, ears on the head.
      expect(s.parts.filter((p) => p.role === 'leg')).toHaveLength(4);
      expect(s.parts.find((p) => p.role === 'tail')).toMatchObject({ anchor: 'rump', parent: 'torso' });
      expect(s.parts.filter((p) => p.role === 'ear').every((p) => p.parent === 'head')).toBe(true);
      // The rump is at the rear (-x), the shoulders forward of the hips, the head at the front.
      expect(s.anchors.get('rump')![0]).toBeLessThan(s.anchors.get('hip-left')![0]);
      expect(s.anchors.get('shoulder-left')![0]).toBeGreaterThan(s.anchors.get('hip-left')![0]);
      expect(s.joints.get('head')![0]).toBeGreaterThan(s.anchors.get('shoulder-left')![0]);
      expect(s.anchors.get('shoulder-left')![2]).toBeGreaterThan(0);
      expect(s.anchors.get('shoulder-right')![2]).toBeLessThan(0);
    }
    // Parameters are clamped to the plan's (wide) ranges, never normalised to a typical animal.
    const huge = QUADRUPED_PLAN.build({ headSize: 99 }, 'standing');
    expect(huge.head.axes[0][0] * 2).toBeCloseTo(QUADRUPED_PLAN.params.headSize.max, 6);
  });

  test('the rig takes its joint limits from the plan', () => {
    for (const role of ['head', 'neck', 'leg', 'tail', 'ear', 'torso'] as AnatomyRole[])
      for (const front of [true, false]) expect(jointFor(role, front)).toEqual(QUADRUPED_PLAN.joint(role, front));
  });

  test('every view is projected from the same skeleton: anchors keep their anatomical meaning', () => {
    const s = QUADRUPED_PLAN.build({}, 'standing');
    for (const view of REFERENCE_VIEWS) {
      const p = projectSkeleton(s, view), torso = p.torso.depth;
      const yaw = view.yawDeg * Math.PI / 180;
      // The rump is behind the torso's centre when the animal faces the viewer, in front when it faces away.
      const rump = p.anchors.get('rump')!.depth - torso;
      if (Math.cos(yaw) > 0.5) expect(rump, view.label).toBeLessThan(0);
      if (Math.cos(yaw) < -0.5) expect(rump, view.label).toBeGreaterThan(0);
      // Facing right puts the head to the right of the rump in the image, facing left to the left.
      const dx = p.joints.get('head')!.x - p.anchors.get('rump')!.x;
      if (Math.sin(yaw) > 0.5) expect(dx, view.label).toBeGreaterThan(0);
      if (Math.sin(yaw) < -0.5) expect(dx, view.label).toBeLessThan(0);
      // Side views see one eye, front views two, rear views none.
      const eyes = p.eyes.length;
      if (viewClass(view.yawDeg) === 'side') expect(eyes, view.label).toBe(1);
      if (viewClass(view.yawDeg) === 'front') expect(eyes, view.label).toBe(2);
      if (viewClass(view.yawDeg) === 'rear') expect(eyes, view.label).toBe(0);
    }
    // Side, facing right: the viewer sees the animal's right flank.
    const right = projectSkeleton(s, REFERENCE_VIEWS.find((v) => v.yawDeg === 90 && v.pitchDeg === 0)!);
    expect(right.anchors.get('shoulder-right')!.depth).toBeGreaterThan(right.anchors.get('shoulder-left')!.depth);
  });
});

describe('fitting the plan to drawings', () => {
  const layout = (id: string, overrides?: AnatomyOverrides) => {
    const g = item(id);
    return analyzeAnatomyDetailed(prepareAnatomyInput({ drawing: g.document, assets: g.assets, settings: settingsFor(g) }, 'quadruped'), { overrides }).layout!;
  };

  test('gallery animals fit their drawn view; only the turned dog is three-quarter', () => {
    const expected: Record<string, string> = {
      'anatomy-outline-dog': 'side', 'anatomy-filled-cat': 'side', 'anatomy-overlap-dog': 'side', 'anatomy-front-cat': 'front',
      'anatomy-front-tail-cat': 'front', 'anatomy-two-leg-dog': 'side', 'anatomy-decorated-dog': 'side', 'anatomy-oversized-head': 'side',
      'anatomy-lined-cat': 'side', 'anatomy-lined-dog': 'front', 'anatomy-messy-gap': 'side', 'anatomy-three-quarter-dog': 'three-quarter-front',
    };
    for (const [id, cls] of Object.entries(expected)) {
      const l = layout(id), ref = l.reference!;
      expect(viewClass(ref.info.view.yawDeg), id).toBe(cls);
      expect(ref.threeQuarter, id).toBe(cls === 'three-quarter-front');
      // Facing agrees with the layout's side view.
      if (l.view === 'side-right') expect(ref.info.view.yawDeg, id).toBeGreaterThan(0);
      if (l.view === 'side-left') expect(ref.info.view.yawDeg, id).toBeLessThan(0);
      const sum = ref.info.alternatives.reduce((a, b) => a + b.probability, 0);
      expect(sum).toBeLessThanOrEqual(1.001);
    }
  });

  test('the drawing keeps its proportions: an oversized head is measured, not normalised', () => {
    const big = layout('anatomy-oversized-head').reference!.info.proportions;
    const normal = layout('anatomy-outline-dog').reference!.info.proportions;
    expect(big.headSize).toBeGreaterThan(1.3 * normal.headSize);
    expect(big.headSize).toBeGreaterThan(QUADRUPED_PLAN.params.headSize.value);
  });

  test('pose: standing animals stand, the sitting cat sits and its poor fit is not used to turn it', () => {
    for (const id of ['anatomy-outline-dog', 'anatomy-front-cat', 'anatomy-filled-cat', 'anatomy-three-quarter-dog'])
      expect(layout(id).reference!.info.pose.kind, id).toBe('standing');
    const sitting = layout('anatomy-sitting-cat').reference!;
    expect(sitting.info.pose.kind).toBe('sitting');
    expect(sitting.info.fitError).toBeGreaterThan(8);
    expect(sitting.threeQuarter).toBe(false);
  });

  test('the three-quarter view orders the unevidenced front pair by its feet: the lower foot is near', () => {
    const l = layout('anatomy-three-quarter-dog');
    const near = l.parts.find((p) => p.id === 'leg-front-near')!, far = l.parts.find((p) => p.id === 'leg-front-far')!;
    const foot = (p: typeof near) => p.centerline![p.centerline!.length - 1];
    expect(foot(near)).toBeGreaterThan(foot(far));
  });

  test('hand corrections: viewpoint and pose override the fit and are reported', () => {
    const l = layout('anatomy-outline-dog', { viewYawDeg: 45, pose: 'walking' });
    expect(l.reference!.info.source).toBe('override');
    expect(l.reference!.info.view.yawDeg).toBe(45);
    expect(l.reference!.threeQuarter).toBe(true);
    expect(l.reference!.info.pose.kind).toBe('walking');
    expect(l.debug.overrides!.filter((o) => o.kind === 'viewpoint' || o.kind === 'pose').every((o) => o.applied)).toBe(true);
    const bad = layout('anatomy-outline-dog', { pose: 'flying' as never });
    expect(bad.debug.overrides!.find((o) => o.kind === 'pose')!.applied).toBe(false);
    // A view correction restricts the fit to that view.
    expect(layout('anatomy-three-quarter-dog', { view: 'side-right' }).reference!.info.view.yawDeg).toBe(90);
  });

  test('no held-out real drawing is turned to three-quarter (false-positive guard)', () => {
    const held = drawings as unknown as Record<string, [number[], number[]][][]>;
    for (const id of truth.body) {
      const [, label, n] = id.match(/^qdh-(\w+)-(\d+)$/)!;
      const { layout: l } = analyzeAnatomyDetailed(prepareAnatomyInput({ drawing: quickdrawDocument(held[label][Number(n) - 1]), settings: defaultSettings('assisted', 'medium') }, 'quadruped'));
      expect(l?.reference?.threeQuarter ?? false, id).toBe(false);
    }
  }, 120_000);

  test('the fit is cheap: thirteen projected views, no rendering', () => {
    const l = layout('anatomy-lined-cat');
    const t0 = performance.now();
    for (let i = 0; i < 50; i++) fitReference(l.parts, l.view, l.debug.decorations);
    // Measured about 0.1 ms per fit on an Apple A18 Pro; the bound leaves room for slow CI machines.
    expect((performance.now() - t0) / 50).toBeLessThan(5);
  });
});

describe('what the build takes from the reference', () => {
  test('side views are byte-identical with and without guidance', () => {
    for (const id of ['anatomy-outline-dog', 'anatomy-two-leg-dog', 'anatomy-lined-cat']) {
      const on = run(id), off = run(id, { anatomy: { referenceGuidance: 0 } });
      expect(on.parts.length).toBe(off.parts.length);
      on.parts.forEach((p, i) => {
        expect(sameBytes(p.positions, off.parts[i].positions), `${id} ${p.id}`).toBe(true);
        expect(sameBytes(p.indices, off.parts[i].indices)).toBe(true);
      });
      expect(on.anatomy!.reference!.applied).toEqual([]);
      expect(off.anatomy!.reference!.guidance).toBe(0);
    }
  }, 60_000);

  test('front views get the hidden hind legs at the hips, behind the body, without changing the drawn silhouette', () => {
    for (const id of ['anatomy-front-cat', 'anatomy-lined-dog']) {
      const on = run(id), off = run(id, { anatomy: { referenceGuidance: 0 } });
      const hind = on.anatomy!.parts.filter((p) => p.source === 'inferred');
      expect(hind.map((p) => p.id).sort(), id).toEqual(['leg-back-left', 'leg-back-right']);
      const torso = mesh(on, 'torso');
      for (const p of hind) {
        expect(p.anchor).toBe('hip');
        const m = mesh(on, p.id), front = mesh(on, p.id.replace('back', 'front'));
        expect(zMid(m), `${id} ${p.id} behind the torso centre`).toBeLessThan(zMid(torso));
        expect(zMid(m)).toBeLessThan(zMid(front));
        // Attached: the leg's depth range reaches into the torso's.
        expect(m.properties.bounds.max[2]).toBeGreaterThan(torso.properties.bounds.min[2]);
        expect(on.anatomy!.depthOrder!.indexOf(p.id)).toBeGreaterThan(on.anatomy!.depthOrder!.indexOf('torso'));
      }
      // Render-and-compare: each hidden leg covers exactly its front leg's drawing-view footprint, so the
      // silhouette changes only by the shared budget's resolution step (fourth decimal of the IoU).
      for (const p of hind) {
        const m = mesh(on, p.id).properties.bounds, f = mesh(on, p.id.replace('back', 'front')).properties.bounds;
        for (const k of [0, 1]) { expect(m.min[k]).toBeCloseTo(f.min[k], 6); expect(m.max[k]).toBeCloseTo(f.max[k], 6); }
      }
      const a = on.diagnostics.stages!.anatomy!.silhouette!, b = off.diagnostics.stages!.anatomy!.silhouette!;
      expect(Math.abs(a.iou - b.iou)).toBeLessThan(0.001);
      expect(on.diagnostics.stats.triangles).toBeLessThanOrEqual(11000);
      const bones = on.diagnostics.stages!.anatomy!.reference!.bones.filter((x) => x.part.startsWith('leg-back-'));
      expect(bones.every((x) => x.status === 'inferred')).toBe(true);
    }
    expect(run('anatomy-front-cat', { inferHiddenLegs: false }).anatomy!.parts.some((p) => p.source === 'inferred')).toBe(false);
  }, 60_000);

  test('a confident three-quarter view brings the head towards the viewer and orders the legs in depth', () => {
    const on = run('anatomy-three-quarter-dog'), off = run('anatomy-three-quarter-dog', { anatomy: { referenceGuidance: 0 } });
    const headOffset = (r: ConversionResult) => zMid(mesh(r, 'head')) - zMid(mesh(r, 'torso'));
    expect(headOffset(on)).toBeGreaterThan(headOffset(off) + 1e-4);
    const z = (r: ConversionResult, id: string) => zMid(mesh(r, id));
    expect(z(on, 'leg-front-near')).toBeGreaterThan(z(on, 'leg-back-near'));
    expect(z(on, 'leg-front-far')).toBeGreaterThan(z(on, 'leg-back-far'));
    expect(z(on, 'leg-back-near')).toBeGreaterThan(z(on, 'leg-back-far'));
    expect(on.anatomy!.orientation!.viewYawDeg).toBe(45);
    expect(on.anatomy!.reference!.applied.length).toBeGreaterThan(0);
    // The drawing-view silhouette is kept (depth moves only).
    expect(on.diagnostics.stages!.anatomy!.silhouette!.iou).toBeGreaterThan(0.95);
    for (const p of on.parts) expect(p.validation.closed && p.validation.manifold).toBe(true);
  }, 60_000);

  test('a front-view tail drawn out to the side is rooted behind the body at every budget', () => {
    for (const budget of [5000, 8000, 11000, 20000, 30000]) for (const g of [0, 1]) {
      const r = run('anatomy-front-tail-cat', { maxTriangles: budget, anatomy: { referenceGuidance: g } });
      const tail = r.anatomy!.parts.find((p) => p.role === 'tail')!;
      expect(tail.inferredRoot, `${budget} guidance ${g}`).toBe(true);
      expect(tail.pivot[2], `${budget}: the root is behind the torso's midplane`).toBeLessThan(zMid(mesh(r, 'torso')));
    }
  }, 120_000);
});
