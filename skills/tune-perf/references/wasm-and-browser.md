# WebAssembly and Browser Runtime Performance

Use this reference when the bottleneck is WebAssembly binary size, cold or warm module startup, worker RPC overhead, dense DOM rendering, or frame-loop idle cost.

## 1. Audit WASM size before changing compiler flags

Do not guess which crate or pass inflated a `.wasm` binary. Measure both raw and compressed (`brotli -q 11`) wire bytes alongside the unstripped compiler artifact.

- **If `twiggy` is unavailable**, parse the binary directly with a short Python script using LEB128 decoding:
  - Sum section sizes (`type`, `import`, `func`, `table`, `mem`, `global`, `export`, `elem`, `datacount`, `code`, `data`, `custom`).
  - Read the unstripped artifact's `name` custom section (subsection `1`) to map function indices to mangled symbol names, then rank the largest functions and group totals by crate/module prefix.
  - Scan the `data` section for printable runs (panic strings, `.rs` source paths, `unwrap()`/`index out of bounds` messages, and embedded tables).
- **Check transitive bloat before cutting features**:
  - Giant enum `Debug`/`Display` implementations pulled in by a single `{:?}` format or validator error message.
  - Repeated monomorphizations of wide instruction/operator visitors (for example SIMD or atomics extensions) — inspect whether they are needed in the default browser build or belong behind an opt-in feature or lazy secondary `.wasm` module.
  - Heavy demanglers or optional format parsers reachable from a single helper. Gate them cleanly behind Cargo features rather than silently removing native capabilities.
  - Fallback diagnostic parsers executed *before* checking whether the fast path returned `Ok`, dragging cold error-formatting code into both the hot path and the WASM link graph. On `wasm32`, guard heavy fallback decoders with `#[cfg(not(target_arch = "wasm32"))]` when cheap magic checks suffice.
  - Giant `match`/router dispatchers that inline response-envelope serialization (`json!({...})`, status mapping, body parsing) into dozens of arms. Mark shared envelope and decode helpers `#[inline(never)]`.

## 2. Compiler, `wasm-opt`, and compressed wire budgets

- Baseline Rust WASM release profile:
  - `opt-level = "z"`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "debuginfo"`.
- Baseline `wasm-opt` pass (match enabled target features to `rustc` `target-feature` flags):
  - `-Oz --converge --low-memory-unused --vacuum --dce --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --strip-debug --strip-producers --strip-dwarf` (plus `--enable-simd` when targeting SIMD).
- **Measure every extra pass against compressed wire size**:
  - Aggressive passes such as `--gufa` and `--merge-similar-functions` can *increase* both raw WASM bytes and `brotli -q 11` wire size. Always keep flags only when compressed bytes actually shrink.
- **Lock in a `brotli -q 11` byte budget gate** inside the build script / CI so transitive dependency creep fails immediately instead of silently eroding load time.
- **Pre-compress static text and `.wasm` assets** as `.br` and `.gz`, serve with `Vary: Accept-Encoding` and strong `ETag` revalidation.
- **Secure-context cliff**: Service Workers, Cache API persistence, and `crossOriginIsolated` (`SharedArrayBuffer` / worker threads) require HTTPS (or `localhost`). Plain HTTP silently disables them, making HTTPS (for example via Tailscale Serve) a top real-world repeat-load win.

## 3. Client-side `WebAssembly.Module` caching and worker RPC

- **Stamp a content-hash build ID** into the worker script at pack time so cache keys automatically invalidate on every build and stale entries are evicted.
- **Layer compilation caching cleanly across browser engines**:
  1. **IndexedDB `WebAssembly.Module` cache** keyed by build ID: instant warm start in engines that support structured cloning of `WebAssembly.Module` (e.g. Firefox/Safari). Always wrap `put()` in `try/catch` because Chromium throws `DataCloneError` for `WebAssembly.Module` in IndexedDB.
  2. **Cache API (`caches.open`)** gated on `self.isSecureContext`: store the raw `.wasm` `Response` keyed by `?v=<buildId>` so Chromium can persist V8 compiled bytecode caching, and delete stale cache keys.
  3. **`WebAssembly.compileStreaming(fetch(...))`**: overlap WASM compilation with network transfer instead of buffering the entire binary first.
  4. **Default `init()` fallback** if streaming or caching fails.
- **Record `initMs` and `cacheHit`** (`"idb-module"`, `"cache-api"`, `"network-stream"`, `"default-init"`) on a stats object so cold vs. warm runs are never conflated.
- **Keep worker RPC light**:
  - Transfer binary buffers zero-copy (`postMessage(msg, [buffer])`).
  - Avoid unnecessary shallow copies/spreads on hot JSON replies (`parsed.ms = elapsed; postMessage({ id, ok: true, result: parsed })` instead of `{ ...parsed, ms }`).
  - Remember `JSON.stringify` → UTF-16 string → `JSON.parse` → structured clone overhead on large lists; trim unused fields or paginate before adding complexity.

## 4. Browser DOM, rendering, and frame-loop hot paths

- **Off-screen layout/paint skipping**: add `content-visibility: auto` paired with a matching `contain-intrinsic-size: auto <height>` on dense repeating rows (sidebar list items, code lines, disassembly rows, table rows). Verify horizontal scrolling and `scrollIntoView` still behave cleanly.
- **Replace full-DOM highlight sweeps with a cached index**:
  - Repeated `document.querySelectorAll(...)` scans over thousands of rows on every hover or click stall interaction.
  - Cache a lazy `hlIndex` holding pre-parsed numeric ranges, element references, parent node references, and `Map<symbol, Element[]>` for `O(1)` occurrence lookups; invalidate it on pane/window re-render.
  - Track currently highlighted elements in `hlPainted` arrays so clearing previous state is `O(K)` (typically a handful of nodes) instead of `O(N)`.
  - **Critical gotcha — seed initial state before clearing**: if the initial DOM render already marks a row active/synced/matched before `ensureHlIndex()` first runs, `clearPainted()` will miss it and leave the initial row permanently stuck highlighted. Always call `ensureHlIndex()` *before* `clearPainted()`, and seed `hlPainted` from any pre-existing highlight classes when rebuilding the index.
  - Guard `sample.el.isConnected` before reusing a cached index so detached nodes are never retained after partial re-renders.
- **Truly pause hidden `requestAnimationFrame` loops**:
  - Returning early on `document.hidden` *after* calling `requestAnimationFrame(step)` still wakes the callback every frame. Stop scheduling when `document.hidden` (`raf = 0; return;`) and restart on `visibilitychange` when `!document.hidden && active && !raf`.

## 5. Verification checklist

- Compare raw, `gzip -9`, and `brotli -q 11` wire sizes before and after (both WASM and total static bundle).
- Verify cold vs. warm `initMs` and `cacheHit` across a reload in headless Chromium with zero console or page errors.
- Assert `getComputedStyle(row).contentVisibility === "auto"` on each virtualized row selector.
- Assert single-active-row transitions across at least two clicks *after* initial render (catches unseeded painted-set bugs).
- Check `scrollIntoView` and match-stepper navigation (`Enter` / `Shift+Enter` / `Escape`) with `isConnected` guards before scrolling newly created rows.
