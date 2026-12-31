import { checkFile, extensions } from './input.js';
import plugin from '../index.js';
import './style.css';

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

// The host owns the container, input bytes and signal. Remove only our own DOM.
export function mount(container, { name, bytes, signal, reportError }) {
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
    if (signal.aborted) return;
    if (reportError) {
      reportError(new Error(message));
      return;
    }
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

// Native ControlUiPlugin export (file preview renderer only; no sidebar page).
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
      remove.push(host.ui.registerFilePreviewRenderer?.({ id: 'model', extensions, mount }));
      host.signal.addEventListener('abort', dispose, { once: true });
      return dispose;
    } catch (error) {
      dispose();
      throw error;
    }
  },
};
