import { buildGallery, quickdrawDocument } from '../src/engine/gallery';
import type { GalleryItem } from '../src/engine/gallery';
import type { AnatomyAnchor, AnatomyPart, AnatomyRole, AnatomyView } from '../src/engine/types';
import bodyLabels from '../tests/fixtures/quickdraw-animals-labels.json';
import drawings from '../tests/fixtures/quickdraw-animals.json';
import truthJson from '../tests/fixtures/anatomy-truth.json';

export type TruthPoint = [number, number];
export interface TruthPart {
  point: TruthPoint;
  role: AnatomyRole;
  side: NonNullable<AnatomyPart['side']>;
  parent: AnatomyRole | null;
  anchor: AnatomyAnchor;
  uncertain?: boolean;
  sideUncertain?: boolean;
  attachmentUncertain?: boolean;
}
export interface TruthDepth {
  front: TruthPoint;
  back: TruthPoint;
  uncertain?: boolean;
}
export interface DrawingTruth {
  view: AnatomyView;
  parts: TruthPart[];
  depth: TruthDepth[];
  uncertain?: boolean;
  notes?: string;
}

export const anatomyTruth: Record<string, DrawingTruth> = truthJson as unknown as Record<string, DrawingTruth>;

interface TruthFixture extends Pick<GalleryItem, 'id' | 'document' | 'assets' | 'configure'> {
  category: string;
  set: 'gallery' | 'held-out';
}

export function truthFixtures(): TruthFixture[] {
  const gallery = buildGallery().filter(({ id }) => id.startsWith('anatomy-') || id === 'qd-horse-1');
  const heldOut = Object.fromEntries(Object.entries(drawings).flatMap(([category, examples]) =>
    examples.map((strokes, index) => [`qdh-${category}-${index + 1}`, { category, strokes: strokes as [number[], number[]][] }])));
  return [
    ...gallery.map((item): TruthFixture => ({ ...item, category: item.category!, set: 'gallery' })),
    ...bodyLabels.body.map((id): TruthFixture => {
      const { category, strokes } = heldOut[id];
      return { id, document: quickdrawDocument(strokes), category, set: 'held-out' };
    }),
  ];
}
