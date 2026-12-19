/// <reference lib="webworker" />
import { convert } from '../convert';
import { reconstruct, type ReconstructRequest } from '../reconstruct/planner';
import type { ConversionResult, ConvertRequest } from '../types';

export interface WorkerJob { jobId: number; request: ConvertRequest; plan?: boolean }
export interface WorkerReply { jobId: number; result: ConversionResult }

function transferables(r: ConversionResult): Transferable[] {
  const out: Transferable[] = [];
  for (const p of r.parts) {
    out.push(p.positions.buffer, p.normals.buffer, p.uvs.buffer, p.indices.buffer);
    if (p.skin) out.push(p.skin.joints.buffer, p.skin.weights.buffer);
  }
  if (r.texture) out.push(r.texture.data.buffer);
  return [...new Set(out)]; // a buffer listed twice makes postMessage throw
}

self.onmessage = (e: MessageEvent<WorkerJob>) => {
  const { jobId, request, plan } = e.data;
  const result = plan ? reconstruct(request as ReconstructRequest) : convert(request);
  (self as unknown as DedicatedWorkerGlobalScope).postMessage({ jobId, result } satisfies WorkerReply, transferables(result));
};
