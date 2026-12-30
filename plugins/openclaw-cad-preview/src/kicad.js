// Prefer a separate iframe document to keep KiCanvas custom elements and global
// listeners scoped to one drawing; fall back to same-document module import if
// a browser blocks srcdoc subresource cookies or CSP 'self' resolution.
function safeOrigin() {
  try {
    return /^https?:\/\/[^;\s'"<>]+$/i.test(location.origin) ? location.origin : '';
  } catch {
    return '';
  }
}

function attachEmbed({ doc, win, hostNode, ext, text, signal, status, onReady, onFail }) {
  for (const type of ['click', 'auxclick']) {
    hostNode.addEventListener(type, event => {
      if (event.composedPath().some(node => node.localName === 'a')) event.preventDefault();
    }, { capture: true, signal });
  }
  const source = doc.createElement('kicanvas-source');
  source.setAttribute('name', `drawing.${ext}`);
  source.textContent = text;
  const embed = doc.createElement('kicanvas-embed');
  embed.setAttribute('controls', 'full');
  embed.setAttribute('controlslist', 'nodownload nooverlay');
  embed.style.cssText = 'display:block;width:100%;height:100%;aspect-ratio:auto';
  embed.append(source);
  let handled = false;
  const finish = async () => {
    if (handled || !embed.loaded || signal.aborted) return;
    handled = true;
    observer.disconnect();
    // The embed's loaded flag means parsed, not yet painted. Wait for
    // the pinned KiCanvas app's viewer before using its board camera.
    try {
      await new Promise(resolve => win.requestAnimationFrame(resolve));
      if (signal.aborted) return;
      const app = embed.shadowRoot?.querySelector(ext === 'kicad_pcb' ? 'kc-board-app' : 'kc-schematic-app');
      if (!app) throw new Error('viewer element missing');
      await app.viewerReady;
      if (signal.aborted) return;
      const viewer = app.viewer;
      await viewer.loaded;
      if (signal.aborted) return;
      onReady();
      status.textContent = 'Drag to pan · Scroll or pinch to zoom';
      if (ext === 'kicad_pcb') {
        const box = viewer.layers.by_name('Edge.Cuts')?.bbox;
        if (box?.w > 0 && box.h > 0 && Number.isFinite(box.w + box.h)) {
          const fit = () => {
            viewer.zoom_to_board();
            viewer.draw();
          };
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'Fit board';
          button.addEventListener('click', fit, { signal });
          status.append(button);
          fit();
        }
      }
    } catch (error) {
      if (!signal.aborted) onFail(error?.message || 'viewer init failed');
    }
  };
  const observer = new win.MutationObserver(() => void finish());
  observer.observe(embed, { attributes: true });
  signal.addEventListener('abort', () => {
    observer.disconnect();
    embed.remove();
  }, { once: true });
  hostNode.append(embed);
  void finish();
}

export function showKiCad(view, ext, text, signal, status, fail) {
  const kicanvasUrl = new URL('./kicanvas.js', import.meta.url).href;
  let done = false;
  let fellBack = false;
  const onReady = () => {
    done = true;
    clearTimeout(timer);
  };
  const failed = (reason = '') => {
    if (done || signal.aborted) return;
    done = true;
    clearTimeout(timer);
    if (reason) console.warn('[cad-preview]', reason);
    fail('KiCanvas could not display this document.');
  };
  const timer = setTimeout(() => failed('timeout'), 20_000);
  signal.addEventListener('abort', () => {
    done = true;
    clearTimeout(timer);
  }, { once: true });

  const frame = document.createElement('iframe');
  frame.title = ext === 'kicad_pcb' ? 'Circuit board' : 'Schematic';
  signal.addEventListener('abort', () => frame.remove(), { once: true });

  const fallbackToHost = async (reason) => {
    if (done || fellBack || signal.aborted) return;
    fellBack = true;
    frame.remove();
    try {
      await import(/* @vite-ignore */ kicanvasUrl);
      if (done || signal.aborted) return;
      attachEmbed({
        doc: document,
        win: window,
        hostNode: view,
        ext,
        text,
        signal,
        status,
        onReady,
        onFail: (err) => failed(`fallback (${reason}): ${err}`),
      });
    } catch (error) {
      failed(`fallback (${reason}): ${error?.message || 'module import failed'}`);
    }
  };

  frame.addEventListener('load', () => {
    if (done || fellBack || signal.aborted) return;
    let doc, win;
    try {
      doc = frame.contentDocument;
      win = frame.contentWindow;
      if (!doc || !win) throw new Error('iframe document unavailable');
    } catch (error) {
      void fallbackToHost(error?.message || 'iframe access denied');
      return;
    }
    win.addEventListener('unhandledrejection', event => {
      event.preventDefault();
      if (!fellBack) void fallbackToHost(event.reason?.message || 'iframe unhandled rejection');
      else failed(event.reason?.message || 'unhandled rejection');
    });
    win.addEventListener('error', event => {
      if (!fellBack) void fallbackToHost(event?.message || 'iframe script error');
      else failed(event?.message || 'script error');
    });
    const script = doc.createElement('script');
    script.type = 'module';
    script.src = kicanvasUrl;
    script.onerror = () => void fallbackToHost('srcdoc script load failed');
    script.onload = () => {
      if (done || fellBack || signal.aborted) return;
      if (!win.customElements?.get('kicanvas-embed')) {
        void fallbackToHost('kicanvas custom element not registered');
        return;
      }
      attachEmbed({
        doc,
        win,
        hostNode: doc.body,
        ext,
        text,
        signal,
        status,
        onReady,
        onFail: failed,
      });
    };
    doc.head.append(script);
  }, { once: true });

  const origin = safeOrigin();
  const scriptSrc = origin ? `'self' ${origin}` : `'self'`;
  const fontSrc = origin ? `'self' ${origin} data: blob:` : `'self' data: blob:`;
  // This markup is constant except for the validated same-origin URL. Neither filename nor file data is HTML.
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; font-src ${fontSrc}; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"><body style="margin:0;overflow:hidden;width:100vw;height:100vh">`;
  view.append(frame);
}
