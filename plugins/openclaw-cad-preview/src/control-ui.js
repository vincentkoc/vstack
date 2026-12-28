import { checkFile, extensions, kicadText } from './input.js';
import { showKiCad } from './kicad.js';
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
  root.className = 'cad-preview';
  const title = element('strong', name);
  const status = element('span', 'Reading geometry…');
  status.setAttribute('role', 'status');
  const bar = element('header');
  bar.append(title, status);
  const view = element('div');
  view.className = 'cad-stage';
  root.append(bar, view);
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
    if (ext.startsWith('kicad_')) {
      showKiCad(view, ext, kicadText(bytes, ext), lifetime.signal, status, fail);
    } else {
      import('./model.js').then(({ showModel }) => {
        if (!lifetime.signal.aborted) showModel(view, ext, bytes, lifetime.signal, status, fail);
      }).catch(() => fail('Cannot load the local 3D viewer.'));
    }
  } catch (error) {
    fail(error.message);
  }
  return dispose;
}

function page(container, { signal }) {
  const root = element('section');
  root.className = 'cad-page';
  const label = element('label', 'Open a local design ');
  const picker = element('input');
  picker.type = 'file';
  picker.accept = extensions.map(ext => `.${ext}`).join(',');
  label.append(picker);
  const preview = element('div');
  preview.setAttribute('aria-live', 'polite');
  root.append(label, element('p', 'KiCad PCB or schematic · STEP · STL · GLB. Files stay in this browser.'), preview);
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
  id: 'cad-preview',
  activate(host) {
    const remove = [];
    const dispose = () => {
      host.signal.removeEventListener('abort', dispose);
      for (const undo of remove.splice(0).reverse()) undo?.();
    };
    if (host.signal.aborted) return dispose;
    try {
      remove.push(host.ui.registerPage({ id: 'open', label: 'CAD preview', mount: page }));
      remove.push(host.ui.registerNavigation({ id: 'cad', label: 'CAD preview', page: { id: 'open' } }));
      remove.push(host.ui.registerFilePreviewRenderer?.({ id: 'cad', extensions, mount }));
      host.signal.addEventListener('abort', dispose, { once: true });
      return dispose;
    } catch (error) {
      dispose();
      throw error;
    }
  },
};
