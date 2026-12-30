/**
 * Fork: slides the pages of the sidebar queue and the names above them. It runs on the compositor
 * and outside React, because React redraws the whole sidebar for another tab: that waits until the
 * slide is over. One swipe is one page. Fingers that keep pushing go further.
 */
/** The stiffness of the spring, per millisecond. A page stands still after about 280 ms. */
const SPRING = 0.026;
const FRAME_MS = 12;
/** A swipe counts after this many pixels, so a short flick is enough. */
const COMMIT_PX = 22;
/**
 * Going further in the same swipe takes fingers that keep pushing, for this long and this far. A
 * flick pushes for about a tenth of a second, whatever its strength; its momentum does not count.
 */
const FURTHER = { ms: 380, px: 320 };
/** Once it goes further, each next page is easier, so that it flows. */
const FLOW = { ms: 170, px: 150 };
/** While the fingers push, the page leans this far toward the next one. */
const LEAN = 0.24;
/** React follows once the slide is over, because it redraws the whole sidebar. */
const SELECT_AFTER_MS = 260;
/** Momentum can last a second. The redraw does not wait longer than this. */
const SELECT_LATEST_MS = 480;
const GESTURE_GAP_MS = 70;
/** A swipe that went back is over after this pause, when nothing says that a new one began. */
const SPENT_GAP_MS = 400;

interface Pages {
  readonly index: number;
  readonly count: number;
  /** False for the one page of a sidebar without tabs. */
  readonly hasTabs: boolean;
  /** Changes when the pages change their order, which must not look like a swipe. */
  readonly order: string;
  readonly onSelect: (index: number) => void;
}

