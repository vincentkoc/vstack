# Backplane for OpenClaw

Inspect approved projects and control a selected thread from an owner conversation. The chat does not need a repository. The native `data/1` adapter targets [Backplane 0.17.3](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/PHONE-DATA.md). It does not run on a status token or bot webhook. No shell, arbitrary RPC, file download, approval or automatic retry is exposed.

## Prepare

1. From this folder run `npm ci`, `npm test`, `npm pack`. This builds a local plugin archive with its native panel; the skill installer does not install plugins. Use a reviewed OpenClaw plugin install flow for the archive. Target: OpenClaw 2026.12.21 feature plugin API and Node 22.16+ with a supported canvas binary. No browser CDN or external rendering service is needed.
2. Use a dedicated test hub or isolated project environment. Verify the HTTPS origin and [pair a dedicated device](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/pairing.md) through the operator. Do not copy login cookies, pairing URLs, another device's credentials or a hub admin token. Pairing is **not project-scoped** on this version. The client checks project membership before each operation, not atomically at the hub. Do not use it where server-enforced project isolation is required.
3. Configure `plugins.entries.openclaw-backplane` in an owner-only environment. Keep the resolved `deviceToken` private. An example with a configured SecretRef provider:

```json
{
  "enabled": true,
  "config": {
    "origin": "https://hub.example.invalid",
    "projects": [
      {"projectId": "approved-id-a", "name": "Sensor board"},
      {"projectId": "approved-id-b", "name": "Power supply"}
    ],
    "deviceToken": {"source":"env", "provider":"default", "id":"BACKPLANE_DEVICE_TOKEN"},
    "allowControl": false
  }
}
```

The plugin and writes are disabled by default. `projects` is the complete local allowlist for this HTTPS origin. Supply each exact local project ID once and a display name. This does not enumerate the hub. Existing single-project configurations can keep `"projectId": "approved-id-a"` **instead of** `projects`; the two forms cannot be combined.

- For an allowlist, start, follow-up and interrupt require `"allowControl": true` **both** at the config level and on the individual project. With legacy `projectId`, the existing top-level switch still applies. Enable only after confirming the hub, project, agent permission policy and originating private chat.
- The tool rejects sandboxed, background and non-owner calls. All panel methods are read-only and require `operator.admin`. The allowlist and paired device are shared by this instance, **not** private per-chat ACLs. Only enable it where all those operators may see every listed project. Native UI is trusted plugin code. Revoke the dedicated device in Backplane when decommissioning.

## Inspect in Control UI

Open **Backplane** in a chat, choose the project and thread by name, then select **PCB**, **Schematic**, **3D** or **Simulation**. The selectors show IDs to distinguish duplicates; no copying is needed. Use **Load older threads** to browse more. A project change clears the thread, plot, layer and live mode. Hiding the panel or switching sessions clears the selection. Each mounted panel is independent; selecting a board does not silently retarget tool calls.

**Refresh** reads once; **Go live** requests a snapshot five seconds after each completed read. Pause or close to stop. In an inline result, refresh reads the latest data for that result’s project and thread, not a frozen historical capture. For an old result without a project ID, choose the target again in the panel.

## Work through the agent

Use `/do-backplane` or the `backplane` tool. `{"action":"projects"}` returns the configured `projectId`, `name` and effective `allowControl` for each choice. Ask when names are ambiguous. Use `{"action":"status","projectId":"approved-id-a"}` to list titles and IDs. Pass the exact `projectId` on every action after discovery (optional only with one configured project). Keep the selected pair in this conversation; no global default, working directory or previous chat is consulted. `start` takes `title` and `text`. Keep the returned `threadId` for `read`, `status`, `followup` (with `text`), `interrupt` or `preview`. Read/status accept `before` for page cursors where applicable. Resolve all pending questions in Backplane. Read after interrupt. On lost replies or reconnects, reconcile first; never blindly replay a write. An idle thread does not prove a successful edit.

For `preview`, choose `kind` of `board`, `schematic`, `3d` or `simulation`. The tool returns an image; `deliver: true` explicitly sends it via the current conversation's delivery service when available. No recipient argument. Board layer numbers are native IDs. The projected board mesh rotates in 30° increments; it checks depth per pixel and omits separate component frames. Dense overlapping meshes may exceed the preview work limit. Open exported geometry in the [3D viewer](../openclaw-3d) for independent inspection. A latest drawing can change after an edit; verify the revision separately with `/do-kicad`.

For simulation, ask the Backplane agent to call `kicad_sim` with `waves: 120`, then finish with a single JSON block containing the returned `run.waves` or `results[].run.waves`. Use `signalName` to select a reported trace. Transient columns are `x,y`; AC uses `f,db` and a log frequency axis. Only the latest posted assistant result after the last visible request is considered. This is **reported**, not a raw solver stream or measured evidence. Verify units, revision, limits and convergence independently. Never authorize fabrication from these previews.

## Verification boundary

Tests use synthetic frames and mocked project calls. With Playwright Chromium installed (`CAD_CHROMIUM` can point to a local executable), `npm run test:browser` exercises the built panel and real read handlers across concurrent chat fixtures, including same-name targets, delayed frames, theme and width changes, and cleanup. Set `PREVIEW_SHOTS` to an existing directory for screenshots. For live qualification, use a disposable project: confirm `status`, start a bounded change, inspect the thread and board, request a waveform, disconnect, read the same ID again and confirm no duplicate turn. Check the same-chat delivery and leave a human decision pending. Missing or oversized geometry and unavailable reports are failures, not green checks. See [transport notes](native/README.md).
