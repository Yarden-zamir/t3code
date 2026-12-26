/**
 * Fork: shown only while a kitshn daemon is registered on this server.
 * Agents otherwise ran `journalctl` or `systemctl` here for a machine the user named.
 * The unlinked-machine sentence lives here too: in the shared orchestration text it lowered OWN-03 on servers without kitshn.
 */
export const FORK_KITSHN_MACHINE_INSTRUCTIONS =
  "Your shell is this machine only: for another machine, use `kitshn run <machine> -- <cmd>`, not local commands or ssh. `kitshn state` lists machines, `kitshn ops` the `t3.*` ops. `kitshn publish <path>` puts a file or folder online. An unlinked machine needs a kitshn link: ask the owner to grant this machine full access to an addressed card. Never ask for a pairing code in chat.";
