# Unify

**A read-only dashboard for coding assistants on Windows**

Choose a workspace to see recent Codex and T3 conversations, active jobs and usage in one place. Open a T3 chat in its original app to reply. The dashboard cannot send messages, approve work or start tasks.

The source, launcher and desktop shortcut in this version use the name **RelayDesk**.

## How it works

- The [data layer](data.cjs) reads local history and filters conversations by workspace.
- The [server](server.cjs) manages authenticated sessions and serves the [browser interface](app.js).
- Remote access is off by default. Review the [security notes](SECURITY.md) before sharing access.

## Local setup

Use a current, patched Node.js LTS installation, version 24.24.0 or later. The launcher checks the system Node installation first and then the local Codex Toolkit. Windows PowerShell 5.1 is sufficient. No npm packages are required for the runtime.

1. From the repository, run `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\Install.ps1`. The default workspace is the repository itself. Use `-Workspace` with a different absolute path only if you want to view that workspace instead.
2. Open the RelayDesk desktop shortcut. Choose **1** to display the generated password on the PC. Keep it in a password manager. Anyone in your unlocked Windows account can reveal it.
3. Choose **2** to open [the local dashboard](http://127.0.0.1:49321/). The local address works only on this computer.
4. Use **Access** to check recent events and revoke other sessions. Use **Lock** before leaving a device. Windows sign-in startup is optional, local-only, and controlled by **5** and **6**.
5. Use **8** or **4** before updating. Rerun the installer to update the private runtime. If cleanup fails, follow [the recovery steps](SECURITY.md) before trying again.

The runtime lives under the current user's LocalAppData directory in RelayDesk. It is separate from source control. The installer uses a source allowlist. It creates new credentials on first launch. Runtime configuration, login files, logs and browser secrets are never intended for Git.

## What is shown

- Only the configured workspace is selected for chat and activity history. Existing Codex and T3 local databases are opened read-only. Unavailable sources show warnings. File formats belong to their respective apps and may change.
- The dashboard shows recent text with length limits. It excludes raw tool output, reasoning and attachments. Automatic masking is best effort. Chat text can still contain personal or sensitive information.
- Account limits and cached T3 token totals can include other workspaces. Check timestamps and the provider's own dashboard before relying on them for billing. No paid API calls are required.
- An optional local activity folder under RelayDesk/activity/jobs accepts bounded newline-delimited job events scoped by an absolute workspace in the initial event. A job may show as indexing while new rows are read. Completed work and expired samples do not imply current activity.
- Browser authentication expires after 15 minutes idle or four hours total. Session records and the bounded access activity list live in memory and disappear on restart. A browser has to sign in again if it loses its tab-specific proof.

## Remote readiness

**Private access is off by default. Keep it off until the real network and phone checks can be supervised.** No router port forwarding, public tunnel, remote command interface or persistent forwarding is needed. Consult [security and verification](SECURITY.md) before using option 3. T3 pairing is separate from this dashboard.

## Run checks

From the project root, run the following commands on Windows.

```powershell
node data-test.cjs
node --test test.cjs
node --test ui-test.cjs
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\lifecycle-test.ps1
```

Tests use synthetic fixtures and local, temporary ports. Browser checks require Edge and Playwright. Set RELAYDESK_PLAYWRIGHT to the installed Playwright module directory if automatic discovery fails. For an optional screenshot output folder, set RELAYDESK_SHOTS outside the repository. The Windows suite uses an isolated temporary install and a generated test password. It never enables sharing.
