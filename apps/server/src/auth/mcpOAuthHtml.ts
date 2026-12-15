import * as DateTime from "effect/DateTime";

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const STYLES = `
  :root { color-scheme: light dark; font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px 16px; background: #f6f7f9; color: #17191f; }
  main { width: min(100%, 440px); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 12px; line-height: 1.5; color: #4b5060; }
  * { box-sizing: border-box; }
  main { min-width: 0; overflow-wrap: anywhere; }
  h2 { margin: 28px 0 12px; font-size: 18px; }
  article { margin-block: 16px; padding-block: 16px; border-top: 1px solid #8c929d66; }
  code { user-select: all; display:block; padding:12px; border-radius:8px; background:#8c929d20; }
  a { color: #1e5ec3; text-underline-offset: 3px; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f1115; color: #e6e8ee; }
    p { color: #a0a6b4; }
    a { color:#99bfff; }
  }
`;

const shell = (title: string, body: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>${escapeHtml(title)}</title>
    <style>${STYLES}</style>
  </head>
  <body>
    <main>${body}</main>
  </body>
</html>`;

export function renderErrorPage(description: string): string {
  return shell(
    "Sign-in failed",
    `<h1>This sign-in cannot continue</h1>
    <p>${escapeHtml(description)}</p>
    <p>Close this page and start the sign-in again from your agent.</p>`,
  );
}

export function renderPending(url: string, approved = false, retry = false) {
  if (approved)
    return shell(
      "Waiting for access",
      `<h1>Kitshn approved this app</h1><p>${retry ? "T3 is waiting for the permissions. This page will continue automatically." : "T3 is still waiting for the permissions. Refresh this page to try again."}</p><a href="${escapeHtml(url)}">Review access in Kitshn</a>`,
    );
  return shell(
    "Waiting for Kitshn",
    `<h1>Kitshn needs your decision</h1>
  <p><a href="${escapeHtml(url)}">Review access in Kitshn</a></p>
  <p>Kitshn will bring you back here after approval.</p>`,
  );
}

export function renderApps(input: {
  endpoint: string | null;
  clients: ReadonlyArray<{ name: string; url: string; mode: string; expires: number }>;
}) {
  return shell(
    "Connected apps",
    `<h1>Connect an MCP app</h1>
    ${
      input.endpoint === null
        ? "<p>Turn on MCP OAuth address in Settings → Machines. Wait for Kitshn to accept the address.</p>"
        : `<p>Copy this server URL into your app. Choose OAuth and leave the client ID and secret blank.</p>
    <p><code>${escapeHtml(input.endpoint)}</code></p>
    <p>Open the sign-in link. In Kitshn, check the app and its return address. Choose the machines, access and duration.</p>`
    }
    <h2>Connected apps</h2>
    ${
      input.clients
        .map(
          (app) => `<article><strong>${escapeHtml(app.name)}</strong>
    <p>${escapeHtml(app.mode)} · Expires by ${DateTime.formatIso(DateTime.makeUnsafe(app.expires)).slice(0, 10)} UTC</p>
    <a href="${escapeHtml(app.url)}">Review or disconnect in Kitshn</a></article>`,
        )
        .join("") || "<p>No connected apps.</p>"
    }`,
  );
}
