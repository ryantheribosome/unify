# Security and verification

## Access model

The PC, the signed-in Windows account, the Node runtime and the local Tailscale client are trusted. Protect the PC with a screen lock, keep software up to date, and never share a Windows session or browser profile with an untrusted person. Other software running as you can access files and invoke Windows DPAPI. Do not rely on the dashboard to contain a compromised host.

The project list limits what the dashboard reads. It is stored in the private runtime folder and changed only from the menu on the PC. No dashboard request can add a project. Before turning on private access, check the list with option P and remove anything you would not want read from a lost phone.

Local HTTP listens only on 127.0.0.1 port 49321. The optional private listener uses a separate loopback port, 49322. Only the private listener accepts the configured HTTPS host and Tailscale identity. Both require the password. The server verifies request metadata, uses a salted scrypt password verifier, and binds a session cookie to a second value in browser session storage. Cookies alone do not isolate services on different ports. See [RFC 6265 section 8.5](https://www.rfc-editor.org/rfc/rfc6265#section-8.5).

Use a personal Tailscale network, multi-factor sign-in, device approval and narrow access rules. Limit the PC to approved personal devices. Avoid sharing the device. Never configure Funnel, LAN forwarding, router forwarding or another reverse proxy for either port. The HTTPS certificate log will contain the machine and tailnet DNS names. Check those before you enable certificates. See the [Serve documentation](https://tailscale.com/docs/features/tailscale-serve) and [HTTPS privacy details](https://tailscale.com/docs/how-to/set-up-https-certificates).

## Sync in the Unify desktop app

Sync runs only on this PC, from the Unify window, after you confirm it. RelayDesk has no access to it. It opens Unify's database read-only. Changes go through Codex's app-server and Claude Code's session functions and command line. It never edits their databases, deletes or unarchives anything, or calls a model. Codex must first confirm that it opened the expected profile. API keys are removed from the environment of every program that Sync starts.

Naming a Claude chat adds one title line to the end of its session file. Unify keeps `sync-state.json` in its own folder to remember finished work. It holds identifiers, times and shortened hashes of titles, but no titles or messages. The Unify window accepts a fixed list of sync requests, and each identifier is checked against Unify's own list. It opens only `codex://threads` and `claude://code/new` links in the exact expected form.

## Supervised phone test

Keep T3 sharing off. With permission from the owner, install Tailscale, sign in to the same personal account on each device and verify the network policy. Confirm no other service uses HTTPS port 8443. Open the local menu and choose 3. Verify the account and machine name before accepting. The private session is temporary. Keep its console open. It must confirm the forwarding target and listener ownership before the dashboard can accept private requests.

- From the phone on cellular, open the exact verified HTTPS address ending in port 8443. Stop on any certificate warning, unexpected page or identity mismatch. The password must still be required.
- Check that a fresh browser cannot connect with Tailscale disconnected. A different account must be denied. Verify the exact route in Tailscale Serve status and verify Funnel is off.
- Test Lock, session revocation, app switching, network interruption, reconnect, idle timeout and absolute timeout. Check that the screen clears on loss of authorization.
- End the session. Confirm no 8443 route remains, both local listeners are gone and the phone cannot reconnect. Check after a Windows restart with and without the local startup shortcut.
- Change the password with option 7 and confirm the previous password and an existing phone session no longer work. Confirm a lost device can be revoked in Tailscale.
- Decide separately whether to pair a trusted T3 browser. [T3 remote access](https://t3.codes/docs/remote-access) can run work on the host. Test its own revocation and repeat shutdown checks after pairing.

## Recovery

Use 4 or 8 to turn off access and stop the server. Use 6 to remove the Windows sign-in shortcut. If verification fails, treat shutdown as unconfirmed. Disconnect the host from the private network and check Tailscale Serve status on the PC. Verify the target before removing any leftover configuration. Leave unrelated routes alone. Restore the Tailscale client if necessary, then run Off again. A pending cleanup file intentionally prevents a restart. Do not erase that file to force a restart.

If a credential is exposed, revoke browser sessions and rotate the password. Separately revoke the affected Tailscale device and any paired T3 sessions. If a real service credential appeared in a conversation, rotate it at the issuing service. Redaction is not a guarantee.
