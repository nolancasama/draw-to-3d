// Worker-backed conversion with latest-wins cancellation and a wall-clock budget.
// Synchronous geometry can't be interrupted, so cancellation of a running job means
// terminating the worker and starting a fresh one (see DESIGN_DECISIONS.md).
import type { ConversionResult, ConvertRequest } from '../types';
import { ENGINE_FORMAT_VERSION } from '../types';
import type { WorkerJob, WorkerReply } from './conversion.worker';
import type { ReconstructRequest } from '../reconstruct/planner';

export type ClientOutcome = ConversionResult | { cancelled: true };

interface Pending { jobId: number; resolve: (r: ClientOutcome) => void; timer: ReturnType<typeof setTimeout> | null; started: number }

export interface ConversionClientOptions {
  /** Creates the worker. Defaults to the bundled module worker. */
  createWorker?: () => Worker;
  /** How long a superseded job may keep running before the worker is restarted (ms). */
  supersedeGraceMs?: number;
}

export class ConversionClient {
  private worker: Worker | null = null;
  private running: Pending | null = null;
  private queued: { job: WorkerJob; pending: Pending; timeoutMs: number } | null = null;
  private nextId = 1;
  private disposed = false;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly create: () => Worker;
  private readonly graceMs: number;
  /** Number of times the worker was terminated and restarted (for diagnostics/tests). */
  restarts = 0;

  constructor(opts: ConversionClientOptions = {}) {
    this.create = opts.createWorker ?? (() => new Worker(new URL('./conversion.worker.ts', import.meta.url), { type: 'module' }));
    this.graceMs = opts.supersedeGraceMs ?? 150;
  }

  /** Newer calls supersede older ones: the older promise resolves to {cancelled: true}. */
  convert(request: ConvertRequest): Promise<ClientOutcome> { return this.submit(request, false); }

  /** Category-aware reconstruction (planner + fallbacks) in the worker. Shares the latest-wins queue with convert(). */
  reconstruct(request: ReconstructRequest): Promise<ClientOutcome> { return this.submit(request, true); }

  private submit(request: ConvertRequest, plan: boolean): Promise<ClientOutcome> {
    if (this.disposed) return Promise.resolve({ cancelled: true });
    const jobId = this.nextId++;
    return new Promise<ClientOutcome>((resolve) => {
      const pending: Pending = { jobId, resolve, timer: null, started: 0 };
      // A plan may try several methods in turn.
      const timeoutMs = Math.max(1, request?.settings?.limits?.timeoutMs ?? 10000) * (plan ? 2 : 1);
      if (this.queued) this.queued.pending.resolve({ cancelled: true });
      this.queued = { job: { jobId, request, plan }, pending, timeoutMs };
      if (this.running) {
        // let the running job finish briefly; if it doesn't, restart the worker
        if (!this.graceTimer) {
          this.graceTimer = setTimeout(() => {
            this.graceTimer = null;
            if (this.running && this.queued) this.restart({ cancelled: true });
          }, this.graceMs);
        }
      } else {
        this.pump();
      }
    });
  }

  /** Cancels the running and queued jobs. */
  cancel(): void {
    if (this.queued) { this.queued.pending.resolve({ cancelled: true }); this.queued = null; }
    if (this.running) this.restart({ cancelled: true });
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      const w = this.create();
      w.onmessage = (e: MessageEvent<WorkerReply>) => this.onReply(e.data);
      w.onerror = (e) => { e.preventDefault?.(); this.onWorkerError(e.message || 'Worker error'); };
      this.worker = w;
    }
    return this.worker;
  }

  private pump(): void {
    if (this.running || !this.queued || this.disposed) return;
    const { job, pending, timeoutMs } = this.queued;
    this.queued = null;
    this.running = pending;
    pending.started = performance.now();
    pending.timer = setTimeout(() => {
      if (this.running !== pending) return;
      this.restart(failure('TIMEOUT', `Conversion took longer than ${timeoutMs} ms and was stopped.`,
        'Use a lower quality preset or more contour simplification.', request(job)));
    }, timeoutMs);
    try {
      this.ensureWorker().postMessage(job);
    } catch (e) {
      this.finish(failure('INTERNAL_ERROR', `Could not start conversion: ${e instanceof Error ? e.message : String(e)}`, undefined, request(job)));
    }
  }

  private onReply(reply: WorkerReply): void {
    if (!this.running || reply.jobId !== this.running.jobId) return; // stale
    if (this.queued) { this.finish({ cancelled: true }); return; } // superseded while running
    this.finish(reply.result);
  }

  private onWorkerError(message: string): void {
    if (!this.running) return;
    this.restart(failure('INTERNAL_ERROR', `The conversion worker crashed: ${message}`, 'Your drawing is unchanged. Try again.', null));
  }

  private finish(outcome: ClientOutcome): void {
    const p = this.running;
    if (!p) return;
    if (p.timer) clearTimeout(p.timer);
    this.running = null;
    if (this.graceTimer) { clearTimeout(this.graceTimer); this.graceTimer = null; }
    p.resolve(outcome);
    this.pump();
  }

  private restart(outcome: ClientOutcome): void {
    this.worker?.terminate();
    this.worker = null;
    this.restarts++;
    this.finish(outcome);
  }
}

function request(job: WorkerJob): ConvertRequest { return job.request; }

function failure(code: string, message: string, suggestion: string | undefined, req: ConvertRequest | null): ConversionResult {
  return {
    ok: false, formatVersion: ENGINE_FORMAT_VERSION, method: (req?.settings?.method?.method ?? 'extrude') as ConversionResult['method'],
    parts: [], texture: null, materials: [], properties: null,
    diagnostics: {
      messages: [{ severity: 'error', code, message, suggestion }], repairs: [], fallbacks: [], timings: [], totalMs: 0,
      stats: { documentPixels: 0, foregroundPixels: 0, components: 0, holes: 0, contourPointsRaw: 0, contourPointsSimplified: 0, vertices: 0, triangles: 0, textureWidth: 0, textureHeight: 0 },
    },
  };
}