const NO_PAGES: Pages = { index: 0, count: 0, hasTabs: false, order: "", onSelect: () => {} };
const reducesMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function createSwipePager() {
  let track: HTMLElement | null = null;
  let strip: HTMLElement | null = null;
  let marker: HTMLElement | null = null;
  let index = 0;
  let pages = NO_PAGES;
  let tabs: { readonly x: number; readonly w: number }[] = [];
  let select: ReturnType<typeof setTimeout> | undefined;
  let back: ReturnType<typeof setTimeout> | undefined;
  const running = new Set<Animation>();
  const areas = new Set<EventTarget>();
  const width = () => track?.clientWidth || 1;

  /* Where the pages are, as a page number, and how fast they go. A new target keeps the speed. */
  let motion = { at: 0, speed: 0, to: 0, since: 0 };
  const state = (now: number) => {
    const t = Math.max(0, now - motion.since);
    const away = motion.at - motion.to;
    const push = motion.speed + SPRING * away;
    const fade = Math.exp(-SPRING * t);
    return {
      at: motion.to + (away + push * t) * fade,
      speed: (motion.speed - SPRING * push * t) * fade,
    };
  };
  const looks = (at: number) => {
    const low = tabs[Math.max(0, Math.min(tabs.length - 1, Math.floor(at)))];
    const high = tabs[Math.max(0, Math.min(tabs.length - 1, Math.ceil(at)))];
    // In percent, so the pages follow a sidebar that changes its width.
    const trackAt = `translate3d(${-at * 100}%,0,0)`;
    if (!low || !high) return { track: trackAt, strip: "none", marker: "none" };
    const f = at - Math.floor(at);
    const x = low.x + (high.x - low.x) * f;
    const w = low.w + (high.w - low.w) * f;
    // The open name is in the middle, so the ones before and after it stay in sight.
    const room = strip?.parentElement?.clientWidth ?? 0;
    const offset = Math.max(0, Math.min((strip?.offsetWidth ?? 0) - room, x + w / 2 - room / 2));
    return {
      track: trackAt,
      strip: `translate3d(${-offset}px,0,0)`,
      marker: `translate3d(${x}px,0,0) scaleX(${w / 100})`,
    };
  };
  const show = (at: number) => {
    const look = looks(at);
    for (const animation of running) animation.cancel();
    running.clear();
    if (track) track.style.transform = look.track;
    if (strip) strip.style.transform = look.strip;
    if (marker) marker.style.transform = look.marker;
  };
  /** Stands still at `at`, or under the fingers with their speed. */
  const put = (at: number, speed = 0) => {
    motion = { at, speed, to: at, since: performance.now() };
    show(at);
  };
  const slideTo = (to: number, isInstant = false) => {
    const now = performance.now();
    motion = { ...state(now), to, since: now };
    if (isInstant) return put(to);
    const frames = [];
    for (let t = 0; t <= 480; t += FRAME_MS) {
      const { at } = state(now + t);
      frames.push(looks(at));
      if (t > 60 && Math.abs(at - to) < 0.0015) break;
    }
    frames.push(looks(to));
    show(to);
    // The compositor plays it, so a busy app does not stop it.
    const options = { duration: (frames.length - 1) * FRAME_MS };
    for (const [element, part] of [
      [track, "track"],
      [strip, "strip"],
      [marker, "marker"],
    ] as const) {
      if (element) {
        running.add(
          element.animate(
            frames.map((frame) => ({ transform: frame[part] })),
            options,
          ),
        );
      }
    }
  };
  const isMoving = () => Math.abs(state(performance.now()).at - motion.to) > 0.002;
  const markActive = () => {
    strip
      ?.querySelectorAll('[role="tab"]')
      .forEach((tab, at) => tab.toggleAttribute("data-active", at === index));
    // The pages beside the open one are out of reach for the keyboard.
    [...(track?.children ?? [])].forEach((page, at) => page.toggleAttribute("inert", at !== index));
  };
  // The redraw would hold the last momentum of the swipe back, so it waits for the fingers.
  let isPending = false;
  let wentAt = 0;
  const flush = () => {
    clearTimeout(select);
    if (!isPending) return;
    isPending = false;
    pages.onSelect(index);
  };
  const tellLater = () => {
    clearTimeout(select);
    select = setTimeout(
      flush,
      Math.max(0, Math.min(SELECT_AFTER_MS, wentAt + SELECT_LATEST_MS - performance.now())),
    );
  };
  const go = (to: number, options: { readonly tell: boolean; readonly isInstant?: boolean }) => {
    const before = index;
    index = Math.max(0, Math.min(pages.count - 1, to));
    if (before !== index || wentAt === 0) wentAt = performance.now();
    clearTimeout(back);
    clearTimeout(select);
    markActive();
    slideTo(index, options.isInstant === true || reducesMotion());
    isPending = options.tell;
    if (options.tell) tellLater();
  };

  let axis: "x" | "y" | null = null;
  let isLocked = false;
  let moved = 0;
  let last = 0;
  let sign = 0;
  let lockedAt = 0;
  /* The strength of the swipe: its peak, and the weakest moment since. */
  let peak = 0;
  let valley = 0;
  let rising = 0;
  let pushed = 0;
  let pushedMs = 0;
  let leanedAt = 0;
  let further = FURTHER;
  let calm: ReturnType<typeof setTimeout> | undefined;

  const lock = (now: number, size: number) => {
    isLocked = true;
    lockedAt = now;
    moved = 0;
    pushed = 0;
    pushedMs = 0;
    rising = 0;
    peak = size;
    valley = size;
  };
  const nudge = (direction: number) =>
    reducesMotion() ||
    track?.animate([{ translate: "0" }, { translate: `${-direction * 7}px` }, { translate: "0" }], {
      duration: 220,
      easing: "ease-out",
    });
  const step = (direction: number) => {
    const to = index + direction;
    if (to < 0 || to >= pages.count) nudge(direction);
    else go(to, { tell: true });
  };

  /** The last moment of a swipe that went back or forward. */
  let spentAt = -Infinity;
  const onWheel = (event: WheelEvent) => {
    const now = event.timeStamp;
    const isSideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (isSideways && now - spentAt < SPENT_GAP_MS) {
      spentAt = now;
      return event.preventDefault();
    }
    const size = Math.abs(event.deltaX);
    const direction = Math.sign(event.deltaX);
    const gap = now - last;
    // A busy moment can leave a gap in the momentum of one swipe. Weaker and soon is no new swipe.
    const isRest = isLocked && gap < 400 && direction === sign && size <= Math.max(4, valley * 1.6);
    last = now;
    if (gap > GESTURE_GAP_MS && !isRest) {
      axis = null;
      isLocked = false;
      moved = 0;
      further = FURTHER;
    }
    if (isPending) tellLater();
    axis ??= size > Math.abs(event.deltaY) ? "x" : "y";
    if (axis === "y") return;
    event.preventDefault();
    // No card under the pointer reacts while pages pass below it.
    if (track) track.style.pointerEvents = "none";
    clearTimeout(calm);
    calm = setTimeout(() => {
      axis = null;
      if (track) track.style.pointerEvents = "";
    }, 180);

    if (isLocked) {
      if (direction !== 0 && direction !== sign && size > 5) {
        // The other way is a new swipe.
        isLocked = false;
        further = FURTHER;
      } else {
        // Momentum only gets weaker. Fingers that push keep the strength.
        if (size >= peak * 0.8 && size > 4) {
          pushed += size;
          pushedMs += Math.min(gap, 30);
        }
        // The weakest moment counts only after the peak.
        if (size >= peak) valley = size;
        peak = Math.max(peak * 0.995, size);
        rising = size > valley * 1.25 && size > 12 ? rising + 1 : 0;
        const isFlickAgain =
          now - lockedAt > 170 &&
          valley < peak * 0.5 &&
          valley < 24 &&
          rising >= 2 &&
          size > valley * 2;
        valley = rising > 0 ? valley : Math.min(valley, size);
        if (!isFlickAgain && (pushed < further.px || pushedMs < further.ms)) {
          const progress = Math.min(pushed / further.px, pushedMs / further.ms);
          // A flick never comes this far. In the flow it leans from the start, so it never stops.
          const lean = Math.max(0, further === FLOW ? progress : (progress - 0.42) / 0.58);
          const isInside = index + sign >= 0 && index + sign < pages.count;
          if (isInside && lean > 0 && size >= peak * 0.8 && now - leanedAt > 30) {
            leanedAt = now;
            slideTo(index + sign * LEAN * lean);
            clearTimeout(back);
            back = setTimeout(() => slideTo(index), 90);
          }
          return;
        }
        further = isFlickAgain ? FURTHER : FLOW;
        lock(now, size);
        step(sign);
        return;
      }
    }
    sign = direction;
    moved += event.deltaX;
    const isEdge = index + Math.sign(moved) < 0 || index + Math.sign(moved) >= pages.count;
    if (Math.abs(moved) >= COMMIT_PX) {
      const from = Math.sign(moved);
      lock(now, size);
      step(from);
      return;
    }
    if (isEdge) return;
    // Under the fingers, with their speed, so that the slide goes on from there.
    if (!isMoving())
      put(index + moved / width(), Math.min(0.01, size / width() / Math.max(8, gap)) * direction);
    clearTimeout(back);
    back = setTimeout(() => {
      moved = 0;
      slideTo(index);
    }, 80);
  };

  /** Listens for swipes on an element, for as long as it is mounted. */
  const listen = (element: HTMLElement) => {
    // React cannot add this listener: only one that is not passive may stop the scroll.
    element.addEventListener("wheel", onWheel, { passive: false });
    areas.add(element);
    return () => {
      areas.delete(element);
      element.removeEventListener("wheel", onWheel);
    };
  };
  /** Stands where it should after a name or a size changed, unless it moves right now. */
  const settle = () => {
    markActive();
    if (!isMoving() && axis === null) put(index);
  };

  return {
    listen,
    /**
     * Whether a sideways swipe over these elements belongs to the tabs, also to a single one. Then
     * it must not go back, wherever the swipe began.
     */
    takesSwipe: (path: readonly EventTarget[]) =>
      pages.hasTabs && path.some((element) => areas.has(element)),
    /** This swipe went back or forward, so the rest of it changes no tab. */
    spendSwipe: () => void (spentAt = performance.now()),
    /** The fingers begin a new swipe. */
    startSwipe: () => void (spentAt = -Infinity),
    /** Slides to the page and opens its tab. */
    go: (to: number) => go(to, { tell: true }),
    /** Opens the tab of the page that shows, when the slide is not over yet. */
    flush,
    index: () => index,
    /** False while a search or its history is in the place of the pages. */
    hasPages: () => track !== null,
    /** How long the page has been open. The second click of a double click opens no menu. */
    openFor: () => performance.now() - wentAt,
    /** After each render: the names can have changed. */
    attachStrip: (element: HTMLElement | null) => {
      strip = element;
      marker = element?.querySelector<HTMLElement>("[data-sidebar-tab-marker]") ?? null;
      tabs = [...(element?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].map((tab) => ({
        x: tab.offsetLeft,
        w: tab.offsetWidth,
      }));
      if (element !== null) settle();
    },
    /** After each render: the pages can have changed. */
    attachPages: (element: HTMLElement | null, next: Pages) => {
      const isFirst = track !== element;
      const isReordered = pages.order !== next.order;
      track = element;
      pages = next;
      if (element === null) {
        isPending = false;
        axis = null;
        for (const timer of [select, back, calm]) clearTimeout(timer);
        return;
      }
      if (isFirst) go(next.index, { tell: false, isInstant: true });
      // A swipe is ahead of React until its tab opens.
      else if (isPending && !isReordered) settle();
      else if (next.index !== index) go(next.index, { tell: false, isInstant: isReordered });
      else settle();
    },
  };
}

/** The one of this window. */
export const sidebarPager = createSwipePager();
