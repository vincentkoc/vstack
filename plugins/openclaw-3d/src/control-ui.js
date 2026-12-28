import { checkFile, extensions } from './input.js';
import plugin from '../index.js';
import './style.css';

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

// The host owns the container, input bytes and signal. Remove only our own DOM.
export function mount(container, { name, bytes, signal }) {
  if (signal.aborted) return () => {};
  const root = element('section');
  root.className = 'oc-model-preview';
  root.setAttribute('aria-label', name);
  const status = element('span', 'Reading geometry…');
  status.setAttribute('role', 'status');
  const view = element('div');
  view.className = 'oc-model-stage';
  root.append(view, status);
  container.append(root);

  const lifetime = new AbortController();
  const dispose = () => {
    signal.removeEventListener('abort', dispose);
    lifetime.abort();
    root.remove();
  };
  signal.addEventListener('abort', dispose, { once: true });
  const fail = (message) => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    status.textContent = message;
    status.setAttribute('role', 'alert');
    view.remove();
  };
  try {
    if (!(bytes instanceof Uint8Array)) throw new Error('Expected file bytes.');
    const ext = checkFile(name, bytes.byteLength);
    import('./model.js').then(({ showModel }) => {
      if (!lifetime.signal.aborted) showModel(view, ext, bytes, lifetime.signal, status, fail);
    }).catch(() => fail('Cannot load the local 3D viewer.'));
  } catch (error) {
    fail(error.message);
  }
  return dispose;
}

function page(container, { signal }) {
  const root = element('section');
  root.className = 'oc-model-page';
  const label = element('label', 'Open model');
  const description = element('span', 'STL · OBJ · STEP · GLB · Local only');
  const picker = element('input');
  picker.type = 'file';
  picker.accept = extensions.map(ext => `.${ext}`).join(',');
  label.append(picker);
  const preview = element('div');
  const bar = element('div');
  bar.append(label, description);
  root.append(bar, preview);
  container.append(root);
  let generation = 0, close;
  const dispose = () => {
    generation++;
    close?.();
    picker.onchange = null;
    root.remove();
    signal.removeEventListener('abort', dispose);
  };
  picker.onchange = async () => {
    const file = picker.files[0];
    if (!file) return;
    picker.value = '';
    const current = ++generation;
    close?.();
    preview.textContent = '';
    description.textContent = file.name;
    description.title = file.name;
    try {
      checkFile(file.name, file.size);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (generation === current) close = mount(preview, { name: file.name, bytes, signal });
    } catch (error) {
      if (generation === current) preview.textContent = error.message;
    }
  };
  if (signal.aborted) dispose();
  else signal.addEventListener('abort', dispose, { once: true });
  return { dispose, focus: () => picker.focus() };
}

// Native ControlUiPlugin export. The file-preview contribution is additive:
// older hosts support the page and navigation without a renderer registry.
export default {
  id: plugin.id,
  activate(host) {
    const remove = [];
    const dispose = () => {
      host.signal.removeEventListener('abort', dispose);
      for (const undo of remove.splice(0).reverse()) undo?.();
    };
    if (host.signal.aborted) return dispose;
    try {
      remove.push(host.ui.registerPage({ id: 'open', label: plugin.name, mount: page }));
      remove.push(host.ui.registerNavigation({ id: 'model', label: plugin.name, page: { id: 'open' } }));
      remove.push(host.ui.registerFilePreviewRenderer?.({ id: 'model', extensions, mount }));
      host.signal.addEventListener('abort', dispose, { once: true });
      return dispose;
    } catch (error) {
      dispose();
      throw error;
    }
  },
};
