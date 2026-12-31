import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseKnownThreadAddress, type ThreadAddress } from "@t3tools/shared/threadAddress";
import { formatThreadLink } from "@t3tools/shared/threadLinks";

// Code comes first, so an address in a code span or fence stays as written. A whole Markdown link
// comes before a bare address, so an address in its label is not linked twice.
const ADDRESS_OUTSIDE_CODE =
  /(?<fence>(`{3,}|~{3,})[\s\S]*?(?:\2|$))|(?<span>(`+)[^\n]*?\4)|(?<!!)\[(?<label>(?:\\.|[^\]\\\n])*)\]\((?<target>[^\s()<>]+)\)|<(?<auto>[a-z][a-z0-9+.-]*:\/\/[^\s<>]+)>|(?<![\w/([<"'=])(?<bare>(?:https?|t3code(?:-[a-z]+)?):\/\/[^\s<>()[\]"'`]+)/gi;
const SENTENCE_END = /[.,;:!?*_~]+$/;

const link = ({ messageId, ...ref }: ThreadAddress, label?: string) =>
  formatThreadLink(ref, label, messageId);

/**
 * Fork: `markdown` with each address of a thread on a known environment
 * (`https://<host>/<environmentId>/<threadId>`, `t3code://threads/…`) written as a `t3-thread://v2`
 * link, which clients already show as a chip and open in the app. An address of an unknown
 * environment, a link with a title, and code stay as written.
 */
export function linkKnownThreadAddresses(
  markdown: string,
  known: ReadonlySet<EnvironmentId>,
): string {
  // Nearly every message names no environment, so most cost only this check.
  if (!markdown.includes("://") || ![...known].some((id) => markdown.includes(id))) return markdown;
  const read = (href: string) => parseKnownThreadAddress(href, (id) => known.has(id));
  return markdown.replace(ADDRESS_OUTSIDE_CODE, (source: string, ...args) => {
    const groups = args.at(-1) as Partial<Record<"label" | "target" | "auto" | "bare", string>>;
    if (groups.target !== undefined) {
      const address = read(groups.target);
      if (address === null) return source;
      // The label is Markdown already. An address as its own label gives way to the title.
      const href = link(address).slice(1, -1);
      return groups.label === groups.target ? `<${href}>` : `[${groups.label}](<${href}>)`;
    }
    if (groups.auto !== undefined) {
      const address = read(groups.auto);
      return address === null ? source : link(address);
    }
    if (groups.bare === undefined) return source;
    const href = groups.bare.replace(SENTENCE_END, "");
    const address = read(href);
    return address === null ? source : link(address) + groups.bare.slice(href.length);
  });
}
