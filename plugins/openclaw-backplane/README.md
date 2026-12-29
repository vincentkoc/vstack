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

Open **Backplane** in a chat, choose the project and thread by name, then select **PCB**, **Schematic**, **3D**, **Simulation** or **Originals**. The selectors show IDs to distinguish duplicates; no copying is needed. Use **Load older threads** to browse more. A project change clears the thread, plot, layer and live mode. Hiding the panel or switching sessions clears the selection. Each mounted panel is independent; selecting a board does not silently retarget tool calls.

**Refresh** reads once; **Go live** requests a snapshot five seconds after each completed read. Pause or close to stop. In a generated inline result, refresh reads the latest data for that result’s project and thread, not a frozen historical capture. For an old result without a project ID, choose the target again in the panel.

## Work through the agent

Use `/do-backplane` or the `backplane` tool. `{"action":"projects"}` returns the configured `projectId`, `name` and effective `allowControl` for each choice. Ask when names are ambiguous. Use `{"action":"status","projectId":"approved-id-a"}` to list titles and IDs. Pass the exact `projectId` on every action after discovery (optional only with one configured project). Keep the selected pair in this conversation; no global default, working directory or previous chat is consulted. `start` takes `title` and `text`. Keep the returned `threadId` for `read`, `status`, `followup` (with `text`), `interrupt` or `preview`. Read/status accept `before` for page cursors where applicable. Resolve all pending questions in Backplane. Read after interrupt. On lost replies or reconnects, reconcile first; never blindly replay a write. An idle thread does not prove a successful edit.

### Original images vs. live views

Prefer **Originals** for a posted result. Use `read` to get the latest assistant entry’s `id` and `imageCount`, then request e.g. `{"action":"preview","kind":"original","threadId":"t1","projectId":"approved-id-a","entryId":"e1","imageIndex":0}`. The index is zero-based. The returned image is the hub’s `message.image` snapshot checked against its SHA-256, not an export of whatever file is open now. No arbitrary paths or fallback to older replies. Only PNG snapshots up to 8 MiB are supported. Originals are pinned while paging. If a new reply arrives, select Originals again to load it. An inline original fails closed when the reply changes. **Fit** and **1:1** change only display size. Use document delivery where available to avoid downstream photo compression.

For a live viewer or numeric result choose `kind` of `board`, `schematic`, `3d` or `simulation`. These are local renders, not pixel-identical Backplane screenshots. The viewer can show a different file or revision than a posted image. The 3D view collects streamed component batches; a board-only feed is labelled as such. The UI follows light/dark appearance and tool calls can specify `theme`. The tool returns an image; `deliver: true` explicitly sends it via the current conversation's delivery service when available. No recipient argument. Board layer numbers are native IDs. The projected board mesh rotates in 30° increments; it checks depth per pixel and includes the component batches the hub supplies. Dense overlapping meshes may exceed the preview work limit. Open exported geometry in the [3D viewer](../openclaw-3d) for independent inspection. A latest drawing can change after an edit; verify the revision separately with `/do-kicad`.

For simulation, ask the Backplane agent to call `kicad_sim` with `waves: 120`, then finish with a single JSON block containing the returned `run.waves` or `results[].run.waves`. Use `signalName` to select a reported trace. Transient columns are `x,y`; AC uses `f,db` and a log frequency axis. Only the latest posted assistant result after the last visible request is considered. This is **reported**, not a raw solver stream or measured evidence. Verify units, revision, limits and convergence independently. Never authorize fabrication from these previews.

## Manage a job from chat

OpenClaw keeps the goal and the acceptance criteria; Backplane runs a normal thread. There is no Backplane `/goal` command, scheduler or automatic continuation. For example:

> Start a job called `filter`. Change only C1 on the test copy. Compare 100 and 220 nF. Stop when we have the schematic diff, both curves and measured cutoffs. At most three instructions.
>
> Show progress. Try 150 nF instead of 220 nF, keep the baseline and use the same thread. Pause. Resume with a plot only.

Tool calls for a single configured project (otherwise include `projectId` each time):

```json
{"action":"job_start","jobId":"filter","title":"RC filter","goal":"Compare 100 and 220 nF on the test copy","doneWhen":"C1-only diff, both AC traces and measured cutoffs","text":"Run the baseline first. Do not edit anything except C1.","maxTurns":3}
```

`jobs` lists this chat's records for the selected project. `job_status` takes `jobId` and returns the saved objective, turn count, revision, latest thread entries when bound and suggested next check. For **every** change after creation use its current `revision`, not an old value from chat. Example if the revision is 2:

```json
{"action":"steer","jobId":"filter","revision":2,"goal":"Compare 100 and 150 nF on the test copy","text":"Keep the baseline. Use 150 nF instead of 220 nF."}
```

- `job_attach` records an existing `threadId`, `goal`, `doneWhen`, `jobId` and optional `maxTurns` without sending. Check the actual thread before adopting it. The first steer includes the brief. If resuming after a pause before the first steer, include the brief explicitly.
- `steer` sends one `text` on the bound thread, even during work. Depending on the provider this can redirect or restart the running turn. `pause` requests an interrupt if working. Check `job_status` for a quiet thread before `resume` with new `text`. No rollback. Both send actions can replace `goal` or `doneWhen` on acknowledgment. Resolve human decisions only in Backplane.
- Inspect the actual artifacts with `preview` using the job's `threadId` and verify their revision separately. `finish` records your `evidence` locally on an idle thread; it does not verify engineering claims or approve anything. An idle thread alone is not a successful job.
- After uncertain delivery, inspect the original project and thread. Never replay. Only after at least 60 seconds and identifying the original thread, `reconcile` with `evidence` and its `threadId` if missing. This clears uncertainty locally into a paused job, **not** a remote interrupt. If `proposed` is present, set `acceptProposal` to true only if the original thread confirms that goal change, or false to retain the old goal. Confirm the remote state before resuming.

Job records persist in `openclaw-backplane/jobs.sqlite` under the Gateway state directory, partitioned by agent, conversation key, origin and project. Keep secrets out of goals, criteria and evidence. An open job blocks another attachment and direct follow-up or interrupt in this Gateway state directory. Finish releases the binding. The fixed budget (default 6, range 1–50) counts job start, steer and resume attempts including uncertain sends, not time, tokens, internal agent actions or other clients. Do not mix direct thread writes with job control. This is interactive supervision, not a hard spending cap or a server lock.

## Verification boundary

Tests use synthetic frames and mocked project calls. With Playwright Chromium installed (`CAD_CHROMIUM` can point to a local executable), `npm run test:browser` exercises the built panel and real read handlers across concurrent chat fixtures, including same-name targets, delayed frames, theme and width changes, and cleanup. Set `PREVIEW_SHOTS` to an existing directory for screenshots. For live qualification, use a disposable project: confirm `status`, start a bounded change, inspect the thread and board, request a waveform, disconnect, read the same ID again and confirm no duplicate turn. Check the same-chat delivery and leave a human decision pending. Missing or oversized geometry and unavailable reports are failures, not green checks. See [transport notes](native/README.md).
