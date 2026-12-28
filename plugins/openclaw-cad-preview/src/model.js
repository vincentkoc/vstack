import {
  Box3, BufferAttribute, BufferGeometry, DirectionalLight, DoubleSide,
  Group, HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera,
  Scene, Vector3, WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function showModel(view, ext, bytes, signal, status, fail) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const timeout = setTimeout(() => fail('Model took more than 30 seconds to load.'), 30_000);
  function stop() {
    clearTimeout(timeout);
    worker.terminate();
  }
  signal.addEventListener('abort', stop, { once: true });
  worker.onerror = () => fail('Could not start the local geometry worker.');
  worker.onmessage = ({ data }) => {
    stop();
    if (signal.aborted) return;
    if (!data) return fail('Invalid, unsupported or too complex model.');
    try {
      draw(view, data.meshes, signal);
      status.textContent = `${data.triangles.toLocaleString()} triangles · Drag to orbit · Scroll to zoom`;
    } catch {
      fail('Could not display geometry. Check WebGL 2 and model bounds.');
    }
  };
  const copy = new Uint8Array(bytes);
  worker.postMessage({ ext, bytes: copy }, [copy.buffer]);
}

function draw(view, meshes, signal) {
  const scene = new Scene();
  const group = new Group();
  const material = new MeshStandardMaterial({ color: 0x7bcad8, side: DoubleSide, flatShading: true });
  signal.addEventListener('abort', () => {
    for (const mesh of group.children) mesh.geometry.dispose();
    material.dispose();
  }, { once: true });
  for (const { positions, indices } of meshes) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    if (indices) geometry.setIndex(new BufferAttribute(indices, 1));
    group.add(new Mesh(geometry, material));
  }
  const bounds = new Box3().setFromObject(group);
  const scale = bounds.getSize(new Vector3()).length();
  if (scale < 1e-10) throw new Error('Empty bounds');
  group.scale.setScalar(2 / scale);
  group.position.copy(bounds.getCenter(new Vector3())).multiplyScalar(-2 / scale);
  const sun = new DirectionalLight(0xffffff, 2.6);
  sun.position.set(3, 5, 6);
  scene.add(group, sun, new HemisphereLight(0xf5faff, 0x7090ac, 1.7));
  const camera = new PerspectiveCamera(38, 1, 0.001, 1000);
  const renderer = new WebGLRenderer({ antialias: true });
  signal.addEventListener('abort', () => {
    renderer.dispose();
    renderer.forceContextLoss();
  }, { once: true });
  renderer.setClearColor(0x101924);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', 'Interactive 3D model');
  view.append(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.02;
  controls.maxDistance = 250;
  const render = () => renderer.render(scene, camera);
  function fit() {
    const distance = 3.4 / Math.min(camera.aspect, 1);
    camera.position.set(1, 0.8, 1.8).setLength(distance);
    controls.target.set(0, 0, 0);
    controls.update();
    render();
  }
  function resize() {
    const w = view.clientWidth, h = view.clientHeight;
    if (signal.aborted || !w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    fit();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(view);
  controls.addEventListener('change', render);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    controls.removeEventListener('change', render);
    controls.dispose();
  }, { once: true });
  const tools = document.createElement('aside');
  function button(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', action, { signal });
    tools.append(button);
    return button;
  }
  button('Fit', fit);
  const wire = button('Wireframe', () => {
    material.wireframe = !material.wireframe;
    wire.setAttribute('aria-pressed', String(material.wireframe));
    render();
  });
  wire.setAttribute('aria-pressed', 'false');
  view.append(tools);
  resize();
}
