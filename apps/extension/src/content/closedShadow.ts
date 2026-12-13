// Closed roots keep thread titles away from GitHub's and Jira's scripts. Base UI reads
// `element.shadowRoot` and `event.composedPath()`, which a closed root hides (hoverable tooltips
// close at once without this). The patches below live in the content script's isolated world,
// which has its own DOM prototypes, so the page never sees them.
const closedRoots = new WeakMap<Element, ShadowRoot>();
let installed = false;

export function attachClosedShadow(host: HTMLElement): ShadowRoot {
  installIsolatedWorldAccess();
  const root = host.attachShadow({ mode: "closed" });
  closedRoots.set(host, root);
  return root;
}

function installIsolatedWorldAccess(): void {
  if (installed) return;
  installed = true;

  const shadowRootGetter = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot")?.get;
  Object.defineProperty(Element.prototype, "shadowRoot", {
    configurable: true,
    enumerable: true,
    get(this: Element) {
      return closedRoots.get(this) ?? shadowRootGetter?.call(this) ?? null;
    },
  });

  const nativeComposedPath = Event.prototype.composedPath;
  Event.prototype.composedPath = function composedPath(this: Event) {
    const path = nativeComposedPath.call(this);
    const host = path[0];
    const root = host instanceof Element ? closedRoots.get(host) : undefined;
    const target = root ? innerTarget(this, root) : null;
    if (!root || !target) return path;
    const inner: EventTarget[] = [];
    for (let node: Node | null = target; node && node !== root; node = node.parentNode) {
      inner.push(node);
    }
    return [...inner, root, ...path];
  };
}

// The browser hides the real target, so read it back from the root: the element under the
// pointer, or the focused element for keys, focus and keyboard clicks. A synthetic event whose
// coordinates miss its target, or a `focusout` (nothing focused yet), keeps the host as target.
function innerTarget(event: Event, root: ShadowRoot): Element | null {
  const point = eventPoint(event);
  const element = point ? root.elementFromPoint(point.x, point.y) : root.activeElement;
  return element && element !== root.host && root.contains(element) ? element : null;
}

function eventPoint(event: Event): { readonly x: number; readonly y: number } | null {
  if (typeof TouchEvent !== "undefined" && event instanceof TouchEvent) {
    const touch = event.changedTouches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  if (event instanceof MouseEvent && !(event.type === "click" && event.detail === 0)) {
    return { x: event.clientX, y: event.clientY };
  }
  return null;
}
