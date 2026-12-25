# Unify

Open **Unify** from the desktop or Start menu. The Windows executable uses WebView2 and starts its own local server with a bundled Node runtime. Keep WebView2, Codex, Claude Code, Git and their data installed. The standalone T3 Code app is independent. The older browser launcher remains available through `Unify.ps1` while the desktop app is closed.

Drag the empty space beside **Panels** and **Layouts** to move the desktop window. Double-click there to maximize or restore. Use the controls at the far right to minimize, maximize or close.

In Unify desktop chat, click a folder link to open it in your default Windows file manager. For example, write `[Open exports](C:/Work/My%20Project/Exports)` to give the link a label. Use an absolute drive path and encode spaces as `%20`. Regular files keep their usual preview behavior. The folder opener skips network drives, shares, junctions and symbolic links.

At desktop widths, use **Panels** to open tools. Drag a tab to the center of another panel to stack tabs, or to an edge to split the workspace. Drag a divider to resize. **Float** moves a group into a movable window inside Unify. **Dock** puts it back. Unify remembers the current arrangement. Use **Layouts** to save named arrangements, recall them or reset the workspace. Layouts and notes belong to the local web profile.

Open **Panels → Agent** to see agents working or waiting across projects. Blue circles show work in progress and amber circles show waiting. Subagents that finished in the last seven days stay visible while their lead is working or waiting. A green check means complete and a red cross means error. Leads have an outer ring. Only agents with visible threads appear on the map.

Hover or focus a circle for the agent, task and latest visible reply. Click it or press Enter to open its thread in Chat. Drag to pan, use Ctrl and the mouse wheel to zoom, and double-click the canvas to fit the team. Float Agent for a transparent network. Drag the grip above the Agent tab to move the window. Maximize fills the workspace. Press Esc or choose Restore to return Agent to its previous size and position. Opening Chat also brings the floating network back to its smaller size.

Move directly between circles to switch details. Use **×** or press Esc to close the card. Hover over a lead and choose **Hide team** to hide the lead and everyone under it, including subagents that join later. **Hide from map** on a subagent hides just that circle. Its children stay visible. Neither action changes a chat or interrupts work. Hover over **Me** and choose **Restore hidden agents** to bring everyone back. The hidden list resets when the window reloads.

Use the dropdown above search in **Projects** to filter chats. **Recently Completed** above **Working** ignores this filter and lists successful chats from the last seven days, newest first. Opening a chat removes it from this list until it finishes again. The section hides when empty.

Click **Sync** beside the window controls to bring Codex and Claude Code up to date with Unify. Unify first shows what is new and changes nothing until you choose **Sync now**.

- **Codex** gets your Unify projects, the names of your Codex chats and their place in each project. Restart Codex if it was open.
- **Claude Code** gets the names of your Claude chats, which then appear in `claude --resume` for their folder.
- **The Claude desktop app** shows a chat only after opening it once. Choose **Add** for one chat or **Add all**. Claude may ask you to trust the folder first.
- Claude Code has no separate project list. Under **Projects without a Claude chat**, choose **Open** to start the first chat there.

Each chat stays with the assistant that ran it. Names, archives and projects you changed in either app are left alone. Chats still working are skipped until a later sync. Continue a chat in one app at a time, because replies sent from two apps can split its history. Sync is part of the desktop app and is not in the older browser launcher.

The grid button opens the project overview. In the message box, click the provider and model name to change the agent, model, reasoning effort and supported options. Available choices depend on the provider, model and thread.

To update Unify, even while it is open, build the server and web app in `.local/t3code`, then run `node Stage-Unify.cjs --update`. Unify installs the waiting build the next time you open it, and returns to the previous build if the new one does not start. For a first installation or when server dependencies change, close Unify and run `.\Install-UnifyShortcut.ps1` from this directory. It stages the builds under `%LOCALAPPDATA%\Unify\app` and creates both Windows shortcuts. To add only the Sync button to an existing installation, close Unify and run `node Stage-Unify.cjs --sync-only`, then `.\Build-UnifyDesktop.ps1`.

**All projects** opens a searchable overview. Each card shows recent chats. Search includes older titles, and choosing a project narrows the sidebar. Imported conversations are a snapshot. Work created inside Unify stays in its own profile under %LOCALAPPDATA%\Unify. External history can change independently. Preserve the original provider records for resuming sessions. Closing the app window stops its loopback server. Avoid closing the window during a running task.

## RelayDesk

RelayDesk is the optional monitoring component. It follows only the folders selected in its own setup and uses Unify’s database when available. The following instructions apply to RelayDesk.

RelayDesk is a read-only Windows dashboard for your local development assistants. It shows recent conversations, agent activity, usage samples, and signed-in browser sessions. Use Unify for replies. RelayDesk cannot submit commands, start tasks, approve work or send messages.

Unify uses a T3 Code fork for conversations. RelayDesk shows the messages T3 recorded for each linked chat and keeps newer native activity separate. Child agents, side chats and workflow steps belong under their parent. Display filters leave the original histories intact.

## Local setup

Use a current, patched Node.js LTS installation, version 24.24.0 or later. The launcher checks the system Node installation first and then the local Codex Toolkit. Windows PowerShell 5.1 is sufficient. No npm packages are required for the runtime.

1. From the repository, run `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\Install.ps1`. A first install lists only the repository itself, named Unify. Updating keeps the projects you chose. Passing `-Workspace` with an absolute path starts the list again with only that folder.
2. Open the RelayDesk desktop shortcut. Choose **1** to display the generated password on the PC. Keep it in a password manager. Anyone in your unlocked Windows account can reveal it.
3. Choose **2** to open [the local dashboard](http://127.0.0.1:49321/). The local address works only on this computer.
4. Use **Access** to check recent events and revoke other sessions. Use **Lock** before leaving a device. Windows sign-in startup is optional, local-only, and controlled by **5** and **6**.
5. Use **P** to choose which projects appear, up to 12. The list can only be changed on this PC and applies within a few seconds. Everything in a listed project's chats becomes readable from any signed-in device, so add only what you want to see remotely.
6. Use **8** or **4** before updating. Rerun the installer to update the private runtime. If cleanup fails, follow [the recovery steps](SECURITY.md) before trying again.

The runtime lives under the current user's LocalAppData directory in RelayDesk. It is separate from source control. The installer uses a source allowlist. It creates new credentials on first launch. Runtime configuration, login files, logs and browser secrets are never intended for Git.

## What is shown

- Only the projects you chose are selected for chat and activity history. Existing Codex and T3 local databases and Claude Code session logs are opened read-only. A Claude Code session belongs to the folder it was launched in. Sessions started by T3 appear once, as T3 chats.
- **Session info** in a chat shows the model, context in use, token total, start time and subagents where the assistant recorded them. Missing values are left out.
- Unavailable sources show warnings. File formats belong to their respective apps and may change.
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
node --test unify-sync-test.cjs
node --test unify-sync-ui-test.cjs
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\lifecycle-test.ps1
```

Tests use synthetic fixtures and local, temporary ports. Browser checks require Edge and Playwright. Set RELAYDESK_PLAYWRIGHT to the installed Playwright module directory if automatic discovery fails. For an optional screenshot output folder, set RELAYDESK_SHOTS outside the repository. The Windows suite uses an isolated temporary install and a generated test password. It never enables sharing.
