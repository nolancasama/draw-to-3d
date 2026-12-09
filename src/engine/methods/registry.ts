import type { ConversionMethod } from '../types';
import { extrudeMethod } from './extrude';
import { bevelMethod, inflateMethod } from './heightfield';
import { ellipsoidMethod, latheMethod } from './revolve';
import { sphereMethod } from './sphere';
import { tubeMethod } from './tube';
import type { ConversionMethodImpl } from './types';

// Only methods that actually work are registered. New methods add a MethodSettings member
// in types.ts, defaults in settings.ts and an entry here.
const METHODS: Record<ConversionMethod, ConversionMethodImpl<any>> = {
  extrude: extrudeMethod,
  bevel: bevelMethod,
  inflate: inflateMethod,
  sphere: sphereMethod,
  ellipsoid: ellipsoidMethod,
  lathe: latheMethod,
  tube: tubeMethod,
};

export function getMethod(id: string): ConversionMethodImpl<any> | null {
  return Object.prototype.hasOwnProperty.call(METHODS, id) ? METHODS[id as ConversionMethod] : null;
}

export function listMethods(): { id: ConversionMethod; label: string }[] {
  return (Object.keys(METHODS) as ConversionMethod[]).map((id) => ({ id, label: METHODS[id].label }));
}
