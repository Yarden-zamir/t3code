import { describe, expect, it } from "vite-plus/test";

import { kitchenSiteLink } from "./kitchenSiteLink.ts";

const page = { protocol: "https:", hostname: "t3-mac.example.org" };

describe("kitchenSiteLink", () => {
  it("shows a Site of the same zone, with its address unchanged", () => {
    expect(kitchenSiteLink("https://tiles.example.org/board?x=1#top", page)).toEqual({
      url: "https://tiles.example.org/board?x=1#top",
      hostname: "tiles.example.org",
    });
    expect(kitchenSiteLink("https://Tiles.Example.org", page)?.hostname).toBe("tiles.example.org");
  });

  it("keeps a link for another domain, also one that only ends like the zone", () => {
    for (const href of [
      "https://tiles.example.com",
      "https://tiles.notexample.org",
      "https://example.org",
      "https://a.tiles.example.org",
      "https://tiles.example.org.evil.test",
    ])
      expect(kitchenSiteLink(href, page)).toBeNull();
  });

  it("keeps a link that is not plain https on the default port, or carries a login", () => {
    for (const href of [
      "http://tiles.example.org",
      "https://tiles.example.org:8443",
      "https://user:pw@tiles.example.org",
      "javascript:alert(1)",
      "not a url",
    ])
      expect(kitchenSiteLink(href, page)).toBeNull();
  });

  it("keeps the kitshn admin host, T3 servers and the page itself as links", () => {
    for (const href of [
      "https://kitshn.example.org",
      "https://t3-other.example.org",
      "https://t3-mac.example.org/thread",
    ])
      expect(kitchenSiteLink(href, page)).toBeNull();
  });

  it("shows no card where the session cannot reach a frame", () => {
    const site = "https://tiles.example.org";
    expect(kitchenSiteLink(site, { protocol: "t3:", hostname: "app" })).toBeNull();
    expect(kitchenSiteLink(site, { protocol: "http:", hostname: "localhost" })).toBeNull();
    expect(kitchenSiteLink(site, { protocol: "https:", hostname: "example.org" })).toBeNull();
    expect(
      kitchenSiteLink("https://tiles.org", { protocol: "https:", hostname: "t3.org" }),
    ).toBeNull();
  });
});
