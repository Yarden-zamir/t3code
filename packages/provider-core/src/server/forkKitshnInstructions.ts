/**
 * Fork: shown only while a kitshn daemon is registered on this server, as are the machine tools.
 * Agents otherwise ran `journalctl` or `systemctl` here for a machine the user named.
 */
export const FORK_KITSHN_MACHINE_INSTRUCTIONS =
  "Your shell runs only on this machine. For work on another machine the user names, call `machine_exec` on that machine, not your shell or ssh. `machines_read` lists the machines.";
