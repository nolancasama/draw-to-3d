# Third-party data

- **Quick, Draw! dataset** by Google, licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
  (https://github.com/googlecreativelab/quickdraw-dataset).
  - `src/engine/gallery/quickdraw-fixtures.json` holds 50 drawings from the
    dataset, simplified and unmodified apart from format.
  - `public/models/sketch-model.bin` is a classifier trained on the dataset (in
    the magic-stationery project).

# Third-party algorithms

- `src/engine/anatomy/depth.ts` adapts the T-junction depth inference in
  Monster Mash, copyright 2020–2021 Google LLC, licensed under Apache-2.0.
  [Monster Mash source](https://github.com/google/monster-mash) · [Apache-2.0 license](https://www.apache.org/licenses/LICENSE-2.0)
- The Poisson inflation in `src/engine/anatomy/poisson.ts` and `volumes.ts`
  follows the Poisson and square-root formulation in Monster Mash's
  `reconstruction.cpp`. The cropped-grid solver is implemented in TypeScript.
  [Monster Mash inflation source](https://github.com/google/monster-mash/blob/main/src/src/reconstruction.cpp)
- Guillem Palou and Philippe Salembier, “Monocular Depth Ordering Using
  T-Junctions and Convexity Occlusion Cues,” IEEE Transactions on Image
  Processing 22(5), 1926–1939, 2013. [Paper](https://doi.org/10.1109/TIP.2013.2240002)
