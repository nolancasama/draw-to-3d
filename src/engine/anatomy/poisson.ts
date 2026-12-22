const ITERATION_CAP = 256;
const RELATIVE_TOLERANCE = 1e-3;
const ANCHORED = 8;

/** Solve -Δf = 1 on the unit grid. An open neighbour reflects the centre value (zero flux). */
export function solvePoisson(mask: Uint8Array, width: number, height: number, distance: Float32Array,
  radius: Float32Array, open?: Uint8Array, openFrom?: Uint8Array): Float32Array {
  // The zero padding represents the exterior, including at the edge of a crop.
  const stride = width + 2, size = stride * (height + 2);
  const f = new Float64Array(size), diagonal = new Uint8Array(size);
  const cells = new Int32Array(mask.length);
  let anchored = 0, count = 0;
  const offsets = [-1, 1, -stride, stride];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (!mask[i]) continue;
    const j = (y + 1) * stride + x + 1, d = distance[i];
    f[j] = 0.25 * (2 * radius[i] * d - d * d);
    diagonal[j] = 4;
    if (open) {
      // Queue all cells touching a Dirichlet edge, then their connected interiors.
      // A wholly buried component has no unique Poisson solution; keep its warm start.
      let fixed = false;
      for (const n of [x > 0 ? i - 1 : -1, x + 1 < width ? i + 1 : -1, i - width, i + width]) {
        if (n < 0 || n >= mask.length) fixed = true;
        else if (!mask[n]) {
          if (open[n] && (!openFrom || openFrom[i])) diagonal[j]--;
          else fixed = true;
        }
      }
      if (fixed) {
        diagonal[j] += ANCHORED;
        cells[anchored++] = j;
      }
    } else cells[count++] = j;
  }
  if (open) {
    count = anchored;
    for (let head = 0; head < count; head++) {
      for (const offset of offsets) {
        const j = cells[head] + offset;
        if (diagonal[j] === 0 || diagonal[j] >= ANCHORED) continue;
        diagonal[j] += ANCHORED;
        cells[count++] = j;
      }
    }
    // Traverse the stencil in row order in every CG iteration.
    count = 0;
    for (let j = 0; j < size; j++) if (diagonal[j] >= ANCHORED) {
      diagonal[j] -= ANCHORED;
      cells[count++] = j;
    }
  }

  const residual = new Float64Array(size), direction = new Float64Array(size), applied = new Float64Array(size);
  const laplacian = (a: Float64Array, j: number) =>
    diagonal[j] * a[j] - a[j - 1] - a[j + 1] - a[j - stride] - a[j + stride];
  let residual2 = 0;
  for (let c = 0; c < count; c++) {
    const j = cells[c], r = 1 - laplacian(f, j);
    residual[j] = direction[j] = r;
    residual2 += r * r;
  }
  const limit = count * RELATIVE_TOLERANCE ** 2;
  for (let iteration = 0; iteration < ITERATION_CAP && residual2 > limit; iteration++) {
    let curvature = 0;
    for (let c = 0; c < count; c++) {
      const j = cells[c];
      applied[j] = laplacian(direction, j);
      curvature += direction[j] * applied[j];
    }
    if (curvature <= 0) break;
    const step = residual2 / curvature;
    let nextResidual2 = 0;
    for (let c = 0; c < count; c++) {
      const j = cells[c];
      f[j] += step * direction[j];
      residual[j] -= step * applied[j];
      nextResidual2 += residual[j] * residual[j];
    }
    const beta = nextResidual2 / residual2;
    for (let c = 0; c < count; c++) {
      const j = cells[c];
      direction[j] = residual[j] + beta * direction[j];
    }
    residual2 = nextResidual2;
  }
  const result = new Float32Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    result[y * width + x] = Math.max(0, f[(y + 1) * stride + x + 1]);
  }
  return result;
}
