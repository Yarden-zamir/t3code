# Fork features

What the fork [Yarden-zamir/t3code](https://github.com/Yarden-zamir/t3code) adds to T3 Code. Find a feature in the tables, then open its section for the rules and limits. Maintainer procedures are in [operations.md](operations.md).

- **Where:** "Web" includes the desktop app, which shows the same pages. "Desktop" means only the desktop app. "Nitro" is T3 Nitro, the fork's phone app (`apps/mobile-nitro`), on Android. "Server" means that the server does it for every client. "Agents" means that agents have a tool or a command for it. The old phone app (`apps/mobile`) has no fork features, see [The old phone app](operations.md#the-old-phone-app).
- **Setting:** the key and its default. "None" means that the feature is always there. A server setting applies to every client of that server. A client setting applies to one browser or device, unless kitshn shares it.
- **In the app:** Settings > Fork lists every fork setting. A fork badge marks each fork row on the other Settings pages. Hover it to open the group in this file.

## All features

**[Remote access](#remote-access)**

| Feature                                                                               | What it does                                                                     | Where              | Setting (default)                                         |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------ | --------------------------------------------------------- |
| [Request headers per environment](#request-headers-per-environment)                   | A saved machine gets its own headers, such as a Cloudflare Access service token. | Desktop, Nitro     | Per machine (none)                                        |
| [Tunnel pairing](#tunnel-pairing)                                                     | Pairing links of a desktop server use its tunnel address.                        | Desktop, server    | `tunnelPairingEnabled` (off)                              |
| [Guest links over the tunnel](#guest-links-over-the-tunnel)                           | Guest links work without T3 Connect.                                             | Server             | `guestSharingEnabled` (off)                               |
| [Trusted sibling environments](#trusted-sibling-environments)                         | One browser page reaches several servers.                                        | Web, server        | `trustedBrowserOrigins` (empty)                           |
| [Block background network contact](#block-background-network-contact)                 | You choose which network contact T3 Code starts by itself.                       | Web, Nitro, server | `blockBackgroundNetwork` (on, updates and kitshn allowed) |
| [Quiet reconnect after restart](#quiet-reconnect-after-restart)                       | No reconnect warning in the first 45 seconds after a start.                      | Web                | `restartReconnectWarningGrace` (off)                      |
| [Connections while the Mac keychain waits](#connections-while-the-mac-keychain-waits) | The app works while macOS asks for the keychain password.                        | Desktop (macOS)    | None                                                      |
| [Credential prefixes and masking](#credential-prefixes-and-masking)                   | Codes and tokens have a known prefix and are masked in threads and logs.         | Server             | None                                                      |

**[kitshn](#kitshn)**

| Feature                                                             | What it does                                                            | Where              | Setting (default)                      |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------ | -------------------------------------- |
| [Cards](#cards)                                                     | A card on kitshn shows the server and restarts, updates or pauses it.   | Server, agents     | None                                   |
| [T3 site](#t3-site)                                                 | The server gets a web address through kitshn.                           | Server             | None                                   |
| [MCP OAuth address](#mcp-oauth-address)                             | Apps that sign in with OAuth, such as a phone app, reach T3 tools.      | Server             | `kitshnMcpOAuthAddress` (off)          |
| [Access from kitshn](#access-from-kitshn)                           | Grants on kitshn decide who gets in, and with which rights.             | Server             | None                                   |
| [Environment name from kitshn](#environment-name-from-kitshn)       | The server uses its machine name from kitshn.                           | Server             | `environmentLabelFromMachineMap` (on)  |
| [Work on other machines](#work-on-other-machines)                   | Agents read, start and delegate threads on linked machines.             | Server, agents     | A grant on kitshn                      |
| [Commands on other machines](#commands-on-other-machines)           | Agents run shell commands on another machine with `kitshn run`.         | Agents             | A grant on kitshn                      |
| [Thread mentions across machines](#thread-mentions-across-machines) | An agent reads an attached thread of another machine.                   | Web, server        | A grant on kitshn                      |
| [Settings and theme sync](#settings-and-theme-sync)                 | Settings, themes and keybindings are the same on all machines.          | Web, Nitro, server | `keybindingSync` (off) for keybindings |
| [Settings > Machines](#settings--machines)                          | Shows how to join kitshn and the state of the connection.               | Web                | None                                   |
| [Device invites](#device-invites)                                   | A phone or desktop app gets all your machines from one link.            | Desktop, Nitro     | None                                   |
| [Machines panel](#machines-panel)                                   | The right panel lists the machines that this one reaches.               | Web                | None                                   |
| [Publish to kitshn](#publish-to-kitshn)                             | Agents put a file or folder online with `kitshn publish`.               | Agents             | A grant on kitshn                      |
| [kitshn provider](#kitshn-provider)                                 | How the server registers, and how agents act on kitshn as their thread. | Server, agents     | None                                   |

**[Updates and releases](#updates-and-releases)**

| Feature                                                     | What it does                                                         | Where           | Setting (default)                     |
| ----------------------------------------------------------- | -------------------------------------------------------------------- | --------------- | ------------------------------------- |
| [Fork releases](#fork-releases)                             | Desktop apps and Linux servers from each change of fork main.        | Desktop, server | Update channel per server (`nightly`) |
| [Nitro APK](#nitro-apk)                                     | The signed Android app of the fork.                                  | Nitro           | None                                  |
| [Updates](#updates)                                         | Installs the newest fork release, by a click or by itself when idle. | Desktop, server | `forkUpdateMode` (`manual`)           |
| [Changelog](#changelog)                                     | A timeline of fork releases and of upstream changes that wait.       | Web             | `forkChangelogEnabled` (on)           |
| [Central build caches](#central-build-caches)               | Local builds keep their caches outside the checkout.                 | Local builds    | `T3_FORK_CENTRAL_BUILD_CACHE` (off)   |
| [Machine checks in t3 doctor](#machine-checks-in-t3-doctor) | `t3 doctor` names setup problems and their fixes.                    | Command line    | None                                  |

**[Agents](#agents)**

| Feature                                                                   | What it does                                                          | Where               | Setting (default)                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------- |
| [Local usage hubs](#local-usage-hubs)                                     | An agent adds a local CLIProxyAPI hub as a usage source.              | Server, agents      | None                                                                       |
| [Recover interrupted agents](#recover-interrupted-agents)                 | Threads that a restart cut off continue by themselves.                | Server              | `recoverInterruptedTurns` (off)                                            |
| [Accounts](#accounts)                                                     | One page for provider accounts, their limits and their groups.        | Web, Nitro, agents  | `instanceRollover.groups` (empty)                                          |
| [Continue on the next account](#continue-on-the-next-account)             | At a usage limit, a thread continues on another account of its group. | Server              | `instanceRollover.enabled` (off)                                           |
| [Background work details](#background-work-details)                       | A background work notification opens its command and output file.     | Web                 | `backgroundWorkDetails` (on)                                               |
| [Pull requests from origin](#pull-requests-from-origin)                   | A fork checkout uses the pull requests of the fork, not of upstream.  | Server              | `preferOriginRemote` (off)                                                 |
| [Pull request watch remark filter](#pull-request-watch-remark-filter)     | You choose whose comments wake a watching agent.                      | Server              | `pullRequestWatchRemarkFilter` (empty)                                     |
| [Subagents watch pull requests](#subagents-watch-pull-requests)           | A subagent watches its own pull requests and reports to its parent.   | Server, agents      | None                                                                       |
| [Agent session import limits](#agent-session-import-limits)               | How old and how long imported sessions can be.                        | Server              | `agentSessionImportWindowDays` (30), `agentSessionImportMaxMessages` (200) |
| [Issue tracker bindings for agents](#issue-tracker-bindings-for-agents)   | Agents connect a project to a Jira project or Linear team.            | Agents              | None                                                                       |
| [Agent issue edits and list filters](#agent-issue-edits-and-list-filters) | Agents edit and filter issues, and Jira issues show more fields.      | Web, agents         | None                                                                       |
| [Issue watch](#issue-watch)                                               | A linked issue wakes the thread when it changes.                      | Web, server, agents | None                                                                       |
| [Scheduled task model](#scheduled-task-model)                             | A scheduled task runs on any account, or on the default model.        | Web, Nitro, agents  | Per task                                                                   |

**[Threads](#threads)**

| Feature                                                                                         | What it does                                                                       | Where               | Setting (default)                                                                                    |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------- |
| [Worktree lifecycle](#worktree-lifecycle)                                                       | Decides where worktrees go, what an idle one keeps, and how a lost one comes back. | Server              | `worktreePathTemplate` (empty), `worktreeArtifactsAfterDays` (off), `restoreWorktreesOnResume` (off) |
| [History retention](#history-retention)                                                         | Old command and tool output gets shorter, then goes.                               | Server, agents      | `toolOutputTruncateAfterDays` (14), `toolOutputClearAfterDays` (90)                                  |
| [Auto-settle waits for background commands](#auto-settle-waits-for-background-commands)         | A thread does not settle while its command runs.                                   | Server              | `autoSettleWaitsForBackgroundCommands` (off)                                                         |
| [Middle-click to settle](#middle-click-to-settle)                                               | A middle click on a sidebar thread settles it.                                     | Web                 | `sidebarMiddleClickToSettle` (on)                                                                    |
| [Sidebar tabs](#sidebar-tabs)                                                                   | Tabs hold threads like folders, filled by hand or by rules.                        | Web, Nitro          | `sidebarTabsEnabled` (off), `mobileSidebarTabs` (off)                                                |
| [Up next](#up-next)                                                                             | One list of the threads that want you, and one key that goes through it.           | Web, Nitro          | `upNextEnabled` (off)                                                                                |
| [Waiting shelf](#waiting-shelf)                                                                 | Threads that wait for other work have their own shelf.                             | Web                 | `sidebarWorkingShelfEnabled` (on)                                                                    |
| [Pinned skills](#pinned-skills)                                                                 | A skill as a composer button, a key and a thread menu entry.                       | Web, Nitro          | `pinnedSkills` (empty)                                                                               |
| [Thread addressing](#thread-addressing)                                                         | Thread addresses open the thread in the app, and messages have links.              | Web, Nitro, server  | `threadAddressing` (off)                                                                             |
| [Scroll to message](#scroll-to-message)                                                         | A pill goes to the start of the last reply.                                        | Web, Nitro          | `scrollToMessage` (on)                                                                               |
| [Message pins](#message-pins)                                                                   | Pin messages and list the pins.                                                    | Web, Nitro          | `messagePins` (off), `mobileMessagePins` (off)                                                       |
| [Side chats as threads](#side-chats-as-threads)                                                 | A side chat becomes a normal thread, and agents start side chats.                  | Web, agents         | None                                                                                                 |
| [Side chats in side chats](#side-chats-in-side-chats)                                           | A side chat starts side chats of its own.                                          | Web, Nitro, agents  | `nestedSideChatsEnabled` (off)                                                                       |
| [Send and go to next unread thread](#send-and-go-to-next-unread-thread)                         | Sends, then opens the next unread thread.                                          | Web                 | None                                                                                                 |
| [Go past a thread with an empty composer](#go-past-a-thread-with-an-empty-composer)             | The send-and-next keys go on without a message.                                    | Web                 | None                                                                                                 |
| [Clear the project from the new thread heading](#clear-the-project-from-the-new-thread-heading) | An x starts the draft without a project.                                           | Web                 | None                                                                                                 |
| [Android assistant panel](#android-assistant-panel)                                             | The assistant button sends what is on the screen to a thread.                      | Nitro               | Android setting (off)                                                                                |
| [Issue links from pull request titles](#issue-links-from-pull-request-titles)                   | An issue key in a pull request title links the issue.                              | Server              | None                                                                                                 |
| [Idle compaction per project](#idle-compaction-per-project)                                     | A project has its own idle compaction mode, and a row shows the cache time.        | Web, server, agents | Per project (inherits)                                                                               |

**[Filters](#filters)**

| Feature                                       | What it does                                                        | Where | Setting (default)         |
| --------------------------------------------- | ------------------------------------------------------------------- | ----- | ------------------------- |
| [Pull request filters](#pull-request-filters) | Filter pull requests by repository owner, with a chip per filter.   | Web   | `pullRequestFilters` (on) |
| [Sidebar filters](#sidebar-filters)           | One menu filters threads by project, machine, model, branch, owner. | Web   | `sidebarFilters` (empty)  |

**[Scripts and terminal](#scripts-and-terminal)**

| Feature                                                           | What it does                                                         | Where              | Setting (default)                                             |
| ----------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------- |
| [Global scripts](#global-scripts)                                 | Scripts for every project, with pinned buttons and system-wide keys. | Web                | `globalScripts` (empty)                                       |
| [App toggle shortcuts](#app-toggle-shortcuts)                     | System-wide keys show and hide the app.                              | Desktop            | `appToggleShortcuts` (empty)                                  |
| [Keyboard focus levels](#keyboard-focus-levels)                   | Read, select and cite a chat, and use the sidebar, without a mouse.  | Web                | `keyboardFocusLevels` (off)                                   |
| [Keys for threads and approvals](#keys-for-threads-and-approvals) | Keys to stop, snooze or rename a thread and to answer an approval.   | Web                | None                                                          |
| [Shortcuts in tooltips](#shortcuts-in-tooltips)                   | Tooltips and menus show the keys of an action.                       | Web                | `tooltipShortcuts` (on), `tooltipShortcutLimit` (4)           |
| [Keyboard cheat sheet](#keyboard-cheat-sheet)                     | `mod+/` lists every key that works.                                  | Web                | None                                                          |
| [Find in settings](#find-in-settings)                             | `mod+f` filters the rows of a Settings page.                         | Web                | `settingsFind` (off)                                          |
| [Threads-only palette search](#threads-only-palette-search)       | `@` in the command palette lists only threads.                       | Web, Nitro         | None                                                          |
| [Terminal threads](#terminal-threads)                             | A thread whose screen is a live terminal.                            | Web, Nitro, agents | `terminalThreads` (off)                                       |
| [Terminal key mappings](#terminal-key-mappings)                   | A key sends fixed bytes to the terminal.                             | Web                | `terminalKeyMappings` (empty)                                 |
| [Terminal history](#terminal-history)                             | How much output the server keeps for a terminal.                     | Server             | `terminalHistoryLines` (5000), `terminalHistoryMegabytes` (8) |
| [Terminal settings](#terminal-settings)                           | App shortcuts work while a terminal has the focus.                   | Web                | `terminalAppShortcutsFirst` (off)                             |

**[Web app and look](#web-app-and-look)**

| Feature                                                           | What it does                                                          | Where                  | Setting (default)                                              |
| ----------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------- |
| [Installed web app](#installed-web-app)                           | The web page installs as an app with an offline page and a badge.     | Web (browsers)         | `installedAppEnabled` (on)                                     |
| [In-app notification options](#in-app-notification-options)       | Choose which notifications show and for how long.                     | Web                    | `inAppNotificationSeconds` (5) and three switches              |
| [Web Push](#web-push)                                             | The installed web app notifies while it is closed.                    | Web (browsers), server | `webPushEnabled` (on)                                          |
| [Native push](#native-push)                                       | The phone app gets encrypted notifications from your servers.         | Nitro, server          | Setting on the phone (off)                                     |
| [Themes](#themes)                                                 | A theme also sets shape, fonts, pattern, CSS and icons.               | Web, Nitro             | `mobilePublishedThemes` (off) for the phone                    |
| [Thread card layouts](#thread-card-layouts)                       | Arrange the parts of a thread card.                                   | Web, Nitro, extension  | `threadCardLayouts` (built-in card)                            |
| [Provider instance icons](#provider-instance-icons)               | Each account, or each kind of account, has its own icon.              | Web, Nitro, extension  | Per account, `providerTypeIcons` (empty)                       |
| [Mobile app settings](#mobile-app-settings)                       | The server settings that change the phone app.                        | Nitro                  | Five settings                                                  |
| [Local server groups](#local-server-groups)                       | The browser lists every local server, not only those of T3 terminals. | Web                    | `previewLocalServerGroups` (off)                               |
| [Back and forward](#back-and-forward)                             | Back and forward buttons, and a history that stays after a restart.   | Web                    | `backForwardButtons` (off), `rememberBackForwardHistory` (off) |
| [Settings reopens the last page](#settings-reopens-the-last-page) | Settings opens where you left it.                                     | Web                    | None                                                           |
| [Hide T3 branding](#hide-t3-branding)                             | Hides the wordmark and the build pill.                                | Web                    | `brandingHidden` (off)                                         |
| [App context menu](#app-context-menu)                             | Right-click menus look and work like the app.                         | Web                    | None                                                           |

**[Command line and MCP](#command-line-and-mcp)**

| Feature                                                           | What it does                                                       | Where                 | Setting (default)     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------- | --------------------- |
| [`t3 tool`](#t3-tool)                                             | Runs T3 tools from a shell.                                        | Command line, agents  | None                  |
| [MCP OAuth redirect port](#mcp-oauth-redirect-port)               | An MCP sign-in uses a fixed port, as Slack needs.                  | Server, agents        | Per MCP server (none) |
| [Open workspace with a checkout](#open-workspace-with-a-checkout) | `t3 app <path>` opens a worktree in the project of its repository. | Desktop, command line | None                  |
| [Browser extension](#browser-extension)                           | GitHub and Jira pages show their T3 threads.                       | Extension, server     | Per paired extension  |

## Remote access

### Request headers per environment

A saved machine sends its own request headers, for example a Cloudflare Access service token.

- **Setting:** per machine. Desktop: Settings > Environments. Nitro: "Cloudflare Access service token" in Add environment and on the page of each route.
- **Rule:** a header goes only to its exact origin. A redirect is checked again, and uploads and sockets follow no redirect.
- **Nitro:** upstream asks each saved machine before JavaScript runs. The fork turns that off, because native code cannot tell a login page from the answer of the machine.
- **Limits:** the sockets that the browser preview and the device viewer open inside a web page send no headers. Both viewers say so. Nitro on iOS sends no headers and refuses a kitshn invite.

### Tunnel pairing

A desktop server that listens on loopback makes pairing links with its tunnel address.

- **Setting:** `tunnelPairingEnabled` (off) and `tunnelPairingUrl`, in Settings > Sharing & access > "Allow pairing through a tunnel" of the desktop app. Headless server: `T3CODE_TUNNEL_PAIRING_URL`.

### Guest links over the tunnel

Fork builds have no T3 Connect, which [guest links](../user/remote-access.md#guest-links) need upstream. Here a guest link uses the address of the Cloudflare tunnel.

- **Setting:** the upstream beta `guestSharingEnabled` (off), Settings > Labs > Guest links. The address is `T3CODE_TUNNEL_PAIRING_URL`.
- **Setup:** the tunnel must let guests reach the guest paths, see [Guest links through Cloudflare Access](operations.md#guest-links-through-cloudflare-access).
- **Limits:** a grant on another kitshn card opens no shared thread. Only the guest link does. If T3 Connect serves the machine later, links on the tunnel address stop working.

### Trusted sibling environments

One browser page pairs with several servers, because each server accepts the page of the others with its cookies.

- **Setting:** `trustedBrowserOrigins` (empty), in Settings > Sharing & access > "Allow pairing through a tunnel" of the desktop app. Headless server: `T3CODE_TRUSTED_BROWSER_ORIGINS`.
- A server with kitshn trusts the machines that it reaches without this setting.

### Block background network contact

T3 Code starts only the network contact that you allow. Turns, Git, pull requests, a manual update check and paired machines always work.

- **Defaults:** T3 Code updates, provider updates and kitshn are on. Usage telemetry and T3 Connect at start are off. kitshn only talks to the daemon on the same machine.
- **Setting:** `blockBackgroundNetwork` with `backgroundNetworkOverrides`. Settings > Environments > Background network, with one switch per kind under Advanced. In Nitro: Settings > Maintenance. The Welcome page has the same switches.
- **Agents:** `t3_environment_preferences_update` sets both values. They belong to one machine, so kitshn does not share them.
- **Rules:** a settings file that T3 cannot read blocks every kind. A missing file means the defaults. A managed policy that turns a kind off wins over the user.
- **Limits:** the desktop app reads the switch for T3 Connect only at its start.

### Quiet reconnect after restart

After an update, the app and the servers restart together. With this setting, the composer shows no "is reconnecting" in the first 45 seconds after the app starts.

- **Setting:** client setting `restartReconnectWarningGrace` (off). Settings > Environments > Connection warnings.
- A refused sign-in, an offline device and a message that was not sent still show at once.

### Connections while the Mac keychain waits

After an update, macOS can ask for the keychain password again. T3 Code opens without waiting for it. Only the saved connections to other machines wait.

- **What to do:** choose **Always Allow**. The window then reloads once. If you already worked in it, it offers **Reload** instead.
- **After Deny:** the saved list stays as it is. **Restart and try again** in Settings > Environments asks once more. It stops work that runs on this Mac.
- **Damaged list:** on macOS, Windows and Linux, **Start a new list** replaces it after a question and keeps a copy. Until then, you cannot add a machine.
- **Limits:** the question comes back with each new build, because macOS knows the app only by its build. A link to a thread on another machine is not kept during the wait.

### Credential prefixes and masking

Pairing codes start with `t3code-pairing-credential-` and access tokens with `t3code-access-token-`, so secret scanners find them. When an agent prints one, T3 stores and shows it masked, in threads, live output and provider logs. The agent itself still gets the real value.

- **Limits:** T3 never masks text that you typed, a code without its prefix, or the provider's own transcripts. Guest links, signed file addresses and webhook addresses have no prefix.

## kitshn

[kitshn](https://github.com/Yarden-zamir/kitshn) connects the machines of one owner. Each T3 server is the plugin `t3` of the kitshn daemon on its machine. The owner gives access between machines on kitshn. Agents use [fork-agents.md](../fork-agents.md).

- **Needs:** kitshn 3 on the machine, joined with `kitshn join <code> --server <address>`. "Add machine" on kitshn gives the code. Agents cannot join a machine.
- **Off:** without kitshn, the server works as upstream T3 Code. `T3CODE_KITSHN=off` keeps one server away, and [Block background network contact](#block-background-network-contact) has a switch.

### Cards

Each server has one card on kitshn, "T3 on <environment name>", with its status, version and address. Its ops are:

| Op                                                        | What it does                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `t3.restart_server`                                       | Restarts the server, if something starts it again.                             |
| `t3.install_update`                                       | Installs the newest release when idle. Only for servers that run as a service. |
| `t3.stop_all_agents`                                      | Stops all agents.                                                              |
| `t3.pause_scheduled_tasks`, `t3.resume_scheduled_tasks`   | Pauses all tasks, and turns on again those that were on.                       |
| `t3.collect_diagnostics`                                  | Returns redacted diagnostics.                                                  |
| `t3.set_update_channel`                                   | Chooses `nightly` or `daily`, see [Fork releases](#fork-releases).             |
| `t3.set_setting`, `t3.set_shared_setting`                 | Changes a setting, see [Settings and theme sync](#settings-and-theme-sync).    |
| `t3.storage_retention_status`, `t3.storage_retention_run` | Checks or cleans old output, see [History retention](#history-retention).      |

- **Call:** `kitshn op <op> '{"cardId":"<T3 card>"}'`. Each op needs the level control, except the retention status, which needs view.
- **Rules:** the card is private to its machine until the owner gives a grant. T3 makes a new card when the owner deletes it. The body refreshes every 15 seconds.
- **Limits:** a resume after an interrupted pause can also turn on tasks that you turned off in the meantime.

### T3 site

kitshn gives the server the address `t3-<machine name>.<zone>` and makes its DNS record and its Cloudflare Access app. Access logins, other machines and webhooks of scheduled tasks use it.

- **Limits:** two machines with the same name want the same address. kitshn keeps the first. The server must listen on localhost.

### MCP OAuth address

An MCP app that signs in with OAuth connects to `https://t3-<machine name>-mcp.<zone>/mcp`. kitshn then asks you once which app may reach which machines. Setup for a phone: [Connect through kitshn on a phone](../user/outside-agents.md#connect-through-kitshn-on-a-phone).

- **Setting:** server setting `kitshnMcpOAuthAddress` (off, per machine). Settings > Machines > kitshn. Agents use `t3_environment_preferences_update`.
- **Setup:** the owner makes one Cloudflare Access application for the second hostname. It sets Bypass for exactly `/mcp`, `/oauth/mcp/register`, `/oauth/mcp/token`, `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp`. Everything else stays behind Access.
- **Revoke** on the kitshn page of the connection, or end its session in Settings > Sharing & access.

### Access from kitshn

Grants on the T3 card decide who gets through Cloudflare Access: people, devices and other machines. View gives `read`, use gives `standard` and control gives `admin`.

- A grant that ends also ends its sessions. A pairing code from this route works only for the visitor that asked for it.
- **Limits:** while the kitshn daemon is down, new visitors are refused. Open sessions keep working for at most 24 hours.

### Environment name from kitshn

The server uses the machine name from kitshn.

- **Setting:** server setting `environmentLabelFromMachineMap` (on). Settings > Machines > kitshn. A name set with `t3 environment name` wins.
- **Limits:** a new name applies when the daemon connects again.

### Work on other machines

A grant on the T3 card of another machine makes that machine a linked environment. Agents list them with `t3_environment_links` and pass the `environmentId` to the T3 tools. A delegated task runs there and wakes its parent here.

- **Access:** view is read-only, use is auto, and control is full access. A call also keeps the limits of the calling thread, and the narrower one applies.
- **Rule:** links come only from kitshn. `t3 environment link` and `unlink` refuse.

### Commands on other machines

An agent runs `kitshn run <machine> -- <command>` in its shell. T3 is not needed on the other machine, so this can also repair it.

- **Grant:** the level control on the other machine, for the thread (`<placeId>/t3:thread-<threadId>`) or for all agents of this machine (`<placeId>/t3:agents`). A thread does not have the grants of its machine.
- **Approval:** when kitshn asks the owner, the command prints a link and exits with code 3. Run the same command again after the approval.
- **Privacy:** everyone who can see the thread's Member on kitshn sees the thread title.

### Thread mentions across machines

Attach a thread of another machine with `@`, and the agent reads it there through the kitshn link.

- **Needs:** a link to that machine, see [Work on other machines](#work-on-other-machines), and a client that is connected to both.
- On web, a send stops when the machine cannot read an attached thread. Remove the thread or switch the machine.

### Settings and theme sync

kitshn keeps one shared part of the settings for all machines and one part for each machine. A server applies the shared part, then its own part, over its settings file. Themes, client settings, sidebar tabs, Up next rules, pinned skills and icons of provider kinds are included. Paths, secrets and settings per project stay on each machine.

- **Share a change:** choose "All environments" in Settings. If a setting does not reach kitshn, a notice names it. Change it again to share it.
- **Who wins:** a value from kitshn applies once, when it changes there. A later local change stays until the value changes in kitshn again. When both changed, kitshn wins. A value for one machine hides the shared one on that machine.
- **Keybindings** sync only with the server setting `keybindingSync` (off), Settings > Keybindings > kitshn. The value replaces the whole `keybindings.json` and keeps the old file as `keybindings.json.bak`.
- **Agents:** `kitshn op t3.set_setting '{"cardId":"<T3 card>","scope":"server","key":"<key>","value":<value>}'` changes one machine. Without `value`, it clears the key. `t3.set_shared_setting` takes the same input and changes all machines. The two are separate ops, so a grant for the first does not cover the second.
- **Share a keybindings file:** `jq '{cardId:"<T3 card>",scope:"server",key:"keybindings",value:.}' ~/.t3/userdata/keybindings.json | kitshn op t3.set_shared_setting --input -`.
- **Limits:** when a managed policy locks one of the changed keys, the others apply one by one. An app that was closed during a change can keep a value that kitshn removed. In the first seconds after a start, a change can reach only the connected machines.

### Settings > Machines

Shows how to join this machine, its kitshn settings, and the connection: connected, connecting with the last error, or off with the reason. It also shows when kitshn refused the T3 card.

- The desktop app has "Join with a device invite" there, see [Device invites](#device-invites).

### Device invites

A phone or desktop app joins kitshn with a device token of its own and then finds your machines.

- **Invite:** on kitshn, open Who, "+ Add member", "Device", and choose a group with access to the T3 cards. The link works once, for 15 minutes.
- **Use it:** in Nitro, scan it in Add environment or paste it in Address. On desktop, open it from the invite page or paste it in Settings > Machines.
- **Refresh:** at start, when the app comes to the front, and with "Refresh machines" in Nitro. The desktop app also does it every 5 minutes while its window is visible.
- **Your choices stay:** the phone never turns on a machine that you turned off and never adds one again that you removed. A new invite adds it again. The desktop app removes only machines that it added itself.
- **New address:** when kitshn lists a saved machine at a new address, Nitro says so and you add it with **Add route**.
- **Rule:** the token goes only to its own kitshn and to `https:` machines in the main zone of that kitshn. A machine in another zone needs its token by hand.
- **Limits:** if the answer to an invite gets lost, the invite is used up. Ask for a new one.

### Machines panel

The right panel of a thread lists the machines that this one reaches, with a link to kitshn. Open it from the "+" menu of the panel or with "Show machines" in the command palette.

### Publish to kitshn

An agent runs `kitshn publish <path>` and gets a web address. `kitshn publish <path> --name <name>` names the page, and `kitshn address <page> <hostname>` gives it an exact address. The rules for pages are in the [kitshn docs](https://github.com/Yarden-zamir/kitshn/blob/main/docs/user/local-cli.md#publish-a-file-or-folder-kitshn-publish).

- **Same path, same page:** kitshn remembers the page for each thread and path. Another thread updates it with `--to <page>`.
- **Approval:** as for [commands on other machines](#commands-on-other-machines).
- **Limits:** the command can publish every file that the agent can read. kitshn leaves out hidden files, links and `node_modules`.

### kitshn provider

How the server and its agents identify themselves to kitshn.

- **One server per machine:** the daemon refuses a second one. A dev server never registers. A trial server needs `T3CODE_KITSHN=off`.
- **Same user:** on macOS and Linux, run the server as the user of the daemon. For another user, see [Set up a headless Linux machine](operations.md#set-up-a-headless-linux-machine).
- **Agent identity:** each agent shell has `KITSHN_ATTEST_FILE`, which proves its thread. Without a valid file, the `kitshn` CLI refuses and never uses the login of the machine's user. This prevents mistakes, not a hostile agent.
- **No MCP tools:** agents use `kitshn state`, `kitshn run`, `kitshn op`, `kitshn publish` and `kitshn address`.
- **Long thread ids:** above 121 characters, the thread is `thread-sha256:<hash>`. `kitshn whoami` prints it.
- **Limits:** the proof lives 1 hour, so agent calls fail when the server is stopped for longer. Agents of Cursor, OpenCode 2 and external OpenCode servers cannot use kitshn, because their shells belong to no single thread. A terminal thread uses the kitshn login of the user.

## Updates and releases

### Fork releases

Each change of fork main that is more than docs makes a nightly: desktop apps for macOS (Apple silicon), Windows and Linux, and server archives for Linux. At most once a day, a complete nightly becomes a release with notes. See [Fork Release](operations.md#fork-release) and [Daily release](operations.md#daily-release).

- **Channel:** a server takes `nightly` (default) or `daily`. The owner sets it with the kitshn op `t3.set_update_channel`. A change never installs an older build.
- **Limits:** the Mac app is not notarized. If macOS blocks the first start, select Open Anyway in System Settings > Privacy & Security.
- The desktop app hides upstream's "Update track" switch, because that switch moves a machine to upstream releases.

### Nitro APK

"T3 Nitro" is the fork's phone app: a signed Android APK of fork main. It installs next to the store app. Only a release that changed the app has an APK.

- **Install:** add `https://apk.yarden-zamir.com/nitro/index.html` in Obtainium (HTML source) with the link filter `t3nitro-.*\.apk`. Or open `https://apk.yarden-zamir.com/nitro/latest/t3nitro.apk` on the phone.
- **Links:** the app opens `t3nitro-fork://` and `t3-thread://v2` links, not `https://app.t3.codes` links.
- **Old app:** the APK before it, `t3code-<version>-android.apk`, gets no updates. Remove its entry from Obtainium and uninstall it. Nothing moves to Nitro, so connect the machines again.
- **Limits:** arm64 phones only. The fork publishes no iOS app.

### Updates

One update rule for the desktop app and the server. How it works: [Update and install](operations.md#update-and-install).

- **Setting:** server setting `forkUpdateMode`, `manual` (default) or `automatic`. Settings > Maintenance > Updates > "Automatic updates".
- **Automatic:** a server checks every 5 minutes. The desktop app checks at its start, each hour and after a wake. Both install only when idle.
- **Idle** means that no turn and no background shell runs. A program in a terminal thread holds the update for at most 6 hours, then gets a notice 10 minutes before. The desktop app also waits while you used its window in the last 5 minutes or have unsaved text or files there.
- **By hand:** the update button of the desktop app, with "Install when idle" while work runs. `t3 update` on a server installs at once. The kitshn op `t3.install_update` waits for idle.
- **Safe:** each download is checked against a checksum. The desktop app installs a version at most once without a click. On a metered network it downloads only after a click.
- **Works on:** the desktop app, and servers of `t3 service install` on Linux. First install: [Install the fork](operations.md#install-the-fork).
- **Limits:**
  - An update restarts the server and stops running turns. [Recover interrupted agents](#recover-interrupted-agents) continues them.
  - The desktop app installs only while its window is open.
  - On Windows with a WSL backend, the update needs a click.
  - A second terminal program that starts during the 10-minute notice gets no notice of its own.
  - The install scripts do not check the checksum of the desktop app.

### Changelog

A timeline of fork releases with their commits, and a tab with the upstream commits that the fork does not have yet.

- **Setting:** client setting `forkChangelogEnabled` (on). Settings > About > App > "Fork changelog".
- **Open it** from that row, or from the update button of the desktop app, which shows the changes since your version.
- **Ask agent** opens a thread about the changelog in your project of the fork. Without such a project, it shows an error.
- **Limits:** the server needs a GitHub login (`gh auth login` or `GH_TOKEN`). A list of more than 500 commits is cut, with a note.

### Central build caches

Local builds keep their Vite caches outside the checkout, one folder for each checkout.

- **Setting:** `T3_FORK_CENTRAL_BUILD_CACHE=1` in the build environment (off). The base is `XDG_CACHE_HOME`, else `~/.cache`.
- `node scripts/fork-build-cache-prune.ts --dry-run` shows what a cleanup removes. See [Central build caches](operations.md#central-build-caches).

### Machine checks in t3 doctor

`t3 doctor` first lists setup problems, each with a fix: wrong keys in `service.env`, provider programs that do not exist, scheduled tasks whose project or thread is gone, and files of another user. It changes none of them, also with `--fix`. User guide: [Check the machine setup](../user/background-service.md#check-the-machine-setup).

- **Limits:** it uses the `PATH` of your shell, and the service can have another one.

## Agents

### Local usage hubs

An agent with full access adds a local CLIProxyAPI hub as a usage source. It asks you for the management key in a private card, or reads it from an owner-only file on macOS or Linux. Remove the hub in Settings > Providers > Usage sources.

- **Limits:** the address must be a loopback IP address.

### Recover interrupted agents

A restart of the server stops every agent. With this setting, each thread that the restart cut off gets a short message, and its agent continues.

- **Setting:** server setting `recoverInterruptedTurns` (off), with the texts `recoverInterruptedTurnsMessage` ("Recover and continue") and `recoverInterruptedTurnsSubagentMessage`. Settings > Maintenance > Updates.
- **Who gets it:** a thread with a stopped turn, or with a finished turn whose background work the restart stopped.
- **Who does not:** a thread that you stopped, snoozed or settled, one that waits for an answer or an approval, and a project that turns off "Continue threads after restarts".
- After three recoveries in a row, the thread waits for you, so a restart loop ends.

### Accounts

Settings > Accounts shows each provider account of a machine, whether it has room now, and the groups in which accounts replace each other. In Nitro, this is at the top of Settings > Providers.

- **Setting:** server setting `instanceRollover.groups`. A group holds accounts of one provider, in order. An account is in one group at most.
- **Model picker on web:** a group is one entry. It picks the first account of the group that is on, installed and signed in. Usage limits do not count for this. The row "Account" shows the account in use and changes it. Nitro shows each account.
- **Add account (Claude):** makes the folder `~/.claude_<name>` with links to the first account, then asks for the sign-in.
  - Shared: conversations (`projects`), `settings.json`, `CLAUDE.md`, `keybindings.json`, `skills`, `plugins`, `hooks`, `agents` and `commands`.
  - Separate: the sign-in, and `.claude.json` with your own MCP servers.
  - A variable or launch argument is copied unless its name looks like a credential. Mark others as sensitive.
  - It takes over an existing folder with its sign-in, and never touches a `projects` folder with content.
- **Share again** repairs the links. It stops a thread that runs on the account.
- **Agents:** `t3_accounts` reads and changes accounts and groups. A change needs full access. `sign_out` and `remove` wait for a person, and a sign-in always needs one. Scheduled tasks and agents use exactly the account that they name.
- **Limits:** "Add account" is only for Claude on macOS and Linux. Add others in Settings > Providers and move them into a group. A favorite model belongs to one account, not to the group.

### Continue on the next account

At a usage limit, a thread continues on the next account of its group that has room: same thread, same conversation, and one line that says so. It stays there until that account is full too. While all are full, it waits and moves as soon as one has room.

- **Setting:** server setting `instanceRollover.enabled` (off). Settings > Accounts > "Continue on the next account".
- **Cost:** the new account reads much of the conversation again, once, from its own limit, and cannot use the earlier thinking.
- **Shared conversations:** accounts with the same `projects` folder continue the same session, also when you switch by hand. Without that, the new account starts with a copy of the messages.
- **Your actions win:** a thread that you stopped, settled, archived, snoozed or moved to another model does not switch. Nor does one with an open question.
- **Delegated threads and scheduled runs** switch only when an account has room at that moment. Otherwise the parent or task gets the failure.
- An account that named no reset time counts as full for 5 hours. An account with an unknown sign-in state is not used.

### Background work details

Click the icon of a background work notification to see its command or prompt and its output file. Links in its text work.

- **Setting:** client setting `backgroundWorkDetails` (on). Settings > General > Display.

### Pull requests from origin

A fork checkout lists, reads and watches the pull requests of its `origin`. Upstream T3 Code uses the `upstream` remote first.

- **Setting:** server setting `preferOriginRemote` (off). Settings > Source control > Fork checkouts.
- **Limits:** creating a pull request follows the default repository of `gh`. Run `gh repo set-default <owner>/<fork>` in each fork checkout.

### Pull request watch remark filter

Chooses which comments and reviews wake an agent that watches a pull request.

- **Setting:** server setting `pullRequestWatchRemarkFilter`, all empty. Settings > Source control > Pull request watch: roles (`authorAssociations`), logins (`authorLogins`) and a text that marks remarks of agents (`agentMarker`).
- With no role and no login, every remark counts except those of the server's own account. With one set, only remarks of a matching author count. A remark with the marker never wakes the agent.
- **Limits:** only GitHub reports roles, and a GitHub App has none. Use logins for bots and other hosts.

### Subagents watch pull requests

A subagent watches the pull requests that it opened and reports each result to its parent. Upstream lets only the parent watch. User guide: [Subagents and delegation](../user/subagents.md).

- One thread of a family watches a pull request at a time.
- Settling or archiving the parent ends the watches below it. Automatic settling waits for them.
- To end a watch without a wake, merge with `pull_request_merge`.
- **Limits:** not for a subagent on another machine.

### Agent session import limits

How far back Claude Code and Codex sessions are offered for import, and how many messages each one keeps. The first message of the user always stays.

- **Setting:** server settings `agentSessionImportWindowDays` (30, 1 to 3650) and `agentSessionImportMaxMessages` (200, 1 to 10000). Settings > Threads > New projects.

### Issue tracker bindings for agents

`list_issue_trackers` shows the tracker accounts and which projects read which Jira projects or Linear teams. `bind_issue_tracker` changes that and needs full access.

- **Limits:** an agent cannot connect a tracker account. `unlistedScopes` names a scope that the account did not list.

### Agent issue edits and list filters

`update_issue` changes the title, text, labels or assignees of an issue. `list_issues` takes the filters of the Issues page, and for Jira also component and sprint. `create_issue` takes an `issueType` on Jira.

- On web, a Jira issue shows its type, priority, parent, sprint, components and fix versions. They are read-only.

### Issue watch

A thread watches a linked issue and wakes when its status, assignees, comments or child issues change. The watch ends when the issue closes.

- **Use it:** agents call `watch_issue` and `unwatch_issue`. On web, use the eye button on the issue in the thread details.
- T3 looks every 2 minutes. Trackers other than Jira have each issue read at most every 10 minutes. After 8 failed reads in a row, the watch ends.
- A change that the agent makes with the T3 tools does not wake it. One that it makes with another tool does.
- A watch pauses while its thread is settled or archived.
- **Limits:** child issues only for Jira and github.com.

### Scheduled task model

A scheduled task runs on any provider account, or on the default model of the project. Choose it in the editor of the task. A task that posts into an existing thread uses the model of that thread.

- **Webhooks:** without T3 Connect, a task on a machine with kitshn gets a webhook address on the [T3 site](#t3-site). Its caller needs a Cloudflare Access service token. Without both, there is no address.
- **Agents:** `list_scheduled_tasks` says in `coverage` which projects it looked at. A thread sees only its own project by default.

## Threads

### Worktree lifecycle

Three server settings on top of upstream's worktree location and cleanup rules. All are in Settings > Worktrees > Creation, and all are off by default.

| Stage   | Setting                                                    | What it does                                                                         |
| ------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Place   | `worktreePathTemplate` ("Worktree path template")          | Decides the folder of a new worktree.                                                |
| Keep    | `worktreeArtifactsAfterDays` ("Evict worktree artifacts")  | Removes build outputs and dependencies of an idle worktree after that many days.     |
| Clean   | `restoreWorktreesOnResume`                                 | Cleanup also deletes the branch of a removed worktree, if restore can make it again. |
| Restore | `restoreWorktreesOnResume` ("Restore worktrees on resume") | Makes a missing worktree again before the next turn.                                 |

**Place**

- The variables are `{worktrees}` (the worktree location), `{repoDir}` (the checkout or the `.bare` container), `{repo}`, `{branch}` and `{branchLeaf}` (the last part of the branch). The template needs `{branch}` or `{branchLeaf}`.
- `{repoDir}/{branchLeaf}` puts worktrees next to `main/` in a `.bare` container. In a normal clone, a path inside the checkout falls back to the worktree location.
- An auto-named thread names its branch after the first words of its message, so the folder and the branch have the same name.
- **Limits:** a branch name that you type stays as it is. If its folder exists, the launch fails.

**Keep**

- It removes only ignored build outputs, caches and `node_modules` at known paths. A folder with a secret, a `.env*` file, a tracked file, source code or an unknown file type stays whole, and the cleanup report says why.
- It needs a project setup script, and it leaves a worktree alone that several threads share, where any process or terminal runs, or where work waits. If T3 cannot tell, the files stay.
- The setup script runs again before the next turn when dependencies went. Build outputs come back with the next build.
- **Limits:** macOS and Linux only. A worktree without a thread in T3 is not cleaned.

**Clean**

- A branch goes only when no worktree uses it and its commits are safe: on the default branch of `origin`, or on another remote branch when no thread can resume it. The cleanup report names each deleted branch.
- **Limits:** without `origin` and its default branch, every branch stays. So does a branch whose pull request was squash-merged.

**Restore**

- An existing branch comes back as it was. A deleted one starts again from the default branch of `origin`. Work that was not committed is lost, and the thread says so. The setup script runs before the agent starts.
- **When it cannot restore:** the failure offers "Recreate on a new branch" on web, which makes `<branch>-restored` and sends the last message again. A lead agent uses `t3_worktree_handoff` with a `threadId`, then `t3_thread_send`.

### History retention

Storage cleanup shortens old command and tool output, then clears it. This output is most of a large database. Messages, reasoning, plans, file changes and running work always stay.

- **Setting:** server settings `toolOutputTruncateAfterDays` (14) and `toolOutputClearAfterDays` (90), each 1 to 3650 days or off. Settings > Maintenance > History retention.
- **Shorten** keeps the first 2,000 and last 1,000 characters of output above 4,000, and removes images. **Clear** keeps output of up to 200 characters. A failed call still reads as failed.
- **"Clear all…"** clears every finished output now, whatever its age, after a dry run. You cannot undo it.
- **Agents:** the kitshn ops `t3.storage_retention_status` and `t3.storage_retention_run`. The second only does a dry run without `"confirm": true`. Its mode `configured` also runs the worktree, browser and log cleanup.
- **Rules:** Restore defaults leaves both settings alone, so it never turns deletion on. A settings file that the server cannot read turns both off.
- **Disk space:** the file gets smaller only after the database is compacted: use the restart in Settings > Maintenance, or `t3 doctor --fix` with T3 Code stopped.

### Auto-settle waits for background commands

Settling a thread stops its agent and so kills its background commands. With this setting, auto-settle skips a thread while such a command runs.

- **Setting:** server setting `autoSettleWaitsForBackgroundCommands` (off). Settings > Threads > Auto-settle.
- **Limits:** a dev server that an agent left running holds the thread for up to 4 hours. Settling by hand still stops it.

### Middle-click to settle

Middle-click a thread in the sidebar to settle it without opening it. **Undo** brings it back.

- **Setting:** client setting `sidebarMiddleClickToSettle` (on). Settings > General > Sidebar.

### Sidebar tabs

Tabs above the thread list work like folders: a thread is in one tab.

- **Setting:** client settings `sidebarTabsEnabled` and `sidebarTabSingleThreadOpens` (a tab with one thread opens it), both off. Settings > General > Sidebar. For Nitro: server setting `mobileSidebarTabs` (off), Settings > Appearance > Mobile app. The tabs themselves are the server setting `sidebarTabs`, which kitshn shares.
- **Order:** a thread is in the tab that you gave it, else in the first tab whose rules match, else in the first tab, "Threads".
- **Use it:** drag a thread onto a tab, or onto the + for a new one. Right-click a tab to edit its name, icon and rules, or to move or delete it. In Nitro, hold a tab or a thread.
- **Rules** compare repository, owner, status, unread, woken, provider, creator, background work and title. A rule on "Tab" makes a view of other tabs, such as an "All" tab.
- **Mute other tabs:** while that tab is open, in-app notifications of other tabs wait without a sound. They show when you leave the tab.
- **Limits:**
  - app.t3.codes has no tabs, because they belong to a server.
  - When two browsers change the tabs in the same moment, the last one wins.
  - Nitro keeps rules but cannot edit them, and it has no mute and no single-thread tabs.

### Up next

The sidebar becomes one ordered list of the threads that want you, from every machine, and one key goes through it. User guide: [Up next](../user/up-next.md).

- **Setting:** client settings in Settings > General > Sidebar. In Nitro: Settings > General.
  - `upNextEnabled` (off).
  - `upNextIgnoresRead` (on): a thread waits until you reply, settle, snooze or archive it, not until you read it.
  - `upNextPinnedFirst` (on): pinned threads come first.
  - `upNextTabs` (`first`): the open tab first, all tabs as one list, or one tab at a time.
  - `upNextThreadKeys` (`sidebar`): what the keys for the thread below and above do. Web only.
  - The rows are the server setting `upNextRules`, which kitshn shares.
- **Order:** pinned, then threads that need an answer, then woken, failed, done and at a usage limit, then the others. In a row, the longest wait is first. Unsent drafts come last.
- **The key** is `composer.sendAndNextThread`. With text it sends first. With an empty composer it only goes on. At the end of the list it stays, and a second press opens a new thread.
- **Groups:** right-click a group or a tab name to snooze, settle or archive all its threads, or to send a skill to them. Settle and archive leave a thread alone that works, waits or asks something. The server checks this again right before the change. Undo takes the whole action back.
- **Nitro:** the line above the composer has Done, Later and the next thread. Nitro has no order by hand, no actions on a group and no editor for the rows.
- **Limits:**
  - An order that you make by hand lasts until a reload, in one window.
  - An unsent message counts only on the device that has it.
  - Threads of an offline machine are counted as hidden. A machine that is offline or older cannot check its threads, so a group action skips them.
  - A terminal with a custom shell always counts as busy.

### Waiting shelf

Threads that wait for another thread or for background work are in a Waiting shelf below the Working shelf.

- **Setting:** upstream's client setting `sidebarWorkingShelfEnabled` (on), Settings > General > "Working section". It controls both shelves.

### Pinned skills

A skill as a composer button, a key and an entry in the thread menu. Each one sends `$<name>`. User guide: [Pinned skills](../user/pinned-skills.md).

- **Setting:** server setting `pinnedSkills` (empty). The pin action sets it, and kitshn shares it. Agents use `kitshn op t3.set_shared_setting`.
- **Pin:** type `$` in the composer and choose "Pin as button". Pin and unpin only on web. Nitro shows and sends pins.
- **Key:** the command `skill.<name>.run`, with no default key.
- **Thread menu:** sends the skill to that thread without opening it, or to all selected threads.
- **Rules:** a skill always waits for a running turn and never joins it. T3 checks the skills of the thread's folder first and never sends an unknown name.
- **Limits:** Claude runs only the last skill that a message names.

### Thread addressing

A thread address in chat becomes a chip that opens the thread, each message has a link, and a thread address from Slack or GitHub opens the desktop app.

- **Setting:** server setting `threadAddressing` (off). Settings > Appearance > Thread links. In Nitro: Settings > Threads.
- **Copy a message link:** the button beside a message, or `l` with [keyboard focus levels](#keyboard-focus-levels) on.
- **Forms:** `t3-thread://v2/<environmentId>/<threadId>`, `t3code://threads/<environmentId>/<threadId>` and the web address of a thread. Add `#<messageId>` to name a message. Agents get both from `t3_thread_read`.
- **Always on:** message links open at their message, and each jump is a step for Back. The desktop app and Nitro on Android open `t3-thread://` links from other apps. Such a link only opens a thread. It never sends, starts or approves anything.
- **The fork never gives app.t3.codes links,** because no fork app opens them. Results of MCP tools have `link` (the web address) and `appLink` (the `t3-thread` link), see [Fork tools for agents](../fork-agents.md#find-the-tools).
- **Limits:** a web address becomes a chip only for a machine that the client knows. Only browser tabs hand a thread to the desktop app. Nitro does not highlight the message.

### Scroll to message

A pill at the top of a chat goes to the start of the last reply. Its menu also goes to your last message and to the first unread one.

- **Setting:** client setting `scrollToMessage` (on). Settings > General > Display. Nitro always has the pill, without the unread entry.
- **Keys**, with [keyboard focus levels](#keyboard-focus-levels) on and the focus in the chat: `mod+arrowup` (reply), `mod+shift+arrowup` (your message) and `u` (unread). The command palette has all three. They work without the pill.
- **Limits:** only loaded messages are targets.

### Message pins

Pin a message with the button beside its copy button, or with `p` in the chat when [keyboard focus levels](#keyboard-focus-levels) are on. Thread details list the pins of the thread, and the pin button in the sidebar footer lists all. In Nitro, "Pinned messages" is in the menus of Chats and of a thread.

- **Setting:** client setting `messagePins` (off), Settings > General > Display. For Nitro: server setting `mobileMessagePins` (off), Settings > Appearance > Mobile app.
- **Storage:** the server keeps the pins, so all its clients show the same. kitshn does not share them.
- **Limits:** 200 pins per server. Agents have no tool for pins.

### Side chats as threads

**Open as thread** in the header of a side chat (`mod+alt+o`) makes it a normal thread in the sidebar. Archiving the parent then no longer takes it along. User guide: [Side chats](../user/thread-sidebar.md#side-chats).

- **Agents** start a side chat with `t3_thread_transfer`, `action: "fork"` and `sideChat: true`.
- **Limits:** you cannot turn it back. It needs at least one message first.

### Side chats in side chats

Run `/side` in a side chat to start another one inside it, at any depth.

- **Setting:** server setting `nestedSideChatsEnabled` (off). Settings > Labs, also in Nitro. The server refuses it for agents too while it is off.
- Archiving or deleting a thread takes all side chats below it, and unarchiving brings them back.
- **Limits:** a side chat needs one finished turn first. Subagents cannot start side chats.

### Send and go to next unread thread

Sends the message, then opens the next unread thread below in the sidebar. User guide: [Messages](../user/composer.md#send-and-go-to-the-next-unread-thread).

- **Keys:** `composer.sendAndNextUnread` (`mod+alt+shift+enter`). `thread.nextUnread` goes there without a send and has no default key.
- **Limits:** it skips threads in closed folders and in other sidebar tabs.

### Go past a thread with an empty composer

With an empty composer, `composer.sendAndNextThread` and `composer.sendAndNextUnread` send nothing and open the next thread. A running turn continues.

- The default key `mod+enter` works only in an idle thread. For a working thread, bind it with `(!turnRunning || composerEmpty)`.
- **Limits:** an open approval keeps you in the thread, unless [Up next](#up-next) is on.

### Clear the project from the new thread heading

The x next to the project name in "What should we build in <project>?" starts a draft without a project, like `chat.newWithoutProject`.

### Android assistant panel

T3 Nitro can be the assistant app of Android. The assistant button opens a panel over the app in front, with a screenshot and the text of the screen. Type or speak, and it starts a thread or sends to an existing one. "Ask T3 Code" in the share menu opens the same panel.

- **Setting:** choose T3 Nitro in the Android setting Default apps > Digital assistant app. Settings > Assistant in the app leads there, and has: attach a screenshot (on), attach the text on the screen (on), start with voice (off), send right after speaking (off), and close the panel or open the thread after sending (close).
- **Privacy:** nothing leaves the phone before you send, and a closed panel keeps no capture. A screen with a password field, or one that Android cannot describe completely, gives no capture. A locked phone does nothing. Other apps can only fill in text, never send it.
- **When a send fails,** the text and attachments go into the composer of that thread, or wait under Unsent. Nothing sends them later by itself.
- **Limits:** Android 10 or later. The panel shows no replies. A password that an app draws itself can look like normal text. Voice needs a machine or phone that can transcribe.
- **For maintainers:** see [Check the takeover](operations.md#check-the-takeover) after an update of Nitro UI.

### Issue links from pull request titles

When the title of a linked pull request names a Jira or Linear issue, such as `ABC-123: Fix login`, the server links that issue to the thread. The key counts only when a connected tracker account knows its project.

- Unlink the issue to stop this for the thread.

### Idle compaction per project

A project can have its own idle compaction mode for a Claude account. Without one, the setting of the account applies, then the one of the environment.

- **Setting:** Settings > Providers with a project selected > the Claude provider > "Compact idle threads in this project". It is stored in `projectSettingsOverrides` and stays on its machine.
- **Cache row:** thread details show when the prompt cache of a Claude thread ends and when an idle compaction runs, with **Compact now**. Turn it on or off in Settings > Appearance > Thread details > "Prompt cache".
- **Agents:** `t3_project_update` takes `providerInstances`.
- **Limits:** the row can show a compaction time for a thread that the server then skips.

## Filters

### Pull request filters

Filters the pull request page and the sidebar by the owner of the repository, and shows each active pull request filter as a chip.

- **Setting:** client setting `pullRequestFilters` (on). Settings > General > Sidebar. It controls the owner filter and the chips together.
- **Use it:** Filters > Owner on the pull request page, or type `org:` or `-org:` in its search. Click "is" on a chip to turn it into "is not".
- **Limits:** the sidebar counts a fork checkout under the owner of the fork, and the pull request page under the owner of upstream.

### Sidebar filters

One Filter menu in the sidebar header (`mod+shift+f` in the sidebar with [keyboard focus levels](#keyboard-focus-levels) on) narrows the list by project, machine, model, branch and repository owner. Each active filter is a chip that says how many hidden threads need you.

- **Setting:** client setting `sidebarFilters` (empty), set by the menu. The project filter is stored per device. The owner filter needs `pullRequestFilters`.
- Click a value to show only that one. Shift-click adds or removes a value. Each field also has "Hide".
- **Limits:** a thread that a filter hides stays hidden when you open it from a link. Only the project filter widens for it.

## Scripts and terminal

### Global scripts

Scripts that every project of a server has. Pin one to get a button in the title bar.

- **Setting:** server settings `globalScripts`, `pinnedGlobalScriptIds` and `pinnedProjectScriptIds` (all empty). Settings > Threads > Global scripts.
- **System-wide key:** set "Global shortcut" on a script, for example `CommandOrControl+Alt+N`. It works from any app while the desktop app runs. The server of the open thread supplies the scripts.
- **App overlay:** "Open as an app overlay" shows the page of the script in a large panel over the app. If the page is down, T3 runs the command first and waits up to 20 seconds. The page closes the overlay with a message `{ type: "t3:close-overlay" }`.
- **Limits:** a command needs an open thread with terminal access. A remote server opens the preview instead of an overlay.

### App toggle shortcuts

System-wide keys that show and hide the desktop app.

- **Setting:** client setting `appToggleShortcuts` (empty), for example `F17, Alt+Space`. Settings > Keybindings > Keyboard.
- **Limits:** the key `§` has no name in Electron. Map it to a function key first. A key that another app holds does nothing.

### Keyboard focus levels

Escape goes from the composer into the chat, then to the sidebar. In the chat, the arrow keys select text by message, block, sentence or word, and Enter cites it. Tab reaches links and buttons. In the sidebar, the arrow keys open threads and switch tabs. All keys: [Read, select and cite with the keyboard](../user/keyboard-reading.md).

- **Setting:** client settings `keyboardFocusLevels` (off) and `focusLevelHighlight` (on). Settings > Keybindings > Keyboard.
- **It is off because it changes known keys:** Escape moves the focus, and in the sidebar digits switch tabs, `mod+f` searches, and letters no longer go to the composer. Escape in an empty composer still stops a running turn.
- **Limits:** the key for a page inside a chat works only after the page opened with the setting on. In a browser, a page that hangs keeps the keys until you click outside it.

### Keys for threads and approvals

Keys that upstream does not have. They work also without [keyboard focus levels](#keyboard-focus-levels). With them on, `mod+backspace` archives the thread too. Change them in Settings > Keybindings.

| Key                                     | Does                                               |
| --------------------------------------- | -------------------------------------------------- |
| `mod+.`                                 | Stop the turn                                      |
| `mod+alt+s`, `mod+alt+r`, `mod+shift+u` | Snooze, rename or mark the thread unread           |
| `mod+y`, `mod+shift+y`, `mod+alt+y`     | Approve, always allow or decline an open approval  |
| `mod+alt+shift+c`, `mod+alt+shift+k`    | Compact the context now, or before the next send   |
| `ctrl+tab`, `ctrl+shift+tab`            | Next and previous tab of the right panel (desktop) |
| `mod+,`                                 | Open Settings in a browser                         |

### Shortcuts in tooltips

Tooltips, menus and the command palette show the keys of an action. Your own keys come first. A tooltip stays open while the pointer is in it, and its commands are buttons.

- **Setting:** client settings `tooltipShortcuts` (on) and `tooltipShortcutLimit` (4, from 1 to 9). Settings > Keybindings > Keyboard.

### Keyboard cheat sheet

`mod+/` lists every key that works, by screen area. The area with the focus comes first. Rebind it as `keyboard.cheatSheet`. A terminal keeps `mod+/` for itself, because Ctrl+/ is undo in shells.

### Find in settings

`mod+f` on a Settings page hides the rows that do not match.

- **Setting:** client setting `settingsFind` (off), because it takes `mod+f` from the search of all settings. That search keeps `/`. Settings > Keybindings > Keyboard.
- **Limits:** a row matches by its title and keywords, not by its description.

### Threads-only palette search

Type `@` in the command palette to list only threads. Open threads come before settled ones, here and in the `@` menu of the composer. In Nitro, this is the palette for a hardware keyboard.

- **Keys:** `commandPalette.threads` and `commandPalette.actions` open the palette with `@` or `>` typed. They have no default key and work on web only.

### Terminal threads

A thread whose screen is a live terminal, next to your other threads. A schedule or an agent can type into it. User guide: [Terminal threads](terminal-threads.md).

- **Setting:** server setting `terminalThreads` (off). Settings > Terminal. In Nitro: Settings > Threads. Client settings on web: `terminalThreadFontSizeMin` (8), `terminalThreadFontSizeMax` (24) and `currentProjectTerminalOpensThread` (off).
- **Keys:** `mod+alt+t` (`chat.newTerminal`) and `mod+alt+shift+n` (`chat.newTerminalLocal`, in the current project).
- **For agents:** the provider is `terminal` and the shell is the model. See [Terminal threads for agents](../fork-agents.md#terminal-threads).
- **Rules:**
  - A webhook task and `delegate_task` cannot use one, because their text would run in a shell. A thread cannot change between agent and terminal.
  - A chosen shell never falls back to another one.
  - With the setting off, no shell starts. Saved output stays readable and running programs go on.
- **Privacy:** the title shows the program and up to two lowercase words after it, on every client. A command that starts with a space reports nothing.
- **Limits:** a server restart ends the programs. Results and the Done or Failed state need zsh or bash 4.4. Nitro sets its font size in the terminal menu and ignores the zoom limits and key mappings.

### Terminal key mappings

A key sends fixed bytes to every terminal, for example for editor keys of zsh.

- **Setting:** client setting `terminalKeyMappings` (empty, at most 64). Settings > Terminal, with a preset for zsh on macOS. Nitro ignores it.
- **Limits:** app shortcuts, zoom keys and the built-in Cmd keys come first, so a mapping on one of them does nothing.

### Terminal history

How much output the server keeps for each terminal.

- **Setting:** server settings `terminalHistoryLines` (5000) and `terminalHistoryMegabytes` (8). Settings > Terminal. A change needs a restart of the server.

### Terminal settings

With this setting, a key that is an app shortcut goes to the app, not to the focused terminal.

- **Setting:** client setting `terminalAppShortcutsFirst` (off). Settings > Terminal > "App shortcuts in terminal".

## Web app and look

### Installed web app

The web page of each server installs as an app, with an offline page, notifications and a count on its icon.

- **Setting:** client setting `installedAppEnabled` (on), per browser. Settings > General > Notifications.
- **Install:** "Install" in the address bar of Chrome or Edge, "Install app" in the menu of Chrome on Android, and Share > Add to Home Screen on iPhone.
- It keeps only the offline page, so a new build shows at once.

### In-app notification options

Choose what the notifications inside the app do.

- **Setting:** client settings in Settings > General > Notifications: `inAppNotificationSeconds` (5), `inAppNotificationCompletions` (on: finished threads notify), `inAppNotificationAttentionStays` (off: one that needs you stays open) and `inAppNotificationClosesOnOpen` (off: opening the thread closes it).
- Projects and machines that the sidebar hides send none. At most three show at a time.
- With [Up next](#up-next), **Make this next** puts the thread next and keeps your current chat open.
- **Keys:** `mod+alt+up` opens the thread of the newest notification and `mod+alt+down` makes it next, also while you type or a terminal has the focus. Its buttons show the keys, and the keys work only while the buttons can be seen: another message can cover them. Commands `notification.open` and `notification.makeNext`.

### Web Push

The installed web app, mainly on a phone, gets notifications while it is closed. Each connected server sends them when a thread needs you, finishes or fails.

- **Setting:** client setting `webPushEnabled` (on). Settings > General > Notifications. It needs the [installed web app](#installed-web-app) and system notifications. "Send a test" checks it.
- No push shows when the window in front already shows the thread.

### Native push

T3 Nitro gets notifications from each connected server while it is closed, without T3 Connect.

- **Setting:** Settings > Notifications > "Device Notifications" in the app (off).
- **Setup:** each server needs the key of the fork's Firebase project. Run `t3 native-push set-key < service-account.json` on the machine. `t3 native-push clear-key` removes it.
- **Encrypted:** the phone makes one key for each machine, and the servers encrypt each push with it. Google sees no thread titles.
- **Limits:** no live activity card. A thread that you read on another device keeps its notification. The old Android app notifies a second time until you uninstall it. Not on iOS.

### Themes

The theme that you select in Settings > Appearance also carries a style and icons, when a server publishes them. User guide: [Appearance](../user/appearance.md).

- **For Nitro:** server setting `mobilePublishedThemes` (off). Settings > Appearance > Mobile app > "Themes on mobile". The phone then offers the published themes and follows a new default theme of a server, until you choose another one. It is off because it can replace the theme that you chose on the phone.
- **Limits:** Nitro draws only the colors and the text font. A theme that you select in one browser stays in that browser.

#### Style

A theme can set `radius`, `borderWidth`, `shadow`, `fonts`, `canvasPattern` and `canvasPatternColor`. A file `<id>.css` next to the theme file adds CSS. On Nitro, only `fonts.sans` works, for Bricolage Grotesque and DM Sans.

- **For CSS:** use `data-fork-brand="wordmark"` and `data-fork-brand="pill"` for the sidebar brand, and not the upstream labels, which change.

#### Icons

The field `icons` replaces app icons with your own SVGs, on web only. The slots are sidebar tabs (`tab.<id>`), thread statuses (`status.<status>`), the buttons of the tab bar and the buttons of the sidebar header. `apps/web/src/components/AppIcon.tsx` lists them.

- **For CSS:** each icon has `data-app-icon`. Tabs have `data-sidebar-tab`, `data-selected`, `data-status`, `data-attention` and `data-drop-target`.
- **Limits:** at most 4096 characters per icon. Scripts, styles and remote content are removed.

#### App icon

The desktop app, the web page and Nitro have a lightning icon in place of the upstream one. It is part of the build, so no theme changes it. See [App icon](operations.md#app-icon).

### Thread card layouts

Arrange the parts of a thread card in rows, each with a left and a right group. Drag a part to Hidden to hide it. The title and the status always stay.

- **Setting:** server setting `threadCardLayouts` with `desktop`, `mobile` and `extension` (all empty: the built-in card). Settings > Appearance > Thread cards. Without its own layout, the extension uses the one of web.
- **Nitro** uses the layout of the machine of each thread. Without one, Settings > Thread rows in the app applies. Settled, snoozed and grouped threads stay short.
- **For CSS:** each part has `data-thread-card-element="<name>"`.
- **Limits:** no part shows changed lines, because that needs the Git status of every row. Search results keep the built-in card.

### Provider instance icons

Give one account its own icon, or give all accounts of one kind the same icon. Open Settings > Providers and click "Choose icon" on an account. The icon can be a symbol, an emoji, a monogram or an image of at most 16 KB.

- **Order:** the icon of the account, then the icon of its kind, then the logo of the provider.
- **Setting:** the icon of an account stays on its machine. The icons of kinds are the server setting `providerTypeIcons`, which kitshn shares: at most 16, with images of at most 4 KB.
- **Agents:** `t3_provider_instance_update` sets the icon, name and color of one account. For a kind, `kitshn op t3.set_shared_setting` sets the whole map. `t3.set_setting` refuses it.
- **Limits:** Nitro shows the icons but has no picker, and shows a symbol as a monogram.

### Mobile app settings

Settings > Appearance > Mobile app has five server settings for the phone app. kitshn shares them.

| Setting                                                 | Default  | In T3 Nitro                                   |
| ------------------------------------------------------- | -------- | --------------------------------------------- |
| `mobilePublishedThemes` ("Themes on mobile")            | off      | Works, see [Themes](#themes).                 |
| `mobileMessagePins` ("Message pins on mobile")          | off      | Works, see [Message pins](#message-pins).     |
| `mobileSidebarTabs` ("Sidebar tabs on mobile")          | off      | Works, see [Sidebar tabs](#sidebar-tabs).     |
| `mobileNewThreadProject` ("New thread on mobile")       | `picker` | Does nothing. Only the old phone app read it. |
| `mobileWarmRecentChats` ("Warm recent chats on mobile") | on       | Does nothing. Only the old phone app read it. |

### Local server groups

The Local servers list of a new browser tab also shows servers that no T3 terminal started, in groups: this worktree, this project and all others. A row names the thread that started the server, when T3 knows it for certain.

- **Setting:** server setting `previewLocalServerGroups` (off). Settings > Browser > Browsing > "All local servers in the browser".
- **It is off** because T3 sends a request to each server in a project folder, and a request can crash an app that expects none. Servers outside your projects show as "not checked".
- **Limits:** a new worktree counts after up to 30 seconds, or 5 minutes when no thread uses it. On Windows, all such servers are in the last group.

### Back and forward

Back and forward buttons next to the sidebar button. The same history works with `mod+[`, `mod+]` and the command palette, also without the buttons.

- **Setting:** client settings `backForwardButtons` (off), Settings > Appearance > Interface, and `rememberBackForwardHistory` (off), Settings > General > Display. The second one skips deleted threads and keeps the history of the desktop app after a restart.
- **Limits:** the desktop app keeps 50 steps back and none forward.

### Settings reopens the last page

Settings opens on the page that you viewed last on this device. A link to a page still opens that page.

### Hide T3 branding

Hides the T3 Code wordmark in the sidebar and the pill with the build name.

- **Setting:** client setting `brandingHidden` (off). Settings > Appearance > Interface.

### App context menu

Right-click menus use the menu of the app, also in the desktop app, with icons, submenus and keyboard control.

- Right-click a control or menu item that has a command to open **Keybindings…** for it. `Shift+F10` does the same.
- Selected text, text fields, links and pages in the browser panel keep their own menus.

## Command line and MCP

### `t3 tool`

`t3 tool list`, `t3 tool describe <name>` and `t3 tool call <name> --input '<json>'` run T3 tools from a shell.

- In the shell of an agent, the limits of its thread apply. Elsewhere the command has full access to the server of this T3 home.
- **Dev server:** see [Find the tools](../fork-agents.md#find-the-tools) for how to call one from the shell of an agent.
- **Limits:** without a thread, a tool cannot reach another machine. The shells of Cursor and OpenCode 2 have no thread.

### MCP OAuth redirect port

An HTTP MCP server can use a fixed redirect, `http://localhost:<port>/callback`. Some services, such as Slack (port 3118), accept only approved apps with such an address. User guide: [Tools](../user/tools.md).

- **Setting:** per MCP server, Settings > Tools > the server > **Redirect port** (1024 to 65535) and **Scopes**. Agents set `oauth.callbackPort` with `t3_mcp_server_update`.
- **Scopes:** T3 asks for the configured ones, else for those that the server names in its refusal. It never asks for all supported ones, which made Slack require an administrator.
- **Limits:** T3 does not listen on the port. Paste the address back, as for other sign-ins.

### Open workspace with a checkout

`t3 app <path>` opens a worktree in the project of its repository and starts a draft there. Upstream adds each worktree as a new project.

- **Project:** one at the path itself, else one at another checkout of the same repository. Without one, the app adds the main checkout, or for a `.bare` repository the checkout of its default branch.
- On macOS, the command starts the app when it does not run. On Windows and Linux, start the app first.
- **Limits:** a start that waits for the keychain password can take too long. Run the command again.

### Browser extension

A Chromium extension (`apps/extension`) shows the T3 threads of a GitHub or Jira page on that page, with their live status. It can also send any page or selection to a thread.

- **Install:**
  1. Build it with `vp run --filter @t3tools/extension build`.
  2. In Chrome, open `chrome://extensions`, turn on Developer mode, and load `apps/extension/dist` unpacked.
  3. In its options, open T3 Code, create the pairing link, and paste the code.
- **On GitHub and Jira:** a page has a panel with its threads, and a list has a badge on each row. A card can watch the pull request or issue. "Ask T3" opens a thread with a prompt from a template.
- **On any page:** right-click and choose "Send selection to T3" or "Send page to T3", or press `Alt+Shift+T`. The composer is filled in, and you press send.
- **Setting:** Settings > Environments > Browser extensions, for each paired extension: the sites, the display and the templates.
- **Rights:** it reads cards, status, the theme and its own settings. It never reads messages, diffs, files or secrets.
- **Limits:** it needs a direct HTTP or HTTPS address of the server. Jira on your own domain needs a permission in Chrome. The page can read text that you select in a T3 panel.
