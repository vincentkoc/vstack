# Backplane for OpenClaw

Control one explicitly selected project from an owner conversation. The native `data/1` adapter targets [Backplane 0.17.3](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/PHONE-DATA.md). It does not run on a status token or bot webhook. No shell, arbitrary RPC, file download, approval or automatic retry is exposed.

## Prepare

1. From this folder run `npm ci`, `npm test`, `npm pack`. This builds a local plugin archive with its native panel; the skill installer does not install plugins. Use a reviewed OpenClaw plugin install flow for the archive. Target: OpenClaw 2026.12.21 feature plugin API and Node 22.16+ with a supported canvas binary. No browser CDN or external rendering service is needed.
2. Use a dedicated test hub or isolated project environment. Verify the HTTPS origin and [pair a dedicated device](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/pairing.md) through the operator. Do not copy login cookies, pairing URLs, another device's credentials or a hub admin token. Pairing is **not project-scoped** on this version. The client checks project membership before each operation, not atomically at the hub. Do not use it where server-enforced project isolation is required.
3. Configure `plugins.entries.openclaw-backplane` in an owner-only environment. Keep the resolved `deviceToken` private. An example with a configured SecretRef provider:

```json
{
  "enabled": true,
  "config": {
    "origin": "https://hub.example.invalid",
    "projectId": "approved-project-id",
    "deviceToken": {"source":"env", "provider":"default", "id":"BACKPLANE_DEVICE_TOKEN"},
    "allowControl": false
  }
}
```

The plugin is disabled by default. `allowControl` gates start, follow-up and interrupt, not local pairing authority. Only enable it after confirming the hub, project, agent permission policy and originating private chat. The tool rejects sandboxed, background and non-owner calls. The read-only panel method requires `operator.admin`. A configured connection is shared by this instance; do not enable it on a shared Gateway where those operators should not see that project. Native UI is trusted plugin code. Revoke the dedicated device in Backplane when decommissioning.

## Work through the agent

Use `/do-backplane` or the `backplane` tool. Request `status` without a thread to list allowed threads; check `projectId`. `start` takes `title` and `text`. Keep the returned `threadId` for `read`, `status`, `followup` (with `text`), `interrupt` or `preview`. Read/status accept `before` for page cursors where applicable. Resolve all pending questions in Backplane. Read after interrupt. On lost replies or reconnects, reconcile first; never blindly replay a write. An idle thread does not prove a successful edit.

For `preview`, choose `kind` of `board`, `schematic`, `3d` or `simulation`. The tool returns an image; `deliver: true` explicitly sends it via the current conversation's delivery service when available. No recipient argument. Use the Backplane panel or an inline result in Control UI. Enter the same thread ID, click **Refresh** or **Go live** for fresh snapshots every five seconds after each completed read. Pause or close to stop. Board layer numbers are native IDs. The projected board mesh rotates in 30° increments; it omits separate component frames and uses approximate depth ordering. Open exported geometry in the [CAD preview](../openclaw-cad-preview) for independent inspection. A latest drawing can change after an edit; verify the revision separately with `/do-kicad`.

For simulation, ask the Backplane agent to call `kicad_sim` with `waves: 120`, then finish with a single JSON block containing the returned `run.waves` or `results[].run.waves`. Use `signalName` to select a reported trace. Transient columns are `x,y`; AC uses `f,db` and a log frequency axis. Only the latest posted assistant result after the last visible request is considered. This is **reported**, not a raw solver stream or measured evidence. Verify units, revision, limits and convergence independently. Never authorize fabrication from these previews.

## Verification boundary

Tests use synthetic frames and mocked project calls. For live qualification, use a disposable project: confirm `status`, start a bounded change, inspect the thread and board, request a waveform, disconnect, read the same ID again and confirm no duplicate turn. Check the same-chat delivery and leave a human decision pending. Missing or oversized geometry and unavailable reports are failures, not green checks. See [transport notes](native/README.md).
