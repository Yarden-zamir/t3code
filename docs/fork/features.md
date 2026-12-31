# Fork features

The user-facing features of the fork [Yarden-zamir/t3code](https://github.com/Yarden-zamir/t3code). The groups follow the README list and Settings > Fork. Settings > Fork shows every fork setting, with the same rows as their proper places, and links to each place. In every Settings page, a small fork badge marks each fork row, fork section and fork page. Hover the badge to open the group of that setting in this file. Maintainer procedures are in [operations.md](operations.md).

Each section names:

- **Setting:** the settings key, its default and its place in Settings. A server setting applies to every client of that environment. A client setting applies to one browser or device.
- **Works on:** web, desktop and mobile. "Server" means that the server does it for every client. "Mobile" means T3 Nitro, the fork's phone app (`apps/mobile-nitro`). The fork does no work in the old phone app `apps/mobile`, see [The old phone app](operations.md#the-old-phone-app). "Planned for Nitro" marks a part that only the old app had.
- **Limits:** known limits, each with the condition to revisit it.

## Remote access

### Request headers per environment

A saved environment sends its own request headers, for example a Cloudflare Access service token.

- **Setting:** per saved environment. On desktop, edit them in Settings > Environments. On mobile, enter the token under "Cloudflare Access service token".
- **Works on:** desktop, mobile (Android).
- **Mobile:** the token fields are in Add environment and on the page of each route. Every fetch, socket, upload, download, image, PDF, audio and video sends the headers, and so do the signed files (`/api/assets/`) that a web view loads. A header goes only to its exact origin: each redirect hop is checked again, uploads and sockets follow no redirect, and `patches/nitro-networking@0.6.1.patch` stops the fetch of Nitro from carrying headers to another origin. Native code reads the headers from the encrypted connection catalog ([ForkRequestHeaders.kt](../../apps/mobile-nitro/Modules/T3Platform/android/src/main/java/com/margelo/nitro/app/t3platform/ForkRequestHeaders.kt)).
- **Mobile, off on purpose:** upstream asks each saved machine before JavaScript runs. The fork turns that early request off, because native code cannot tell a login page from the answer of the machine.
- **Limits:** the sockets and uploads that a web page opens itself, in the browser preview and the device viewer, send no headers. Both viewers say so and stop after a few tries. Revisit when one of them is needed behind Access. On iOS, the Nitro app sends no request headers yet and refuses a kitshn invite. Revisit when its network library has the same patch as Android.

### Tunnel pairing

A desktop server that listens on loopback makes pairing links with its tunnel URL.

- **Setting:** `tunnelPairingEnabled` (off by default) and `tunnelPairingUrl`. Settings > Sharing & access > "Allow pairing through a tunnel", in the desktop app of the local server. On a headless server, set `T3CODE_TUNNEL_PAIRING_URL`.
- **Works on:** desktop (the setting). Every client can open the pairing link.

### Guest links over the tunnel

Upstream guest links ([Guest links](../user/remote-access.md#guest-links)) need T3 Connect, and fork builds have no T3 Connect. Without T3 Connect, a guest link uses the host of the server's Cloudflare tunnel.

- **Setting:** the upstream beta `guestSharingEnabled` (off by default), Settings > Labs > Guest links. The tunnel address is `T3CODE_TUNNEL_PAIRING_URL`.
- **Works on:** server. The guest uses any browser. The owner creates links from web, desktop and mobile, as upstream.
- **kitshn:** the T3 site lets in only the holders of a grant on the T3 card, so a grant on another card opens no shared thread. Only the guest link does. Revisit when kitshn lets a grant on a second card pass the Access application of a site.
- **Limits:** the tunnel host must let guests reach the guest paths. See [Guest links through Cloudflare Access](operations.md#guest-links-through-cloudflare-access). When T3 Connect starts to serve the machine, links on the tunnel host stop working, because each guest request must match the current host. Revisit when upstream guest links accept a host other than T3 Connect.

### Trusted sibling environments

Trusted browser origins get credentialed CORS and session cookies. One browser page then pairs with and reaches the other hosts.

- **Setting:** `trustedBrowserOrigins` (empty by default). Settings > Sharing & access > "Allow pairing through a tunnel", in the desktop app. On a headless server, set `T3CODE_TRUSTED_BROWSER_ORIGINS`. A server with kitshn trusts the origins of the machines that it reaches without this setting.
- **Works on:** web, desktop. Mobile does not need it.

### Block background network contact

The server and the desktop app make only the background network contact that the user allows. Turns, git, pull requests, a manual update check, an issue tracker that the user opens and paired environments always work.

- **Defaults:** T3 Code updates, provider updates (with the model and price lists) and kitshn are on. T3 Connect at start and usage telemetry are off. kitshn only talks to the kitshn daemon on the same machine, so it does nothing where kitshn is not installed. Headless servers never see the Welcome page, so these defaults are what they run with.
- **Setting:** `blockBackgroundNetwork` with `backgroundNetworkOverrides`, one entry per kind that differs from the main switch. The default is `true` with `appUpdates`, `providerUpdates` and `kitshn` allowed. Settings > Environments > Background network > "Block background network contact": on blocks every kind (`{}`), off and Reset go back to the defaults. Advanced has one on/off switch per kind. A feature that the setting stops says so and offers Allow. Every per-kind switch and Allow button sends `setBackgroundNetworkKind`, which the server applies to its own record against the main switch it enforces, so quick switches and several selected servers keep each other's kinds. The command stays on its machine: kitshn neither shares nor applies it.
- **Welcome:** the first-run page has a "Network" band with the same switches, set to the defaults. Each switch saves at once. A server without the setting (upstream T3 Code) does not report the `backgroundNetworkControl` capability, so the band stays hidden.
- **Changes while running:** turning kitshn off ends a running kitshn connection, and turning it on again reconnects, without a restart.
- **Saved values:** a machine that saved any kind keeps its own record when the defaults change. A settings file that the server cannot read or decode blocks every kind, and so does the desktop app when it cannot read the file. A missing file means the defaults.
- **Managed policy:** a kind that the administrator's policy turns off stays blocked, whatever the user sets: `limits.telemetry: false` blocks usage telemetry, `limits.updates.mode: "off"` blocks automatic update checks, and `limits.connect: false` (or `limits.clients` without `remote`) blocks T3 Connect. The row of that kind, in Settings and on the Welcome page, is off, locked and says "Set by your organization's policy". A policy that locks `backgroundNetworkOverrides` locks every per-kind switch; the desktop update poll applies the policy's locks and defaults for these two settings, as the server does.
- **Works on:** server, desktop (update polls, and T3 Connect sign-in at launch; a missing settings file means the defaults). Web and mobile show the setting with the same switches under Advanced. On mobile it is in Settings > Maintenance.
- **Agents:** `t3_environment_preferences_update` sets both values on each machine. They are machine-local, so kitshn does not sync them.
- **Limits:** the desktop app reads the setting for T3 Connect sign-in once at launch. A change applies after a restart of the app. The mobile app has no launch gate: it ships without T3 Connect sign-in. There, `T3_CONNECT` in `src/cloud/forkConnect.ts` turns off Clerk, the relay and its push, and hides their rows.

### Quiet reconnect after restart

After an update, the app and the remote servers restart at about the same time. A remote server can need about 40 seconds before it accepts the connection again. With this setting on, the composer does not show "<server> is reconnecting" in the first 45 seconds after the app starts.

- **Setting:** client setting `restartReconnectWarningGrace` (off by default). Settings > Environments > Connection warnings > "Quiet reconnect after restart".
- **Works on:** web, desktop. The sidebar, the environment chips and Settings > Environments still show the state at once. A send in that time still shows "Not connected: message not sent".
- **Limits:** a refused sign-in or an offline device shows at once. Later reconnects keep the upstream wait of 2 seconds. The mobile app shows only a small "Reconnecting" status, so it has no wait. Revisit the 45 seconds when a normal restart takes longer.

### Connections while the Mac keychain waits

After an update, macOS can ask for the keychain password, because it knows the app only by the hash of its build. T3 Code opens without waiting for the answer. The threads of this Mac, the update checks and updates from another device work meanwhile. Only the saved connections to other machines wait.

- **Setting:** none. It replaces a hang.
- **Works on:** the desktop app on macOS. Windows and Linux ask no such question.
- **Where:** a key icon in the sidebar footer, and "Saved connections" in Settings > Connections. After the password, choose **Always Allow**. The window then reloads once and shows the chats of the other machines. If you already clicked or typed in the app, it does not reload by itself, and a message offers **Reload**. While something is not saved, such as a file or an attachment, **Reload** names it and asks first. **Restart and try again**, an update that you install by a click, a switch of the update track, and the settings for the local environment, network access, Tailscale HTTPS and tunnel pairing ask in the same way.
- **After Deny:** the saved list stays on disk as it is, and nothing can overwrite it. **Restart and try again** asks once more. Electron asks only once per process, so this restarts the app and stops running work on this Mac.
- **Damaged file, one with a lost key, or one of a newer version:** on macOS, Windows and Linux, the notice says that the saved connections cannot be read, and the file stays as it is. **Start a new list** replaces it after a question, and keeps a copy next to it in the state folder. It replaces only a file that the app read and could not decrypt or understand. Until then no other machine can be added.
- **Pairing:** a pairing code, an SSH setup and a kitshn device invite are refused before their one-time code is used.
- **Limits:** a link to a thread on another machine is not kept during the wait, so open it again after the reload. A sign-in to T3 Connect during the wait cannot save its session. Revisit when the fork gets T3 Connect. The question comes back with each new build. A quit or an update during the question ends the app at once, because Chromium would wait for the answer.

### Credential prefixes and masking

Pairing codes and access tokens start with `t3code-pairing-credential-` or `t3code-access-token-`, and kitshn app tokens with `t3code-kitshn-app-access-token-` or `t3code-kitshn-app-refresh-token-`, so secret scanners can find them. When an agent prints one, T3 stores and shows it as `t3code-…-REDACTED`, in the thread, in live command output and in provider logs. The agent itself still got the real value.

- **Setting:** none, always on.
- **Works on:** server, so every client shows the masked form.
- **Limits:** a code typed by hand without its prefix is accepted but not masked. Text the user typed is never masked. Provider-native transcripts outside T3 are not masked, and neither are rows stored before this version. Guest links, signed asset URLs and webhook URLs keep their old form. Revisit when one of those shows up in a transcript.

## kitshn

kitshn connects the T3 machines of the owner. Each T3 server is the plugin `t3` of the kitshn 3 daemon on its machine. The owner gives access between machines on kitshn. T3 Code has no map of its own.

- **Setting:** none. The server uses kitshn when the machine has kitshn 3, is joined, and its daemon runs, and [Block background network contact](#block-background-network-contact) allows kitshn. Without kitshn, the server keeps the owner login only.
- **Join:** on the machine, run `kitshn join <code> --server <address>`. "Add machine" on kitshn gives the code. Agents cannot join.
- **Works on:** server, web, desktop and mobile.
- **Reference:** agents use [fork-agents.md](../fork-agents.md).
- **Limits:** T3 speaks only the plugin protocol of kitshn 3, and the daemon must support card capabilities, or it refuses the card. With another daemon, the machine has no kitshn features. Cards from the time of kitshn 2 (`t3.app`, `t3.thread`, `t3.settings`) stay on kitshn until the owner deletes them.

### Cards

The server keeps one card on kitshn, "T3 on <environment name>". The environment name is the name set for the environment, else the [kitshn name](#environment-name-from-kitshn) of the machine, else the upstream label. Its capability `external:t3` holds its status, version and address. It creates the card as a bare plugin card: in the Private room of its machine, not public, with no grant needed. It keeps the card id in its kitshn plugin state, and makes a new card when the owner deletes it.

- **Ops:** `t3.restart_server` (only when something starts the server again: the desktop app, the service launcher or systemd), `t3.install_update` (managed servers only, when idle), `t3.stop_all_agents`, `t3.pause_scheduled_tasks`, `t3.resume_scheduled_tasks` (restores tasks recorded as enabled when the pause began), `t3.collect_diagnostics` and `t3.set_update_channel` (`{"cardId", "channel": "nightly" | "daily"}`, see [Fork releases](#fork-releases)). If a pause is interrupted, the list can include tasks it never reached. Resume also turns those tasks back on if you disabled them manually in the meantime. Each op needs the level control. Call one with `kitshn op <op> '{"cardId":"<T3 card>"}'`.
- **Limits:** the card body refreshes every 15 seconds, and kitshn gets it again only when it changed.
- **Limits:** when a card update fails inside T3, Settings > Machines shows the error, and the next refresh sends the card again.
- **Limits:** a refusal of kitshn (for example a pause) shows in Settings > Machines.

### T3 site

The server exposes its T3 card on `t3-<machine name>.<zone>` through the tunnel of kitshn. kitshn makes the DNS record and the Cloudflare Access app of the card. The site is the address for Access logins (see [Access from kitshn](#access-from-kitshn)), for the links of other machines, and for webhook URLs of scheduled tasks on a machine without T3 Connect.

- **Limits:** two machines with the same name get the same hostname. Kitshn keeps the first exposure. T3 only offers a confirmed OAuth address.
- **Limits:** the tunnel reaches `localhost:<port>` of the server. A server that listens only on another address is not reachable.

### MCP OAuth address

Use the [phone setup](../user/outside-agents.md#connect-through-kitshn-on-a-phone) for any MCP app with OAuth, dynamic registration and S256 PKCE. Kitshn exposes a second address, `https://t3-<machine name>-mcp.<zone>/mcp`. The browser signs in through Access. Kitshn binds one decision to the verified person, the app and the selected machines. The primary address still serves Access logins and other machines.

- **Setting:** `kitshnMcpOAuthAddress` (server setting, off by default, local to each machine). Settings > Machines > kitshn > "MCP OAuth address". Agents call `t3_environment_preferences_update` with `kitshnMcpOAuthAddress: true`. Off removes the second exposure.
- **Setup** requires one separate, owner-managed Cloudflare Access path application. On the second hostname, configure Bypass for everyone for exactly `/mcp`, `/oauth/mcp/register`, `/oauth/mcp/token`, `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp`. Keep the browser authorization, return and management pages behind Access. Leave the Kitshn-managed application intact.
- **Revoke access** through the Kitshn connection page. The tunnel requires Access for `/oauth/mcp/revoke` too, so an external client cannot always reach that endpoint. T3 also ends the connection when you revoke its session in **Sharing & access**.
- **Compatibility** requires a daemon with leased client grants and a T3 server with delegation support on each destination. Existing OAuth sessions keep their original permissions. Older daemons cannot approve delegated connections.
- **Limits:** a change of the setting reaches kitshn on the next card refresh, within 15 seconds.

### Access from kitshn

The kitshn grants on the T3 card decide who gets in through Cloudflare Access: people, device tokens and other machines. For each new visitor, the server asks the daemon `check` at control, then use, then view. The first allowed level is the visitor's. View gives `read`, use gives `standard` and control gives `admin`.

- A grant that drops ends the sessions that it no longer allows. A session whose Access token only expired stays; its next request brings a new token.
- **Limits:** while the kitshn daemon is down, new visitors are refused. Open sessions keep working until their answer ends, at the latest 24 hours after kitshn's last answer, because `check` gives no end time.

Sessions use the visitor name from kitshn when available. Linked machines use the machine name, or the address if kitshn has no name. The IDs still determine which machine to reach and which grants apply.

A pairing code from this route works only for the visitor that asked for it. A machine that links to another sends a PKCE challenge, so only it can spend the code. A peer on an older version sends none and still pairs through its kitshn identity.

### Environment name from kitshn

Use the kitshn name of the machine as the server environment name.

- **Setting:** `environmentLabelFromMachineMap` (server setting, on by default). Settings > Machines > kitshn > "Environment name from kitshn". A name set for the environment (`environmentName`, `t3 environment name`) wins over the kitshn name.
- **Limits:** kitshn sends the machine name at each connection, so a rename on the map applies after the next connection of the daemon.

### Work on other machines

A kitshn link makes another machine a linked environment. Agents pass its `environmentId` to the T3 tools, for example `t3_thread_list`, `t3_thread_launch` or `delegate_task` with `target.environmentId`. `t3_environment_links` lists the linked machines. A delegated task runs on the other machine and wakes the parent thread when it ends.

- **Setting:** on kitshn, the owner gives this machine a grant on the T3 card of the other machine.
- **Access:** the level of that grant gives the access of the link: view is read-only, use is auto and control is full access. Each call carries the limits of the calling thread. The other machine applies the narrower of those and its own grant.
- **Manual links:** `t3 environment link` and `t3 environment unlink` refuse. Settings > Environments shows the kitshn links read-only.
- **Limits:** a call goes through `link.sock` of the kitshn daemon: `/<cardId>/<path>` reaches the address of that card.
- Only cards with `external:t3` become links. Another reached card, or a peer without a level, is not a link.

### Commands on other machines

kitshn runs commands on other machines, not T3. An agent runs `kitshn run <machine> -- <command>` in its shell; the shell holds `KITSHN_ATTEST_FILE`, so the run acts as the agent's thread. T3 on that machine is not needed, so this also works to repair it. `kitshn state` lists the machines, and `kitshn run --help` lists the flags.

Anyone who can see a thread’s kitshn Member can see its name. T3 sends a chosen or generated title when it can verify the source. A new command through T3 or the next shell renewal picks up a rename. T3 includes the time the title changed so a delayed request cannot undo a rename. Older verified titles without a timestamp can only name an unnamed Member. Renewals run every 30 minutes. If T3 has only a prompt or an inherited title, it leaves the name to kitshn. Grants stay with the thread ID.

- **Setting:** on kitshn, the owner gives the thread (`<placeId>/t3:thread-<threadId>`) the level control on the other machine. An agent's thread holds no grants of the machine. Each thread is in the Member set `<placeId>/t3:agents`, so one grant to that set reaches all agents of the machine.
- **Approval:** when kitshn makes an Ask, `kitshn run` prints the `/ask/<id>` link and exits with code 3. The agent tells the user and runs the same command again after the approval.
- While kitshn is registered, the agent instructions get one line: work on another machine that the user names goes through `kitshn run`, `kitshn publish <path>` puts a file or folder online, and a machine that is not linked needs a kitshn link. Agents of Cursor, OpenCode 2 and external OpenCode servers do not get the line, see [kitshn provider](#kitshn-provider).

### Thread mentions across machines

The `@` menu lists the threads of this machine and of the machines that its kitshn links reach. Each thread of another machine names its machine. The agent reads an attached thread of another machine through the link, on the T3 server of that machine.

- **Setting:** a kitshn link to the machine of the thread, see [Work on other machines](#work-on-other-machines).
- **Works on:** web, desktop and mobile. The client lists the threads of a machine only when it also connects to that machine.
- A send stops when the target machine cannot read an attached thread. Remove the thread, or switch to a machine that can read it.
- **Limits:** a machine asks each linked machine once for its environment id. An offline machine is not listed until it answers.

### Settings and theme sync

kitshn keeps a shared plugin state for all machines and one plugin state for each machine. The shared state holds the shared part of the T3 settings. The machine state holds the part of this machine. This server applies the shared part, then its own part, over its settings file. Both parts hold server and client settings.

T3 waits until it knows both parts. When kitshn has no shared part yet, T3 stores an empty one. A server value then applies once, when it changes in kitshn. A local change of the same key stays, also after a restart, until the value changes in kitshn again. A key that leaves kitshn keeps its local value. T3 records what applied in `kitshn-applied-settings.json` in its state folder, so a start also applies what changed while T3 was off. When both sides changed, the kitshn value wins. The record belongs to one join of the machine. Limit: when a managed policy locks one of the changed keys, T3 saves the keys one by one, so settings that belong together, such as `automaticGitFetchInterval` and `backgroundActivityProfile`, can apply only in part. Without a record, a first start applies all settings once, but keeps a `keybindings.json` that already syncs. When the record cannot be read, nothing applies until a later try reads it, and clients get no kitshn state while kitshn is away too. When the record is damaged, this machine keeps its settings, and only later changes in kitshn apply.

- Custom themes (the `themes/` folder, as `sharedThemes`), `defaultTheme` and `defaultAppearance` apply from that part too.
- Keybindings apply from that part while `keybindingSync` is on (off by default). The switch of the machine decides, until its value changes in kitshn. The value replaces the whole `keybindings.json`, and the machine keeps the file before it as `keybindings.json.bak`.
- Web, desktop and mobile apply the client settings of the machine that serves them. After a start, T3 gives them the last client values from the same record until kitshn said both parts. `browserCustomSearchUrl` is not in the record, because the address can hold a key. Limit: an app that was closed during a change can keep a value that kitshn removed later, when it starts before kitshn answers. Revisit when the client state can say that kitshn did not answer yet.
- "All environments" in T3 Settings saves on each connected machine, and one of them also writes the shared part: the first one on kitshn that can, starting with the primary one. Save and share are one command (`machineMap.saveForAll`), so the shared part gets exactly what that save wrote. A setting with several fields, such as the storage cleanup, goes out whole. Sidebar tabs, Up next rules, pinned skills, icons of provider types and keybindings work the same way.
- When a setting does not reach the shared part, for example because kitshn did not answer or no connected machine can share, a notice names it. It stays until the person closes it or a later share of the setting works. Changing the setting again shares it, over what another machine set meanwhile. T3 Code does not try again by itself.
- Settings that only the app stores, such as the sliders in Appearance, are shared with their last value, each one second after its own last step.
- Limit: right after the start of an app, a change can go to a machine that is not on kitshn before another one says that it is. That change reaches the connected machines only.
- Limit: when two windows move the same slider within one second and one of them is hidden, the older value can go out last.
- Limit: when a value for one machine is saved in the seconds before the shared value comes back from kitshn, the shared value replaces it.
- `kitshn op t3.set_setting '{"cardId":"<T3 card>","scope":"server","key":"<key>","value":<value>}'` sets one value of that machine's part; without `value` it clears the key. The op needs control on the card. That value then hides later changes of the shared part on this machine.
- `kitshn op t3.set_shared_setting` takes the same input and changes the shared part, for all machines. It has the same checks and needs control on the card. It is an op of its own, so a grant or an approval for `t3.set_setting` alone does not cover it. The approval page names the setting and says "on all machines", but hides the value. The answer has a `note` when the machine of the card keeps its own value.
- To share the keybindings of this machine, pass the file: `jq '{cardId:"<T3 card>",scope:"server",key:"keybindings",value:.}' ~/.t3/userdata/keybindings.json | kitshn op t3.set_shared_setting --input -`. Machines with `keybindingSync` off ignore the value.
- Paths, secrets and project-keyed maps stay on each machine.

### Settings > Machines

Settings > Machines shows how to join this machine to kitshn, and the kitshn settings of the selected environment. It also shows the kitshn connection: connected, connecting with the last error, or off with the reason, and the reached machines and link proxy. `kitshn state` and `kitshn status` give agents the kitshn side.

- A notice shows when kitshn refused the T3 card.
- `T3CODE_KITSHN=off` in the server environment keeps a server off kitshn. A dev server never registers. Only one T3 server of a machine registers; the daemon refuses a second one.
- The desktop app has "Join with a device invite", see [Device invites](#device-invites).

### Device invites

A phone or a desktop app joins kitshn with its own device token (K-1601). On the kitshn map, open Who, press "+ Add member" and pick "Device". Join a group that has access to the T3 cards, or the app finds no machine. This gives a one-time link `https://<kitshn>/join/device#code=…`. It works once and expires after 15 minutes.

- **Phone:** scan the link in Add environment, or paste it in Address. "Refresh machines" is in Settings > Environments.
- **Desktop:** open the invite in T3 Code from the kitshn invite page, and confirm the kitshn host. Or paste the link in Settings > Machines > "Join with a device invite". The desktop app never uses the machine token of the kitshn daemon.
- Cloudflare Access refuses the CORS preflight of the app's requests to these machines. The desktop main process answers the preflight itself, only for the app's own page and for origins with request headers. The real request still goes through Access with the token.
- The app keeps only the cards with `external:t3` that the token opens, and pairs with each machine. It reads the list at start, when it comes back to the foreground, and on Settings > Environments > App token > Refresh machines (phone). An enrolled phone can refresh even when all servers are disconnected. When the list returns, the phone retries a refused session for a listed, enabled machine. The desktop app also reads it at most every 5 minutes while its window is visible, never while it is hidden, adds each new machine as an environment, and removes an environment that it added when the list drops the machine.
- When a machine refuses an expired session, for example after it slept, the desktop app pairs again at once and shows "Signing in to <machine> again". If the machine or kitshn refuses the pairing too, the app shows that the machine did not accept this device, and waits 5 minutes, then 10. If the machine does not answer or is not ready, the app waits 30 seconds, doubled up to 10 minutes, and shows the failure after three tries. It pairs only while its window is visible, and does not contact a machine that the list shows offline.
- An empty or refused list disables or removes no saved machine. The desktop app shows the reason on the machine. The phone shows it once, under App token in Settings > Environments, also without a saved machine.
- A phone never turns on a machine that somebody turned off, and does not add a machine again that somebody removed. Pair with that machine, or use a new invite that lists it, to add it again. An invite also adds a listed machine that is off at that moment, once it answers.
- What a person does last wins: a refresh that already runs applies nothing after a new invite or a token change, and starts again. The last invite counts, also while its kitshn lists no machine yet.
- A token that somebody entered for an address stays there. An invite or **Refresh machines** replaces it if kitshn lists the machine. The refresh that the phone starts by itself does not. A changed token turns on no machine that is off.
- If kitshn lists a saved machine at a new address, the phone keeps the machine on and names the address at the top of Environments, also while the machine is connected. Add it with **Add route**. The phone turns a machine off for lost access only after every listed machine answered. Until then, Environments says that there is no access. The phone does not ask a new machine that the list shows offline.
- A device token stays with the kitshn that made it: the app asks only that kitshn with it, and uses it only for `https:` machines in the main zone of that kitshn. A public suffix, such as `co.uk` or `workers.dev`, is no zone. A machine in an additional zone needs its token by hand.
- If kitshn is paused (423), Cloudflare refused the new token (502), or kitshn has no Cloudflare API token (503), the invite stays: try it again. A lost answer uses the invite up, so ask the owner for a new one.

### Machines panel

The right panel of a thread lists the machines that the kitshn links of this machine reach, with a link to the kitshn map. Open it from the "+" menu of the panel, or with "Show machines" in the command palette.

- **Works on:** web, desktop.
- **Limits:** the mobile app has no Machines panel.

## Updates and releases

### Fork releases

Nightly desktop builds for macOS (Apple silicon), Windows and Linux, plus Linux server archives and `SHA256SUMS`. A release builds on each push to main that changes more than docs. `t3 update`, "Update everything" and `scripts/install.sh` install from the fork releases. At most once a day, a complete nightly becomes a release with notes in three sections: fork changes, upstream changes and their integration. How releases build: [Fork Release](operations.md#fork-release) and [Daily release](operations.md#daily-release).

- **Works on:** desktop and server.
- **Update channel:** each server takes `nightly` (default, every nightly) or `daily` (only the releases that the daily release promoted). The owner sets it per machine with the kitshn op `t3.set_update_channel` on the T3 card, see [Cards](#cards). A change of channel never installs an older build.
- **Limits:** macOS builds use a self-made certificate and are not notarized, so macOS can block the first start: try to open the app once, then select Open Anyway in System Settings > Privacy & Security. Revisit if the fork gets an Apple developer account.
  - The fork releases have one track, so the desktop app hides the upstream Settings > About > Update track switch and its search item (`SHOWS_DESKTOP_UPDATE_TRACK` in `apps/web/src/components/settings/forkSettingsSearch.ts`). That switch moves machines to upstream npm releases. A saved Stable channel loads as nightly, and the server refuses a Stable switch from a remote client. Revisit if the fork publishes a stable track.

### Old Android APK

The APK of the old phone app, `t3code-<version>-android.apk`, gets no more updates. The [Nitro APK](#nitro-apk) replaces it.

- An installed copy keeps working until the protocol between app and server changes. The fork does not test it any more.
- Older releases on GitHub still hold its APKs. The [mirror](#nitro-apk) offers only Nitro: the old address answers with status 410 and names the new one. Remove the old entry from Obtainium.
- Its fork features are not all in Nitro yet. The old code is at commit `2dc430984e6`.

### Nitro APK

"T3 Nitro", the fork's phone app: a signed Android APK of fork main, built from `apps/mobile-nitro`. It installs next to the store app and next to the [old Android APK](#old-android-apk), because each has its own package, name, icon and links. Only a release that changed the app has an APK.

- **Install:** add the app in Obtainium from `https://apk.yarden-zamir.com/nitro/index.html` (HTML source) with the link filter `t3nitro-.*\.apk`. `https://apk.yarden-zamir.com/nitro/latest/t3nitro.apk` leads to the newest APK. Install a newer APK over it to update by hand.
- **Mirror:** `apk.yarden-zamir.com` is a kitshn Worker app (`kitshn.recipe.ts`, `scripts/apk-mirror/worker.js`). It lists the Nitro APKs and serves each one from Cloudflare's cache. The list refreshes within 5 minutes of a release. It holds only finished uploads. Without an APK on the newest 30 releases, it looks through up to 120, and then offers the last APK that it knows, unless its release no longer has it. When GitHub refuses the Worker's call, the last good list stays in use for 30 days.
- **Links:** the app opens `t3nitro-fork://` and `t3-thread://v2` links. While the old app is installed, Android asks which app opens `t3-thread://`. `t3nitro://` links open upstream's Nitro app, and `https://app.t3.codes` links open neither fork app by themselves.
- **Limits:**
  - No data moves from the old app. Connect the machines again.
  - arm64 phones only.

### Updates

One update policy for the desktop app and the server. Only the last step differs: the desktop app replaces itself with its updater (Squirrel.Mac, NSIS on Windows, the AppImage on Linux), and the server switches its runtime through the service launcher. How it works for maintainers: [Update and install](operations.md#update-and-install).

- **Policy:**
  - The newest fork release. The server takes the newest release that has `SHA256SUMS`. Before the desktop app installs a downloaded update, it checks for a newer release and downloads that one instead.
  - A checksum. The server checks the archive against `SHA256SUMS`, and the desktop updater checks its download against the release feed.
  - When idle: no agent turn and no background shell runs. A program in a terminal thread holds the update for at most 6 hours (`TERMINAL_UPDATE_HOLD_MAX_HOURS` in `packages/contracts/src/forkTerminalThreads.ts`). Then its terminal shows a notice, and the update installs about 10 minutes later and ends the program. The desktop app asks its server again right before each install that nobody clicked, and it also waits while a person used its window in the last 5 minutes, and while the window holds something that a restart loses: an unsaved file or save conflict, a comment, answer or commit message that is not sent, a message on its way, a dictation, an attachment that is not stored, or text in an open form. Without an answer it waits. A click on the update button shows what it waits for and offers "Stop waiting".
  - The `t3` command follows: after the update, `t3 --version` names the new version.
- **Checks:** a fresh install checks for updates by default ([Block background network contact](#block-background-network-contact) allows `appUpdates`). With `manual`, the desktop app offers an update, and the server does not check on its own. A machine that its server measured as always on also downloads the update by itself, but it installs only after a click.
- **Setting:** server setting `forkUpdateMode`, `manual` (default) or `automatic`. It is a shared setting, so a machine joined to kitshn gets the shared value. The older setting `forkAutoUpdate` has no effect. Settings > Maintenance > Updates > "Automatic updates". With `automatic`, the server checks the fork releases every 5 minutes and installs when idle. The desktop app checks 15 seconds after its start, each hour and after a wake, downloads a new version without a click and installs it when idle. A failed download is tried again at the next check, and only the update button shows the error. On a metered network the app downloads only after a click. On a Mac, that is a phone hotspot or a network in Low Data Mode, also below a VPN. Without a clear answer from macOS it counts as metered until the next check. On Windows and Linux it counts as not metered then. The desktop app installs a version at most once without a click, also after a restart, so a failed install cannot repeat itself. A managed policy for this setting counts in both. A switch to `manual` cancels these waits, but not a wait from "Install when idle". The desktop app reads the setting of its own server.
- **Start an update by hand:**
  - Desktop: the update button. While agents, background shells or terminal programs run, it offers "Install when idle" next to "Install now".
  - Server: `t3 update` on the machine. It installs at once and does not wait for idle.
  - For a managed server, the kitshn op `t3.install_update` of the T3 card (`kitshn op t3.install_update '{"cardId":"<T3 card>"}'`). It waits for idle with either setting.
- **Install:** one command per OS family, see [Install the fork](operations.md#install-the-fork).
- **Works on:** desktop (macOS, Windows, Linux) and the server of `t3 service install` on Linux. The fork publishes server archives only for Linux.
- **Limits:**
  - An update restarts the server and stops running turns. Turn on [Recover interrupted agents](#recover-interrupted-agents) to continue them.
  - The desktop app installs only while its window is open, because the window knows whether agents run. Without a window it still downloads, and the wait starts when the window opens. A wait survives a reload of the window. "Stop waiting" lasts until the next download or a reload.
  - On Windows with a WSL backend, the desktop app does not follow `automatic`: the update button stays, because the app cannot ask the WSL server about its setting and its work. "Install when idle" is not offered there either.
  - Input inside the built-in browser never reaches the window around it, so the app does not install by itself while that browser has the focus.
  - A second terminal program that starts during the 10-minute notice of another one ends with it and gets no notice of its own. An agent turn that starts in the last second before a restart is interrupted.
  - On macOS, the app prepares the update before its last question. If a person quits the app after that, the next start can already be the new version.
  - The wait does not see text in a settings page or a project form that has no dialog, once the person has left the field. Revisit if an update loses such text. Revisit if a Mac without a window stays behind in practice.
  - The installers download the desktop apps without a checksum check. Revisit if a release asset can change after its upload.

### Changelog

A timeline of fork releases and their commits, the upstream commits that fork main does not have yet, and the open pull request of the merge agent.

- **Setting:** client setting `forkChangelogEnabled` (on by default). Settings > About > App > "Fork changelog".
- **Works on:** web and desktop (the Settings row). The update popover is on desktop only.
- **Open it:** from the Fork changelog row in Settings, or from "Open changelog" in the update popover. With the setting on, the update popover shows the changelog of every release between the installed version and the offered one.
- **Releases tab:** commits, newest first, with a divider for each release, its time and an "Installed" mark. A fork icon marks a fork commit, and a down-arrow icon marks an upstream commit. A `#123` in a commit subject links to the pull request of its repository. Merge commits do not show.
- **Upstream tab:** the upstream main commits that fork main does not have yet. Above them, the open pull request "chore(sync): merge pingdotgg/t3code main" of the merge agent, with its Fork CI state. Without one, the tab says that the merge agent runs once a day.
- **Ask agent:** opens a thread in the fork project of the same machine, with a changelog chip and a prompt to read and send. The fork project is the first project whose repository is `Yarden-zamir/t3code`, as the only remote or as `origin` beside an `upstream` remote. Without one, the menu shows an error.
- **Limits:**
  - The server reads GitHub with the GitHub credential of its machine (settings, `GH_TOKEN` or `gh auth login`). Without a credential, the changelog shows the GitHub error.
  - Each release costs a few GitHub requests once, more when it has many commits: the server keeps the changes of a release while it runs. Every 30 minutes, the server loads the 10 newest releases ahead. The timeline shows 10 releases first, and a button below adds 10 more. The oldest listed release has no earlier release, so it shows no commits. A range of more than 500 commits stops at 500 with a note.
  - When GitHub does not answer, the update popover shows the release notes instead.

### Central build caches

Local builds can keep their disposable Vite caches outside checkouts.

- **Setting:** `T3_FORK_CENTRAL_BUILD_CACHE=1` in the build environment (off by default). `XDG_CACHE_HOME` chooses the cache base; otherwise it is `~/.cache`. No installed-app setting is needed.
- **Works on:** local web, server, desktop and marketing Vite tools and shared-client tests. Each canonical checkout path has its own SHA-256 key.
- **Limits:** existing local outputs are not moved or deleted. `node scripts/fork-build-cache-prune.ts --dry-run` previews central-only cleanup, with 14 days as the default age. See [operations](operations.md#central-build-caches).

### Machine checks in t3 doctor

`t3 doctor` lists setup problems of the machine before its database report, each with a fix. It only reads; `--fix` does not change them.

- **Setting:** none. The checks only print, so they always run.
- **Works on:** the `t3` CLI on macOS, Linux and Windows. Windows skips the file owner and mode checks.
- **Checks:** `service.env` keys that repeat, that the service ignores, or that conflict (`T3CODE_HOST` with `T3CODE_LAN`), and its mode; the `binaryPath` or `commandPath` of each enabled provider instance; enabled scheduled tasks whose project, folder, thread or provider instance is gone or off; root, and T3 files of another user or without write access. User docs: [Check the machine setup](../user/background-service.md#check-the-machine-setup).
- **Limits:** the check uses the shell environment, the instance’s overrides and T3’s CLI install folders. The service may have a different `PATH`. A task that follows the project default model gets no provider check. Gate scripts are not checked. It reads no remote machine and no kitshn state. Revisit when the service `PATH` is readable from the CLI.

### Maintainer tools

The maintainer procedures:

- Local deploy of a server or the Mac app: [Deploy a local build](operations.md#deploy-a-local-build).
- Fork merge: [Fork merge](operations.md#fork-merge).
- Fork CI: [Fork CI](operations.md#fork-ci).
- Failed runs on main: [Repair a failed run](../fork-agents.md#repair-a-failed-run). Nobody is called automatically.
- Central build caches: [Central build caches](#central-build-caches).

## Agents

### Local usage hubs

An agent with full access can add a local CLIProxyAPI hub to the server's usage sources. It can
request the management key privately, or read an existing owner-only key file on macOS or Linux.
The source belongs to that server; remove it in Settings > Providers > Usage sources.

- **Setting:** no toggle: full-access tool that writes the existing usage source setting.
- **Works on:** server, for web, desktop, mobile and agent tools.
- **Limits:** the hub URL must use a loopback IP address. Windows supports a private key request;
  importing a key from a file requires a server on macOS or Linux.

### Recover interrupted agents

Every agent runs as a child process of the T3 server, so an update, a crash or a quit stops them all. With this setting, the next server start sends each cut-off thread a short message, so that its agent continues.

- **Setting:** server settings `recoverInterruptedTurns` (off by default), `recoverInterruptedTurnsMessage` (default "Recover and continue") and `recoverInterruptedTurnsSubagentMessage` (default "Recover and continue. Your parent thread was also restarted."). Settings > Maintenance > Updates > "Recover interrupted agents".
- **Works on:** server.
- A thread gets the message when the restart stopped its turn, or when its finished turn still had open background work: a native subagent, a monitor or a background shell. A delegated thread gets the subagent message.
- The thread shows the message as a "T3 Code restarted" notice. The agent receives the message text.
- No message goes to a thread that you stopped, snoozed or settled, to a turn that ended on its own, to a turn that waited for an answer, an approval or a secret, to a turn that did not start, to a thread without a saved provider session, or to a thread with newer work. Held queued messages stay held.
- **Limits:**
  - A native subagent, for example a Claude Code Task subagent, is not a T3 thread. The message to its parent covers it, with a note that names the stopped work.
  - Each stopped turn gets one message at most. After three recoveries in a row, the thread waits for you, so a restart loop stops.
  - A project that turns off "Continue threads after restarts" gets no message.

### Accounts

Settings > Accounts shows each account of a machine, whether it can take a thread now, and the groups in which accounts replace each other. A row says one state and one hint, for example "Full until 18:00" or "New threads start here now".

- **Setting:** server setting `instanceRollover.groups`. Each group has a stable `id`, a `name` and its ordered `instanceIds`. A group holds accounts of one provider, and an account is in one group at most. "Not in a group" lists every other account that has its own settings entry, or that is on and installed. Those that are off come last.
- **Works on:** web and desktop in Settings > Accounts, mobile at the top of Settings > Providers. Addresses are hidden on web until "Show addresses", also in "Add account". The mobile app shows no address there.
- **In the model picker, on web and desktop:** a group is one entry with its name. Picking it selects the first account of the group, in its order, that is on in the project, installed and signed in. Limits, models and options do not count for this. If none is, it selects the first whose sign-in is not known, and else the first that is on. When the draft or thread is already on an account of the group, picking the group keeps that account.
  - **The mobile app** shows each account as its own entry, as before. A new thread there starts on the account of the default model or of the model used last.
  - **New drafts:** a default model or the model used last means its group, so each new draft starts on that same first account. When the account does not list the model, the draft takes the default one of the account. A draft that has a choice keeps it when the account is full or signed out later. A send on a signed-out account fails and says why.
  - **The row "Account"** shows the account in use and its state. With "Continue on the next account" on, it also says "Goes on with the next account when full." Its menu lists the accounts of the group with their state. Choosing one is the same as picking that provider instance, in drafts and in started threads. An account that is off or signed out is disabled.
  - **The server knows nothing of this.** A selection is an account, and the server uses the one that it gets. Only the switch at a limit moves a thread by itself. Scheduled tasks and agents use the account that they name.
- **Add account (Claude):** takes a name and proposes the folder `~/.claude_<name>`. It looks first and shows what it found and what it will do. Then it makes the folder with mode 700 and relative links to the first account of the group, saves the instance in the group, and asks for the sign-in when the folder has none. The links come before the sign-in, because Claude Code makes real folders in their place.
  - **Shared:** `projects`, `settings.json`, `CLAUDE.md`, `keybindings.json`, `skills`, `plugins`, `hooks`, `agents` and `commands`, each only when the first account has it. So hooks and permissions are the same in a group.
  - **Separate:** the sign-in, `.claude.json` with your own MCP servers, and what Claude Code writes for itself.
  - **Copied from the first account:** the program path, launch arguments, compaction, custom models, variables whose name does not look like a credential, and "off in this project".
  - **A folder that exists** is taken over with its sign-in. A `projects` folder with content is never touched. Another file or folder in the way stays as `<name>.before-t3`, and an older one is never replaced. A link to another place stays.
  - The first account needs a folder, which Claude Code makes at its first sign-in. Without one, "Add account" refuses before it makes anything.
  - The links and the saved account come from the same settings, under one lock. Each step can run again after a failure. "Add account" again with the same folder goes on where it stopped. An account whose `CLAUDE_CONFIG_DIR` comes from a secret provider is refused, because its folder is not in the settings.
- **Share again:** a row says when an account has its own settings or conversations. "Share again" makes the missing links and always creates the instance again, which stops a thread that runs on it. No server restart is needed. The menu of the row offers it in every state, also for an account that did not start again. A Windows server shares no folders, so the menu leaves it out there.
- **Who may change accounts:** a session with `providers:manage` and `settings:write`. A guest link reaches none of it. The server accepts only a folder below the home folder of its user, also after every link.
- **Agents:** `t3_accounts` reads, adds, shares, renames, moves and takes out of a group. A change needs a full-access caller, as for `t3_provider_instance_update`. `sign_out` and `remove` wait for the approval of a person. A sign-in always needs a person. The tool never shows an address.
- **Limits:**
  - The hint about new threads follows the default model of the machine, or else the model last used on this device. A project with its own default can start elsewhere.
  - A picked account without the chosen model can keep the name of that model until you pick another one. Revisit when groups hold accounts with different plans.
  - A picked account that is turned off before the send is replaced by another provider instance, as without groups. Revisit when that surprises people.
  - The group entry is not on mobile. Revisit when it proves itself on web and desktop.
  - A new draft can start on a full account, because limits do not count. Turn on "Continue on the next account" to have it go on. Revisit when people start on full accounts often and leave the switch off.
  - A favorite model belongs to one account. Its star is missing while the picker shows another account of the group. Revisit when people with groups ask for shared stars.
  - The default and the fallback model have no row "Account", because a new draft starts on the first ready account anyway.
  - "Add account" is for Claude on macOS and Linux. Add other providers in Settings > Providers and move them into a group. Revisit when Codex accounts need the same.
  - A variable or launch argument that holds a credential under an unusual name is copied. Mark it as sensitive to keep it out.

### Continue on the next account

At a usage limit, a thread continues on another account (provider instance) of its group: the same thread, the same conversation, and one line such as "First is full until 18:00. Continued on Second." It goes to the first other instance in the order of the group that has room, and stays there until that one is full too. While all are full, the thread waits as it does without this setting, and moves as soon as another instance gets room.

- **Setting:** server setting `instanceRollover.enabled` (off by default). Settings > Accounts > "Continue on the next account". A removed instance leaves its group. A group with one instance is allowed and never switches.
- **Works on:** server, for every client.
- **Cost of a switch:** the new account cannot use the thinking of the earlier one, and it reads much of the conversation again, once, from its own limit. Claude Code adds its own line "Claude can't use thinking from another organization" to the thread. Revisit when Claude Code marks that line, so that it can join the line of the switch.
- **Shared conversations:** two Claude instances resume the same session when their `projects` folders are the same real folder, for example with the link that [Accounts](#accounts) makes. This also applies when you switch the instance by hand, and while the setting is off. A link that you make by hand counts after a restart of the server. Logins, settings and limits stay separate per config directory. Codex, Cursor and OpenCode instances that already share their session store resume too. Without a shared store, the other instance starts with a copy of the messages in the thread.
- **Which instance has room:** one that is on in the project, installed, signed in, offers the model of the thread, and has no used-up limit for that model in its usage report. An instance that refused this thread stays out until its reset. When it named no reset, or one in the past, it stays out for 5 hours.
- **While all are full:** "Resume after usage limits", "Snooze until limits reset" and the buttons of the thread decide about its present instance, as without this setting. The switch looks for another instance until the reset of the present one. Without a reset time it looks for 24 hours after the first refusal.
- **Your own actions win:** a thread that you stopped, archived or settled, one with an open question, one that you moved to another model by hand, one that you snoozed (until it wakes), and one whose auto-resume you cancelled does not switch. A snooze that the limit itself set ends with the switch. The server checks this again right before the thread continues.
- **Delegated threads and scheduled runs:** the parent and the task see one run that goes on when another instance has room at that moment. Otherwise they get the failure at once, and the thread does not switch later.
- **Queued messages:** stay behind the continued run, and move to the new instance as they are.
- **Limits:**
  - When you turn it on, threads that wait at a limit at that moment switch too.
  - An instance whose sign-in state is unknown is not used. Revisit when a provider that cannot report it is worth a group.
  - After a server crash during a switch, the queue of the thread waits for you, as after any crash of a turn that starts.
  - With "Snooze until limits reset" on, a snooze that you set in the seconds before the limit sets its own is replaced by that one, so it does not hold the switch.
  - A scheduled run that waits at a limit when the server restarts switches only while its task still waits for it, not after you deleted the task or it ran again.

### Background work details

Background work notifications name their tasks and output files. Clicking the status icon of a background work notification opens a details popover with the originating command or prompt and output file link, and markdown links in its description open. Live running background work uses upstream's inline **Details** panel.

- **Setting:** client setting `backgroundWorkDetails` (on by default). Settings > General > Display > "Background work details".
- **Works on:** web, desktop.
- **Limits:** the mobile app shows only upstream pending work. Revisit when mobile users need notification task names and output files.

### Pull requests from origin

A fork checkout lists, reads and watches the pull requests of its fork, not of upstream. Upstream T3 names a checkout by its `upstream` remote first. With this setting, `origin` comes first.

- **Setting:** server setting `preferOriginRemote` (off by default). Settings > Source control > Fork checkouts > "Pull requests from origin".
- **Works on:** server, so every client.
- **Limits:** pull request creation and the pull request of the current branch follow gh's default repository, then `upstream`. Run `gh repo set-default <owner>/<fork>` in each fork checkout. Revisit if a fork checkout without a gh default creates a pull request on upstream.

### Pull request watch remark filter

Selects which comments and reviews wake an agent that watches a pull request.

- **Setting:** server setting `pullRequestWatchRemarkFilter` with `authorAssociations`, `authorLogins` and `agentMarker` (all empty by default). Settings > Source control > Pull request watch: "Roles that wake agents", "Logins that wake agents" and "Agent remark marker".
- **Works on:** server. Edit it on web or desktop.
- With both lists empty, the upstream rule applies: a remark wakes the agent unless the account of the server wrote it.
- With a list set, a remark wakes the agent only when its author matches a role (`OWNER`, `MEMBER`, `COLLABORATOR` and so on) or a login. Logins compare without case. The own-account rule does not apply then.
- A remark that contains `agentMarker`, for example `<!-- agent -->`, never wakes the agent.
- Check, conflict and push news and the comment wake limit do not change.
- **Limits:** a GitHub App bot has no role, and only GitHub reports roles. On other hosts, and for bots, use `authorLogins`.

### Subagents watch pull requests

A subagent watches the pull requests that it opened, and each result goes to its parent. Upstream lets only the parent watch. See [Subagents and delegation](../user/subagents.md).

- One thread watches a pull request among an outermost parent and all subagents below it, at any depth.
- Archiving or settling a parent ends the watches below it within two minutes, without a wake. No wake starts a turn meanwhile. A parent that comes back before that hears its subagents as before. Nobody can start a watch below an archived or settled parent. T3 says so and asks to open the parent again. Another thread of the family can take over the pull request at once.
- Automatic settling waits until the watches below a thread ended. A thread with such a watch therefore stays in the active list.
- To end a watch below without a wake, merge with `pull_request_merge`. It ends the watches for exactly the pull requests that it merged, also without a number and in a stack. After a merge or close in the shell, the subagent wakes once and reports it.
- The newest work decides whether a cancelled subagent reports. A message of another agent does not count.
- **Setting:** no toggle.
- **Works on:** server, for every provider with T3's agent tools. Not for a subagent on a linked machine.
- **Limits:** the subagent also wakes once when a merge that the host only queued lands, and when T3 reads the merge before the tool ended the watch.

### Agent session import limits

Sets how far back recent Claude Code and Codex sessions are offered for import, and how many messages an imported session keeps.

- **Setting:** server settings `agentSessionImportWindowDays` (default 30, 1 to 3650) and `agentSessionImportMaxMessages` (default 200, 1 to 10000). Settings > Threads > New projects > "Session import window" and "Imported messages per session".
- **Works on:** server.
- An imported session keeps its first user message and the newest messages up to the limit.

### Issue tracker bindings for agents

An agent can see and change which Jira projects or Linear teams a project reads, as Settings > Source control & issues does. `list_issue_trackers` shows each tracker account, its scope keys and the bindings. `bind_issue_tracker` binds or unbinds one or more projects.

- **Setting:** no toggle. Binding needs a full-access caller, the same as the settings write that the Settings page uses.
- **Works on:** server, for agent tools.
- **Limits:** an agent cannot connect or disconnect a tracker account; connect it in Settings. A scope that the account does not list is bound anyway and reported in `unlistedScopes`, because a tracker can list fewer scopes than the account reaches. Revisit when trackers list every scope.

### Agent issue edits and list filters

An agent edits an issue's title, body, labels or assignees with `update_issue`, as the issue detail panel does. `list_issues` takes the same filters as the Issues page: labels, assignee, involvement, sort, and the tracker's own fields in `filters`. `read_issue` returns tracker-only fields in `properties`, such as Jira's Priority and Sprint. `create_issue` takes an `issueType` on Jira.

- Each tracker declares its own filter fields in `capabilities.filters`, and its candidates list their values. The Issues page shows them without a list of its own. Jira offers component and sprint. GitHub, GitLab and Linear offer none.
- A listing with a field that a tracker does not offer skips that tracker's scopes.
- On web, the issue detail lists Jira's type, priority, parent, sprint, components and fix versions under Assignees, read-only. A Jira site without the agile API shows no sprint.
- **Setting:** no toggle. `update_issue` needs a caller that may write, as `set_issue_state` does.
- **Works on:** server, for agent tools. Every tracker that can edit issues. Filter fields: web.

### Issue watch

A thread can watch a linked issue, as it can watch a pull request. T3 wakes the thread with one message per sweep that lists the changes: status, assignees, close or reopen, new comments, and new child issues. The watch ends with that message when the issue closes, and after 8 failed reads in a row. `watch_issue` links the issue if needed and starts the watch. `unwatch_issue` stops it. `list_thread_issues` shows `watching`. In the web thread details and linked items panel, the eye button on an issue row starts or stops the watch.

- The sweep runs every 2 minutes. Jira answers one JQL search per project and site for the issues that changed; T3 reads only those. A tracker without such a search has each watched issue read at most every 10 minutes.
- Child issues: Jira subtasks and an epic's issues, and GitHub sub-issues on github.com. GitHub Enterprise Server, GitLab, Linear and the other trackers report no children.
- An edit that the thread's own agent makes with `set_issue_state`, `update_issue` or `comment_on_issue` does not wake it. A close by the agent ends the watch without a message.
- A watch pauses while its thread is archived, settled, moved or a subagent, and resumes with the news when the thread is active again.
- **Setting:** no toggle.
- **Works on:** server, agent tools and web. A device without permission to operate threads sees the watch state with the eye button disabled.
- **Limits:** an edit through the tracker's own site or CLI by the agent's account still wakes the thread. Another person's change in the moment between an agent edit and its re-read is absorbed without a wake. While a wake waits in a busy thread's queue, T3 rereads the watched issues each sweep; revisit if busy threads strain a tracker quota.

### Publish to kitshn

Agents publish a file or a folder with `kitshn publish <path>` in their shell, and get its web address. T3 has no publish tool. The shell holds `KITSHN_ATTEST_FILE`, so the command runs as the agent's thread and kitshn applies the grants of that thread. kitshn decides what a page is, which files it takes, who can open it and what an approver reads: see [`kitshn publish`](https://github.com/Yarden-zamir/kitshn/blob/main/docs/user/local-cli.md#publish-a-file-or-folder-kitshn-publish). The kitshn skill explains the options to agents.

- **Setting:** none in T3. Join the machine to kitshn 3, and let the thread (`<placeId>/t3:thread-<threadId>`) control a Room or ask its owner there.
- **Same path, same page:** kitshn remembers the page for each thread and path. Another thread updates it with `--to <page>`.
- **Address:** `kitshn publish <path> --name <name>` names a new page and so its address. `kitshn address <page> <hostname>` gives a page an exact hostname. `<page>` is a card ID, an address or a title. The old address stops at once.
- **Approval:** when kitshn makes an Ask, both commands print its link and exit with code 3. The agent tells the user and runs the same command again after the approval. Both take `--json` and `--wait-for-approval <seconds>`.
- **Limits:** T3 does not check the path. The command can publish any file that the agent's shell can read; kitshn leaves out hidden files, links and `node_modules`.

### kitshn provider

The server is the plugin `t3` of the kitshn 3 daemon on its machine. Without kitshn 3, the server works as upstream T3 Code, with no machine features.

- **Start:** join the machine with `kitshn join <code> --server <address>`. The server connects whenever the daemon runs, and reconnects by itself. For the first 10 seconds without the daemon, calls wait for it, and the site address and the agent instructions stay. Turning kitshn off in T3 clears everything at once. A session end that failed runs again later, also after a restart.
- **Socket:** `plugins.sock` in the data folder of the daemon on macOS and Linux, the pipe `\\.\pipe\kitshn-plugins` on Windows, or the path in `KITSHN_PLUGINS_SOCKET`. On macOS and Linux, only the OS user of the daemon can open it, so run the server as that user. For another user, see [Set up a headless Linux machine](operations.md#set-up-a-headless-linux-machine).
- **One server per machine:** the daemon accepts the first live `t3` connection and refuses a second one. A dev server never registers, and `T3CODE_KITSHN=off` keeps a server off kitshn.
- **Agent shells:** each agent shell gets `KITSHN_ATTEST_FILE`, the path of an owner-only file that proves its thread. The `kitshn` CLI reads it on each call, so kitshn sees the leaf `<placeId>/t3:thread-<threadId>` in the Member set `<placeId>/t3:agents`. That leaf has only the grants that the owner gives it, never the grants of the machine.
- **No other identity:** without a valid file, for example before the daemon signed for the first time or in a shell that belongs to no single thread, the CLI refuses and never uses the `kitshn login` of the machine's user. This prevents mistakes, not a hostile agent: an agent with a shell runs as the user of the machine and can change its own environment.
- **Long thread ids:** a thread whose id has more than 121 characters is `thread-sha256:<hash of its id>` on kitshn. For a grant, run `kitshn op state.read` once in its shell, and then `kitshn whoami`, which prints its Member id.
- **Ops and tools:** the T3 card has the ops in [Cards](#cards), `t3.set_setting`, `t3.set_shared_setting` and the [history retention](#history-retention) ops; `kitshn ops` lists them. Only the owner joins machines. T3 has no MCP tools for kitshn. Agents use `kitshn state`, `kitshn run`, `kitshn op`, `kitshn publish` and `kitshn address`.
- **Diagnostics:** kitshn gets redacted diagnostics, with program names and never their arguments, and with secrets in error texts replaced.
- **Limits:**
  - An attestation lives 1 hour, and the server renews it every 30 minutes. While the server is stopped, agent calls get refusals after at most 1 hour.
  - Cursor and OpenCode 2 run the shells of all their threads in one process, so kitshn refuses there. Revisit when they take an environment or a documented session for each shell.
  - An external OpenCode server keeps the environment that it was started with, so T3 cannot set or blank the identity of its shells. Revisit when OpenCode takes an environment for each session.
  - A terminal thread is the user's own shell. It holds no thread identity, and kitshn there uses the login of the user.

### Scheduled task model

A scheduled task runs on any provider instance, or on the project default model. Pick it in the scheduled task editor.

The model applies to runs that launch a new thread. A run that posts into a bound thread uses the current model of that thread.

`list_scheduled_tasks` reports the projects it checked in `coverage.projectIds`, including projects with no tasks. `coverage.scope` identifies the query as `all`, `project` or `task`. A thread defaults to its own project. If the project lookup fails, `coverage.partial` is true and the result still includes projects found in the task list.

The webhook URL comes from T3 Connect. Without T3 Connect, a machine on kitshn uses its [T3 site](#t3-site): `https://<site>/api/hooks/<task>/<token>`. A caller of that URL needs a Cloudflare Access service token. `schedule_task` and `list_scheduled_tasks` then add `webhookNeeds: "Cloudflare Access service token"`, and Settings shows the same note.

- **Works on:** web, desktop, mobile.
- **Limits:** a machine without T3 Connect and without a kitshn site has no webhook URL.

## Threads

### Worktree lifecycle

A thread worktree goes through four stages. The fork adds three server settings to upstream's worktree location and storage cleanup rules.

| Stage   | What it decides                   | Setting                                                                          |
| ------- | --------------------------------- | -------------------------------------------------------------------------------- |
| Place   | Where a new worktree goes         | `worktreePathTemplate` (empty by default: the worktree location applies)         |
| Keep    | What stays while a thread is idle | `worktreeArtifactsAfterDays` (off by default; 1–3650 days)                       |
| Clean   | When the folder and the branch go | Upstream cleanup rules for the folder; `restoreWorktreesOnResume` for the branch |
| Restore | What resume rebuilds              | `restoreWorktreesOnResume` (off by default)                                      |

All three are in Settings > Worktrees > Creation: "Worktree path template", "Evict worktree artifacts" and "Restore worktrees on resume". The stages work on the server, for web, desktop, mobile, agent tools and scheduled turns.

#### Place

A template decides where new worktrees go, for example next to `main/` in a `.bare` container.

- The variables are `{worktrees}` (the worktree location), `{repoDir}` (the checkout, or the `.bare` container), `{repo}` (the folder name of `{repoDir}`), `{branch}` (with `/` changed to `-`) and `{branchLeaf}` (the last part of the branch). The template must hold `{branch}` or `{branchLeaf}`.
- For a `.bare` container, use `{repoDir}/{branchLeaf}`. A worktree for `feat/api/abc-123-auth` then goes to `<container>/abc-123-auth`, next to `main/`.
- In a normal clone, a template path inside a checkout uses the default worktree location instead, so `{repoDir}/{branchLeaf}` works for both layouts. To place normal clone worktrees elsewhere, use `{worktrees}/{repo}/{branch}` or `{repoDir}/../{repo}-{branch}`.
- With a template, an auto-named thread names its branch from the first six words of its first message, so the folder and the branch keep the same name. The static branch naming mode adds its prefix. A taken name gets a `-1`, `-2` suffix. After 100 taken suffixes, the thread keeps its temporary `t3/<id>` branch. When a branch such as `t3` blocks `t3/x`, the name becomes `t3-x`.
- Storage cleanup treats a template worktree outside the worktree location as managed, because T3 marks the worktrees that it creates.
- **Limits:** a branch that you type, and a pull request branch, keep their names. If their folder exists, the launch fails and names the folder. Use `{branch}` when different branches end in the same last part.

#### Keep

The folder, the branch and the saved path of a thread stay until a clean rule applies. With `worktreeArtifactsAfterDays` set, ignored build outputs go before dependencies, and the worktree and its branch stay. The storage cleanup report splits logical file bytes and folder counts into Android builds, Gradle caches, other builds, other caches and `node_modules`. These are not recorded as physical space freed: pnpm files can share APFS blocks with its store. Evicted dependencies run normal project setup before the next turn, even if eviction has since been switched off. Build outputs do not trigger setup or an extra build step on resume; the agent's next build recreates them.

- **Eligibility:** this protects process cwds and T3-known active work. A single idle thread must own the checkout. It must be inactive for the configured days, or settled for one minute. Shared threads and subagents, running, queued or pending work, setup, builds, open terminals and uncertain process visibility keep artifacts. T3 metadata naming the worktree blocks cleanup even when its cwd is higher. Any process cwd in the checkout, a descendant or its container (the immediate parent holding sibling worktrees) also blocks cleanup. A deleted or unreadable cwd blocks cleanup only when its old path is in the checkout, a descendant or its container. The nearest readable folder above it gives that path. This rule also applies to T3 terminal and provider session cwds. A project setup script must be configured. These guards stay independent of the process scan and run again before deletion.
- **Files:** exact reviewed relative paths only, including `apps/mobile/android/app/build`; there is no arbitrary `build` or `dist` basename rule. Dependency paths are expanded from workspace declarations into exact `node_modules` paths. Git must ignore each folder and track no file within it. Extension and path rules classify conservatively; they do not prove where a file came from or distinguish every hand-written ignored `.js` or `.json` file from generated output. A `.env*` file, secret, original source or unknown content, `_shared` link, or link outside the checkout keeps the whole folder. For an unrecognized file type, the report says the folder was kept and gives its reason and an example path. Kotlin incremental table exceptions apply only under `kotlin/<task>/cacheable/caches-jvm/`. Shared pnpm storage is not managed by this feature.
- **Limits:** orphan Git worktrees without a stored T3 thread are excluded. A clean process list does not prove no external activity. A process above the container, such as one with cwd `$HOME` or `/`, can still act on the worktree through an absolute path; revisit if a real tool does that. T3-known active work remains protected independently of that cwd bound. Process checks support macOS and Linux. Other systems keep artifacts until inspection is available. This setting does not change upstream whole-worktree cleanup rules. With [central build caches](#central-build-caches) on, `apps/mobile/android/app/build` is a link, so this feature keeps it. Use `node scripts/fork-build-cache-prune.ts` for the central caches.

#### Clean

Upstream's storage cleanup rules decide when a worktree folder goes (Settings > Storage, and per project). With `restoreWorktreesOnResume` on, each cleanup run also deletes the local branch of a thread worktree whose folder is gone, when restore can rebuild that branch. This keeps a repeated message, such as a scheduled task, from using up all branch name suffixes.

- **Rule:** cleanup deletes a branch only when all of these are true. No Git worktree registration uses it, also one whose folder is gone. It is not the default branch of `origin`. No thread folder that names it still exists. If a thread that can still resume names it, including an archived thread, its tip is on `origin`'s default branch, because restore recreates a deleted branch from there. If only deleted threads name it, each commit is on the default branch or on a remote-tracking ref. A branch with other commits always stays.
- **See it:** the storage cleanup report shows "Deleted branch …" with the reason, and the server log has one line for each deleted branch.
- **Limits:** without `origin` or its default branch (`refs/remotes/origin/HEAD`), every branch stays. A stale remote-tracking ref counts as on the remote; cleanup does not fetch for it. A branch with a squash-merged pull request has commits beyond the default branch, so it stays. Revisit this when such branches pile up.

#### Restore

Restore a missing worktree at its saved path before starting the next turn. An existing folder starts as it is, on any branch, as upstream does. After artifact eviction, setup runs in it when it is still a worktree of the project. If its branch still exists, recovery preserves it. If the branch was deleted, recovery fetches origin's default branch and creates the saved branch name from that revision. When cleanup removed a worktree that had another branch or a commit checked out, recovery brings that back instead, as upstream does. The thread warns that earlier uncommitted work is not in the recreated checkout. Project setup runs before the agent starts. Dependencies that artifact eviction removed also run normal setup. A missing `node_modules` that eviction did not remove does not run setup. The thread shows the restore as an activity. A stopped, failed or crashed setup closes that activity, and so does a server restart during setup. Missing build outputs do not add a setup or build step on resume; the next build recreates them.

- **Way out:** when the folder of a branch worktree is gone and cannot be restored, the failure row offers "Recreate on a new branch" on web and desktop. It creates a worktree on `<branch>-restored`, or with `-2` and so on when that name is taken, from the old branch when it still exists, otherwise from the default branch, and without a known default branch from the one that the project has checked out. It runs project setup and sends the message of the latest failed run again, as the user who clicked, before the messages that the failure held. If only the message fails, the thread has already moved, and the button shows the error: send the message yourself. A lead agent moves such a thread with `t3_worktree_handoff` and its `threadId`, then sends it the next task with `t3_thread_send`.
- **Limits:** a conflicting path stops recovery and setup after eviction. A failed recovery fails the turn with the reason ("Couldn't restore thread workspace"). Only this checkout's Git registration is repaired; no broad prune runs. When its branch exists, its saved index and refs, including staged changes, stay. Existing branches are never reset. Deleted-branch recovery requires a reachable origin with a discoverable default branch; its old index is not restored. Dependencies require a configured project setup script. When this setting is off, upstream's recovery runs unchanged: for a managed worktree path, it runs `git worktree prune` and adds the worktree again, without project setup. It creates a deleted branch from the current branch of the project, and a failed recovery fails the turn. Pending dependency restoration after artifact eviction still runs.

### History retention

Storage cleanup shortens old command and tool output, then clears it, once its turn has been over for a while. This output makes up most of a large database.

| Setting                       | Default | What it does                                                                                                                                                              |
| ----------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `toolOutputTruncateAfterDays` | 14 days | Shortens output above 4,000 characters to the first 2,000 and last 1,000, in whole lines where possible, with a line that says how much went. Removes inline image bytes. |
| `toolOutputClearAfterDays`    | 90 days | Replaces the output with "Output cleared by storage retention." Output of 200 characters or less stays.                                                                   |

Both are server settings (1 to 3650 days, or off; only for servers that support them), in Settings > Maintenance > History retention, next to "Keep usage history" (upstream `usageHistoryRetentionDays`).

- **What stays:** only finished commands and tool calls of finished runs change. Messages, reasoning, plans, file changes, inline renders and all running work. A cleared output keeps its outcome, so a failed call still reads as failed.
- **When:** each storage cleanup run: hourly, soon after a change of either age, and on Settings > Maintenance > Cleanup > Delete now. The last run summary counts the shortened and cleared items and the freed bytes.
- **Clear all past tool outputs:** Settings > Maintenance > History retention > "Clear all…" clears every finished output now, whatever the ages, also when both are off. Outputs of 200 characters or less stay. The dialog shows a dry run for each machine first. You cannot undo it.
- **Agents:** the kitshn ops `t3.storage_retention_status` (level view: settings, policy locks, last run and a dry run of `mode` `configured` or `clear-all`) and `t3.storage_retention_run` (level control, only with `"confirm": true`; without it, a dry run). `configured` is all of Delete now, also its worktree, browser artifact and log cleanup.
- **Safe states:** Restore defaults leaves both ages alone. A settings file that the server cannot read turns both off until it is fixed. A managed policy that locks `toolOutputClearAfterDays` off also refuses "Clear all…". A change to off stops a running cleanup by age, not a "Clear all…".
- **Disk space:** the database file shrinks after compaction. A database with incremental `auto_vacuum` returns the space by itself. Otherwise use the restart in Settings > Maintenance, or run `t3 doctor --fix` with T3 Code stopped, which also turns on incremental `auto_vacuum` for later cleanups.
- **Works on:** server, for every client. The mobile app has no Storage settings; change them on web or desktop, or with `kitshn op t3.set_setting`.
- **Limits:** a long first pass runs in the background. The newest event of each thread stream can hold an old output until that thread changes again, and a full projection rebuild would restore that output. The note is English.

### Auto-settle waits for background commands

Auto-settle skips a thread while a background command of its agent runs, for example a typecheck that a Claude agent started with `run_in_background`. Settling stops the agent session, and that kills the command before it can wake the agent. Upstream auto-settle waits only for monitors, background agents and other background tasks.

- **Setting:** `autoSettleWaitsForBackgroundCommands` (server setting, off by default). Settings > Threads > Auto-settle > "Auto-settle waits for background commands".
- **Works on:** server, for every provider that reports background commands. Manual settle still stops the session.
- **Limits:** a command left running, such as a dev server, holds the thread until the session releases idle background work (`DEFAULT_MAX_IDLE_PIN_MS` in `apps/server/src/orchestration-v2/ProviderSessionManager.ts`). Revisit this if threads with dev servers stay unsettled too long.

### Middle-click to settle

Middle-click a thread in the sidebar to settle just that thread. If you settle another thread, the current conversation stays open. Settling the current thread follows the same navigation rules as the Settle button. Choose **Undo** to bring it back.

On web and desktop, **Settings → General → Sidebar → Middle-click to settle** (`sidebarMiddleClickToSettle`, client setting) is on by default. The shortcut leaves buttons, links, settled threads and snoozed threads alone.

### Sidebar tabs

Tabs under the sidebar search hold threads. A thread lives in one tab, so the tabs act like folders.

- **Setting:** client settings `sidebarTabsEnabled` (off by default) and `sidebarTabSingleThreadOpens` (off by default). Settings > General > Sidebar > "Sidebar tabs" and "Single-thread tabs". The tabs are the server setting `sidebarTabs` of the primary server. kitshn syncs them to every machine. The server setting `mobileSidebarTabs` (off by default, Settings > Appearance > Mobile app) is for mobile.
- **Works on:** web, desktop and T3 Nitro.
- **Use it:**
  - The first tab, "Threads", holds every thread that is in no other tab. It can be renamed, and it can show all threads.
  - Drag a thread onto a tab to assign it to that tab. During a drag, a + shows at the end of the bar. A drop on it makes a new tab.
  - Right-click the bar outside a tab and pick "New tab" to make an empty tab. Right-click a tab, or click the sliders button of the open tab, to rename it, pick its icon, edit its rules, move it or delete it. In the Up next sidebar, point at the tabs to get a + for a new tab.
  - Rules put threads in a tab. A thread matches a tab when it matches every rule. Rules compare the repository, the repository owner, the status, whether the thread is unread or woke up from a snooze, the provider, the creator, the background work and the title. A finished thread that you have not opened has the status "Done" and also "Ready". For a terminal thread, a rule compares the status that its row shows. On web and desktop, the thread that you have open keeps its row in the tab when a rule stops matching, until you open another thread, switch the tab or change the tabs. A repository rule matches on every machine.
  - A thread lives in the tab that you assigned it to. Otherwise it lives in the first tab, from left to right, whose rules match. Otherwise it lives in "Threads".
  - A rule on "Tab" makes a view: a tab that shows the threads of other tabs. Pick Tab > "Any tab" for an "All" tab.
  - A tab shows the status of its most urgent thread. Settled and snoozed threads stay in the Settled and Snoozed shelves of their tab.
  - With "Single-thread tabs", a tab with one thread shows that thread on its tab, and a click opens it.
  - Each tab has an icon, or a dot by default. Turn off "Show the name on the tab" to show the icon only.
  - **Mute other tabs** in the editor of a tab: while that tab is open and the window has the focus, in-app notifications and sounds of threads in other tabs wait. A bell with a line marks the open tab. Go to another tab and the notifications show, without a sound. Go back and they hide again. A notification that waited says what the thread asks when it shows. It does not show when you opened the thread meanwhile or answered on another device. While its machine is not connected, it goes on waiting. Of each thread that waits, only the last one shows. At most three in-app notifications of threads show at a time. The others wait until one goes. While the window does not have the focus, system notifications come as before.
  - Tabs that do not fit go to a "+N" menu. Drag a tab to move it; the first tab stays first.
  - Search covers every tab. A thread that you open from a link or a notification shows its tab.
  - **On the phone** (T3 Nitro): the tabs are above the Chats list, each with the status of its most urgent thread and the number of threads that want you. Tap a tab to open it. Hold a tab, or tap the sliders button at the end of the bar, to edit, move or delete it or to make a new one. **Edit tab** has the name, the icon and "Show the name on the tab". Hold a thread and pick **Assign to tab**. An empty tab says why it is empty. A thread that you open from a link or a notification opens its tab in Chats too. The tabs come from the first machine in the list of the phone that has `mobileSidebarTabs` on. The phone sends each change to that machine as one step, such as a new name. One change saves at a time, and the phone shows it when the machine answers. The machine applies it to the tabs that it has then, so a change from another device stays, and gives the result to kitshn. While the machine is not connected or has an older T3 Code, the entries that change tabs are grey and say why.
  - Quick changes to the tabs build on each other, also while the server still saves the first one.
- **Limits:**
  - The hosted app at app.t3.codes has no primary server to keep the tabs, so it shows no tabs. Revisit if hosted clients get a place for shared settings.
  - Web and desktop save all tabs at once. When they do that at the same moment as another device, the last save wins. Revisit if tabs get lost in practice: the phone sends single changes (`sidebarTabs.edit`), and web can use them too.
  - The phone does not edit rules, but keeps them. It has no "Mute other tabs" and no single-thread tabs, and no swipe between tabs, because a swipe on a row already settles or snoozes the thread. Revisit the swipe if a row gets another way to do that.
  - On the phone, the number on the Settled shelf of a tab ends with "+" while older threads are not loaded. Each "Show more" in a tab reads one page of 25 older threads from each machine, so it can show fewer. "Move up" and "Move down" count the threads of the other tabs too.
  - A server that is not on kitshn keeps its tabs to itself.

### Up next

One ordered list of the threads that want you, from every machine. The next key follows it, so you can go through 30 threads with one key.

- **Setting:** client settings `upNextEnabled` (off by default), `upNextIgnoresRead` ("Threads wait until you decide", on by default), `upNextPinnedFirst` ("Pinned threads first", on by default), `upNextTabs` ("This tab first") and `upNextThreadKeys` ("Rows of the sidebar"). Settings > General > Sidebar > "Up next". The rows are the server setting `upNextRules` of the primary environment, and kitshn syncs them.
- **Works on:** web, desktop and T3 Nitro (`apps/mobile-nitro`).
- **On the phone** (T3 Nitro):
  - **Setting:** Settings > General > "Up next", with `upNextEnabled`, `upNextIgnoresRead`, `upNextPinnedFirst` and, with tabs, `upNextTabs`. The phone takes a shared value of these from the first connected machine on kitshn. A change on the phone stays until the shared value changes again. Without kitshn, the phone keeps its own values. The rows come from the first machine in the list of the phone that has sent its settings.
  - **The list:** Chats shows the same order as the desktop. With [sidebar tabs](#sidebar-tabs) on the phone, each tab has its part of the list, and the next thread comes from the open tab first when `upNextTabs` says so. Without them, all tabs are one list. The groups are shelves below it. The machine and project filters of Chats apply. A search shows the normal results.
  - **The line** above the composer: **Done** settles the thread, **Later** snoozes it, and the button on the right goes to the next thread. A swipe to the left on the line does the same. It starts inside the screen, so the back gesture keeps the edges. Done and Later go on at once and have the normal Undo notice. After the last thread they go back to the list. A side chat and a delegated task have only the button on the right, because the list shows their parent.
  - A terminal thread has the line below its terminal, and Next types nothing there. The keyboard covers the line, so with Up next on a terminal thread opens with the keyboard closed: tap the terminal to type.
  - With text in the composer or a complete picked answer, the button sends it first and goes on as the message leaves. The send button itself stays in the thread. A send that fails later shows a dialog that opens the thread, also when Up next is off by then, and the text is back in its composer. When only the answer of the server got lost, the dialog says that the delivery is not confirmed.
  - A draft that was there when the button opened the thread, or that came back after a failed send, stays unsent until you change its text or its files or press the normal send button. After a restart of the app, a draft that came back counts as any other draft. A complete answer that cannot leave yet keeps you in the thread.
  - **Cost:** while the setting is off, nothing is worked out. At most one stream of the kitshn state is open, for the shared values. The phone asks one machine after the other. A machine outside kitshn has no stream until it reconnects or the app comes back to the front.
  - **Limits:** no order by hand, no actions on a group, and no editor for the rows. A subagent thread has no composer, so it has no line. An option that the user did not pick completely is not sent. An unsent message counts only on the device that has it.
- **The list:** it replaces the thread list of the sidebar. The threads that want you are on top. The others are in groups at the bottom: Nothing new, Working, Waiting, Snoozed and Settled. A thread that works is in Working or Waiting, also when it is pinned. The pinned ones are first in Working, Waiting and Nothing new. A colored line and a filled pin mark them everywhere.
  - Every thread that no agent works on is your turn, also after you read it. It leaves the list when you reply, settle, snooze or archive it. Nothing is read or unread then: no Done label, no Mark read and no Mark unread. Pinned threads wait like all others, on top of them. The group Nothing new becomes **Not in the list**. It holds the threads that your rules leave out and the idle ones of an offline machine, and it shows only when there are any.
  - With "Threads wait until you decide" off, opening a finished thread ends its wait, and it goes to Nothing new.
  - A thread with an unsent message is in the list too, after everything else, until you send or discard the message. No rule leaves it out. When the next key opens it, the key goes on from there and sends nothing until you do something in the thread.
  - The list stands still. Opening a thread moves your place to it. Next is the one below it, and after the last one the first. A tab that does not show the open thread starts at its top. A dashed border and the key mark it.
  - With read and unread, a thread that no longer waits stays dimmed in its place until you go back to the top.
  - Drag a thread to another place, onto a tab, or into the chat.
  - **Make this next** on an in-app notification puts that thread next in this window, even if a row rule left it out. Picking the same thread again moves its existing card. Opening it, hiding it, parking it, losing its connection or reloading clears the choice.
- **The tabs:** with sidebar tabs on, their names are above the search, each with the number of threads that want you. Each tab is a page. Swipe sideways with two fingers, click a name, or use the tab keys. One swipe moves one tab. Keep pushing to go further. A swipe over the tabs or their threads does not go back or forward, also with one tab, or when it began over the chat. A right-click on a name has the tab editor, the order, a new tab, the rules of Up next and actions for the threads of the tab that are awake.
- **All threads at once:** right-click a group. Mark its threads unread (where that counts), snooze, wake, settle, un-settle or archive them, or send a skill such as `catch-up` to all of them, whatever fits the group. A tab name has read, unread, snooze, settle and the skills for its threads that are not snoozed or settled. The number says how many threads can take the action. The others stay as they are, and so does a thread that left the group meanwhile. Settle and archive also leave threads alone that work, have work waiting (also what Stop held back) or ask something. A resume after the usage limit of the last run, also one that is not armed yet, and a program in a terminal of the thread or its side chats count as work too. The host looks at the terminals at that moment, and a host that does not answer counts as busy. The server checks that again (`onlyIfIdle` of `thread.archive` and `thread.settle`, also in `t3_thread_organize`), because another machine can start work after the question. The client sends such a command only over the open connection, and only to a server with the capability `threadOnlyIfIdle`. It never waits in the outbox. Without a connection or the capability, the thread stays. **Settle** for several selected threads in the normal sidebar takes the same path. The action has one notice with Undo from its start. Undo leaves a thread alone that changed again since. A settle, snooze, archive or pin, its opposite and a new place in the order end their own wait after 60 seconds, for every caller, and the notice then says that the change may still have happened: the change then no longer shows, nothing sends it again, and the list of the server says what happened. A machine that gave no answer is not asked again. At the end T3 Code names the threads that it left, with one reason for each kind. Snooze takes a thread that works, like the snooze of one thread, because its work goes on. Archive and skills ask first. For the settled group, T3 Code first loads the older threads that the list does not hold.
- **The next key** is the key of "Send and go to the next thread" (`composer.sendAndNextThread`). With an empty composer it opens the next thread. With text or a picked answer it sends first, and goes on as the message leaves, without waiting for the server. A send that then fails shows a notice with the thread. The line under the composer shows where it goes.
  - One press also leaves a thread that asks you something. The thread keeps its place, so you meet it again on the next way down.
  - At the end the key stays. Press it again to open a new thread. With Up next off, the key opens a new thread at once.
  - A message that you send with the key stays in the thread while a request is open that the message did not answer. A send from a side chat never moves the main window. A click on an answer, Approve or Decline stays.
  - "Later" goes on, too. Its arrow offers the snooze times. T3 Code cannot snooze an approval, so an approval has no arrow.
- **Order:** pinned threads, then threads that need an answer, then woken, failed, done and usage limit, then the ones without a result, such as a stopped run. In a row the longest wait is first. The key stays in the open tab while something waits there. Dragging a pinned thread moves it only among the pinned ones.
- **Rows:** Settings and the menu of the tabs open the same editor. Rows use the rules of [sidebar tabs](#sidebar-tabs). "Leave out" keeps threads out of every row.
- **Not listed:** settled, archived and snoozed threads, helper threads (their parent stands for them), and threads that a sidebar filter hides. Threads of an offline machine are counted as hidden.
- **Limits:**
  - The order by hand is only in this window, until a reload. Revisit if people sort the list on one device and work through it on another.
  - While questions in a tab stay open, the key goes around in that tab. Swipe to leave it. Revisit if that keeps people from the other tabs.
  - Thread groups and project folders show as single threads. Single-thread tabs open their page. A touch screen has no swipe, so tap a name.
  - A row with a rule from a newer version lists nothing. When two devices change the rows in the same moment, the last save wins.
  - On a machine that is offline or reconnecting, the key can leave a thread that shows an old approval. When its chat was never loaded, the key in the composer does nothing there.
  - A retry right after a send timed out can stay in the thread. An answer that is only a file does not count as started until you send it.
  - A terminal thread is listed, but has no line yet.
  - A thread that a rule row takes only while it is unread, in rows of your own, is taken always while reading does not count. The rules of the sidebar tabs still read it.
  - A draft that was sent or discarded in one window stays in the list of another window until a reload. Revisit if people work with several windows.
  - A search in the sidebar stops the running action of a group or a tab, because its list is then gone. Closing the sidebar stops nothing. Revisit if people search while a large group changes.
  - Undo does not notice when another machine un-settled a thread and settled it again.
  - A terminal with a custom shell always counts as a running program, and the notice says so. Outside a terminal thread, a builtin of the shell that waits, such as `read`, shows no sign of itself.
  - Only a thread whose last run ended with a result can be marked unread. An unsent message counts only on the device that has it.
  - With tabs on, the number of settled threads ends with "+" while older ones are not loaded, because only loading tells which tab they are in.
  - With [keyboard focus levels](#keyboard-focus-levels) on, opening a thread with Enter on its sidebar row puts the focus on the conversation, where the next key has another meaning. Go to the composer first.

### Waiting shelf

The sidebar lists threads that wait in a Waiting shelf, under the Working shelf.

- **Setting:** the Working shelf setting, client setting `sidebarWorkingShelfEnabled`. Settings > General > "Working section".
- **Works on:** web, desktop. The mobile app keeps these threads in its Working shelf.
- **Use it:** a thread is in the Waiting shelf when its run waits on another thread, or when background work that the agent waits on holds its completion (`forkThreadIsWaiting` in `packages/client-runtime/src/state/forkTerminalThreads.ts`). A thread is in one shelf only. Waiting wins over Working. The shelf has the count, the collapse toggle, the sort and the drag rules of the Working shelf. When no thread waits, the shelf does not show.
- **Limits:** the boring sidebar in Labs has no Working shelf, so it has no Waiting shelf.

### Pinned skills

A skill as a button in the composer, a key, and an entry in thread menus. Each one sends `$<name>`, the text that a person types.

- **Setting:** server setting `pinnedSkills`, a list of skill names in button order (empty by default). It has no row in Settings: the pin action sets it. Restore defaults keeps it. kitshn syncs it, and an agent changes it with `kitshn op t3.set_setting`.
- **Works on:** web, desktop, mobile. The mobile app shows and sends pins. Pin and unpin on web or desktop.
- **User page:** [Pinned skills](../user/pinned-skills.md).
- **Pin:** type `$` in the composer and pick "Pin as button". With the keyboard, open "Skills" in a thread menu and press Shift+F10 on a skill.
- **Button:** sends the skill with the text and attachments of the composer, as one message, by the normal send path. Text that already names the skill stays as it is. Buttons that do not fit go into the "…" menu. Right-click a button for "Keybindings…", "Insert without sending" and "Unpin".
- **Key:** the command `skill.<name>.run`, for example `skill.tools:review.run`. It has no default key. It works from the composer and the timeline, and not while you type in another field. In a side chat it goes to the side chat. While a queued message is edited there is no button, and the key sends nothing.
- **Thread menu:** the pinned skills, then "Skills" with every skill that a person may invoke. A pick goes to that thread without opening it and leaves its unsent draft alone. With several selected threads, only the pinned skills show, each with the number of threads that have it. The thread is read again directly before the send, so one that waits for an answer by then gets nothing.
- **Unknown skills:** a pin that a thread lacks stays hidden. The list comes from the folder of the thread; the machine's list counts only for a provider that has no folder lists. Claude's list counts also when its command probe failed. In a folder without a scan, the menu shows the pins and "Loading skills…" until the list or "Could not read the skills of this folder" is there. A send scans first when the list is missing or older than 5 minutes, and never sends an unknown name as text. After 30 seconds without an answer that thread gets nothing, and the other selected threads still get the skill.
- **Delivery to a working thread:** a skill waits its turn: buttons, keys and menus always queue it, whatever the follow-up setting says. The server starts it at once in an idle thread. Joining a turn can restart it, for example with an image or a changed model.
- **Limits:** Claude runs only the last skill that a message names as a native command. If the text of the composer names another skill, that one runs natively and the pinned one is a mention. When two devices pin in the same second, the last one wins. A server from before this feature drops a pin without a message. A skill that its folder lost since the last scan goes out as a name that the agent does not know. A queued skill runs on the provider that the thread has by then.

### Thread addressing

Thread links in chat open the thread in T3 Code, each message has a link of its own, and a thread address or thread link from another app opens the desktop app.

- **Setting:** server setting `threadAddressing` (off by default). Settings > Appearance > Thread links > "Thread addressing". In T3 Nitro: Settings > Threads > "Thread addressing".
- **Works on:** web, desktop, T3 Nitro on Android. T3 Nitro reads the setting of the server of the thread.
- **On:**
  - Upstream shows every `t3-thread://` link in chat as the chip of an attached thread. Thread addresses and app links become chips too, and open the thread in T3 Code.
  - **Copy message link** shows beside each message on web and desktop. In T3 Nitro it is the link button beside the copy button of a message. The command palette copies the message under the timeline cursor; bind `timeline.copyMessageLink` in Settings > Keybindings if needed.
  - A thread address opened from outside T3 Code, for example from Slack or GitHub, hands the thread to the desktop app. The browser tab then shows "Continue here" and "Open in desktop app".
- **Off:** links render as upstream renders them, and **Copy message link** is hidden. A link that names a message still opens the thread at that message.
- **Chips:**
  - The chip reads `t3code://threads/<environmentId>/<threadId>`, `https://<host>/<environmentId>/<threadId>`, and the attached-thread marker `[Thread: <title>; ref=<contextId>]` that agents copy.
  - An app link or a web address becomes a chip only when this client knows the environment. Copy keeps the link as written.
  - A `t3-thread://` link to a thread on another machine opens that thread when this client knows its environment.
  - A link that names a message shows a marker: `#` on web and desktop. T3 Nitro shows no marker.
- **Message links:** a thread link that names a message opens the thread at that message. The app loads earlier history and opens a folded turn when needed, scrolls to the message and highlights it for a moment.
  - **Forms:** `t3-thread://v2/<environmentId>/<threadId>#<messageId>`, `t3-thread://v1/<threadId>#<messageId>`, and a thread address or app link with `#<messageId>` or `?message=<messageId>`. A bare `t3-thread://` link in plain text works too, unless its message id has characters other than letters, digits and `_ % - . :`. Agents take `messageId` from `t3_thread_read`, also for a thread on another machine.
  - A message that the thread does not have shows "Message not found", and the thread stays open.
  - **History:** on web and desktop, each jump to a message is a history entry. This includes links, pins and citations. Back and Forward return to where you were in each entry. A scroll by hand adds no entry. No setting turns this off.
- **Desktop app:** only web browser tabs redirect. The desktop app, the installed web app and app.t3.codes never redirect.
- **Links from other apps:** the desktop app registers the `t3-thread` scheme next to `t3code` (`t3-thread-dev` and `t3code-dev` in development). T3 Nitro on Android registers only `t3-thread`, for `v2` links. A web page or app can open `t3-thread://v2/<environmentId>/<threadId>#<messageId>` or `t3code://threads/<environmentId>/<threadId>?message=<messageId>`; the message is optional. The app opens the thread like a chip in chat. On the desktop app, a thread of an environment that the app does not know shows "Thread on another machine". T3 Nitro opens such a thread read only, at its end, when a connected machine links to its machine, and else shows an alert with the id of the machine. A link only opens a thread; it never sends, starts, approves or pairs. In T3 Nitro, a link to a terminal thread whose shell is gone, such as after a server restart, shows **Start a new shell** and starts nothing before the tap. A link that waits for a machine opens nothing once you go to another screen. The OS hands these links to the app directly, so they work with `threadAddressing` off. The setting controls only the handoff from a browser tab. The old phone app claims the scheme too, so Android asks which app to use until you uninstall it.
- **MCP clients outside T3 Code:** a thread result gives `link`, the web address of the thread on the server that the client reached, and `appLink`, the `t3-thread://v2` link that opens the desktop app and the fork Android app, with `#<messageId>` for a message. The fork does not use upstream's app.t3.codes link. See [Fork tools for agents](../fork-agents.md#find-the-tools).
- **Limits:**
  - T3 Nitro scrolls to the message and does not highlight it. A link to a message of a terminal thread opens the terminal.
  - T3 Nitro writes a web address or app link of a known machine as a `t3-thread://` link before it shows the message, so **Copy link** of its chip copies that form. In indented code it changes the address too.
  - The app keeps the position of each history entry in memory, so after a reload Back opens the message of the entry again. In T3 Nitro, a jump in the same thread adds no Back step.
  - Copy thread, the thread chip and **Copy thread** in T3 Nitro copy a Markdown `t3-thread://v2` link, not upstream's `https://app.t3.codes/threads/…` link. That hosted link opens only the browser, because the fork APK is not associated with app.t3.codes. A pasted hosted link still becomes a chip. Revisit when the fork has a hosted app with App Links for `com.yardenzamir.t3code`.

### Scroll to message

A pill at the top of a chat goes to the start of the last message from the agent, for example after you read a long reply to its end. Its menu also goes to your last message and to the first unread message.

- **Setting:** client setting `scrollToMessage` (on by default), Settings > General > Display > "Scroll to message". The keys work without the pill. T3 Nitro has no setting for it.
- **Works on:** web and desktop, side chats, pop-outs and guest pages. T3 Nitro has the pill and the menu, without the unread entry.
- The pill shows only while a target starts above the view. When the last reply already starts on screen, the pill names and opens the first unread message instead, or else your last message.
- **Keys:** `timeline.scrollToReply` (`mod+arrowup`), `timeline.scrollToOwnMessage` (`mod+shift+arrowup`) and `timeline.scrollToUnread` (`u`), while the timeline has focus. See [Keyboard focus levels](#keyboard-focus-levels). The command palette has all three.
- **Unread:** messages from the agent that came after `lastVisitedAt`, as it was when you opened the thread or came back to its window. The app stores and sends nothing for it.
- **Limits:** only messages in the loaded and unfolded part of the thread are targets. While an agent works, a visit moves `lastVisitedAt` at most once a minute, so after you leave in the middle of a turn the first unread message can be one that you saw. T3 Nitro records a visit as you open a thread, but none while you read it, so an unread entry there would name messages that you read on the phone. After some jumps there, "Scroll to bottom" shows only once you scroll a little.

### Message pins

Pin a message with the pin button beside its copy buttons, or with the command palette item "Pin or unpin message" for the message under the timeline cursor. Bind `timeline.pinMessage` in Settings > Keybindings if needed. A pinned message keeps its buttons visible. **Pins** in thread details lists the pins of the thread. A pin button next to Usage in the sidebar footer lists the pins of all connected environments; it shows only while one pin or more exists. A click on a pin opens the thread at that message.

- **Settings:** client setting `messagePins` (off by default), Settings > General > Display > "Message pins". Server setting `mobileMessagePins` (off by default), Settings > Appearance > Mobile app > "Message pins on mobile", is for mobile.
- **Works on:** web, desktop and T3 Nitro.
- **On the phone** (T3 Nitro): the pin button is beside the copy button of a message, and a pinned message shows it in color. "Pinned messages" under "More options" in Chats lists the pins of all machines of the phone. It shows only while one pin or more exists. "Pinned messages" in the menu of a thread lists the pins of that thread. A tap on a pin opens the thread at that message.
- **Storage:** the server setting `pinnedMessages` of the environment, so all its clients show the same pins. Restore defaults keeps the pins. kitshn does not sync them, because thread ids belong to one environment.
- **Limits:** an environment keeps 200 pins. A pin keeps a 160-character excerpt and the thread title from the time of the pin. A pin of a thread that the sidebar does not list shows "Thread archived or deleted". "Message deleted" shows only for the open thread, when all its history is loaded. Agents have no MCP tool for pins.

### Side chats as threads

A side chat can become a normal thread, and agents can start side chats. User guide: [Side chats](../user/thread-sidebar.md#side-chats).

- **Setting:** none. Click **Open as thread** in the side chat header, press `mod+alt+o` (`sideChat.openAsThread`), or run **Open side chat as thread** from the command palette.
- **Works on:** web, desktop.
- After the change, the thread shows in the sidebar, search, the command palette and the MCP thread lists. Archive or delete of the parent no longer takes it.
- **Agents:** `t3_thread_transfer` with `action: "fork"` and `sideChat: true` starts a side chat.
- **Limits:** the change is one-way; archive or delete the thread instead. It is available after the first message of the side chat. The thread keeps the folder of its parent.

### Side chats in side chats

A side chat can start side chats of its own, at any depth.

- **Setting:** server setting `nestedSideChatsEnabled`, default off. Settings > Labs > "Side chats in side chats", shown when every machine in scope has it. Mobile shows the same switch in Settings > Labs, one per connected machine that has it.
- **Works on:** web, desktop, mobile. The server refuses a nested side chat while the setting is off, for agents too.
- **Use it:** run `/side` in a side chat. On web, the new side chat opens as a tab of the same panel; its header links back to the side chat it came from. The thread's details list its nested side chats under the one they came from, so a closed tab can be opened again. Archiving or deleting a thread takes all its side chats, nested ones too, and unarchiving brings them back. Unarchiving a nested side chat also brings back the side chats it lives inside. A side chat whose delegated task still runs stays active when its thread is archived, and so do the side chats it lives inside.
- **Agents:** `t3_thread_transfer` with `action: "fork"` and `sideChat: true` on a side chat.
- **Limits:** a side chat can start one only after one of its turns has completed, after its latest `/clear` if it has one, and not while it is archived. Archiving a side chat directly is refused while a side chat inside it waits on a delegated task. Subagents still cannot start side chats.

### Send and go to next unread thread

The composer submit menu has **Send and go to next unread thread**. It sends, then opens the next unread thread below the current one in the visible sidebar rows. User guide: [Messages](../user/composer.md#send-and-go-to-the-next-unread-thread).

- **Setting:** none. The key is `composer.sendAndNextUnread` (`mod+alt+shift+enter`). `thread.nextUnread` jumps without a send; it has no default key. Bind both in Settings > Keybindings.
- **Works on:** web, desktop. On macOS, hold Ctrl and click the send button.
- **Limits:** not on the new thread screen. Unread threads in collapsed folders or other sidebar tabs are skipped. With none, the thread stays open and "No unread threads in view" shows.

### Go past a thread with an empty composer

With an empty composer, `composer.sendAndNextThread` sends nothing and opens the thread that a send would open next. `composer.sendAndNextUnread` does the same with the next unread thread. A working turn continues, and queued messages stay as they are. User guide: [Start in the background and multi-model runs](../user/thread-sidebar.md#start-a-thread).

- **Setting:** none, it is part of the two commands. The default key of `composer.sendAndNextThread` applies only in an idle thread. For a working thread, give your rule `(!turnRunning || composerEmpty)`.
- **Works on:** web, desktop. The mobile app does not have these commands.
- **Limits:** a pending approval keeps you in the thread, also one of a subagent that you can answer above the composer. A question, an attachment, an edit of a queued message or dictation counts as content. In a stopped thread, a key for these commands goes on and does not resume the thread. The key does nothing until the thread has loaded, and a thread that fails to load keeps you there; use the sidebar or a thread key. A key that is also Send now, such as `Ctrl+Enter` on Windows and Linux, sends a queued message.

### Clear the project from the new thread heading

An x next to the project name in "What should we build in <project>?" starts a draft without a project. It does the same as "or start without a project" below it, with the same `chat.newWithoutProject` key.

- **Setting:** none.
- **Works on:** web and desktop. The x shows on hover or keyboard focus, and always on touch screens. It is disabled while the environment is offline or the device may not operate threads.

### Android assistant panel

T3 Nitro can be the Android digital assistant. The assistant button or gesture opens a panel over the app in front. You type or speak a message, and it starts a new thread or goes to an existing one. The default is a new thread in the project of the last new thread. The title of the panel opens a picker with a search, the recent threads and the projects of all machines. Terminal threads are not in it, because their input is a shell. The panel attaches a screenshot of the app in front and the text on the screen. Each one is a pill; a tap leaves it out or attaches it again. "Ask T3 Code" in the Android share sheet opens the same panel with the shared text or image. The arrow on top continues in the app: it moves the text and the attachments into the composer there. Text that was not sent comes back when the panel opens again within a minute after it closed.

- **Setting:** first choose T3 Nitro in the Android setting Default apps > Digital assistant app. Settings > Assistant leads there. That page also has: attach a screenshot (on), attach the text on the screen (on), start with voice (off), send right after speaking (off), and after sending: close the panel or open the thread (close). The values stay on the phone. When a capture is off, the app drops it at once and shows no pill.
- **Works on:** mobile, Android 10 or later.
- **Privacy:** the screenshot and the screen text stay in memory. A file exists only from the moment you send or continue in the app. They are gone when the panel closes, and the panel closes as soon as it leaves the screen. The composer never uploads them before you send, unlike other attachments (`forkCaptures.ts`). A screen with a password field gives neither text nor a screenshot. The same goes for an app that forbids screenshots, and for a page that Android describes not at all, late, or without a word, for example when "Use text from screen" is off in the Android setting: a capture is offered only after a complete page was checked (`ScreenCheck.kt`, with a table test in `android/app/src/test`). The files of a capture have names of their own (`capture-…`), and each start deletes those that no draft and no waiting message names. The app never logs any of it. A recording that has not become text is deleted when the panel closes.
- **Locked phone:** the button does nothing, and a locked phone or a dark screen closes an open panel. Nothing is captured or opened. A message that you sent before still goes out.
- **Other apps** can only start the share target. Shared text goes into the message as a quote. It never sends, approves or pairs by itself, and it never turns on the microphone.
- **Sending:** a new thread goes through the outbox of the app, which also waits for a machine that is offline. A message to an existing thread is sent as the thread's composer sends it. When the machine is not connected, or the send fails or stays unconfirmed, the text and the attachments go into the composer of that thread as a draft. A new thread that could not be saved waits under Unsent. The panel says so, or a dialog in the app when the panel is closed. A machine that was removed meanwhile gets nothing back; then the text returns with the next press. Nothing sends that draft later by itself.
- **How it works:** Nitro UI allows one window per process, so the panel borrows a view from the runtime of the app. After a cold start, the panel starts the runtime, and the next main window takes it over. All of that is in `RuntimeHandover.kt`. `forkAssistantRuntime.test.ts` fails when an update changes the framework files that it uses, see [Check the takeover](operations.md#check-the-takeover).
- **Limits:** voice uses the transcription of Settings > Voice, so it needs a machine or a phone that can transcribe. A share takes one text and one image. Swiping the app out of the recent apps closes an open panel. The panel does not show replies. The check knows only what an app tells: a game or a player that shows a password in its own drawing, beside labeled buttons, looks clean. A turn of the phone while the app is behind the panel can close the panel; the text comes back with the next press. The phone learns that a thread or project is gone only while its machine is connected. A new thread whose upload breaks on a dying connection waits in the list under Unsent and needs Retry there, as in the app itself. While T3 Nitro is the digital assistant, Android keeps its process alive.

### Issue links from pull request titles

When a linked pull request's title names an issue key, such as `ABC-123: Fix login`, the server links that issue to the thread. The link source is `pull-request`.

- **Setting:** no toggle.
- **Works on:** server, so every client. Jira and Linear.
- A key counts only when a connected tracker account lists its Jira project or Linear team, so `UTF-8` is never looked up. The server reads through the thread project's bound account first, then any other account that reaches the key.
- Unlink an issue to stop this for that thread. A manual link clears the dismissal.
- At start, the server scans the titles of current pull request links once, because a sync runs only when a pull request changes.
- **Limits:** the server keeps no record of scanned titles across restarts. Each start reads a key that was not found or failed one more time. Revisit if these reads hit tracker rate limits.

### Idle compaction per project

A project can set its own idle compaction mode for a Claude provider instance. The mode in force comes from the project override, then the instance's own setting, then the environment default (`resolveIdleCompactionWithSource` in `packages/contracts/src/settings.ts`). An absent override inherits; there is no "default" value to store. The server timer, Claude's resume prompt and the composer's Compact chip all read this order.

The thread details card can show a **Cache** row for Claude threads: the prompt cache expiry of the latest turn, with a countdown that updates once per minute, the mode in force and where it is set, and the time of a waiting idle compaction (expiry minus `IDLE_COMPACTION_LEAD_MS` in `packages/shared/src/claudeCompaction.ts`). Its tooltip has **Compact now** and **Change for this project…**, which opens the project's select.

- **Setting:** server setting `projectSettingsOverrides.<project>.providerInstances.<instance>.idleCompaction` (absent by default). Settings > Providers with a project selected > the Claude provider > This project > "Compact idle threads in this project". The row: client setting `threadDetailsItems.promptCache`, Settings > Appearance > Thread details > "Prompt cache"; until set, it follows the Context window item.
- **Works on:** web and desktop. Server for the timer and the resume prompt.
- **Limits:** mobile has no project provider overrides and shows no cache state. Revisit when mobile gets project provider settings.
- **Agents:** `t3_project_update` takes `providerInstances`, a map of instance id to `{ enabled, idleCompaction }`; null removes a field. `t3_project_read` returns the project's `providerInstances`.
- **Sync:** none. `projectSettingsOverrides` is machine-local (MM-406), because project ids belong to one environment.
- **Limits:** the row's compaction time skips settled, snoozed and side-chat threads and pending work only on the server, so it can show a time for a thread that the server then skips. Revisit if users report a time that never ran.

## Filters

### Pull request filters

Filters the pull request page and the sidebar by the owner of each repository: a GitHub account or organization. The active pull request filters show as chips above the list.

- **Setting:** client setting `pullRequestFilters` (on by default). Settings > General > Sidebar > "Pull request filters". One switch turns the owner filter and the chips on or off together. The sidebar owner choice is part of the client setting `sidebarFilters`.
- **Works on:** web, desktop.
- Pull request page: open Filters > Owner, pick "Show only selected" or "Hide selected", then pick the owners. In the search, type `org:` or `owner:` to show an owner, and `-org:` or `-owner:` to hide one.
- Sidebar: open Filter > Owner. See [Sidebar filters](#sidebar-filters).
- A fork checkout counts under the owner of the fork in the sidebar, and under the upstream owner on the pull request page. A project without a remote has no owner: pick "No repository owner" for it.
- Chips: click "is" or "is not" on a chip to flip it. A label flips into a typed `-label:`. Click × to remove a filter, or "Clear all".
- When no pull request matches, the empty list names the filters and offers "Clear filters".
- **Limits:** typed qualifiers stay in the search box and get no chip. The mobile app has no owner filter. Its filter pills already show each active filter, so it needs no chips. Revisit the owner filter when the mobile parity work reaches filters.

### Sidebar filters

One Filter menu narrows the sidebar thread list by project, machine, model, branch and repository owner. The active filters show as chips under the header.

- **Setting:** client setting `sidebarFilters` for owner, machine, model and branch, at most one filter per field. The project filter is the per device project scope in the UI state (`sidebarProjectScopeKeys` and `sidebarProjectScopeOperator`), because a new thread and the route reveal read it.
- **Works on:** web, desktop.
- Open the filter button in the sidebar header, or press `mod+shift+f` while the sidebar has focus. Each field has "Show only" and "Hide". Click a value to show only that value. Shift-click adds or removes one value and keeps the menu open. A field with 9 or more values has a search box. In the project list, the thread pin key pins the highlighted project, and right-click opens its settings.
- Each value shows how many threads it lists under the other filters.
- Chips: click "is" or "is not" to flip a filter. Click × to remove it, or "Clear all". A chip shows the hidden threads that need you, such as "2 need you".
- Thread hover card: click the project, machine or model row to show only that value. Click the branch row to copy the branch name.
- Owner and project filters act on project groups, so every machine's checkout of a repository moves together. Machine, model and branch act on threads. The owner filter applies only while `pullRequestFilters` is on.
- **Limits:** the mobile app has no sidebar filters. A thread that a machine, model, branch or owner filter hides stays hidden when you open it from the palette or a link. Only the project filter widens for it.

## Scripts and terminal

### Global scripts

Scripts for every project, pinned script buttons, desktop global shortcuts, floating previews and app overlays.

- **Setting:** server settings `globalScripts`, `pinnedGlobalScriptIds` and `pinnedProjectScriptIds` (all empty by default). Settings > Threads > Global scripts.
- **Works on:** web, desktop.
- Pin a script to get a button. Global pins show in the title bar. Project pins show next to the thread details toggle. Right-click a button for the pin menu.
- A global script's preview opens as a floating popup. A script can run in the background without the terminal drawer (`runInBackground`).
- An action with "Open as an app overlay" (`previewOverlay`) opens its page in a large panel over the app. It probes the page URL first. If the page is down, it runs the command in a background terminal and waits up to 20 seconds for an answer. The page can post `{ type: "t3:close-overlay" }` to close the overlay.
- In the global script editor, set "Global shortcut" (`globalScripts[].globalShortcut`) to an Electron accelerator, for example `CommandOrControl+Alt+N` or `F18`. It is off until set. It works from any app while the desktop app runs. It shows and focuses T3 Code, then runs the script like its pinned button. Clear the field, or delete the script, to release its key. Settings > Threads > Global scripts opens the same editor.
- The open thread's environment supplies the shortcuts. With no open thread, the primary environment supplies them. App-toggle keys take priority, then the first script with a key. An unavailable key shows a notification; choose a different key. An unrelated settings write does not release unchanged keys.
- For navgator, add a global script with command `navgator web --no-open`, preview URL `http://127.0.0.1:4747` and "Open as an app overlay" on. Set its global shortcut and open a thread with terminal access. The shortcut starts navgator only if the page does not answer. It uses the page URL, not `/api/health` or a navgator-specific marker.
- **Limits:** starting a command needs an open thread with terminal access, as pinned scripts do. A running overlay page can open without a thread. A remote environment opens an app overlay in the preview instead, because the client cannot frame its page. Web clients can edit the shortcut but cannot register an OS key. The mobile app runs project scripts only. Revisit when the mobile parity work reaches scripts.

### App toggle shortcuts

Global keys that show and hide the desktop app.

- **Setting:** client setting `appToggleShortcuts` (empty by default). Settings > Keybindings > Keyboard > "App toggle shortcuts", for example `F17, Alt+Space`.
- **Works on:** desktop.
- Each entry is an Electron accelerator. The settings field rejects a key that Electron cannot name.
- **Limits:** the ISO section key `§` has no Electron name. Map it to a function key, for example with Karabiner. If another app holds a key, the desktop app logs a warning and skips it. On macOS, the app hides without animation.

### Keyboard focus levels

Escape moves from the composer into the chat, then to the sidebar. In the chat, the keyboard selects text in sizes (message, block, sentence, word), extends the selection over lists and messages, cites it, and scrolls along. Tab reaches every link, button and field, also inside an inline HTML page. In the sidebar, arrow keys open threads and switch tabs. [All keys](../user/keyboard-reading.md).

- **Setting:** client settings `keyboardFocusLevels` (off by default) and `focusLevelHighlight` (on by default). Settings > Keybindings > Keyboard > "Keyboard focus levels" and "Focus highlight". Change the keys in Settings > Keybindings (`focus.*`, `sidebar.*` and `timeline.*` commands).
- **Works on:** web, desktop, side chats and thread pop-outs.
- The rules are in `focusLevels/reading/readingCursor.ts`, which knows no DOM. `readMessage.ts` turns the DOM of a message into its text, blocks and things to use. The place is a message and the text around an offset, so it survives a render, a stream and the virtual list.
- The Cite prompt shows for a mouse selection only. For a key selection it would cover the next lines.
- An inline page can only say "Escape was pressed and I did not use it", and the chat listens to that only for a page entered with the keyboard. While it is entered, T3's script in the page reports Shift+Escape and F6 before the page sees them, and the desktop app catches them before the page gets any key.
- While a turn runs, Escape in an empty composer stops it, unless your keybindings say otherwise.
- Keys for thread actions, approvals and right panel tabs, and `mod+,` on web, work with the setting off.
- `focusLevelHighlight` outlines the area that takes focus from a key.
- **Limits:** the setting is off by default because it changes existing keys. Escape in the timeline and the right panel moves focus. A click into the timeline makes Up and Down move the cursor instead of scrolling. In a browser, a page that hangs keeps the keys until you click outside it. "Ask in side chat" and "Read from here" need a mouse selection. `mod+f` in the sidebar focuses sidebar search. Letters typed in the sidebar no longer go to the composer, and digits switch tabs.

### Shortcuts in tooltips

Tooltips, menus and the command palette show the keys of an action as chips, such as "Stash ⌘S".

- **Setting:** client settings `tooltipShortcuts` (on by default) and `tooltipShortcutLimit` (default 4, 1 to 9). Settings > Keybindings > Keyboard > "Shortcuts in tooltips" and "Keys per tooltip".
- **Works on:** web, desktop.
- Your own keys come first. More keys than the limit show as "+N".
- Every tooltip stays open while the pointer moves into it. A command that a tooltip names is a button that runs it, with the same right-click **Keybindings…** menu, for example the send variants and the Model, Effort and Permissions keys of the composer model control. Rich cards, such as the sidebar thread card and the pull request chip card, open on hover and hold their own buttons.
- Compaction keys: `chat.compactContext` (`mod+alt+shift+c`) runs "Compact context". `composer.toggleCompactBeforeSend` (`mod+alt+shift+k`) flips the "Compact" or "Keep" toggle, with the `when` condition `compactBeforeSendShown`.
- **Limits:** a sidebar tab names no digit while focus levels are off. A sidebar row names the pin and settle keys only for the open thread.

### Keyboard cheat sheet

`mod+/` opens a list of every key that works, grouped by screen area. The area that had focus comes first, marked "Here".

- **Setting:** none; the key is the keybinding command `keyboard.cheatSheet`. Rebind or remove it in Settings > Keybindings. The command palette also has "Show keyboard shortcuts".
- **Works on:** web, desktop.
- A key shows only when it works in its area, and your own keys come first. A search box filters by action or key. While `keyboardFocusLevels` is off, the focus level areas show dimmed, with a button that turns the setting on.
- The terminal keeps `mod+/`, because Ctrl+/ is undo in shells.
- **Limits:** the 1 to 9 jump commands show as one row each.

### Find in settings

On a Settings page, `mod+f` opens a find box in the header. The rows of that page that do not match hide, and a section without a match hides with its header. Enter jumps to the first match. Escape in the box or another page closes the box and shows all rows again. Escape elsewhere closes Settings.

- **Setting:** client setting `settingsFind` (off by default, because it takes `mod+f` from the search of all settings, which keeps `/`). Settings > Keybindings > Keyboard > "Find in settings". The key is the keybinding command `settings.find`, with the `when` condition `settingsPageOpen`. Rebind it in Settings > Keybindings. While the box can open, the command palette has "Find in settings".
- **Works on:** web, desktop. On the list pages Archive, Scheduled tasks, Projects and Open source licenses, `mod+f` stays with the search of all settings. The mobile app has no settings search, so this does not apply there.
- **Limits:** a row matches by its search title and keywords, not by its description. A row without a search item, such as a row that another switch reveals, hides while the box has text.

### Threads-only palette search

A command palette query that starts with `@` lists only threads: title matches and message matches. A bare `@` lists the recent threads. Upstream's `>` lists only actions.

Open threads come before settled ones, here and in the `@` menu of the composer. A settled thread still comes first when the query is its whole title, its pull request, issue or link. In the palette, one that you picked for this query before comes first too. An open thread that matches only by its project, its machine or the middle of a word comes after settled threads whose title matches.

- **Setting:** none, because `@` meant nothing in the palette before. The keybinding commands `commandPalette.actions` and `commandPalette.threads` open the palette with `>` or `@` typed, and a second press closes it. They have no default key; bind them in Settings > Keybindings. The palette also has "Search actions" and "Search threads", each with its own key and **Keybindings…** menu.
- **Works on:** web, desktop, and the hardware-keyboard palette of the mobile app. The prefix parser is `packages/shared/src/forkPaletteQuery.ts`.
- **Limits:** inside a web submenu, `@` is plain text. Mobile has no `commandPalette.actions` and `commandPalette.threads` keys, because its hardware keys are a fixed command set (`hardwareKeyboardCommands.ts`), not the keybinding config.

### Terminal threads

A thread whose screen is a live terminal, next to the other threads of a project. A schedule or an agent can type into it; a webhook task cannot. How to use it: [Terminal threads](terminal-threads.md).

- **Setting:** server setting `terminalThreads` (off by default). Client settings `terminalThreadFontSizeMin` and `terminalThreadFontSizeMax` (8 and 24, the zoom limits of every terminal; zoom keys exist only on macOS) and `currentProjectTerminalOpensThread` (off by default). Settings > Terminal holds every terminal setting except the font, which stays in Appearance > Typography. In T3 Nitro: Settings > Threads > "Terminal threads". Keys: `chat.newTerminal` (`mod+alt+t`) and `chat.newTerminalLocal` (`mod+alt+shift+n`).
- **Works on:** web, desktop and T3 Nitro on Android, also for remote environments, because the terminal runs on the server of the thread.
- **Setting off:** the server starts no shell for a terminal thread. The saved output stays readable, and a message, a schedule or a launch fails. A program that still runs keeps running, and drawer terminals work as in any thread. Agents hear about terminal threads only while the setting is on, in the `terminal` entry of `orchestrator_capabilities`.
- **Provider:** a terminal thread is a normal thread with the provider `terminal`, and its shell is its model. The server owns the launch of its main terminal: folder, worktree, environment and shell come from the thread record, so an older client cannot restart the program with other values.
- **Custom shells:** Settings > Terminal > Shells. A chosen shell runs alone: when it fails to start, the terminal shows the error, and no other shell starts in its place. Only the default shell falls back to the next one.
- **Drafts:** on web and desktop, a new terminal starts as a draft with a live shell. The server ends that shell within about a minute after the last client leaves it, but never while a program runs in it. A worktree that the draft made stays, and its setup script runs to its end. In T3 Nitro, **Terminal** under a new thread opens a screen for the machine, project, shell and folder, and the thread starts at once.
- **Privacy:** titles and the terminal state sync to every client. They keep the program and up to two plain lowercase words after it, so a lowercase argument can show there. Do not rely on this to hide a value. A command that starts with a space reports nothing.
- **Guards:** a webhook task and `delegate_task` cannot use a terminal thread, because their text would run in a shell. `schedule_task` needs `bindToCurrentThread:false`, unless the caller is a terminal thread. A thread cannot change between agent and terminal.
- **Limits:**
  - A server restart ends the programs. A message waits up to 10 minutes for the prompt, and its command then has 10 minutes. The messages of a schedule show only in the terminal, and a failed message shows only in the error banner of the thread.
  - A terminal thread has no Mark unread. A bell, or the end of a program that ran for 10 seconds or more, wakes a snoozed one.
  - Git status and the open diff refresh when a program in the main terminal ends, not while it runs.
  - Results and Done or Failed states need the shell integration: zsh, or bash 4.4 or newer, in the main terminal of the thread. With older bash (macOS `/bin/bash`), the first message of each session waits 10 seconds. PowerShell and custom shells have no integration, so a message is only typed. When the server cannot write its hook files, shells start without the integration and say why above the prompt.
  - bash reads the command line from its history, so a command that `HISTCONTROL` skips reports none.
  - T3 Nitro changes the font size in the terminal menu, from 6 to 14 pt. The zoom limits and key mappings of Settings > Terminal do not apply there. In landscape with the keyboard open, its header hides, so the prompt stays in view, and comes back when the keyboard closes. After that, a physical keyboard types again once you tap the terminal. It has no messages view, no right panel and no move of a drawer terminal to a thread.
  - Windows has unit tests and no live check yet. The server finds its shells once at start.
  - A draft has no message, so a new worktree keeps its temporary `t3/` branch name.
  - Revisit when these block daily use.

### Terminal key mappings

Keys that every terminal sends as fixed bytes.

- **Setting:** client setting `terminalKeyMappings` (empty by default). Settings > Terminal > Terminal key mappings, with a preset for zsh editor keys on macOS.
- **Works on:** web, desktop.
- An entry has `key` (for example `cmd+z`), `send` (escapes `\e`, `\xNN`, `\uNNNN`, `\r`, `\n`, `\t`). A mapped key replaces the encoding of the key, except copy while text is selected. App shortcuts, zoom and the built-in Cmd+arrow, Cmd+Backspace, Cmd+K and Ctrl+L keys act first, so a mapping on one of them never fires.
- **Limits:** the mobile app ignores the mappings. Revisit when a mobile keyboard needs them.

### Terminal history

Each terminal keeps up to 5,000 lines and 8 MiB of output on the server.

- **Setting:** server settings `terminalHistoryLines` (5000) and `terminalHistoryMegabytes` (8). Settings > Terminal > Terminal history.
- **Works on:** server.
- **Limits:** a change applies after a server restart. Revisit if live terminals must resize their history.

### Terminal settings

App shortcuts take priority in a focused terminal. Upstream owns the terminal close confirmation (`confirmTerminalClose`).

- **Setting:** client setting `terminalAppShortcutsFirst` (off by default). Settings > Terminal > "App shortcuts in terminal".
- **Works on:** web, desktop.

## Web app and look

### Installed web app

Each server web app installs as an app, with an offline page, notifications and an app badge.

- **Setting:** client setting `installedAppEnabled` (on by default). Settings > General > Notifications > "Installed app", in each browser and for each server.
- **Works on:** web browsers. Desktop Chrome and Edge show "Install" in the address bar. Android Chrome shows "Install app" in its menu. On iPhone, use Share > Add to Home Screen.
- The app has shortcuts for a new thread, pull requests and settings. On Android, long-press the app icon.
- The offline page shows when the device is offline, or when the tunnel answers but the server is down.
- Android and iPhone show thread and review guide notifications. Turn on notifications in Settings > General first. A click brings one window with the app to the front and opens the thread or guide there, also when another window showed the notification. Without such a window, a new one opens.
- The app icon shows the same count as the browser tab icon.
- The service worker caches only the offline page. A new build thus shows at once, and Cloudflare Access can ask for a new sign-in.

### In-app notification options

In-app notifications of threads can show for a chosen time, skip finished threads, stay open when a thread needs you, and close when you open their thread.

- **Setting:** client settings `inAppNotificationSeconds` (5 by default), `inAppNotificationCompletions` (on by default), `inAppNotificationAttentionStays` and `inAppNotificationClosesOnOpen` (both off by default). Settings > General > Notifications, below "In-app notifications".
- **Works on:** web, desktop. The options apply to agent threads and terminal threads.
- Projects and machines that the sidebar hides send no notifications, from agent threads or terminal threads. Notifications that show go when you hide or remove their project or machine.
- "Keep notifications that need you" covers input, approval, a usage limit and a failure. Finished threads keep the chosen time.
- With [Up next](#up-next) on, **Make this next** closes the notification and keeps your current chat open. It works for thread and terminal notifications with an available sidebar row. **Open thread** still opens it immediately.
- With [sidebar tabs](#sidebar-tabs) on, a notification from a thread that the open tab does not show names its tab. A tab can mute the other tabs.
- **Limits:** the mobile app has no in-app notifications. Revisit if it gets them.

### Web Push

A phone gets thread notifications while the installed app is closed, from each server that the page connects to.

- **Setting:** client setting `webPushEnabled` (on by default). Settings > General > Notifications > "Web Push". It needs the installed app setting and system notifications. "Send a test" sends a test push.
- Failed registration retries automatically with increasing delays, then stops. The failure appears separately from the enabled preference. Reconnect or reload to try again after retries stop.
- **Works on:** web browsers, mainly the installed web app on a phone. The phone app gets a push of its own, see [Native push](#native-push).
- A server pushes when a thread starts to wait for approval or input, or when a running thread completes or fails. A compaction that T3 Code starts on its own pushes only when it fails, like the page notification. A terminal thread also pushes for a new attention on its main terminal: Input needed, Program done or Program failed, like the page notification.
- A push replaces the page notification of the same thread. No push shows when the window in front already shows that thread.

### Native push

T3 Nitro gets thread notifications from each connected server while the app is closed, without T3 Connect.

- **Setting:** Settings > Notifications > "Device Notifications" in the app (off until you turn it on). The app asks for the notification permission and contacts Firebase only then. "Send a test notification" asks each connected server for a test push.
- **Setup:** each server needs the FCM service account of the fork's Firebase project. Run `t3 native-push set-key < service-account.json` on the machine. `t3 native-push clear-key` removes it. The server reads the key at the next push, so it needs no restart.
- **Works on:** the [Nitro APK](#nitro-apk). Each server sends the pushes itself through FCM, on the same events as [Web Push](#web-push). The iOS app hides the page.
- The phone makes AES-256-GCM keys and registers them with the servers, which encrypt each push. So the phone and its servers know the keys, and FCM sees no thread titles. The app makes one key for each machine and keeps them in Android's encrypted storage.
- Turning the setting off deletes the keys at once and removes the phone from each connected server. Removing a machine in the app deletes its key too, so it can no longer notify, also if it was offline. A machine that is offline or switched off in the app keeps its key.
- A tap opens the thread. A thread that you open on this phone also loses its notification.
- **Limits:**
  - A push shows an alert only. The ongoing activity card needs T3 Connect. Revisit if the owner wants the card from fork servers.
  - A server that is offline when you turn the setting off or remove it keeps the device until FCM drops its token. Its pushes no longer decrypt, so the phone shows nothing.
  - Firebase can change the token of the app. A change while the app stays open reaches the servers at the next connection, start or return to the app.
  - An installed [old Android APK](#old-android-apk) with its notifications on is a second device for each server, so each event notifies twice. Turn them off there, or remove that app.
  - A thread that you read on another device keeps its notification, because servers send no message for that.
  - When notifications of several threads wait, Android can bundle them. A tap on the closed bundle opens only the app. Open the bundle first, then tap the thread.

### Themes

The theme that you select in Settings > Appearance is the one control. A published theme carries its colors and, in the fork, also its style and its icons.

- **Setting:** server setting `mobilePublishedThemes` (off by default). Settings > Appearance > Mobile app > "Themes on mobile". It is for mobile, and kitshn syncs it. Web and desktop have no switch: select a published theme in Settings > Appearance, or another theme to drop its style and icons. See [Appearance](../user/appearance.md) for published themes.
- **Works on:** web, desktop and mobile.
- **On the phone** (T3 Nitro): Settings > Appearance shows the published themes beside the built-in ones. When a machine gets a new default theme (`t3 theme set`, `t3_theme_set` or kitshn), the phone shows it, for each appearance that the theme has. Light, dark or system mode stays. To leave it, choose another theme. The own choice then stays until a machine gets another new default. A choice for light only also ends the followed theme in dark.
  - A machine never changes the own choice, so when publishing goes off, it shows again.
  - The first default theme that a phone meets shows only while the phone still has the stock theme. After an own choice, only another default theme shows, or the same one set again while no second machine has it.
  - Machines that share one default count as one, whenever each of them takes it. When two machines get a new default at the same moment, the later one counts. A machine that is still connecting changes nothing until it answers.
  - The phone keeps the last good version of the theme in use. It stays when the machine is offline, when the theme disappears and when a new version has no usable colors. The start draws it from the phone, so no other theme shows first.
  - Nitro draws one text color on the page, the cards and the bars. A surface on which it cannot be read moves toward the page color, and other text gets a readable color. A theme with a dark page counts as a dark theme.
  - The setting off takes the published themes away, and the own theme shows again. That waits until every machine of the phone has said that it is off.
  - **Cost:** while the setting is on, each server sends its themes on each connection, without CSS and icons (about 2 KB for each full palette, 0.7 KB compressed). While it is off, a server sends none.
- Off by default, because on the phone it replaces the theme that the user selected there with the default theme of the server.
- **Limits:**
  - The phone follows the default theme of the servers. A theme that someone only selects in a browser or desktop window stays in that window. Revisit when that choice is a shared setting.
  - Nitro draws the colors and the text font. See [Style](#style) and [Icons](#icons).
  - A server without this version sends the phone no themes.

#### Style

Published themes can set shape, fonts and a canvas pattern, in the theme JSON fields `radius`, `borderWidth`, `shadow`, `fonts`, `canvasPattern` and `canvasPatternColor`. User CSS is upstream's `css` field. The fork also reads an optional `<id>.css` file next to the theme file and appends it to that field.

- **Works on:** web, desktop. On mobile only `fonts.sans`, for Bricolage Grotesque and DM Sans. Settings > Appearance > Font offers it as "From the theme", and another font there wins.
- **Limits:** Nitro sets corners, borders and shadows in each view, and its lists cover the page, so `radius`, `borderWidth`, `shadow` and `canvasPattern` would show in some places only. It ignores them. On Android, messages, the terminal and diffs draw system fonts, also without a theme, so `fonts.code` and `fonts.terminal` do nothing. Revisit when Nitro reads these values from its theme.
- The sidebar wordmark link carries `data-fork-brand="wordmark"` and the environment pill carries `data-fork-brand="pill"`. Theme CSS can target these, and not the upstream labels, which change.

#### Icons

A published theme can replace app icons with its own SVGs, in the theme JSON field `icons`. Without it, every icon stays stock.

- **Works on:** web, desktop.
- The slots are the sidebar tab icons (`tab.<id>`), the thread statuses (`status.<status>`), the tab bar buttons (`tabs.more`, `tabs.new`, `tabs.edit`) and the sidebar header (`sidebar.search`, `sidebar.filter`, `sidebar.add-project`, `sidebar.new-thread`). `apps/web/src/components/AppIcon.tsx` lists them.
- Each icon carries `data-app-icon="<slot>"`. The sidebar tabs carry `data-sidebar-tab` (`default` or `custom`), `data-selected`, `data-status`, `data-attention` and `data-drop-target` for theme CSS.
- **Limits:** the app strips scripts, styles, links and remote content from each SVG, and an icon is at most 4096 characters. The mobile app shows stock icons: it has no sidebar header, and a pack for only some of its icons would mix two styles.

#### App icon

The fork desktop app, its notifications and the bundled web page use the Tick3d lightning icon instead of the nightly icon. The [installed web app](#installed-web-app) and its notifications use it too. To change it, see [App icon](operations.md#app-icon).

- **Works on:** desktop, web, Android. Nitro draws it as vector drawables in `apps/mobile-nitro/android/app/src/fork/res/`.
- **Limits:**
  - The icon is part of the build, so no theme and no switch changes it. Revisit if a theme needs its own app icon.
  - The fork publishes no iOS build.

### Thread card layouts

Build the thread card from its elements, for desktop and web, for mobile and for the [browser extension](#browser-extension).

- **Setting:** server setting `threadCardLayouts` with `desktop`, `mobile` and `extension` (all `null` by default: the built-in card). Settings > Appearance > Thread cards, with one tab for each. Without its own layout, the extension uses the desktop and web card. The setting is shared with every connected server that supports shared settings.
- **Works on:** web, desktop, mobile and browser extension.
- **On the phone** (T3 Nitro): the threads in the list use the layout of their machine. Without one, Settings > Thread rows arranges them. That page shows which one is active, and its preview shows the card. Settled, snoozed and folder rows and the threads of a thread group stay short, and Thread rows still arranges them. The error of a failed thread shows only where the layout has the "error" element. Swipes, the selection mode, the colored line of Up next and a tap on a pull request, an issue or "Woke" work the same in both.
- A layout is rows of elements. Each row has a left group that takes the free width and a right group that keeps its size. Drag an element into the Hidden tray to hide it. The title and the status cannot be hidden.
- Each element carries `data-thread-card-element="<name>"`, so theme CSS can style one element.
- **Limits:** the mobile tab offers no terminal or unsent draft element. On the phone, an element that a newer server added is skipped, and long text in a right group ends after 140 points. There is no run diff element, because a diff needs the full git status for each row. Revisit when the thread shell carries a diff summary. The preview shows the mobile arrangement with web styles. Sidebar search results and app.t3.codes keep the built-in card.

### Provider instance icons

Give each provider account its own icon, or give all accounts of one kind the same icon. Open Settings > Providers, then click "Choose icon" on the instance card. The picker is the project icon picker: a Lucide icon, an emoji or a monogram. Its Image tab takes an SVG, PNG or WebP file of at most 16 KB. The setting keeps the image itself, so remote and mobile clients get it with the other settings. At the top of the picker, choose who gets the icon:

- **This account:** the icon replaces the driver logo and its initials badge everywhere the account shows.
- **All <kind> accounts:** every account of this kind without its own icon shows it. It keeps the initials badge, so the accounts stay apart.

The own icon comes first, then the icon of the kind, then the driver logo. "Reset" in the picker clears the selected one and closes the picker. A change shows at once and restarts no session.

- **Setting:** server setting `providerTypeIcons` holds the icons of the kinds. The key is the driver, such as `claudeAgent` or `codex`. For an agent of the ACP Registry it is `acpRegistry:<agent id>`, such as `acpRegistry:github-copilot-cli`. An agent that runs by its own command has no kind. It has one value for all machines. The picker saves the map and shares it through kitshn, and `kitshn op t3.set_shared_setting` sets it too. `t3.set_setting` refuses it. Without kitshn, the choice stays on this machine. The icon of one account stays on its machine.
- **Works on:** web, desktop, mobile, browser extension. Mobile shows the icon but has no picker, the same as the accent color.
- **Limits:**
  - An older app shows the icon of the kind without the initials badge.
  - At most 16 kinds can have an icon, and an image for a kind has at most 4 KB, because each account carries it. If you put more kinds in the settings file by hand, remove them by hand: the picker cannot save such a map.
  - A server keeps an icon type that only a newer version knows, and shows the driver logo for it. It skips a damaged icon.
  - The picker does not offer the choice for a server that is too old for it.
  - The map is written as a whole. If two machines change different kinds within seconds, the last change wins. Revisit when kitshn can write one entry of a shared setting.
  - Mobile has no Lucide icons, so it shows a Lucide choice as a monogram of the instance name in the chosen color. Project icons do the same.
  - Project icons have no Image tab: projects go in every thread list snapshot, so images there cost more.
- **Agents:** `t3_provider_instance_update` changes the display name, the accent color and the icon of one instance on its server. Omitted fields stay. The icon is an icon, SVG text or the path of an image file on that server, which it reads once. A change does not restart the instance. For the icon of a kind, set the whole map: `kitshn op t3.set_shared_setting '{"cardId":"<T3 card>","scope":"server","key":"providerTypeIcons","value":{"claudeAgent":{"kind":"emoji","emoji":"🧪"}}}'`.

### Local server groups

The Local servers list of a new browser tab also shows servers that no T3 terminal started. They are in groups: this worktree, other folders of this project, and all others.

The list fills in progressively. Every server shows as soon as the server knows its folder. A server that gets a check shows "checking…" until its first check ends, then "no page found" or no note. Rows keep the order in which they first appeared.

A row shows "from <thread>" when the server knows for certain which other thread started it. A click on the chip opens that thread. For a server of a T3 terminal, that is the thread of the terminal. For a server that an agent started, the server looks up the process tree for the session id of a Claude Code or Codex process that T3 runs.

- **Setting:** server setting `previewLocalServerGroups` (off by default). Settings > Browser > Browsing > "All local servers in the browser".
- **Works on:** web, desktop. The mobile app has no Local servers list.
- **Limits:**
  - A request to an unknown app can crash it. The server checks only servers inside a project. Others show the port and the process name with "not checked". A click opens them anyway.
  - An app such as Maya or Blender that starts from a project folder still gets a check. The setting is the opt-in.
  - On Windows, every server outside the T3 terminals is in the last group. Revisit if Windows gets a cheap way to read the working folder of a process.
  - A port with two owner processes, such as one on IPv4 and one on IPv6, gets no check. A project at the home folder or above it counts as no project.
  - A new project or thread worktree counts after up to 30 seconds. A worktree that no thread uses counts after up to 5 minutes.
  - A server whose shell exited has no "from" link on macOS, because macOS hides the environment of other processes. On Linux the server also reads `CLAUDE_CODE_SESSION_ID` and `CODEX_THREAD_ID` from the process environment. Windows has no "from" link for agent servers.

### Back and forward

Back and forward buttons sit right of the sidebar toggle, like in VS Code. A button is dimmed when it has nothing to go to.

- **Setting:** client settings `backForwardButtons` and `rememberBackForwardHistory` (both off by default). Settings > Appearance > Interface > "Back and forward buttons", and Settings > General > Display > "Remember back and forward history".
- **Works on:** web, desktop. The mobile app uses its own native navigation.
- The buttons, `mod+[` and `mod+]`, the command palette ("Go back", "Go forward") and the browser buttons all move in one history, the browser history of the window. The keys and the palette work also with the buttons hidden.
- With `rememberBackForwardHistory`, back and forward skip threads and drafts that no longer exist. The desktop app also stores the back history of its window. After a restart, back goes to the views of the last run. A browser tab keeps its own history over a reload or a browser restart.
- The desktop preview browser has its own back and forward buttons for the page that it shows.
- **Limits:**
  - The desktop app keeps at most 50 entries, and no forward entries: the start of the app is a new navigation.
  - In a browser without the Navigation API, such as an older Safari or Firefox, both buttons stay enabled, and a missing thread goes to a new thread instead of a skip.
  - Mouse buttons 4 and 5 and trackpad swipes do not go back or forward in the desktop app.

### Settings reopens the last page

Settings opens on the page that you viewed last on this device, not on General. A link that names a page still opens that page.

- **Setting:** none. The page is kept in the local storage of the browser or the desktop app.
- **Works on:** web, desktop. The mobile app already reopens its last Settings page in column layouts.
- **Limits:** a page that no longer exists opens General.

### Hide T3 branding

Hides the T3 Code wordmark in the top left of the sidebar and the build pill, such as "Dev" or "Nightly". New thread in the sidebar header, the command palette and its key still open the home view.

- **Setting:** client setting `brandingHidden` (off by default). Settings > Appearance > Interface > "Hide T3 branding". kitshn syncs it.
- **Works on:** web, desktop. The mobile app has no wordmark in its sidebar.
- **Limits:** the standalone pages and the welcome wizard keep their wordmark.

### App context menu

Right-click menus use the app's own menu, also in the desktop app, in place of the system menu. The menu follows the app theme and shows icons, group names, check marks and submenus. Arrow keys move over the items, letters jump to an item, and Escape closes the menu.

- **Setting:** none. Menus always use the app menu. A menu that opens before the app is ready, or on an error screen, uses a plain web menu.
- Controls and menu items that a keybinding can run show the key. Right-click one, or press Shift+F10 or the context menu key on it, for **Keybindings…**. In a menu it opens nested, so the menu stays open, and Escape closes only the nested menu. A menu item without a key shows a faint dash. Command palette and cheat sheet rows have the same menu.
- Messages, code blocks, citation chips, pins and the pins button, queued messages, attachments, check rows, composer banners, the update pill, settings rows, environment rows, connection status dots, the plan card, the thread usage section and the Snoozed and Settled headers have a menu of their own buttons, the items of their "…" menu and copy actions. Selected text, text fields and links keep their own menus. On mobile, a long press on a message bubble, a check row, a usage limit row or the Snoozed and Settled headers opens the same kind of menu.
- **Works on:** web, desktop. The mobile app keeps its native menus.
- Text fields and pages in the browser panel keep the system menu, with spelling suggestions and Cut, Copy and Paste.
- **Limits:**
  - The menu stays inside the app window.
  - Disabled items stay reachable with the arrow keys, as in other app menus.
  - The menu takes focus, so a right-click inside an open picker, such as the branch picker, closes the picker.

## Command line and MCP

### `t3 tool`

`t3 tool list`, `t3 tool describe <name>` and `t3 tool call <name> --input '<json>'` run T3 MCP tools from the command line. In a checkout, use `node apps/server/src/bin.ts` instead of `t3`.

- **Works on:** server.
- In an agent's shell, the command uses the credential of the agent's thread, so the limits of that thread apply.
- Elsewhere, also in a T3 terminal, it calls the running server of its T3 home with a short full-access session.
- To call a dev server from an agent shell, unset `T3_ACP_MCP_ENDPOINT` and `T3_ACP_MCP_AUTHORIZATION`. The CLI refuses a `--base-dir` or `T3CODE_HOME` that does not match the shell's thread credential.
- **Limits:** the shells of Cursor and OpenCode 2 agents get no thread credential, so they use the full-access session. That session forwards no tool to another machine: tools or delegation with the `environmentId` of another machine refuse it. Use a thread.

### MCP OAuth redirect port

An HTTP MCP server's `oauth` takes `callbackPort` (1024 to 65535). T3 then sends the redirect `http://localhost:<port>/callback`, as Claude Code does. Use it for a server that signs in only approved apps with a fixed redirect, such as Slack (`"callbackPort": 3118`). User guide: [Tools](../user/tools.md).

- **Setting:** per MCP server, Settings > Tools > the server > **Redirect port**. Agents set `oauth.callbackPort` with `t3_mcp_server_update`.
- **Works on:** server, for web, desktop and agent tools.
- **Scopes:** like Claude Code, sign-in asks for `oauth.scopes` (Settings > Tools > **Scopes**), else the scope in the server's 401 challenge, else no scope, and adds `offline_access` when the issuer lists it and scopes are sent. It never asks for every scope in `scopes_supported`, which made Slack ask for admin approval.
- **Limits:** T3 does not listen on the port; paste the address back, as for other OAuth sign-ins. With the MCP gateway off, only Claude uses `callbackPort` and `scopes`.

### Open workspace with a checkout

`t3 app <path>` opens a path of a worktree in the project of its repository, and the new thread starts in that worktree. Upstream adds each worktree as a project of its own.

- **Works on:** the desktop app with the `t3` command of the same machine. A folder that you drop on the sidebar still opens as it is.
- **The project:** a project at the path itself, or at its worktree, opens as it is. Otherwise the app looks for a project at any other checkout of the repository. Git says which checkouts belong together (`git worktree list`).
- **Without a project,** the app adds one:
  - In a clone, at its main checkout.
  - In a folder with a `.bare` repository, at the checkout of the default branch of origin, then at the checkout of the HEAD branch of `.bare`. The folder with the name of the branch counts too when it is detached.
  - Else at the opened worktree.
- A file opens its folder. A folder beside the worktrees of a `.bare` repository opens the project of that repository. The main checkout of a clone, and a folder outside Git, open as before.
- **App not running:** on macOS, the `t3` command that the app sets up starts the app and waits up to 30 seconds. It does not start it for another T3 home, because the app would use its own.
- **A path that does not exist, or a folder that you may not enter:** the command names it, fails, and asks the app for nothing.
- **The command and the app can have different versions.** Version 1 of the request also takes `checkout` and `repository`, and an app without them ignores them. The answer names the folder that it opened in `openedPath`. When an app leaves that out after a request for a worktree, the command fails: it says that the app did not confirm the worktree, and which project folder it may have opened instead. An older command ignores `openedPath`. An older window ignores the deadline and the cancel, and can still open a project late. A window ignores a kind of message that it does not know.
- **A command that stopped waiting:** the request has a deadline (`expiresAt`), and the window opens nothing after it. The desktop app reports the timeout a little later than that, and tells its window to go on with the next request. The command then says that the project may be in the list already, and that you can run it again. A project that it was adding at that moment stays in the list, and a second try joins it.
- **A checkout of a pull request that is still prepared** does not move the draft once you gave it another machine, project, folder, base branch or set of repositories. A message that still waits stays in the draft for the same reason, and the app says so (`apps/web/src/lib/forkSendDestination.ts`).
- **Limits:**
  - The command names at most 48 KiB of checkout paths, about 500 worktrees. A project at one that did not fit is not found.
  - On Windows and Linux the app must run already. Revisit if somebody starts `t3 app` there from a launcher.
  - The app answers within 15 seconds after it listens. A start that waits for the keychain password can take longer, and the command then reports a timeout. Run it again.

### Browser extension

A Chromium extension (`apps/extension`) shows the T3 threads of a GitHub or Jira page, with their live status, on that page. It uses the thread cards, the theme, the custom theme CSS and the provider icons of the paired server.

- **Start:**
  1. Build it with `vp run --filter @t3tools/extension build`.
  2. In Chrome, open `chrome://extensions`, turn on Developer mode, and load `apps/extension/dist` unpacked.
  3. In the extension options, open T3 Code with the prefilled scopes, create the pairing link, and paste its one-time code.
- **Scopes:** the pairing link asks for three scopes only. `extension:read` reads thread card data, live status, the theme and the extension's own settings, but no messages, diffs, files or secrets. `extension:watch` starts or stops the watch of a pull request or issue that a thread already links. `extension:settings` saves the extension preferences in T3 Code. A link to `/settings/access?createLink=1&label=...&scopes=...` (or `t3code://settings/access?...`) opens the Create pairing link dialog with these values filled in.
- **On GitHub and Jira:** pull requests, issues, branches and their lists on GitHub. Issues, boards and issue lists on Jira (`*.atlassian.net` and custom hosts). A page shows a panel with the cards of its threads. A list shows a status badge on each row; click it for the card. A card of the current pull request or issue has a Watch toggle. "Ask T3" opens a related thread, a thread that you search for, or a new thread with a prompt from a template.
- **Privacy on GitHub and Jira:** the panel, badges and popups sit in closed shadow roots, so the site's own scripts cannot read thread titles or other card text. Text that you select in them is an exception: the page can read a selection, as with any text.
- **On any page:** right-click and pick "Send selection to T3" or "Send page to T3". The popup opens on its Send page tab. It sends the selection as a quote, or else a short excerpt of the page text, with the title and the URL. Pick a related or recent thread, or a new one. T3 Code opens with the composer filled in, and you press send. `Alt+Shift+T` opens the popup.
- **Setting:** Settings > Environments > Browser extensions, for each paired extension: the sites, the display options and the composer templates, also the "Any page" template of the right-click menu. A change reaches the extension at once. The card layout is the `extension` tab of [Thread card layouts](#thread-card-layouts).
- **Works on:** server, web and desktop (settings), and Chromium browsers.
- **Limits:** a custom Jira host needs a host permission in Chrome on first use. The extension cannot reach a server that has only a relay address and no direct HTTP or HTTPS address.
