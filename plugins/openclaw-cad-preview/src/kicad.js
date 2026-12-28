// A separate document keeps KiCanvas custom elements and global event handlers
// scoped to one drawing. This is a lifecycle boundary, not a security sandbox.
export function showKiCad(view, ext, text, signal, status, fail) {
  const frame = document.createElement('iframe');
  frame.title = ext === 'kicad_pcb' ? 'Circuit board' : 'Schematic';
  const failed = () => fail('KiCanvas could not display this document.');
  const timer = setTimeout(failed, 20_000);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    frame.remove();
  }, { once: true });
  frame.addEventListener('load', () => {
    if (signal.aborted) return;
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    win.addEventListener('unhandledrejection', event => {
      event.preventDefault();
      failed();
    });
    win.addEventListener('error', failed);
    // Do not follow links from drawings, even in response to clicks.
    for (const type of ['click', 'auxclick']) {
      doc.addEventListener(type, event => {
        if (event.composedPath().some(node => node.localName === 'a')) event.preventDefault();
      }, true);
    }
    const script = doc.createElement('script');
    script.type = 'module';
    script.src = new URL('./kicanvas.js', import.meta.url).href;
    script.onerror = failed;
    script.onload = () => {
      if (signal.aborted) return;
      const source = doc.createElement('kicanvas-source');
      source.setAttribute('name', `drawing.${ext}`);
      source.textContent = text;
      const embed = doc.createElement('kicanvas-embed');
      embed.setAttribute('controls', 'full');
      embed.setAttribute('controlslist', 'nodownload nooverlay');
      embed.style.cssText = 'display:block;width:100vw;height:100vh;aspect-ratio:auto';
      embed.append(source);
      const observer = new win.MutationObserver(async () => {
        if (!embed.loaded) return;
        observer.disconnect();
        // The embed's loaded flag means parsed, not yet painted. Wait for
        // the pinned KiCanvas app's viewer before using its board camera.
        try {
          await new Promise(resolve => win.requestAnimationFrame(resolve));
          if (signal.aborted) return;
          const app = embed.shadowRoot.querySelector(ext === 'kicad_pcb' ? 'kc-board-app' : 'kc-schematic-app');
          await app.viewerReady;
          if (signal.aborted) return;
          const viewer = app.viewer;
          await viewer.loaded;
          if (signal.aborted) return;
          clearTimeout(timer);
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
        } catch {
          if (!signal.aborted) failed();
        }
      });
      observer.observe(embed, { attributes: true });
      signal.addEventListener('abort', () => observer.disconnect(), { once: true });
      doc.body.append(embed);
    };
    doc.head.append(script);
  }, { once: true });
  // This markup is constant. Neither the filename nor file data is HTML.
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'"><body style="margin:0;overflow:hidden">`;
  view.append(frame);
}
