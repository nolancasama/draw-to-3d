import type { ConversionMethod } from '../types';
import { extrudeMethod } from './extrude';
import type { ConversionMethodImpl } from './types';

// Only methods that actually work are registered. New methods add a MethodSettings member
// in types.ts and an entry here.
const METHODS: Record<ConversionMethod, ConversionMethodImpl<any>> = {
  extrude: extrudeMethod,
};

export function getMethod(id: string): ConversionMethodImpl<any> | null {
  return Object.prototype.hasOwnProperty.call(METHODS, id) ? METHODS[id as ConversionMethod] : null;
}

export function listMethods(): { id: ConversionMethod; label: string }[] {
  return (Object.keys(METHODS) as ConversionMethod[]).map((id) => ({ id, label: METHODS[id].label }));
}
