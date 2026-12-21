export function createPresentation({ onArticle = () => {}, onRemove = () => {}, topicUrl, recover }) {
  const queue = new Set();
  const tracked = new Set();
  const toggles = new WeakMap();
  const pendingMeasure = new Set();
  let frame = 0;
  let view = null;
  let viewKey = "";
  let codeId = 0;
  // Only watch native placeholders. No whole-page scans on scroll, and
  // no polling after a placeholder leaves the viewport or gets replaced.
  const checks = new Map();
  const cloakSelector = ".nested-post--cloaked[data-cloaked-post-number]";
  function stopCheck(el) {
    clearTimeout(checks.get(el));
    checks.delete(el);
  }
  function resetChecks() {
    observer?.disconnect();
    for (const el of checks.keys()) stopCheck(el);
  }
  const observer =
    recover && typeof IntersectionObserver === "function"
      ? new IntersectionObserver((entries) => {
          for (const { target: el, isIntersecting } of entries) {
            stopCheck(el);
            if (!isIntersecting || !view?.contains(el) || !el.matches(cloakSelector)) continue;
            const check = (attempt) => {
              checks.delete(el);
              if (!el.isConnected || !view?.contains(el) || !el.matches(cloakSelector)) return;
              if (!recover(el) && attempt < 2) checks.set(el, setTimeout(() => check(attempt + 1), 900));
            };
            checks.set(el, setTimeout(() => check(0), 320));
          }
        })
      : null;
  function unwatch(el) {
    observer?.unobserve(el);
    stopCheck(el);
  }
  const metrics = { flushes: 0, scannedRoots: 0, articles: 0, codeMeasures: 0 };
  const resize =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          for (const { target } of entries) {
            if (tracked.has(target) && !toggles.has(target)) pendingMeasure.add(target);
          }
          if (pendingMeasure.size) schedule();
        })
      : null;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(flush);
  }
  function enqueue(root) {
    if (!root || root.nodeType !== 1 || owned(root)) return;
    queue.add(root);
    schedule();
  }
  function owned(node) {
    return Boolean(node?.closest?.("[data-ldr-owned]"));
  }
  function forget(pre) {
    if (!tracked.delete(pre)) return;
    pendingMeasure.delete(pre);
    resize?.unobserve(pre);
    const button = toggles.get(pre);
    if (button) {
      button.remove();
      toggles.delete(pre);
      pre.classList.remove("ldr-clamped-content", "ldr-expanded");
      pre.style.removeProperty("--ldr-max-height");
      if (pre.dataset.ldrGeneratedId === pre.id) pre.removeAttribute("id");
      delete pre.dataset.ldrGeneratedId;
    }
  }
  function track(pre) {
    if (tracked.has(pre) || !pre.closest(".cooked") || owned(pre)) return;
    tracked.add(pre);
    pendingMeasure.add(pre);
    resize?.observe(pre);
  }
  function flush() {
    frame = 0;
    metrics.flushes++;
    const parents = new Set();
    // Test ancestors instead of comparing every pair of queued DOM nodes.
    for (const root of queue) {
      if (!view || !root.isConnected || !view.contains(root) || owned(root)) continue;
      let ancestor = root.parentElement;
      while (ancestor && !queue.has(ancestor) && ancestor !== view) ancestor = ancestor.parentElement;
      if (ancestor && queue.has(ancestor)) continue;
      metrics.scannedRoots++;
      if (observer && root.matches(cloakSelector)) observer.observe(root);
      if (root.matches(".nested-post__article[data-post-number]")) {
        parents.add(root);
        onArticle(root);
        metrics.articles++;
      } else {
        const article = root.closest(".nested-post__article");
        if (article) parents.add(article);
      }
      if (root.tagName === "PRE") track(root);
      if (!root.firstElementChild) continue;
      if (observer) for (const el of root.querySelectorAll(cloakSelector)) observer.observe(el);
      for (const article of root.querySelectorAll(".nested-post__article[data-post-number]")) {
        parents.add(article);
        onArticle(article);
        metrics.articles++;
      }
      for (const pre of root.getElementsByTagName("pre")) track(pre);
    }
    queue.clear();
    for (const article of parents) decorateArticle(article);
    const changes = [];
    for (const pre of pendingMeasure) {
      if (!pre.isConnected || !view?.contains(pre)) {
        forget(pre);
        continue;
      }
      metrics.codeMeasures++;
      if (pre.scrollHeight > 432 && !pre.classList.contains("ldr-clamped-content")) changes.push(pre);
    }
    pendingMeasure.clear();
    for (const pre of changes) clamp(pre);
  }
  function decorateArticle(article) {
    const number = Number(article.dataset.postNumber);
    if (!Number.isSafeInteger(number) || number <= 1) return;
    const timestamp = article.querySelector(".relative-date, time, [data-time]");
    const after = timestamp?.closest("a") || timestamp;
    if (!after) return;
    let floor = article.querySelector(".ldr-original-floor-number");
    if (floor?.tagName !== "A") {
      floor?.remove();
      floor = null;
    }
    if (!floor) {
      floor = document.createElement("a");
      floor.className = "ldr-original-floor-number";
      floor.dataset.ldrOwned = "floor";
    }
    const label = "#" + number;
    if (floor.textContent !== label) {
      floor.textContent = label;
      floor.setAttribute("aria-label", "定位到第 " + number + " 楼");
    }
    const href = topicUrl(number);
    if (floor.getAttribute("href") !== href) floor.setAttribute("href", href);
    if (after.nextElementSibling !== floor) after.after(floor);
  }
  function clamp(pre) {
    pre.classList.add("ldr-clamped-content");
    pre.style.setProperty("--ldr-max-height", "420px");
    resize?.unobserve(pre);
    if (!pre.id) {
      pre.id = "ldr-code-" + ++codeId;
      pre.dataset.ldrGeneratedId = pre.id;
    }
    const button = document.createElement("button");
    toggles.set(pre, button);
    button.type = "button";
    button.className = "ldr-expand-content";
    button.dataset.ldrOwned = "code-toggle";
    button.textContent = "展开代码";
    button.setAttribute("aria-controls", pre.id);
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => {
      const wasExpanded = pre.classList.contains("ldr-expanded");
      const top = pre.getBoundingClientRect().top;
      pre.classList.toggle("ldr-expanded", !wasExpanded);
      button.textContent = wasExpanded ? "展开代码" : "收起代码";
      button.setAttribute("aria-expanded", String(!wasExpanded));
      if (wasExpanded && top < 80) pre.scrollIntoView({ block: "start", behavior: "instant" });
    });
    pre.after(button);
  }
  return {
    metrics,
    bind(nextView, key = "") {
      if (view === nextView && viewKey === key) return;
      resetChecks();
      resize?.disconnect();
      queue.clear();
      pendingMeasure.clear();
      view = nextView;
      viewKey = key;
      for (const pre of tracked) forget(pre);
      if (view) enqueue(view);
    },
    enqueue,
    mutations(records) {
      let structural = false;
      let previous = null;
      let skip = false;
      let inView = false;
      for (const record of records) {
        const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (!target) continue;
        if (target !== previous) {
          previous = target;
          skip = owned(target);
          inView = !!view?.contains(target);
        }
        if (skip) continue;
        if (record.type === "attributes") {
          if (observer && inView && target.matches(cloakSelector)) observer.observe(target);
          else if (observer) unwatch(target);
          continue;
        }
        const checkStructure =
          !structural &&
          (target === view ||
            target.matches(".nested-view__roots") ||
            target.closest(".nested-view__controls, .nested-view__new-replies"));
        for (const node of record.removedNodes) {
          if (node.nodeType !== 1 || node.hasAttribute("data-ldr-owned")) continue;
          onRemove(node);
          if (observer && node.matches(cloakSelector)) unwatch(node);
          if (observer && node.firstElementChild) {
            for (const el of node.querySelectorAll(cloakSelector)) unwatch(el);
          }
          if (tracked.size) {
            if (node.tagName === "PRE") forget(node);
            else if (node.firstElementChild) for (const pre of node.getElementsByTagName("pre")) forget(pre);
          }
          if (checkStructure || node === view || (view && node.firstElementChild && node.contains(view))) {
            structural = true;
          }
        }
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || node.hasAttribute("data-ldr-owned")) continue;
          if (inView) {
            queue.add(node);
            schedule();
          }
          if (
            checkStructure ||
            (!structural &&
              !inView &&
              (node.matches(".nested-view, .post-stream, #topic") ||
                (node.firstElementChild && node.querySelector(".nested-view, .post-stream"))))
          ) {
            structural = true;
          }
        }
        if (
          checkStructure &&
          (target.matches(".nested-view__new-replies") || target.closest(".nested-view__new-replies"))
        ) {
          structural = true;
        }
      }
      return structural;
    },
    destroy() {
      cancelAnimationFrame(frame);
      view = null;
      resetChecks();
      resize?.disconnect();
      for (const pre of tracked) forget(pre);
      queue.clear();
      pendingMeasure.clear();
      for (const button of document.querySelectorAll('[data-ldr-owned="floor"], [data-ldr-owned="code-toggle"]')) {
        button.remove();
      }
      for (const pre of document.querySelectorAll(".ldr-clamped-content")) {
        pre.classList.remove("ldr-clamped-content", "ldr-expanded");
        pre.style.removeProperty("--ldr-max-height");
      }
    }
  };
}
