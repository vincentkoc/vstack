---
name: do-credentials
description: Broker scoped, vault-pinned secrets and ephemeral TTL SSH agents for commands, SSH, mosh, or rsync via vincentkoc/keymaker without exposing bootstrap tokens or ambient auth. Not for storing credentials in repos or configuring host firewalls.
license: MIT
disable-model-invocation: true
metadata:
  author: vincentkoc
  version: "0.1.0"
  source: https://github.com/vincentkoc/vstack
  workflow-exemption: "Thin CLI invocation wrapper over keymaker; state transitions live in keymaker."
---

# do-credentials

## Purpose

Inject scoped, vault-pinned credentials and ephemeral TTL SSH agents into agent commands via [`vincentkoc/keymaker`](https://github.com/vincentkoc/keymaker) without exposing bootstrap tokens, ambient desktop auth, or cross-vault access.

## When to use

- Running a command that needs one or more named secrets from a pinned profile (`1password`, `sops-age`, `bitwarden`, or `vault`).
- Running `ssh`, `mosh`, `rsync`, `scp`, or `git` against a registered remote host through an ephemeral scoped `ssh-agent`.
- Auditing local credential permissions, backend CLI readiness, or weak SSH keys/ciphers with `keymaker doctor` and `keymaker status`.
- Do **not** use for printing raw secrets into chat, writing secrets into repositories, or bypassing an unprovisioned profile with ambient auth.

## Inputs

- Target `keymaker` profile name (e.g. `personal`, `offline`) or registered literal SSH target name.
- Requested `--key <NAME>` or pinned `--env <NAME>=<uri>` references, plus the command to execute.
- Optional `--runtime-token` when executing inside a managed runtime that injects an explicit per-profile SecretRef. The default name is `KEYMAKER_TOKEN_<PROFILE>`; preserve an existing binding by setting that profile's `runtime_env` explicitly. Never borrow another profile's token.

## Workflow

1. Check readiness without reading secret values:
   ```bash
   keymaker status
   keymaker doctor
   ```
   Surface any weak SSH key or cipher/KEX/MAC findings before continuing.
2. Discover item or field names using metadata-only lookup (values are always discarded):
   ```bash
   keymaker lookup <profile> --vault <vault-id> --query <term>
   ```
3. Run commands with process-local secret injection (bootstrap tokens and secret URI vars are scrubbed before exec):
   ```bash
   keymaker run <profile> --key <NAME> -- <command...>
   ```
4. For remote transports, inspect the target's identity and host-trust configuration first. Keymaker v0.1.0 managed `ssh` ignores ordinary SSH config, uses one explicit known-hosts file (or the standard files), and does not implement jump chains. Use a fully qualified target with an approved public-key reference and host-trust source. Keep an existing helper for routes requiring unsupported behavior; choose the implementation before invocation, never as a fallback after a refusal. Then use hardened `ssh` or wrap a transport with an ephemeral TTL agent:
   ```bash
   keymaker ssh-target <target>
   keymaker ssh <target> -- <remote-command>
   keymaker ssh-agent <target> -- mosh <host>
   ```
   `ssh-agent` supplies a temporary identity, not the transport's host checking, forwarding, quoting, or Mosh policy. Scoped agents currently require Unix sockets; Windows CI does not establish native Windows SSH-agent support. Preserve existing launchers, token stores, and recovery access during migration. Verify a separate connection before switching any route. File provisioning uses `keymaker provision <profile> --store file --stdin` through an authorized private pipe; existing macOS Keychain items can be selected with `keychain_service` without copying tokens.
5. For offline workflows (`do-airplane-mode`), select a `sops-age` profile so zero network calls occur.
6. Treat exit code `2` as a policy refusal (fix scope/vault/key) and exit code `3` as an uncertain mutation outcome (inspect the vault manually; never blindly retry).

## Outputs

- Exact command exit code and stdout/stderr from the invoked tool with zero leaked bootstrap tokens.
- Structured JSON from `status`, `doctor`, `lookup`, `ssh-target`, and `doc-backup`.
