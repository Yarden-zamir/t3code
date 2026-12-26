import type { McpProviderSessionConfig } from "./mcpSession.ts";

/**
 * Fork (MM-1920): the names under which an agent shell finds its thread's MCP credential. They
 * are the names that provider-acp already sets and that `t3 tool call` and `t3 acp-mcp-call`
 * read. Without them, `t3 tool call` falls back to a full-access session with no thread.
 */
export const THREAD_CREDENTIAL_ENDPOINT_ENV = "T3_ACP_MCP_ENDPOINT";
export const THREAD_CREDENTIAL_AUTHORIZATION_ENV = "T3_ACP_MCP_AUTHORIZATION";
/**
 * A kitshn 3 attestation of the thread subject, which the kitshn CLI sends as `X-Kitshn-Attest`.
 * T3 sets it to "" in agent shells: the CLI reads `KITSHN_ATTEST_FILE` only when it is empty.
 */
export const KITSHN_ATTEST_ENV = "KITSHN_ATTEST";
/** A 0600 file that holds the attestation; T3 renews it before it expires, and the CLI reads it on each call. */
export const KITSHN_ATTEST_FILE_ENV = "KITSHN_ATTEST_FILE";

/**
 * The file of a shell with no thread of its own. No such path can exist, so the kitshn CLI refuses.
 * An empty name would make it use the `kitshn login` of the person who runs this machine.
 */
export const NO_KITSHN_IDENTITY_FILE = "/dev/null/t3-shell-has-no-kitshn-identity";

type ThreadCredential = Pick<
  McpProviderSessionConfig,
  "endpoint" | "authorizationHeader" | "kitshnAttestFile"
>;

/**
 * Names every credential, so it also replaces one that this server inherited from the agent shell
 * that started it. Without a session, as in a process that several threads share, no shell gets one.
 */
export function threadCredentialEnvironment(
  session: ThreadCredential | undefined,
): Readonly<Record<string, string>> {
  return {
    [THREAD_CREDENTIAL_ENDPOINT_ENV]: session?.endpoint ?? "",
    [THREAD_CREDENTIAL_AUTHORIZATION_ENV]: session?.authorizationHeader ?? "",
    [KITSHN_ATTEST_ENV]: "",
    [KITSHN_ATTEST_FILE_ENV]: session?.kitshnAttestFile ?? NO_KITSHN_IDENTITY_FILE,
  };
}

export const withThreadCredential = (
  environment: NodeJS.ProcessEnv,
  session: ThreadCredential | undefined,
): NodeJS.ProcessEnv => ({ ...environment, ...threadCredentialEnvironment(session) });
