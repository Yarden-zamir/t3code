/**
 * Fork: shown only while a kitshn daemon is registered on this server.
 * Agents otherwise ran `journalctl` or `systemctl` here for a machine the user named.
 * The unlinked-machine sentence lives here too: in the shared orchestration text it lowered OWN-03 on servers without kitshn.
 */
export const FORK_KITSHN_MACHINE_INSTRUCTIONS =
  "Your shell runs only on this machine. For work on another machine the user names, use `kitshn run <machine> -- <cmd>`, not a local command or ssh. `kitshn state` lists machines. A machine that is not linked needs a kitshn link: ask the owner to grant this machine full access to an addressed card. Never ask for a pairing code in chat.";
