/// <reference lib="webworker" />
import { convert } from '../convert';
import type { ConversionResult, ConvertRequest } from '../types';

export interface WorkerJob { jobId: number; request: ConvertRequest }
export interface WorkerReply { jobId: number; result: ConversionResult }

function transferables(r: ConversionResult): Transferable[] {
  const out: Transferable[] = [];
  for (const p of r.parts) out.push(p.positions.buffer, p.normals.buffer, p.uvs.buffer, p.indices.buffer);
  if (r.texture) out.push(r.texture.data.buffer);
  return out;
}

self.onmessage = (e: MessageEvent<WorkerJob>) => {
  const { jobId, request } = e.data;
  const result = convert(request);
  (self as unknown as DedicatedWorkerGlobalScope).postMessage({ jobId, result } satisfies WorkerReply, transferables(result));
};
