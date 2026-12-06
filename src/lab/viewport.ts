// 3D viewport: cameras, controls, lighting, display modes, debug helpers, stats.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VertexNormalsHelper } from 'three/addons/helpers/VertexNormalsHelper.js';
import type { ConversionResult } from '../engine';
import { buildObject, disposeObject, type BuiltObject } from '../adapters/three';

export type DisplayMode = 'texture' | 'solid' | 'wireframe' | 'collision';
export type ViewName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso';

export interface ViewportStats { fps: number; drawCalls: number; triangles: number; geometries: number; textures: number; renderer: string }

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  private camera: THREE.Camera;
  private controls: OrbitControls;
  private built: BuiltObject | null = null;
  private helpers = new THREE.Group();
  private key: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private grid: THREE.GridHelper;
  private ground: THREE.Mesh;
  private axes: THREE.AxesHelper;
  private comMarker: THREE.Group;
  private mode: DisplayMode = 'texture';
  private showNormals = false;
  private showCom = true;
  private comAvailable = false;
  private showBounds = false;
  private frames = 0;
  private lastFpsAt = performance.now();
  private size = new THREE.Vector3(1, 1, 1);
  private center = new THREE.Vector3(0, 0.5, 0);
  stats: ViewportStats = { fps: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0, renderer: '' };
  onStats: ((s: ViewportStats) => void) | null = null;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.dataset.testid = 'viewport-canvas';
    host.append(this.renderer.domElement);
    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    this.stats.renderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));

    this.scene.background = new THREE.Color(0xe9edf2);
    this.persp = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.camera = this.persp;
    this.controls = new OrbitControls(this.persp, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.4);
    this.scene.add(this.hemi);
    this.key = new THREE.DirectionalLight(0xffffff, 2.2);
    this.key.position.set(2, 4, 3);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(1024, 1024);
    this.key.shadow.bias = -0.0005;
    this.scene.add(this.key, this.key.target);
    // weak fill from behind so the back face can be inspected
    const back = new THREE.DirectionalLight(0xffffff, 0.9);
    back.position.set(-2, 2.5, -3);
    this.scene.add(back);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.18 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);
    this.grid = new THREE.GridHelper(4, 40, 0x8a96a8, 0xc5ccd6);
    this.scene.add(this.grid);
    this.axes = new THREE.AxesHelper(0.25);
    this.axes.position.set(0, 0.0005, 0);
    this.scene.add(this.axes);
    this.comMarker = makeComMarker();
    this.comMarker.visible = false;
    this.scene.add(this.comMarker, this.helpers);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.setView('iso');
    this.renderer.setAnimationLoop(() => this.tick());
  }

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
  }

  private updateOrthoFrustum(): void {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    const r = Math.max(this.size.x, this.size.y, this.size.z) * 0.75 + 0.05;
    const a = w / h;
    this.ortho.left = -r * a; this.ortho.right = r * a; this.ortho.top = r; this.ortho.bottom = -r;
    this.ortho.updateProjectionMatrix();
  }

  private tick(): void {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.frames++;
    const now = performance.now();
    if (now - this.lastFpsAt >= 500) {
      const info = this.renderer.info;
      this.stats = {
        ...this.stats,
        fps: Math.round((this.frames * 1000) / (now - this.lastFpsAt)),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      };
      this.frames = 0;
      this.lastFpsAt = now;
      this.onStats?.(this.stats);
    }
  }

  /** Replaces the displayed object (old geometry/materials/textures are disposed). */
  setResult(result: ConversionResult | null): void {
    this.clearObject();
    if (!result || !result.ok || !result.parts.length) { this.comMarker.visible = false; return; }
    this.built = buildObject(result);
    for (const m of Object.values(this.built.materials)) {
      m.userData.orig = { map: m.map, color: m.color.clone(), opacity: m.opacity, transparent: m.transparent };
    }
    this.scene.add(this.built.group);
    const box = new THREE.Box3().setFromObject(this.built.group);
    box.getSize(this.size);
    box.getCenter(this.center);
    const com = result.properties?.centerOfMass;
    if (com?.available) {
      this.comMarker.position.set(com.value[0], com.value[1], com.value[2]);
      this.comMarker.scale.setScalar(Math.max(this.size.x, this.size.y, this.size.z) * 0.06 + 0.005);
    }
    this.comAvailable = !!com?.available;
    this.comMarker.visible = this.showCom && this.comAvailable;
    const extent = Math.max(this.size.x, this.size.y, this.size.z);
    this.key.shadow.camera.left = -extent; this.key.shadow.camera.right = extent;
    this.key.shadow.camera.top = extent; this.key.shadow.camera.bottom = -extent;
    this.key.shadow.camera.near = 0.01; this.key.shadow.camera.far = extent * 10 + 5;
    this.key.position.set(this.center.x + extent * 1.5, this.center.y + extent * 3, this.center.z + extent * 2);
    this.key.target.position.copy(this.center);
    this.key.shadow.camera.updateProjectionMatrix();
    this.updateOrthoFrustum();
    this.applyMode();
  }

  private clearObject(): void {
    this.clearHelpers();
    if (this.built) { disposeObject(this.built.group); this.built = null; }
  }

  private clearHelpers(): void {
    for (const h of [...this.helpers.children]) disposeObject(h);
  }

  get object(): THREE.Group | null { return this.built?.group ?? null; }

  setMode(mode: DisplayMode): void { this.mode = mode; this.applyMode(); }
  setNormals(on: boolean): void { this.showNormals = on; this.applyMode(); }
  setBounds(on: boolean): void { this.showBounds = on; this.applyMode(); }
  setCom(on: boolean): void { this.showCom = on; this.comMarker.visible = on && this.comAvailable && !!this.built; }
  setGrid(on: boolean): void { this.grid.visible = on; this.axes.visible = on; }
  setLight(intensity: number): void { this.key.intensity = 2.2 * intensity; this.hemi.intensity = 1.4 * intensity; }

  private applyMode(): void {
    this.clearHelpers();
    const b = this.built;
    if (!b) return;
    const textured = this.mode === 'texture' || this.mode === 'collision';
    for (const [name, m] of Object.entries(b.materials)) {
      const orig = m.userData.orig as { map: THREE.Texture | null; color: THREE.Color; opacity: number; transparent: boolean };
      m.map = textured ? orig.map : null;
      m.color.copy(textured ? orig.color : new THREE.Color(name === 'side' ? 0xb9c2cf : 0xd7dde6));
      m.wireframe = this.mode === 'wireframe';
      m.transparent = this.mode === 'collision' || orig.transparent;
      m.opacity = this.mode === 'collision' ? 0.35 : orig.opacity;
      m.needsUpdate = true;
    }
    if (this.mode === 'collision') {
      // Phase 1 collision geometry is the triangle mesh itself.
      for (const mesh of b.meshes) {
        const wire = new THREE.LineSegments(new THREE.WireframeGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: 0x00b36b }));
        this.helpers.add(wire);
      }
    }
    if (this.showNormals) {
      const len = Math.max(this.size.x, this.size.y, this.size.z) * 0.04;
      for (const mesh of b.meshes) this.helpers.add(new VertexNormalsHelper(mesh, len, 0xff3366));
    }
    if (this.showBounds) this.helpers.add(new THREE.Box3Helper(new THREE.Box3().setFromObject(b.group), 0x3366ff));
  }

  setProjection(kind: 'perspective' | 'orthographic'): void {
    const from = this.camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    const to = kind === 'perspective' ? this.persp : this.ortho;
    if (from === to) return;
    to.position.copy(from.position);
    to.quaternion.copy(from.quaternion);
    this.camera = to;
    const target = this.controls.target.clone();
    this.controls.dispose();
    this.controls = new OrbitControls(to, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.copy(target);
    this.updateOrthoFrustum();
  }

  get projection(): 'perspective' | 'orthographic' { return this.camera === this.persp ? 'perspective' : 'orthographic'; }

  setView(view: ViewName): void {
    const dirs: Record<ViewName, [number, number, number]> = {
      front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], top: [0, 1, 0.0001], bottom: [0, -1, 0.0001], iso: [0.9, 0.6, 1.3],
    };
    const d = new THREE.Vector3(...dirs[view]).normalize();
    const extent = Math.max(this.size.x, this.size.y, this.size.z, 0.2);
    const dist = (extent / Math.tan((this.persp.fov * Math.PI) / 360)) * 0.95 + extent * 0.3;
    for (const cam of [this.persp, this.ortho]) {
      cam.position.copy(this.center).addScaledVector(d, dist);
      cam.up.set(0, 1, 0);
      cam.lookAt(this.center);
    }
    if (this.ortho.zoom !== 1) { this.ortho.zoom = 1; this.ortho.updateProjectionMatrix(); }
    this.controls.target.copy(this.center);
    this.controls.update();
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.clearObject();
    this.renderer.dispose();
  }
}

function makeComMarker(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'center-of-mass';
  const mat = new THREE.MeshBasicMaterial({ color: 0xff2d55, depthTest: false, transparent: true });
  const s = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), mat);
  s.renderOrder = 10;
  g.add(s);
  const lm = new THREE.LineBasicMaterial({ color: 0xff2d55, depthTest: false });
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...axis).multiplyScalar(-0.5), new THREE.Vector3(...axis).multiplyScalar(0.5)]);
    const l = new THREE.Line(geo, lm);
    l.renderOrder = 10;
    g.add(l);
  }
  return g;
}
