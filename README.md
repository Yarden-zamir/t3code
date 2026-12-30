# Yarden-zamir fork of T3 Code

This is a personal, unofficial fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code). It follows upstream main, usually within a day. It is not affiliated with T3 Tools, Inc.

- **Settings:** a fork feature that changes behavior, installs or restarts anything, changes access or needs setup starts off. A feature that only adds something starts on. Settings > Fork lists the fork settings, and a fork badge marks each fork row in the other Settings pages.
- **More:** each line below links to its section in the [feature reference](docs/fork/features.md). [All fork documents](docs/fork.md) include the maintainer guides.
- **Upstream:** the upstream README starts below the line. Its install commands and store links install upstream T3 Code, not this fork.

## Install the fork

macOS (Apple silicon) and Linux. On Linux without a display, it installs the server as a background service:

```sh
curl -fsSL https://raw.githubusercontent.com/Yarden-zamir/t3code/main/scripts/fork-install/install.sh | bash
```

Windows, in PowerShell:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/Yarden-zamir/t3code/main/scripts/fork-install/install.ps1)))
```

If upstream T3 Code Nightly is already installed on macOS or Linux, the command above keeps it and only starts it. To switch it to the fork, add `--force`:

```sh
curl -fsSL https://raw.githubusercontent.com/Yarden-zamir/t3code/main/scripts/fork-install/install.sh | bash -s -- --force
```

The fork uses the same data folder as upstream, `~/.t3`, and gets its updates from the [fork releases](https://github.com/Yarden-zamir/t3code/releases). The Mac app is not notarized. If macOS blocks the first start, try to open the app once, then select Open Anyway in System Settings > Privacy & Security. For Android, see [Android APK](docs/fork/features.md#android-apk). The fork publishes no iOS app.

## Fork features

**Remote access**

- **[Request headers per environment](docs/fork/features.md#request-headers-per-environment):** a saved environment sends its own headers, for example a Cloudflare Access service token.
- **[Tunnel pairing](docs/fork/features.md#tunnel-pairing):** a desktop server on loopback makes pairing links with its tunnel URL.
- **[Guest links over the tunnel](docs/fork/features.md#guest-links-over-the-tunnel):** guest links work through the Cloudflare tunnel without T3 Connect.
- **[Trusted sibling environments](docs/fork/features.md#trusted-sibling-environments):** one browser page pairs with and reaches the other hosts.
- **[Block background network contact](docs/fork/features.md#block-background-network-contact):** one on/off switch per kind of contact that no user action starts. By default updates and kitshn are on, telemetry and T3 Connect off. The Welcome page shows the switches.
- **[Quiet reconnect after restart](docs/fork/features.md#quiet-reconnect-after-restart):** right after the app starts, the composer waits before it warns that a server is reconnecting (off by default).
- **[Sync timings on mobile](docs/fork/features.md#sync-timings-on-mobile):** Settings > About > Diagnostics shows how long each step of a chat sync takes, per environment.
- **[Message cache warm-up on mobile](docs/fork/features.md#message-cache-warm-up-on-mobile):** the mobile app loads the newest chats into its message cache, so they open without a wait.
- **[Credential prefixes and masking](docs/fork/features.md#credential-prefixes-and-masking):** pairing codes and access tokens carry a prefix that secret scanners find, and T3 masks them in threads and logs.

**[kitshn](https://github.com/Yarden-zamir/kitshn)** connects the machines of one owner. Each line needs kitshn 3 on the machine.

- **[Connection](docs/fork/features.md#kitshn):** the T3 server is the plugin `t3` of the kitshn 3 daemon. The owner gives access between machines on kitshn.
- **[Cards](docs/fork/features.md#cards):** the T3 card shows the version and runs the T3 ops, for example restart, install an update, stop all agents, pause scheduled tasks and collect diagnostics.
- **[T3 site](docs/fork/features.md#t3-site):** kitshn exposes the T3 card on `t3-<machine>.<zone>`, the address for Access logins, other machines and webhook URLs.
- **[MCP OAuth address](docs/fork/features.md#mcp-oauth-address):** an optional second kitshn hostname for MCP clients that sign in with OAuth, such as a phone app.
- **[Access from kitshn](docs/fork/features.md#access-from-kitshn):** kitshn grants decide who gets in. While the kitshn daemon is down, new visitors are refused, and open sessions keep working for up to 24 hours.
- **[Environment name from kitshn](docs/fork/features.md#environment-name-from-kitshn):** the kitshn machine name is the environment name, unless the environment has its own name (on by default).
- **[Work on other machines](docs/fork/features.md#work-on-other-machines):** a kitshn link makes the other machine a linked environment, where agents delegate tasks within their own limits.
- **[Commands on other machines](docs/fork/features.md#commands-on-other-machines):** agents run commands on another machine with `kitshn run` in their shell, as their thread.
- **[Thread mentions across machines](docs/fork/features.md#thread-mentions-across-machines):** the `@` menu lists the threads of linked machines, and agents read them there.
- **[Settings and theme sync](docs/fork/features.md#settings-and-theme-sync):** the shared part of the settings, themes and keybindings syncs across machines through the shared kitshn plugin state, and each machine keeps its own part in its machine state.
- **[Settings > Machines](docs/fork/features.md#settings--machines):** how to join, the kitshn settings of the environment, and the state of the kitshn connection.
- **[Device invites](docs/fork/features.md#device-invites):** a phone or the desktop app joins kitshn with its own device token from a one-time link.
- **[Machines panel](docs/fork/features.md#machines-panel):** the right panel of a thread lists the machines that the kitshn links reach.
- **[Publish to kitshn](docs/fork/features.md#publish-to-kitshn):** agents publish a file or folder with `kitshn publish`, as their thread and with no kitshn token.
- **[kitshn provider](docs/fork/features.md#kitshn-provider):** how the server registers with kitshn, and how agent shells act on kitshn as their thread. Agents of Cursor and OpenCode 2 cannot use kitshn.

**Updates and releases**

- **[Fork releases](docs/fork/features.md#fork-releases):** nightly desktop apps for macOS, Windows and Linux, and Linux server archives, from fork main.
- **[Daily release](docs/fork/operations.md#daily-release):** at most once a day, the newest complete nightly becomes a release with highlighted notes. One with a Mac app goes first. A day without a new nightly has no release.
- **[Android APK](docs/fork/features.md#android-apk):** a signed APK of fork main that installs next to the store app.
- **[Nitro APK](docs/fork/features.md#nitro-apk):** a second Android app, built from `apps/mobile-nitro`, that installs next to the Android APK.
- **[Updates](docs/fork/features.md#updates):** one install command per OS, and one update policy for the desktop app and the server: the newest release, when idle, automatic or manual.
- **[Changelog](docs/fork/features.md#changelog):** a timeline of fork releases, the upstream commits that the fork does not have yet, and the open upstream merge.
- **[Machine checks in t3 doctor](docs/fork/features.md#machine-checks-in-t3-doctor):** `t3 doctor` names conflicting `service.env` keys, missing provider executables, broken scheduled task dependencies and wrong file owners, with a fix for each.

**Agents**

- **[Local usage hubs](docs/fork/features.md#local-usage-hubs):** full-access agents add a local CLIProxyAPI hub through the existing usage source settings.
- **[Recover interrupted agents](docs/fork/features.md#recover-interrupted-agents):** after a restart, each cut-off thread gets a "Recover and continue" message.
- **[Accounts](docs/fork/features.md#accounts):** one page with every account, its limit state and its group. "Add account" makes the folder and the links for another Claude account.
- **[Continue on the next account](docs/fork/features.md#continue-on-the-next-account):** at a usage limit, a thread continues on another account of the same provider that has room, in the same thread and with the same conversation.
- **[Background work details](docs/fork/features.md#background-work-details):** background work notifications name their tasks and output files.
- **[Pull requests from origin](docs/fork/features.md#pull-requests-from-origin):** a fork checkout uses the pull requests of its fork, not of upstream.
- **[Subagents watch pull requests](docs/fork/features.md#subagents-watch-pull-requests):** a subagent handles the checks and comments of the pull requests it opened and reports each result to its parent.
- **[Pull request watch remark filter](docs/fork/features.md#pull-request-watch-remark-filter):** select which comments and reviews wake a watching agent.
- **[Agent session import limits](docs/fork/features.md#agent-session-import-limits):** the import window and the message limit for imported sessions.
- **[Issue tracker bindings for agents](docs/fork/features.md#issue-tracker-bindings-for-agents):** agents list tracker accounts and bind projects to Jira projects or Linear teams.
- **[Agent issue edits and list filters](docs/fork/features.md#agent-issue-edits-and-list-filters):** agents edit issues and filter `list_issues` like the Issues page; Jira issues show type, priority, parent, sprint and components.
- **[Issue watch](docs/fork/features.md#issue-watch):** a thread watches a linked issue and wakes on status, assignee, comment and child issue changes.
- **[Scheduled task model](docs/fork/features.md#scheduled-task-model):** a scheduled task runs on any provider instance, or on the project default model.

**Threads**

- **[Worktree lifecycle](docs/fork/features.md#worktree-lifecycle):** a path template places new worktrees, idle worktrees lose ignored build outputs and dependencies, cleanup deletes branches that restore can rebuild, and resume recreates a missing checkout with project setup (each part off by default).
- **[History retention](docs/fork/features.md#history-retention):** storage cleanup shortens command and tool output after 14 days and clears it after 90, and "Clear all past tool outputs" clears it now after a dry run, from Settings or a kitshn op, without touching messages or running work.
- **[Auto-settle waits for background commands](docs/fork/features.md#auto-settle-waits-for-background-commands):** auto-settle skips a thread while its agent runs a background command (off by default).
- **[Middle-click to settle](docs/fork/features.md#middle-click-to-settle):** on web and desktop, a middle click settles a sidebar thread without opening it.
- **[Sidebar tabs](docs/fork/features.md#sidebar-tabs):** tabs above the sidebar list that hold threads, filled by drag or by rules. Mobile shows and edits them too.
- **[Up next](docs/fork/features.md#up-next):** one key takes you through threads from every machine. Pick the next thread from a notification.
- **[Waiting shelf](docs/fork/features.md#waiting-shelf):** threads that wait on other threads or background work get their own shelf under Working.
- **[Message pins](docs/fork/features.md#message-pins):** pin messages, and list the pins in thread details, in the sidebar and in the mobile Settings.
- **[Pinned skills](docs/fork/features.md#pinned-skills):** a skill as a composer button with its own key, and skills in thread menus that send without opening the thread.
- **[Thread addressing](docs/fork/features.md#thread-addressing):** thread links in chat show as attached-thread chips, each message has a link of its own, and a thread address from Slack or GitHub opens the desktop app (off by default).
- **[Side chats as threads](docs/fork/features.md#side-chats-as-threads):** a side chat becomes a normal thread, and agents start side chats.
- **[Side chats in side chats](docs/fork/features.md#side-chats-in-side-chats):** a side chat starts side chats of its own (off by default).
- **[Send and go to next unread thread](docs/fork/features.md#send-and-go-to-next-unread-thread):** send, then open the next unread thread in the sidebar.
- **[Go past a thread with an empty composer](docs/fork/features.md#go-past-a-thread-with-an-empty-composer):** the send-and-go-to-next key sends nothing and opens the next thread, also while the agent works.
- **[Clear the project from the new thread heading](docs/fork/features.md#clear-the-project-from-the-new-thread-heading):** an x next to the project name starts a draft without a project.
- **[New thread on mobile](docs/fork/features.md#new-thread-on-mobile):** New thread in the mobile app opens the project list, the last project, or no project.
- **[Android assistant panel](docs/fork/features.md#android-assistant-panel):** the Android assistant button starts a thread with the screen.
- **[Read aloud on mobile](docs/fork/features.md#read-aloud-on-mobile):** hold a reply's read-aloud button to auto-read every new reply of that thread, or read the first reply from the Android assistant panel.
- **[Issue links from pull request titles](docs/fork/features.md#issue-links-from-pull-request-titles):** a Jira or Linear key in the title of a linked pull request links that issue to the thread.
- **[Idle compaction per project](docs/fork/features.md#idle-compaction-per-project):** a project sets its own idle compaction mode for a Claude instance, and thread details show the prompt cache expiry.

**Filters**

- **[Pull request filters](docs/fork/features.md#pull-request-filters):** filter the pull request page and the sidebar by repository owner, and show the active pull request filters as chips.
- **[Sidebar filters](docs/fork/features.md#sidebar-filters):** one Filter menu narrows the sidebar by project, machine, model, branch and owner, with chips.

**Scripts and terminal**

- **[Global scripts](docs/fork/features.md#global-scripts):** scripts for every project, pinned buttons, desktop global shortcuts, floating previews and app overlays.
- **[App toggle shortcuts](docs/fork/features.md#app-toggle-shortcuts):** global keys that show and hide the desktop app.
- **[Keyboard focus levels](docs/fork/features.md#keyboard-focus-levels):** Escape moves focus between composer, timeline and sidebar; arrow keys move a cursor.
- **[Shortcuts in tooltips](docs/fork/features.md#shortcuts-in-tooltips):** control tooltips show the keys of the control as chips.
- **[Keyboard cheat sheet](docs/fork/features.md#keyboard-cheat-sheet):** `mod+/` lists every key that works, with the area you are in first.
- **[Find in settings](docs/fork/features.md#find-in-settings):** `mod+f` on a Settings page hides the rows that do not match (off by default).
- **[Threads-only palette search](docs/fork/features.md#threads-only-palette-search):** `@` in the command palette lists only threads, and two optional keys open the palette with `>` or `@` typed.
- **[Terminal threads](docs/fork/features.md#terminal-threads):** a thread whose screen is a live terminal; schedules and agents can type into it.
- **[Terminal key mappings](docs/fork/features.md#terminal-key-mappings):** keys that a terminal sends as fixed bytes, with a preset for zsh editor keys.
- **[Terminal history](docs/fork/features.md#terminal-history):** how many lines and megabytes of output the server keeps for each terminal.
- **[Terminal settings](docs/fork/features.md#terminal-settings):** app shortcuts take priority in a focused terminal.

**Web app and look**

- **[Installed web app](docs/fork/features.md#installed-web-app):** each server web app installs as an app, with an offline page and an app badge.
- **[In-app notification options](docs/fork/features.md#in-app-notification-options):** choose which notifications appear and how long they stay. Open a thread now or make it next.
- **[Web Push](docs/fork/features.md#web-push):** a phone gets thread notifications from the installed web app while the app is closed.
- **[Native push](docs/fork/features.md#native-push):** the fork Android APK gets encrypted thread notifications from each server through FCM, without T3 Connect.
- **[Thread card layouts](docs/fork/features.md#thread-card-layouts):** build the thread card from its elements, for desktop, mobile and the browser extension.
- **[Local server groups](docs/fork/features.md#local-server-groups):** the browser Local servers list also shows servers that no T3 terminal started.
- **[Themes](docs/fork/features.md#themes):** the theme that you select carries its shape, fonts, canvas pattern, user CSS and icons, and the phone can follow it. The fork app uses the Tick3d lightning icon.
- **[Provider instance icons](docs/fork/features.md#provider-instance-icons):** each provider account can have its own icon, emoji, monogram or small image, and all accounts of one kind can share one.
- **[Fork settings on mobile](docs/fork/features.md#fork-settings-on-mobile):** a Fork page in the mobile Settings.
- **[Back and forward](docs/fork/features.md#back-and-forward):** back and forward buttons in the title bar, and a desktop back history that stays after a restart.
- **[Hide T3 branding](docs/fork/features.md#hide-t3-branding):** a setting hides the sidebar wordmark and the build pill.
- **[Settings reopens the last page](docs/fork/features.md#settings-reopens-the-last-page):** Settings opens on the page that you viewed last on this device.
- **[App context menu](docs/fork/features.md#app-context-menu):** right-click menus use the app's own menu with keyboard navigation, also in the desktop app.

**Command line and MCP**

- **[`t3 tool`](docs/fork/features.md#t3-tool):** `t3 tool list`, `describe` and `call` run T3 MCP tools from the command line.
- **[MCP OAuth redirect port](docs/fork/features.md#mcp-oauth-redirect-port):** an MCP server's OAuth sign-in can use a fixed `localhost` redirect port, for example for Slack.
- **[Open workspace with a checkout](docs/fork/features.md#open-workspace-with-a-checkout):** `t3 app <path>` opens a worktree in the project of its repository, and starts the desktop app on macOS when it does not run.
- **[Browser extension](docs/fork/features.md#browser-extension):** a Chromium extension shows live T3 thread cards on GitHub and Jira, with watch toggles and Ask T3, and sends any page or selection to a thread.

## Fork fixes

- Themes: border width and radius flow through Tailwind tokens. Composer backdrop, outline and banners follow the theme radius. One theme shadow for nested surfaces and for split buttons.
- Menus: a fallback context menu takes keyboard focus when it opens, also from a focused terminal. Arrow keys move over its items and submenus, and Escape closes it.
- MCP: `schedule_task`, `t3_project_create` and `t3_project_update` read and write the project model, environment mode, auto-pull and actions through project settings.
- Desktop updates: the updater never downgrades, so a local build stays installed. The server recovers when quit-and-install does not quit.
- Worktree launch: a worktree request in Scratch runs in a thread folder. A worktree request outside a Git repository runs in the project folder and says so in the thread. A launch refuses a new worktree branch that already exists.
- Session checks: environment API requests from the web client skip the browser HTTP cache, so a stuck session check does not hold back later ones.
- Queue: a resumed queued turn shows after the turns that ran before it. A paused queue shows while a turn runs. Resume waits for an edit and for a usage limit. Send now on a stopped thread also waits for a usage limit.
- Queue: a message held after a provider failure runs before a later agent message or wake, which waits behind it.
- Delegated tasks: a later run that a child starts itself, after a background command or a nested delegated task, reports its result to the parent as a new task. A parent that cancelled the child gets no report.
- Terminal: powerline outlines and half circles (U+E0B1 to U+E0B7) fill their whole cell, so they meet the segments next to them.
- Device panel: a Homebrew Android SDK (`android-commandlinetools`) works without `ANDROID_HOME`, also when the `adb` on `PATH` has no emulator.
- Server load: the server starts fewer Git, `ps` and `lsof` processes. It rereads most Git configs only after a change, spreads the refresh of repository identities over 15 minutes, and skips the dev server search while pending work keeps an idle session open. On macOS, it starts `git`, `gh`, `ps` and `lsof` by their full path when that path is certain.
- New drafts: Enter in an empty draft no longer blocks the message that you type while `t3.json` loads. The send button shows that a message waits for the file.
- Provider updates: after a lost connection, the app waits for the real result of the update and reports it. When the server cannot tell, the result stays unknown. Antigravity sign-in needs no Node.js on the server.

---

<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://t3.codes/download"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://play.google.com/store/apps/details?id=com.t3tools.t3code">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
