import { safeStorage, createReadingStore } from "./storage.js";

export function createReadingSession({ context, resume, interrupt }) {
  const storage = safeStorage("localStorage");
  const stores = new Map();
  const articles = new Set();
  const visible = new Set();
  let view = null;
  let sessionKey = "";
  let record = null;
  let store = null;
  let activeContext = null;
  let interacted = false;
  let scrollTimer = 0;
  let lastScrollAt = 0;
  let dirty = false;
  let lastSaved = null;
  const scrollKeys = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);
  let frame = 0;
  let toolbar = null;
  let alignment = null;
  let alignmentTimer;
  let expectedScroll = null;
  const io =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) entry.isIntersecting ? visible.add(entry.target) : visible.delete(entry.target);
          },
          { rootMargin: "0px", threshold: 0 }
        )
      : null;
  const ro =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          if (alignment && !frame) frame = requestAnimationFrame(correctAlignment);
        })
      : null;
  function stopAlignment() {
    expectedScroll = null;
    if (!alignment) return;
    alignment = null;
    clearTimeout(alignmentTimer);
    ro?.disconnect();
  }
  function userIntent(event) {
    if (!event.isTrusted) return;
    if (
      event.type === "keydown" &&
      (!scrollKeys.has(event.key) || event.target?.closest?.('input,textarea,[contenteditable="true"]'))
    ) {
      return;
    }
    interacted = true;
    stopAlignment();
    interrupt?.();
  }
  function onScroll() {
    if (!view) return;
    if (expectedScroll !== null && Math.abs(window.scrollY - expectedScroll) < 2) {
      expectedScroll = null;
    } else if (alignment) {
      stopAlignment();
    }
    if (!interacted) return;
    dirty = true;
    lastScrollAt = Date.now();
    if (!scrollTimer) scrollTimer = setTimeout(settled, 500);
  }
  function settled() {
    scrollTimer = 0;
    const left = 500 - (Date.now() - lastScrollAt);
    if (left > 0) scrollTimer = setTimeout(settled, left);
    else sample();
  }
  function sample(allowHidden = false) {
    if (!dirty || !interacted || !view?.isConnected || !activeContext || !store || (!allowHidden && document.hidden)) {
      return;
    }
    const ctx = context();
    if (ctx?.topicId !== activeContext.topicId || ctx?.sort !== activeContext.sort || ctx?.account !== activeContext.account) {
      return;
    }
    const viewportHeight = window.innerHeight;
    // At pagehide the last IntersectionObserver delivery may still be pending.
    const source = io && visible.size && !allowHidden ? visible : articles;
    let anchorEl = null;
    let anchorTop = 0;
    let anchorCrosses = false;
    for (const element of source) {
      if (!element.isConnected) {
        articles.delete(element);
        visible.delete(element);
        io?.unobserve(element);
        continue;
      }
      const rect = element.getBoundingClientRect();
      const top = rect.top;
      if (rect.bottom <= 96 || top >= viewportHeight) continue;
      const crosses = top <= 96;
      if (
        !anchorEl ||
        (crosses !== anchorCrosses ? crosses : crosses ? top > anchorTop : top < anchorTop)
      ) {
        anchorEl = element;
        anchorTop = top;
        anchorCrosses = crosses;
      }
    }
    if (!anchorEl) return;
    const postNumber = Number(anchorEl.dataset.postNumber);
    if (!Number.isSafeInteger(postNumber) || postNumber < 2) return;
    dirty = false;
    if (lastSaved?.postNumber === postNumber && lastSaved.offset === anchorTop) return;
    lastSaved = { postNumber, offset: anchorTop, sort: ctx.sort };
    store.save(ctx.topicId, lastSaved);
    store.flush();
  }
  function correctAlignment() {
    frame = 0;
    if (!alignment?.element.isConnected || document.hidden) return;
    const delta = alignment.element.getBoundingClientRect().top - alignment.offset;
    if (Math.abs(delta) > 1) {
      window.scrollBy({ top: delta, behavior: "instant" });
      expectedScroll = window.scrollY;
    }
  }
  function attach(nextToolbar) {
    toolbar = nextToolbar;
    let button = toolbar?.querySelector(".ldr-resume");
    if (!record || !view) {
      button?.remove();
      return;
    }
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "ldr-resume";
      button.dataset.ldrOwned = "resume";
      button.addEventListener("click", () => {
        const saved = (activeContext && store?.get(activeContext.topicId)) || record;
        if (!saved) return;
        interacted = false;
        resume(saved);
      });
      toolbar.append(button);
    }
    const label = "继续阅读 #" + record.postNumber;
    if (button.textContent !== label) button.textContent = label;
    button.title = "恢复上次阅读的楼层和楼内位置";
  }
  function flush() {
    clearTimeout(scrollTimer);
    scrollTimer = 0;
    sample(true);
  }
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    window.addEventListener(event, userIntent, { passive: true });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", flush);
  return {
    bind(nextView) {
      const ctx = context();
      const nextKey = nextView && ctx ? `${ctx.account}:${ctx.topicId}:${ctx.sort}` : "";
      if (nextView === view && nextKey === sessionKey) return;
      flush();
      stopAlignment();
      io?.disconnect();
      articles.clear();
      visible.clear();
      view = nextView;
      sessionKey = nextKey;
      activeContext = ctx;
      interacted = dirty = false;
      lastSaved = null;
      store = null;
      record = null;
      if (ctx && view) {
        if (!stores.has(ctx.account)) {
          stores.set(ctx.account, createReadingStore(storage, `ldr-native-tree:reading:${ctx.account}`));
        }
        store = stores.get(ctx.account);
        record = store.get(ctx.topicId);
      }
      if (toolbar?.isConnected) attach(toolbar);
    },
    attach,
    register(article) {
      if (articles.has(article)) return;
      articles.add(article);
      io?.observe(article);
    },
    remove(root) {
      if (!articles.size || !root) return;
      if (view === root) {
        io?.disconnect();
        articles.clear();
        visible.clear();
        return;
      }
      const drop = (article) => {
        if (!articles.delete(article)) return;
        visible.delete(article);
        io?.unobserve(article);
      };
      drop(root);
      if (root.firstElementChild && articles.size) {
        for (const article of root.getElementsByClassName("nested-post__article")) drop(article);
      }
    },
    align(element, offset = 96) {
      stopAlignment();
      interacted = dirty = false;
      const min = 96 - Math.max(0, element.getBoundingClientRect().height - 80);
      alignment = { element, offset: Math.max(min, Math.min(offset, window.innerHeight - 80)) };
      correctAlignment();
      if (view) ro?.observe(view);
      alignmentTimer = setTimeout(stopAlignment, 1200);
    },
    destroy() {
      flush();
      stopAlignment();
      io?.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(scrollTimer);
      for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
        window.removeEventListener(event, userIntent);
      }
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
    }
  };
}
