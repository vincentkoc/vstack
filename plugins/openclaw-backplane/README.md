# Backplane for OpenClaw

Inspect approved projects and control a selected thread from an owner conversation. The chat does not need a repository. The native `data/1` adapter targets [Backplane 0.17.3](https://github.com/BackplaneWorks/Backplane/blob/v0.17.3/docs/PHONE-DATA.md). It does not run on a status token or bot webhook. No shell, arbitrary RPC, file download, approval or automatic retry is exposed.

## Install

```sh
openclaw plugins install clawhub:@vincentkoc/openclaw-backplane
# or from npm:
openclaw plugins install npm:@vincentkoc/openclaw-backplane
```

You can also install a release `.tgz` from [vstack releases](https://github.com/vincentkoc/vstack/releases).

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

Open **Backplane** from the Control UI sidebar (full workspace page) or inside a chat side-panel, choose the project and thread by name, then select **PCB**, **Schematic**, **3D**, **Simulation**, **Originals** or **Diff**. The full workspace page also shows a compact read-only status strip (access mode, hub version, active accounts, git branch, active supervisor watches and pending approval alerts). The selectors show IDs to distinguish duplicates; no copying is needed. Use **Load older threads** to browse more. A project change clears the thread, plot, layer and live mode. In the chat panel, hiding the panel or switching sessions clears the selection. Each mounted surface is independent; selecting a board does not silently retarget tool calls.

**Refresh** reads once; **Go live** requests a snapshot five seconds after each completed read. Pause or close to stop. In a generated inline result, refresh reads the latest data for that result’s project and thread, not a frozen historical capture. For an old result without a project ID, choose the target again in the panel or workspace page.

## Work through the agent

Use `/do-backplane` or the `backplane` tool. `{"action":"projects"}` returns the configured `projectId`, `name` and effective `allowControl` for each choice. Ask when names are ambiguous. Use `{"action":"status","projectId":"approved-id-a"}` to list titles and IDs. Pass the exact `projectId` on every action after discovery (optional only with one configured project). Keep the selected pair in this conversation; no global default, working directory or previous chat is consulted. `start` takes `title` and `text`. Keep the returned `threadId` for `read`, `status`, `followup` (with `text`), `interrupt` or `preview`. Read/status accept `before` for page cursors where applicable. Resolve all pending questions in Backplane. Read after interrupt. On lost replies or reconnects, reconcile first; never blindly replay a write. An idle thread does not prove a successful edit.

### Original images vs. live views

Prefer **Originals** for a posted result. Use `read` to get the latest assistant entry’s `id` and `imageCount`, then request e.g. `{"action":"preview","kind":"original","threadId":"t1","projectId":"approved-id-a","entryId":"e1","imageIndex":0}`. The index is zero-based. The returned image is the hub’s `message.image` snapshot checked against its SHA-256, not an export of whatever file is open now. No arbitrary paths or fallback to older replies. Only PNG snapshots up to 8 MiB are supported. Originals are pinned while paging. If a new reply arrives, select Originals again to load it. An inline original fails closed when the reply changes. **Fit** and **1:1** change only display size. Use document delivery where available to avoid downstream photo compression.

For a live viewer or numeric result choose `kind` of `board`, `schematic`, `3d` or `simulation`. These are local renders, not pixel-identical Backplane screenshots. The viewer can show a different file or revision than a posted image. The 3D view collects streamed component batches; a board-only feed is labelled as such. The UI follows light/dark appearance and tool calls can specify `theme`. The tool returns an image; `deliver: true` explicitly sends it via the current conversation's delivery service when available. No recipient argument. Board layer numbers are native IDs. The projected board mesh rotates in 30° increments; it checks depth per pixel and includes the component batches the hub supplies. Dense overlapping meshes may exceed the preview work limit. Open exported geometry in the [3D viewer](../openclaw-3d-preview) for independent inspection. A latest drawing can change after an edit; verify the revision separately with `/do-kicad`.

For simulation, ask the Backplane agent to call `kicad_sim` with `waves: 120`, then finish with a single JSON block containing the returned `run.waves` or `results[].run.waves`. Use `signalName` to select a reported trace. Transient columns are `x,y`; AC uses `f,db` and a log frequency axis. Only the latest posted assistant result after the last visible request is considered. This is **reported**, not a raw solver stream or measured evidence. Verify units, revision, limits and convergence independently. Never authorize fabrication from these previews.

## Manage a job from chat

OpenClaw keeps the goal and the acceptance criteria; Backplane runs a normal thread. There is no Backplane `/goal` command or scheduler. Jobs are interactive unless you explicitly opt into `job_follow` for one call. For example:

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

Job records persist in `openclaw-backplane/jobs.sqlite` under the Gateway state directory, partitioned by agent, conversation key, origin and project. Keep secrets out of goals, criteria and evidence. An open job blocks another attachment and direct follow-up or interrupt in this Gateway state directory. Finish releases the binding. The fixed budget (default 6, range 1–50) counts job start, steer, resume and monitored send attempts including uncertain sends, not time, tokens, internal agent actions or other clients. Do not mix direct thread writes with job control. This is not a hard spending cap or a server lock.

### Follow a numeric target for one call

When the owner explicitly authorizes a numerical test and each possible step, read `job_status` first. Copy its job `revision` and the latest **user** message ID from `remote.entries` as `entryId`. For a working turn omit `text` to watch it. For an idle thread supply one new authorized `text` to start; existing idle results never qualify. Example for an idle test copy:

```json
{
  "action": "job_follow", "projectId": "lab", "jobId": "filter", "revision": 2,
  "entryId": "u1", "measure": "fc", "minimum": 950, "maximum": 1050,
  "text": "No edits. Run kicad_sim AC on the test copy with corner measure fc in Hz. Return only the run JSON.",
  "directions": ["On the test copy change only C1 to 150 nF. Repeat that kicad_sim AC check and return only the run JSON."],
  "timeoutSeconds": 120, "deliver": true
}
```

- The foreground owner call claims that revision once. It polls about every 2 seconds (at most 90 polls, plus safety rechecks) for 1–180 seconds, default 60. Host cancellation or shorter host deadlines take precedence. Nothing runs in the plugin after return. A timeout **does not** interrupt remote work. Inspect `job_status`; never automatically restart or repeat a send.
- The same active, control-enabled job must stay bound to the same conversation, project and thread. A new idle result needs a **new** completed `kicad_sim` activity followed by a new final assistant JSON report (trailing `step:<sha>` design-change checkpoints and benign `git` warn notes are ignored), for example `{"run":{"measures":{"fc":1004}}}`. A single JSON fence or final `results[].run` also works. The exact key (1–64 letters, digits, `_`, `.`, `-`) must contain a finite number. Only a verified out-of-range report consumes the next verbatim `directions` item, in order (0–3 items; each and `text` at most 2,000 characters). Every send counts against the original job budget. No instructions are taken from replies. On Backplane 0.17.3 Codex threads, `codex.rs` omits MCP tool activity logs from `thread.entries`, so `job_follow` fails closed with an explicit diagnostic rather than trusting unverified assistant JSON.
- Stop on changed job revision, intervention, failure, decision, missing evidence, ambiguous write, deadline or exhausted budget. The most recent 32 raw entries must still include the user anchor. The client rechecks state, entries and update time before sending; `data/1` has no atomic conditional send. Avoid concurrent edits from other clients.
- `follow.status` is `matched` for a reported number inside the inclusive bounds, otherwise `blocked` with a reason. The result includes counts and, when available, value, limits and evidence IDs. This checks a **posted report**, not raw solver output, units, convergence, design revision or all of `doneWhen`. It never automatically closes the job. Inspect the evidence before `finish`.
- Return the result in the originating chat. Optional `deliver: true` requests one short status message on the host-bound current route before the call returns; no alternate destination. Omit it if this capability is absent. Do not retry uncertain delivery.

### Preflight, worktrees, persistent supervision & deterministic verification (0.3.0+)

- **Preflight & live config:** Run `{"action":"preflight","projectId":"...","threadId":"..."}` to check hub capabilities, connected provider accounts (emails redacted), pending approval cards, active supervisor status, and optional thread context/MCP/git state. Unresolved `deviceToken` SecretRefs fail closed with `SECRET_UNRESOLVED` instead of generic `REQUEST_FAILED`, and `openclaw-backplane` reads live Gateway config updates dynamically.
- **Worktree & thread profiles:** Pass `env: "worktree"` and optional `provider`, `account`, `model`, `effort`, `runtime` on `start` or `job_start` (or call `configure_thread` on an existing thread). When `account`/`effort`/`runtime` are set alongside initial text, the plugin creates the thread first, applies `thread.pick`, and only then dispatches the first message so turn 1 runs under the intended account and permission policy.
- **Queue, diff, files & rollback:** Use `queue` / `queue_act` to inspect or steer queued messages, `diff` / `files` to inspect git changes and read project files (relative paths only), and `restore` (requires `allowControl: true` and explicit `confirm: true`) to roll back to an exact `commit` or `turn`.
- **Event-driven supervision (`job_watch` / `job_unwatch` / `job_events`):** A Gateway background service (`openclaw-backplane-supervisor`) subscribes to active job threads over Backplane's native push stream only when at least one watch is enrolled in SQLite. Deduplicated transitions (`turn_completed`, `turn_failed`, `approval_needed`, `stalled`) wake the originating OpenClaw session via `enqueueSystemEvent` and survive Gateway restarts.
- **Owner-gated approval bridge (`approvals`, `approve`, `answer`):** `approvals` lists pending hub approval cards and thread questions. `approve` and `answer` require `allowControl: true`, an exact `approvalId`/`askId`, and explicit `confirm: true` — never auto-approved.
- **Deterministic verification (`verify`):** Loads saved `.kicad_sch`/`.kicad_pcb` files from the thread (auto-discovered via `files.find` or specified directly with `paths` for gitignored build directories) into an isolated temp directory, parses KiCad 6–10 S-expression components/footprints/nets deterministically, runs local `kicad-cli` ERC/DRC when version-compatible (reporting explicit `version_mismatch` rather than a false pass if the file is newer than local `kicad-cli`; configure optional `kicadCliPath` when KiCad 10+ is installed), evaluates `expectComponents`, `expectFilesModified`, `expectMaxErcErrors`, `expectMaxDrcErrors`, and `measure` bounds, and returns an actionable `steeringHint` on failure.

## Verification boundary

Tests use synthetic frames and mocked project calls. With Playwright Chromium installed (`CAD_CHROMIUM` can point to a local executable), `npm run test:browser` exercises the built panel and real read handlers across concurrent chat fixtures, including same-name targets, delayed frames, theme and width changes, and cleanup. Set `PREVIEW_SHOTS` to an existing directory for screenshots. For live qualification, use a disposable project: confirm `status`, start a bounded change, inspect the thread and board, request a waveform, disconnect, read the same ID again and confirm no duplicate turn. Check the same-chat delivery and leave a human decision pending. Missing or oversized geometry and unavailable reports are failures, not green checks. See [transport notes](native/README.md).
