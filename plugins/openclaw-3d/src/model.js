import {
  BufferAttribute, BufferGeometry, DirectionalLight, DoubleSide,
  HemisphereLight, Mesh, MeshStandardMaterial, OrthographicCamera,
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
      draw(view, data, ext, signal, status);
    } catch {
      fail('Could not display geometry. Check WebGL 2 and model bounds.');
    }
  };
  const copy = new Uint8Array(bytes);
  worker.postMessage({ ext, bytes: copy }, [copy.buffer]);
}

function draw(view, { meshes, dimensions, low, triangles }, ext, signal, status) {
  const scene = new Scene();
  const material = new MeshStandardMaterial({
    color: 0x4695bd, roughness: 0.58, metalness: 0.18, side: DoubleSide, flatShading: true,
  });
  signal.addEventListener('abort', () => {
    for (const mesh of scene.children) mesh.geometry?.dispose();
    material.dispose();
  }, { once: true });
  const scale = Math.max(...dimensions);
  for (const { positions, indices } of meshes) {
    const geometry = new BufferGeometry();
    // Center before conversion to GPU precision. Unreferenced OBJ/GLB
    // positions outside the measured bounds must not affect the camera.
    const centered = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i++) {
      const axis = i % 3;
      const value = (positions[i] - low[axis] - dimensions[axis] / 2) / scale;
      centered[i] = Math.abs(value) <= 1 ? value : 0;
    }
    geometry.setAttribute('position', new BufferAttribute(centered, 3));
    if (indices) geometry.setIndex(new BufferAttribute(indices, 1));
    scene.add(new Mesh(geometry, material));
  }
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 20);
  // glTF is Y-up. Present CAD models Z-up, without changing their XYZ data.
  const yUp = ext === 'glb';
  if (!yUp) camera.up.set(0, 0, 1);
  const angles = {
    '3D': yUp ? [1, 1, 1.5] : [1, -1.5, 1.25],
    Front: yUp ? [0, 0, 1] : [0, -1, 0],
    Side: [1, 0, 0],
    Top: yUp ? [0, 1, 0.000001] : [0, -0.000001, 1],
  };
  const sun = new DirectionalLight(0xfff9ee, 2.65);
  const rim = new DirectionalLight(0xb7ecff, 2.2);
  sun.position.set(-4, 6, 5);
  rim.position.set(5, 3, -3);
  camera.add(sun, rim);
  scene.add(camera, new HemisphereLight(0xf5faff, 0x96afcf, 1.6));
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  signal.addEventListener('abort', () => {
    renderer.dispose();
    renderer.forceContextLoss();
  }, { once: true });
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '3D model. Arrow keys orbit, plus and minus zoom, Home fits, W toggles wireframe.');
  view.append(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = 0.1;
  controls.maxZoom = 32;
  let preset = '3D';
  const direction = new Vector3();
  function render() {
    direction.copy(camera.position).sub(controls.target).normalize();
    const selected = preset && direction.dot(new Vector3(...angles[preset]).normalize()) > 0.999999 ? preset : '';
    for (const button of presets.children) button.setAttribute('aria-pressed', String(button.textContent === selected));
    renderer.render(scene, camera);
  }
  function fit(angle) {
    if (angle) {
      preset = angle;
      camera.position.set(...angles[angle]).setLength(4);
    } else camera.position.sub(controls.target);
    controls.target.set(0, 0, 0);
    controls.update();
    camera.updateMatrixWorld();
    // Fit the projected silhouette, not its enclosing sphere. A flat gear
    // should fill the stage just as well as a cube, even in a narrow panel.
    let extent = 0;
    const point = new Vector3();
    for (const mesh of scene.children) {
      if (!mesh.isMesh) continue;
      const { attributes, index } = mesh.geometry;
      const count = index?.count ?? attributes.position.count;
      for (let i = 0; i < count; i++) {
        point.fromBufferAttribute(attributes.position, index ? index.getX(i) : i).applyMatrix4(camera.matrixWorldInverse);
        extent = Math.max(extent, Math.abs(point.x) / camera.right, Math.abs(point.y) / camera.top);
      }
    }
    camera.zoom = Math.min(controls.maxZoom, 0.84 / extent);
    camera.updateProjectionMatrix();
    render();
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (signal.aborted || !w || !h) return;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2, 4096 / Math.max(w, h)));
    renderer.setSize(w, h, false);
    camera.right = w / Math.min(w, h);
    camera.left = -camera.right;
    camera.top = h / Math.min(w, h);
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    fit();
  }
  const observer = new ResizeObserver(resize);
  signal.addEventListener('abort', () => {
    observer.disconnect();
    controls.removeEventListener('change', render);
    controls.dispose();
  }, { once: true });
  function group(label) {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    return group;
  }
  function button(group, label, action, title = label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', () => action(), { signal });
    group.append(button);
    return button;
  }
  const presets = group('Camera view');
  for (const angle of Object.keys(angles)) button(presets, angle, () => fit(angle));
  const tools = group('Model controls');
  const zoomIn = () => controls.dollyIn(0.8), zoomOut = () => controls.dollyOut(0.8);
  const toggleWire = () => {
    material.wireframe = !material.wireframe;
    wire.setAttribute('aria-pressed', String(material.wireframe));
    render();
  };
  const wire = button(tools, 'Wireframe', toggleWire);
  wire.setAttribute('aria-pressed', 'false');
  button(tools, '−', zoomOut, 'Zoom out');
  button(tools, 'Fit', fit);
  button(tools, '+', zoomIn, 'Zoom in');
  const keys = new Map([
    ['ArrowLeft', () => controls.rotateLeft(0.15)], ['ArrowRight', () => controls.rotateLeft(-0.15)],
    ['ArrowUp', () => controls.rotateUp(-0.15)], ['ArrowDown', () => controls.rotateUp(0.15)],
    ['+', zoomIn], ['=', zoomIn], ['-', zoomOut], ['Home', () => fit()], ['w', toggleWire],
  ]);
  canvas.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || !keys.has(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    keys.get(event.key)();
  }, { signal });
  const hint = document.createElement('span');
  hint.textContent = 'Drag to orbit · Scroll or pinch to zoom';
  const footer = document.createElement('div');
  footer.append(hint, tools);
  view.prepend(presets);
  view.append(footer);
  const size = document.createElement('strong');
  size.textContent = dimensions.map((v, i) => `${'XYZ'[i]} ${Number(v.toPrecision(6))}`).join(' × ');
  const units = ext === 'glb' ? 'm' : ext === 'obj' || ext === 'stl' ? 'Model units · Scale unspecified' : 'mm';
  if (units.length <= 2) size.append(` ${units}`);
  const stats = document.createElement('span');
  stats.textContent = `${ext.toUpperCase()} · ${triangles.toLocaleString()} triangles`;
  if (units.length > 2) stats.prepend(`${units} · `);
  status.replaceChildren(size, stats);
  camera.position.set(...angles[preset]).setLength(4);
  controls.update();
  controls.addEventListener('change', render);
  resize();
  observer.observe(canvas);
}
