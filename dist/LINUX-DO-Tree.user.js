// ==UserScript==
// @name         LINUX DO 树形评论列表
// @namespace    https://linux.do/
// @version      2.0.9
// @description  树形评论支持深层回复和去重，楼层定位按需展开并保留相邻评论。支持头像旁切换、全宽布局、通知定位、共享分页、跨标签阅读进度和长代码折叠
// @author       Codex
// @license      MIT
// @match        https://linux.do/*
// @run-at       document-start
// @grant        unsafeWindow
// @downloadURL  https://update.greasyfork.org/scripts/606354/LINUX%20DO%20%E6%A0%91%E5%BD%A2%E8%AF%84%E8%AE%BA%E5%88%97%E8%A1%A8.user.js
// @updateURL    https://update.greasyfork.org/scripts/606354/LINUX%20DO%20%E6%A0%91%E5%BD%A2%E8%AF%84%E8%AE%BA%E5%88%97%E8%A1%A8.meta.js
// ==/UserScript==
(() => {
  // src/tree.js
  var postNumber = (node) => Number(node?.post?.post_number);
  function rebuildReplies(nodes, parent, pending = null) {
    if (!nodes?.length || !Number.isSafeInteger(parent)) return nodes;
    const entries = /* @__PURE__ */ new Map();
    const seen = /* @__PURE__ */ new Set();
    const stack = [];
    function queue(list, owner) {
      for (let i = list.length - 1; i >= 0; --i) stack.push({ node: list[i], owner });
    }
    queue(nodes, parent);
    let changed = false;
    while (stack.length) {
      const { node, owner } = stack.pop();
      const number = postNumber(node);
      if (!Number.isSafeInteger(number) || number <= owner) return nodes;
      if (seen.has(node)) {
        changed = true;
        continue;
      }
      seen.add(node);
      if (!entries.has(number)) entries.set(number, { node, owner, children: [] });
      else changed = true;
      queue(node.children || [], number);
    }
    const roots = [];
    for (const [number, entry] of entries) {
      const replyTo = Number(entry.node.post.reply_to_post_number);
      let owner = entry.owner;
      if (replyTo > parent && replyTo < number && Number.isSafeInteger(replyTo)) {
        if (entries.has(replyTo)) owner = replyTo;
        else if (pending && owner === parent) {
          entry.pending = true;
          changed = true;
          continue;
        }
      }
      if (owner !== entry.owner) changed = true;
      (owner === parent ? roots : entries.get(owner).children).push(number);
    }
    if (!changed) return nodes;
    const resolve = (n) => entries.get(n).node;
    for (const number of [...entries.keys()].sort((a, b) => b - a)) {
      const entry = entries.get(number);
      const old = entry.node.children || [];
      if (old.length !== entry.children.length || entry.children.some((n, i) => resolve(n) !== old[i])) {
        entry.node = { ...entry.node, children: entry.children.map(resolve) };
      }
    }
    if (pending) {
      for (const entry of entries.values()) {
        if (entry.pending) pending.push(entry.node);
      }
    }
    return roots.map(resolve);
  }
  function rebuildBranch(node) {
    const children = rebuildReplies(node.children, postNumber(node));
    return children === node.children ? node : { ...node, children };
  }
  function findPath(roots, target, cachedChildren) {
    const stack = roots.map((node) => ({ node, parent: null })).reverse();
    const visited = /* @__PURE__ */ new Set();
    while (stack.length) {
      const entry = stack.pop();
      const number = postNumber(entry.node);
      if (visited.has(number)) continue;
      visited.add(number);
      if (number === target) {
        const path = [];
        for (let item = entry; item; item = item.parent) path.push(item.node);
        return path.reverse();
      }
      const children = cachedChildren?.(entry.node) ?? entry.node.children ?? [];
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push({ node: children[i], parent: entry });
      }
    }
    return null;
  }
  function mergeNode(existing, incoming) {
    if (existing === incoming || postNumber(existing) !== postNumber(incoming)) return existing;
    const incomingChildren = incoming.children;
    if (!incomingChildren || incomingChildren.length === 0) return existing;
    const existingChildren = existing.children;
    if (incomingChildren.length === 1) {
      const incomingChild = incomingChildren[0];
      if (!existingChildren || existingChildren.length === 0) {
        return { ...existing, children: [incomingChild] };
      }
      const targetNum = postNumber(incomingChild);
      let matchIndex = -1;
      for (let i = existingChildren.length - 1; i >= 0; i--) {
        if (postNumber(existingChildren[i]) === targetNum) {
          matchIndex = i;
          break;
        }
      }
      if (matchIndex === -1) {
        const next2 = existingChildren.slice();
        next2.push(incomingChild);
        return { ...existing, children: next2 };
      }
      const merged = mergeNode(existingChildren[matchIndex], incomingChild);
      if (merged === existingChildren[matchIndex]) return existing;
      const next = existingChildren.slice();
      next[matchIndex] = merged;
      return { ...existing, children: next };
    }
    let children = existingChildren || [];
    let cloned = !existingChildren;
    const indexes = /* @__PURE__ */ new Map();
    for (let i = 0; i < children.length; i++) {
      indexes.set(postNumber(children[i]), i);
    }
    let changed = false;
    for (let i = 0; i < incomingChildren.length; i++) {
      const child = incomingChildren[i];
      const number = postNumber(child);
      const index = indexes.get(number);
      if (index === void 0) {
        if (!cloned) {
          children = children.slice();
          cloned = true;
        }
        indexes.set(number, children.length);
        children.push(child);
        changed = true;
      } else {
        const merged = mergeNode(children[index], child);
        if (merged !== children[index]) {
          if (!cloned) {
            children = children.slice();
            cloned = true;
          }
          children[index] = merged;
          changed = true;
        }
      }
    }
    return changed ? { ...existing, children } : existing;
  }
  function dedupeRoots(roots) {
    const groups = /* @__PURE__ */ new Map();
    roots.forEach((root, index) => {
      const number = postNumber(root);
      if (!Number.isSafeInteger(number)) return;
      const group = groups.get(number) || [];
      group.push({ root, index });
      groups.set(number, group);
    });
    const replacements = /* @__PURE__ */ new Map();
    const removed = /* @__PURE__ */ new Set();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const official = group.find(({ root }) => !root.__ldrFocusedRoot) || group[0];
      let merged = official.root;
      for (const entry of group) {
        if (entry === official) continue;
        merged = mergeNode(merged, entry.root);
        removed.add(entry.index);
      }
      replacements.set(official.index, merged);
    }
    if (!removed.size) return roots;
    return roots.flatMap((root, index) => removed.has(index) ? [] : [replacements.get(index) || root]);
  }
  var NavigationCancelled = class extends Error {
  };
  async function loadContextChain({ target, topicId, request, process, assertCurrent }) {
    const visited = /* @__PURE__ */ new Set();
    let requested = target;
    let tail = null;
    for (let hop = 0; hop < 32; hop++) {
      assertCurrent();
      if (visited.has(requested)) throw new Error("祖先链出现循环");
      visited.add(requested);
      const data = await request(requested);
      assertCurrent();
      if (Number(data?.target_post?.post_number) !== requested) throw new Error("楼层响应不匹配");
      const raw = [...data.ancestor_chain || [], data.target_post];
      const numbers = /* @__PURE__ */ new Set();
      for (const post of raw) {
        const number = Number(post.post_number);
        if (!Number.isSafeInteger(number) || number < 1 || numbers.has(number) || post.topic_id != null && Number(post.topic_id) !== topicId) {
          throw new Error("祖先链数据无效");
        }
        numbers.add(number);
      }
      let chain = rebuildBranch(process({ ...data.target_post, children: data.target_post.children || [] }));
      if (tail) chain = rebuildBranch(mergeNode(chain, tail));
      for (let i = raw.length - 2; i >= 0; i--) {
        chain = { ...process({ ...raw[i], children: [] }), children: [chain] };
      }
      if (!data.ancestors_truncated) {
        if (postNumber(chain) === 1 && chain.children.length === 1) chain = chain.children[0];
        if (!findPath([chain], target)) throw new Error("目标楼层缺失");
        return chain;
      }
      tail = chain;
      requested = postNumber(chain);
    }
    throw new Error("祖先链过长，请打开该楼层的上下文");
  }

  // src/storage.js
  function safeStorage(name) {
    let storage;
    try {
      storage = window[name];
    } catch {
    }
    const memory = /* @__PURE__ */ new Map();
    return {
      keys(prefix) {
        const keys = new Set(memory.keys());
        try {
          for (let i = 0; i < storage.length; i++) keys.add(storage.key(i));
        } catch {
        }
        return [...keys].filter((k) => k?.startsWith(prefix));
      },
      getItem(key) {
        if (memory.has(key)) return memory.get(key);
        try {
          return storage.getItem(key) ?? memory.get(key) ?? null;
        } catch {
          return memory.get(key) ?? null;
        }
      },
      setItem(key, value) {
        try {
          storage.setItem(key, String(value));
          memory.delete(key);
        } catch {
          memory.set(key, String(value));
        }
      },
      removeItem(key) {
        try {
          storage.removeItem(key);
          memory.delete(key);
        } catch {
          memory.set(key, null);
        }
      }
    };
  }
  function createReadingStore(storage, key, now = Date.now) {
    const prefix = key + ":topic:";
    const dirty = /* @__PURE__ */ new Map();
    function read(k) {
      try {
        return JSON.parse(storage.getItem(k));
      } catch {
        return null;
      }
    }
    function valid(v, at) {
      return Number.isSafeInteger(v?.postNumber) && v.postNumber > 1 && Number.isFinite(v.offset) && ["old", "new", "top"].includes(v.sort) && Number.isFinite(v.savedAt) && at - v.savedAt < 30 * 864e5;
    }
    function latest(id) {
      const saved = read(prefix + id);
      const pending = dirty.get(id);
      return pending && !(saved?.savedAt > pending.savedAt) ? pending : saved;
    }
    function prune(at) {
      const keys = storage.keys?.(prefix);
      if (!keys) return;
      const records = keys.filter((k) => /^\d+$/.test(k.slice(prefix.length))).map((k) => [k, read(k)]).sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
      let kept = 0;
      for (const [k, v] of records) {
        if (valid(v, at) && ++kept <= 100) continue;
        if (read(k)?.savedAt === v?.savedAt) storage.removeItem(k);
      }
    }
    return {
      get(topicId) {
        const id = String(topicId);
        const v = latest(id) ?? read(key)?.[id];
        return valid(v, now()) ? v : null;
      },
      save(topicId, value) {
        const savedAt = now();
        const id = String(topicId);
        const item = { ...value, savedAt };
        if (!valid(item, savedAt)) return;
        const prev = dirty.get(id);
        if (!prev || prev.savedAt <= savedAt) dirty.set(id, item);
      },
      flush() {
        if (!dirty.size) return;
        let added = false;
        for (const [id, item] of dirty) {
          const old = read(prefix + id);
          if (old?.savedAt > item.savedAt) continue;
          if (!old) added = true;
          storage.setItem(prefix + id, JSON.stringify(item));
        }
        dirty.clear();
        if (added) prune(now());
      }
    };
  }

  // src/focus.js
  function createBranchViews() {
    const scopes = /* @__PURE__ */ new WeakMap();
    function remember(view, kind, number) {
      if (!view || view.isDestroying || view.isDestroyed) return;
      const cache = view.args?.fetchedChildrenCache;
      if (!cache || typeof WeakRef !== "function" || !Number.isSafeInteger(number)) return;
      let scope = scopes.get(cache);
      if (!scope) scopes.set(cache, scope = { post: /* @__PURE__ */ new Map(), children: /* @__PURE__ */ new Map() });
      const map = scope[kind];
      if (map.get(number)?.deref() !== view) map.set(number, new WeakRef(view));
    }
    function get(task, kind, number) {
      const c = task.controller;
      const view = scopes.get(c.fetchedChildrenCache)?.[kind].get(number)?.deref();
      if (!view || view.isDestroying || view.isDestroyed) return null;
      const args = view.args;
      if (Number(args.topic?.id) !== task.topicId || args.fetchedChildrenCache !== c.fetchedChildrenCache || args.expansionState !== c.expansionState || args.sort && args.sort !== task.sort) {
        return null;
      }
      if (kind === "post") return Number(args.post?.post_number) === number ? view : null;
      return Number(args.parentPostNumber) === number && view._identityKey === view.identityKey ? view : null;
    }
    function refresh(task, el, notify) {
      if (!notify || !el.isConnected || !el.dataset.cloakedPostNumber) return false;
      const view = get(task, "post", Number(el.dataset.cloakedPostNumber));
      if (!view) return false;
      const rect = el.getBoundingClientRect();
      if (!rect.height || rect.top >= window.innerHeight || rect.bottom <= 0) return false;
      if (view.cloakingData?.active !== false) return false;
      notify(view, "cloakingData");
      return true;
    }
    return { remember, get, refresh };
  }
  function createFloorNavigation(host) {
    let highlighted = null;
    let highlightTimer = 0;
    function clearHighlight() {
      clearTimeout(highlightTimer);
      highlighted?.classList.remove("ldr-floor-target");
      highlighted = null;
    }
    function complete(task, element) {
      assertCurrent(task);
      if (!element?.isConnected || !element.getClientRects().length) throw new Error("目标楼层已经卸载");
      host.onClearError();
      clearHighlight();
      highlighted = element;
      element.classList.add("ldr-floor-target");
      host.align(element);
      highlightTimer = setTimeout(clearHighlight, 2400);
      host.clearTarget(task.topicId, task.target);
      host.onSuccess?.(task.target);
      return true;
    }
    let current = null;
    let generation = 0;
    let failed = null;
    const api = {
      clearHighlight,
      get current() {
        return current;
      },
      resetFailure() {
        failed = null;
      },
      cancel() {
        const hadCurrent = Boolean(current);
        generation++;
        current?.cancelWait?.();
        current?.cancelRequest?.();
        current = null;
        if (hadCurrent) host.onSettled?.();
      },
      async focus(route, topic, discourseUrl) {
        const target = host.pending(route);
        if (!target) return false;
        const key = `${route.id}:${target}`;
        const controller = host.controller(discourseUrl);
        const sort = host.sort();
        if (failed?.key === key && failed.sort === sort && failed.controller === controller) return false;
        if (current?.key === key && current.sort === sort && current.controller === controller) return current.promise;
        api.cancel();
        const task = { key, topicId: route.id, target, sort, controller, generation: ++generation };
        current = task;
        task.promise = run(task, route, topic, discourseUrl).catch((error) => {
          if (error instanceof NavigationCancelled || !isCurrent(task)) return false;
          const terminal = [400, 401, 403, 404].includes(Number(error?.jqXHR?.status ?? error?.status));
          failed = { key, sort, controller };
          if (terminal) host.clearTarget(route.id, target);
          host.onError(target, key, !terminal);
          return false;
        }).finally(() => {
          if (current === task) {
            current = null;
            host.onSettled?.();
          }
        });
        return task.promise;
      }
    };
    function isCurrent(task) {
      const route = host.route();
      return current === task && generation === task.generation && host.mode() === "tree" && route?.id === task.topicId && host.sort() === task.sort && host.controller(host.context().discourseUrl) === task.controller && Number(task.controller?.topic?.id) === task.topicId && host.pending(route) === task.target;
    }
    function assertCurrent(task) {
      if (!isCurrent(task)) throw new NavigationCancelled();
    }
    async function request(task, ajax, url) {
      for (let attempt = 0; attempt < 3; attempt++) {
        assertCurrent(task);
        try {
          return await new Promise((resolve, reject) => {
            let settled = false;
            const finish = (error, value) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              task.cancelRequest = null;
              error ? reject(error) : resolve(value);
            };
            const pending = ajax(url);
            const timer = setTimeout(() => {
              finish(new Error("楼层加载超时"));
              pending?.abort?.();
            }, 12e3);
            task.cancelRequest = () => {
              finish(new NavigationCancelled());
              pending?.abort?.();
            };
            Promise.resolve(pending).then(
              (value) => finish(null, value),
              (error) => finish(error)
            );
          });
        } catch (error) {
          assertCurrent(task);
          if ([400, 401, 403, 404, 429].includes(Number(error?.jqXHR?.status ?? error?.status)) || attempt === 2) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
        }
      }
    }
    async function run(task, route, topic, discourseUrl) {
      assertCurrent(task);
      host.onStart?.(task.target);
      if (task.target === 1) {
        task.controller.setFocusedPostNumber?.(null, []);
        await nextFrame();
        assertCurrent(task);
        window.scrollTo({ top: 0, behavior: "instant" });
        host.clearTarget(route.id, task.target);
        host.onSuccess?.(task.target);
        return true;
      }
      const controller = task.controller;
      const selector = `.nested-view .nested-post__article[data-post-number="${task.target}"]`;
      const rendered = () => {
        const el = document.querySelector(selector);
        return el?.isConnected && el.getClientRects().length ? el : null;
      };
      const cached = (node) => controller.fetchedChildrenCache?.get(`${route.id}:${postNumber(node)}`)?.childNodes;
      let path = findPath(controller.rootNodes || [], task.target, cached);
      const existing = path && rendered();
      const inViewport = (el) => {
        const r = el.getBoundingClientRect?.();
        return !r || r.top < window.innerHeight && r.bottom > 0;
      };
      const targetCollapsed = () => Boolean(
        controller.expansionState?.get(task.target)?.collapsed || host.views?.get(task, "post", task.target)?.effectiveCollapsed
      );
      if (existing && !document.hidden && inViewport(existing) && !targetCollapsed()) {
        controller.scrollAnchor = null;
        controller.setFocusedPostNumber?.(task.target, path);
        return complete(task, existing);
      }
      if (!path) {
        const ajaxModule = host.page.require?.("discourse/lib/ajax");
        const ajax = ajaxModule?.ajax || ajaxModule?.default;
        const process = host.page.require?.("discourse/lib/process-node")?.default;
        const store = discourseUrl.container.lookup("service:store");
        if (!ajax || !process || !store) throw new Error("树形接口尚未就绪");
        const query = new URLSearchParams({ sort: task.sort, track_visit: "true" });
        const chain = await loadContextChain({
          target: task.target,
          topicId: route.id,
          request: (number) => request(task, ajax, `/n/topic/${route.id}/context/${number}.json?${query}`),
          process: (data) => process(store, topic, data),
          assertCurrent: () => assertCurrent(task)
        });
        assertCurrent(task);
        let pages = 0;
        while (!controller.rootNodes.some((root) => postNumber(root) === postNumber(chain))) {
          if (!controller.hasMoreRoots || pages++ >= 5) return openContext(task, route, discourseUrl);
          const before = Number(controller.page ?? 0);
          if (typeof controller.loadMoreRoots !== "function") return openContext(task, route, discourseUrl);
          const result = await controller.loadMoreRoots();
          assertCurrent(task);
          if (controller.loadingMore) await waitUntil(task, () => !controller.loadingMore, 12e3);
          assertCurrent(task);
          if (result === false || Number(controller.page ?? 0) <= before) {
            throw new Error("评论分页未完成，请重试");
          }
        }
        controller.rootNodes = controller.rootNodes.map(
          (root) => postNumber(root) === postNumber(chain) ? rebuildBranch(mergeNode(root, chain)) : root
        );
        path = findPath(controller.rootNodes, task.target, cached) || findPath(controller.rootNodes, task.target);
      }
      assertCurrent(task);
      if (!path?.length) throw new Error("目标分支尚未就绪");
      const settings = discourseUrl.container.lookup("service:site-settings");
      const maxDepth = Number(settings?.nested_replies_max_depth);
      if (!host.deepReplies?.(settings) && Number.isFinite(maxDepth) && path.length - 1 > maxDepth) {
        return openContext(task, route, discourseUrl);
      }
      controller.scrollAnchor = null;
      const numbers = path.map(postNumber);
      const branch = new Set(numbers);
      for (let i = 0; i < path.length; i++) {
        const node = path[i];
        const number = postNumber(node);
        const ancestor = i < path.length - 1;
        const saved = controller.expansionState?.get(number);
        if (ancestor || saved?.collapsed) {
          controller.expansionState?.set(number, { expanded: ancestor || !!saved?.expanded, collapsed: false });
        }
        if (!ancestor) continue;
        const list = host.views?.get(task, "children", number);
        const children = list?.loaded ? list.childNodes : cached(node);
        if (!Array.isArray(children)) continue;
        const merged = rebuildBranch(mergeNode({ ...node, children }, node)).children;
        if (merged === children) continue;
        if (list?.loaded) {
          list.childNodes = merged;
          list._reportToCache?.();
        } else {
          children.splice(0, children.length, ...merged);
        }
      }
      const freshPath = findPath(controller.rootNodes, task.target, cached) || path;
      if (typeof controller.setFocusedPostNumber !== "function") throw new Error("定位接口不可用");
      controller.setFocusedPostNumber(task.target, freshPath);
      const expanded = /* @__PURE__ */ new Set();
      function reveal() {
        for (const number of branch) {
          const view = host.views?.get(task, "post", number);
          if (!view || expanded.has(view)) continue;
          const ancestor = number !== task.target;
          if (!view.effectiveCollapsed && (!ancestor || view.effectiveExpanded)) continue;
          expanded.add(view);
          if (view.collapsed || view.effectiveCollapsed) view.collapsed = false;
          if (ancestor && !view.expanded && view.hasReplies && typeof view.toggleExpanded === "function") {
            view.toggleExpanded();
          } else if (ancestor) {
            view.expanded = true;
          }
        }
      }
      const clicked = /* @__PURE__ */ new WeakSet();
      let candidate = null;
      let ready = false;
      let furthest = -1;
      return waitUntil(
        task,
        (progress) => {
          reveal();
          const target = rendered();
          if (target) {
            if (candidate !== target) {
              candidate = target;
              ready = false;
              if (furthest < numbers.length) {
                furthest = numbers.length;
                progress();
              }
              if (!inViewport(target)) target.scrollIntoView({ behavior: "instant", block: "center" });
              nextFrame().then(() => {
                if (candidate === target) ready = true;
              });
            }
            return ready ? complete(task, target) : null;
          }
          candidate = null;
          const placeholder = Array.from(
            document.querySelectorAll(".nested-view .nested-post--cloaked[data-cloaked-post-number]")
          ).find((el) => branch.has(Number(el.dataset.cloakedPostNumber)) && el.getClientRects().length);
          if (!placeholder) {
            task.placeholder = null;
            task.refreshed = false;
          } else if (task.placeholder !== placeholder) {
            const depth = numbers.indexOf(Number(placeholder.dataset.cloakedPostNumber));
            if (depth > furthest) {
              furthest = depth;
              progress();
            }
            task.placeholder = placeholder;
            task.refreshed = false;
            placeholder.scrollIntoView({ behavior: "instant", block: "center" });
          } else if (!inViewport(placeholder)) {
            placeholder.scrollIntoView({ behavior: "instant", block: "center" });
          } else if (!task.refreshed) {
            task.refreshed = host.views?.refresh(task, placeholder, host.notify);
          }
          if (!placeholder) {
            for (const number of branch) {
              if (number === task.target || host.views?.get(task, "post", number)) continue;
              const article = document.querySelector(`.nested-view .nested-post__article[data-post-number="${number}"]`);
              const owner = article?.closest(".nested-post");
              const button = owner?.querySelector(".nested-post__expand-replies");
              if (button && button.closest(".nested-post") === owner && !clicked.has(button) && !button.disabled && button.getClientRects().length) {
                clicked.add(button);
                button.click();
                break;
              }
            }
          }
          return null;
        },
        12e3,
        true
      );
    }
    async function openContext(task, route, discourseUrl) {
      assertCurrent(task);
      task.openingContext = true;
      const path = route.basePath + "/" + task.target + "?context=0&sort=" + task.sort;
      if (!host.navigate(discourseUrl, path)) throw new Error("上下文导航失败");
      const element = await waitUntil(
        task,
        () => {
          if (!host.inContext?.(task)) return null;
          const article = document.querySelector(
            '.nested-view .nested-post__article[data-post-number="' + task.target + '"]'
          );
          return article?.isConnected && article.getClientRects().length ? article : null;
        },
        12e3
      );
      await nextFrame();
      return complete(task, element);
    }
    function waitUntil(task, check, timeout, needsViewport = false) {
      return new Promise((resolve, reject) => {
        let poll;
        let started = Date.now();
        const progress = () => {
          started = Date.now();
        };
        const finish = (error, value) => {
          clearTimeout(poll);
          task.cancelWait = null;
          error ? reject(error) : resolve(value);
        };
        const run2 = () => {
          try {
            assertCurrent(task);
            if (needsViewport && document.hidden) {
              started = Date.now();
              poll = setTimeout(run2, 250);
              return;
            }
            const value = check(progress);
            if (value) return finish(null, value);
            if (Date.now() - started >= timeout) return finish(new Error("等待楼层超时"));
            poll = setTimeout(run2, 80);
          } catch (error) {
            finish(error);
          }
        };
        task.cancelWait = () => finish(new NavigationCancelled());
        run2();
      });
    }
    function nextFrame() {
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    return api;
  }

  // src/presentation.js
  function createPresentation({ onArticle = () => {
  }, onRemove = () => {
  }, topicUrl, recover }) {
    const queue = /* @__PURE__ */ new Set();
    const tracked = /* @__PURE__ */ new Set();
    const toggles = /* @__PURE__ */ new WeakMap();
    const pendingMeasure = /* @__PURE__ */ new Set();
    let frame = 0;
    let view = null;
    let viewKey = "";
    let codeId = 0;
    const checks = /* @__PURE__ */ new Map();
    const cloakSelector = ".nested-post--cloaked[data-cloaked-post-number]";
    function stopCheck(el) {
      clearTimeout(checks.get(el));
      checks.delete(el);
    }
    function resetChecks() {
      observer?.disconnect();
      for (const el of checks.keys()) stopCheck(el);
    }
    const observer = recover && typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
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
    }) : null;
    function unwatch(el) {
      observer?.unobserve(el);
      stopCheck(el);
    }
    const metrics = { flushes: 0, scannedRoots: 0, articles: 0, codeMeasures: 0 };
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (tracked.has(target) && !toggles.has(target)) pendingMeasure.add(target);
      }
      if (pendingMeasure.size) schedule();
    }) : null;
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
      const parents = /* @__PURE__ */ new Set();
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
          const checkStructure = !structural && (target === view || target.matches(".nested-view__roots") || target.closest(".nested-view__controls, .nested-view__new-replies"));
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
            if (checkStructure || node === view || view && node.firstElementChild && node.contains(view)) {
              structural = true;
            }
          }
          for (const node of record.addedNodes) {
            if (node.nodeType !== 1 || node.hasAttribute("data-ldr-owned")) continue;
            if (inView) {
              queue.add(node);
              schedule();
            }
            if (checkStructure || !structural && !inView && (node.matches(".nested-view, .post-stream, #topic") || node.firstElementChild && node.querySelector(".nested-view, .post-stream"))) {
              structural = true;
            }
          }
          if (checkStructure && (target.matches(".nested-view__new-replies") || target.closest(".nested-view__new-replies"))) {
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

  // src/reading.js
  function createReadingSession({ context, resume, interrupt }) {
    const storage = safeStorage("localStorage");
    const stores = /* @__PURE__ */ new Map();
    const articles = /* @__PURE__ */ new Set();
    const visible = /* @__PURE__ */ new Set();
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
    const scrollKeys = /* @__PURE__ */ new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);
    let frame = 0;
    let toolbar = null;
    let alignment = null;
    let alignmentTimer;
    let expectedScroll = null;
    const io = typeof IntersectionObserver === "function" ? new IntersectionObserver(
      (entries) => {
        for (const entry of entries) entry.isIntersecting ? visible.add(entry.target) : visible.delete(entry.target);
      },
      { rootMargin: "0px", threshold: 0 }
    ) : null;
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      if (alignment && !frame) frame = requestAnimationFrame(correctAlignment);
    }) : null;
    function stopAlignment() {
      expectedScroll = null;
      if (!alignment) return;
      alignment = null;
      clearTimeout(alignmentTimer);
      ro?.disconnect();
    }
    function userIntent(event) {
      if (!event.isTrusted) return;
      if (event.type === "keydown" && (!scrollKeys.has(event.key) || event.target?.closest?.('input,textarea,[contenteditable="true"]'))) {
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
      if (!dirty || !interacted || !view?.isConnected || !activeContext || !store || !allowHidden && document.hidden) {
        return;
      }
      const ctx = context();
      if (ctx?.topicId !== activeContext.topicId || ctx?.sort !== activeContext.sort || ctx?.account !== activeContext.account) {
        return;
      }
      const viewportHeight = window.innerHeight;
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
        if (!anchorEl || (crosses !== anchorCrosses ? crosses : crosses ? top > anchorTop : top < anchorTop)) {
          anchorEl = element;
          anchorTop = top;
          anchorCrosses = crosses;
        }
      }
      if (!anchorEl) return;
      const postNumber2 = Number(anchorEl.dataset.postNumber);
      if (!Number.isSafeInteger(postNumber2) || postNumber2 < 2) return;
      dirty = false;
      if (lastSaved?.postNumber === postNumber2 && lastSaved.offset === anchorTop) return;
      lastSaved = { postNumber: postNumber2, offset: anchorTop, sort: ctx.sort };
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
          const saved = activeContext && store?.get(activeContext.topicId) || record;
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

  // src/isolation.js
  function prepareRootPage(data, expectedPage, topicId) {
    if (Number(data?.page) !== expectedPage || !Array.isArray(data.roots)) {
      throw new Error("评论分页响应无效");
    }
    const stack = [...data.roots];
    const seen = /* @__PURE__ */ new Set();
    while (stack.length) {
      const node = stack.pop();
      if (!node || seen.has(node) || node.children != null && !Array.isArray(node.children)) {
        throw new Error("评论节点结构无效");
      }
      seen.add(node);
      if (node.deleted_post_placeholder === true && node.topic_id == null && node.topic?.id == null) {
        node.topic_id = topicId;
      }
      if (!belongsToTopic(node, topicId) || node.topic?.id != null && String(node.topic.id) !== String(topicId)) {
        throw new Error("评论分页所属话题不匹配");
      }
      stack.push(...node.children || []);
    }
    return data.roots;
  }
  function belongsToTopic(post, topicId) {
    const id = post?.topic_id ?? post?.topic?.id;
    return id != null && String(id) === String(topicId);
  }
  function nodesBelongToTopic(nodes, topicId, raw = false) {
    const stack = [...nodes || []];
    const seen = /* @__PURE__ */ new Set();
    while (stack.length) {
      const node = stack.pop();
      if (!node || seen.has(node)) return false;
      seen.add(node);
      const post = raw ? node : node.post;
      const placeholder = !raw && post?.deleted_post_placeholder === true && post.topic_id == null && post.topic?.id == null;
      if (!placeholder && !belongsToTopic(post, topicId)) return false;
      stack.push(...node.children || []);
    }
    return true;
  }
  function installChildIsolation(prototype, active = () => true, views) {
    const restores = [];
    const owners = /* @__PURE__ */ new WeakMap();
    const waiting = /* @__PURE__ */ new WeakMap();
    const flat = (view) => view.usesFlatDescendantPagination && active(view.args.topic?.id);
    const count = Object.getOwnPropertyDescriptor(prototype, "expectedCount");
    if (count?.configurable && count.get) {
      const get = function() {
        if (flat(this) && this.args.directReplyCount != null) return Number(this.args.directReplyCount);
        return count.get.call(this);
      };
      Object.defineProperty(prototype, "expectedCount", { ...count, get });
      restores.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, "expectedCount")?.get === get) {
          Object.defineProperty(prototype, "expectedCount", count);
        }
      });
    }
    function arrange(view, owner, cached) {
      if (!view.loaded || !active(view.args.topic?.id)) return;
      const parent = Number(view.args.parentPostNumber);
      const before = view.childNodes;
      if (owner.last === before) return;
      const capped = Boolean(view.usesFlatDescendantPagination);
      const saved = waiting.get(before);
      const previous = owner.pending || (saved?.identity === view.identityKey ? saved.pending : null);
      const hasNext = !view._fetchedFromServer || (cached?.hasMore ?? view.hasMore) || Boolean(cached && previous?.length);
      const input = previous?.length ? [...previous, ...before] : before;
      const pending = capped && hasNext ? [] : null;
      const children = rebuildReplies(input, parent, pending);
      if (children !== before && (before.length !== children.length || before.some((n, i) => n !== children[i]))) {
        view.childNodes = children;
      }
      owner.pending = pending;
      owner.last = view.childNodes;
      if (pending?.length) waiting.set(view.childNodes, { identity: view.identityKey, pending });
      else waiting.delete(view.childNodes);
      if (capped && view.args.directReplyCount != null) {
        const more = hasNext && Number(view.args.directReplyCount) > children.length;
        if (view.hasMore !== more) view.hasMore = more;
      }
    }
    const wrap = (name, make) => {
      const original = prototype?.[name];
      if (typeof original !== "function") return;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
      const replacement = make(original);
      Object.defineProperty(prototype, name, { configurable: true, writable: true, value: replacement });
      restores.push(() => {
        if (prototype[name] !== replacement) return;
        if (descriptor) Object.defineProperty(prototype, name, descriptor);
        else delete prototype[name];
      });
    };
    wrap("_reportToCache", (original) => function(...args) {
      const owner = owners.get(this);
      const key = `${this.args.topic?.id}:${this.args.parentPostNumber}`;
      if (!owner || owner.identity !== this.identityKey || owner.cache !== this.args.fetchedChildrenCache || this._activeCacheKey !== key || !nodesBelongToTopic(this.childNodes, this.args.topic?.id)) {
        return;
      }
      arrange(this, owner);
      return original.apply(this, args);
    });
    wrap("_hydrateFromArgs", (original) => function(...args) {
      const topicId = this.args.topic?.id;
      views?.remember(this, "children", Number(this.args.parentPostNumber));
      const cache = this.args.fetchedChildrenCache;
      const key = `${topicId}:${this.args.parentPostNumber}`;
      const cached = cache?.get(key);
      const owner = owners.get(this);
      if (cached && !nodesBelongToTopic(cached.childNodes, topicId)) cache.delete(key);
      if (!owner || owner.cache !== cache || owner.identity !== this.identityKey || !nodesBelongToTopic(this.childNodes, topicId)) {
        this._identityKey = null;
      }
      const hydrate = this._identityKey !== this.identityKey;
      const binding = hydrate ? { identity: this.identityKey, cache } : owner;
      owners.set(this, binding);
      const result = original.apply(this, args);
      if (!nodesBelongToTopic(this.childNodes, topicId)) {
        this.childNodes = [];
        this.loaded = false;
        this._fetchedFromServer = false;
        if (this.expectedCount > 0 && !this.loading) this.loadChildren();
      } else if (hydrate) {
        arrange(this, binding, cache?.get(key));
      }
      return result;
    });
    return () => restores.reverse().forEach((restore) => restore());
  }
  function installReplyEventIsolation(bus, routeId) {
    const original = bus.trigger;
    const own = Object.getOwnPropertyDescriptor(bus, "trigger");
    const replacement = function(name, ...args) {
      if (name === "nested-replies:child-created") {
        const event = args[0];
        if (Number(event?.topicId) !== routeId() || !belongsToTopic(event?.post, event?.topicId)) return;
      }
      return original.call(this, name, ...args);
    };
    bus.trigger = replacement;
    return () => {
      if (bus.trigger !== replacement) return;
      if (own) Object.defineProperty(bus, "trigger", own);
      else delete bus.trigger;
    };
  }
  function createControllerIsolation(host) {
    const states = /* @__PURE__ */ new WeakMap();
    const restores = [];
    let disposed2 = false;
    function clearFailure2(state) {
      state.failure?.panel.remove();
      state.failure = null;
    }
    function displayFailure(controller, state) {
      const failure = state.failure;
      if (!failure) return;
      if (failure.page !== Number(controller.page) + 1 || !controller.hasMoreRoots || host.routeId() !== Number(controller.topic?.id)) {
        clearFailure2(state);
        return;
      }
      const view = document.querySelector(".nested-view");
      if (view && failure.panel.parentNode !== view) view.append(failure.panel);
    }
    function pausePaging(controller, state, page2, error) {
      console.warn("[LINUX DO 树形评论] 已暂停自动分页", { topicId: controller.topic.id, page: page2 }, error);
      const panel = document.createElement("div");
      panel.className = "ldr-pagination-error";
      panel.dataset.ldrOwned = "pagination";
      panel.setAttribute("role", "status");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn btn-default";
      retry.textContent = "重新加载";
      const failure = { page: page2, panel, epoch: state.epoch };
      state.failure = failure;
      retry.addEventListener("click", () => {
        sync(controller);
        if (disposed2 || state.failure !== failure || controller.loadingMore || state.pending) return;
        retry.disabled = true;
        clearFailure2(state);
        void controller.loadMoreRoots().then((ok) => {
          if (ok && !disposed2 && state.epoch === failure.epoch) host.onRetry?.(controller);
        });
      });
      panel.append("后续评论加载失败，已暂停自动加载。", retry);
      displayFailure(controller, state);
    }
    function normalizeControllerTrees(controller) {
      let cacheChanged = false;
      for (const [cacheKey, value] of controller.fetchedChildrenCache || []) {
        const [topicId, parent] = String(cacheKey).split(":");
        if (!nodesBelongToTopic(value.childNodes, topicId)) {
          controller.fetchedChildrenCache.delete(cacheKey);
          cacheChanged = true;
        } else if (host.rebuild?.(topicId)) {
          const childNodes = rebuildReplies(value.childNodes, Number(parent));
          if (childNodes !== value.childNodes) {
            controller.fetchedChildrenCache.set(cacheKey, { ...value, childNodes });
            cacheChanged = true;
          }
        }
      }
      if (cacheChanged) host.notify?.(controller, "fetchedChildrenCache");
      if (controller.topic && Array.isArray(controller.rootNodes) && host.rebuild?.(controller.topic.id)) {
        const roots = controller.rootNodes;
        const normalized = roots.map(rebuildBranch);
        if (normalized.some((node, i) => node !== roots[i])) controller.rootNodes = normalized;
      }
    }
    function sync(controller) {
      const state = states.get(controller);
      if (!state || disposed2) return;
      const rebuild = Boolean(controller.topic && host.rebuild?.(controller.topic.id));
      const key = [controller.topic?.id, controller.sort, controller.contextMode, controller.context].join(":");
      if (state.key === key && state.cache === controller.fetchedChildrenCache && state.expansion === controller.expansionState) {
        if (rebuild && !state.rebuilt) {
          state.rebuilt = true;
          normalizeControllerTrees(controller);
        }
        displayFailure(controller, state);
        return;
      }
      clearFailure2(state);
      state.epoch++;
      state.key = key;
      state.cache = controller.fetchedChildrenCache;
      state.expansion = controller.expansionState;
      state.rebuilt = rebuild;
      state.pending = null;
      controller.loadingMore = false;
      for (const [cacheKey, value] of controller.fetchedChildrenCache || []) {
        const [topicId, parent] = String(cacheKey).split(":");
        if (!nodesBelongToTopic(value.childNodes, topicId)) controller.fetchedChildrenCache.delete(cacheKey);
        else if (host.rebuild?.(topicId)) {
          const childNodes = rebuildReplies(value.childNodes, Number(parent));
          if (childNodes !== value.childNodes) controller.fetchedChildrenCache.set(cacheKey, { ...value, childNodes });
        }
      }
      host.notify?.(controller, "fetchedChildrenCache");
      host.notify?.(controller, "expansionState");
      if (rebuild && Array.isArray(controller.rootNodes)) {
        const roots = controller.rootNodes;
        const normalized = roots.map(rebuildBranch);
        if (normalized.some((node, i) => node !== roots[i])) controller.rootNodes = normalized;
      }
    }
    function bind(controller) {
      if (!controller || disposed2) return;
      if (states.has(controller)) {
        sync(controller);
        return;
      }
      const state = { epoch: 0, rebuilt: false };
      states.set(controller, state);
      function replace(name, replacement) {
        const own = Object.getOwnPropertyDescriptor(controller, name);
        Object.defineProperty(controller, name, { configurable: true, writable: true, value: replacement });
        restores.push(() => {
          if (controller[name] !== replacement) return;
          if (own) Object.defineProperty(controller, name, own);
          else delete controller[name];
        });
      }
      if (typeof controller.setProperties === "function") {
        const original = controller.setProperties;
        replace("setProperties", function(...args) {
          const result = original.apply(this, args);
          sync(this);
          return result;
        });
      }
      if (typeof controller.loadMoreRoots === "function") {
        replace(
          "loadMoreRoots",
          function() {
            sync(this);
            if (disposed2 || state.failure || !this.topic || host.routeId() !== Number(this.topic.id)) {
              return Promise.resolve(false);
            }
            if (state.pending) return state.pending.promise;
            if (this.loadingMore || !this.hasMoreRoots) return Promise.resolve(void 0);
            const topic = this.topic;
            const epoch = state.epoch;
            const page2 = Number(this.page ?? 0) + 1;
            const sort = this.effectiveSort || this.sort || "top";
            const task = {};
            const current = () => !disposed2 && state.pending === task && state.epoch === epoch && this.topic === topic && host.routeId() === Number(topic.id) && (this.effectiveSort || this.sort || "top") === sort;
            state.pending = task;
            this.loadingMore = true;
            task.promise = (async () => {
              let timer;
              let request;
              try {
                if (!Number.isSafeInteger(page2) || page2 < 1) throw new Error("评论页码无效");
                const url = "/n/" + encodeURIComponent(topic.slug || "topic") + "/" + topic.id + ".json?" + new URLSearchParams({ page: page2, sort });
                request = host.ajax(url);
                const data = await Promise.race([
                  request,
                  new Promise((_, reject) => {
                    timer = setTimeout(() => {
                      reject(new Error("评论分页超时"));
                      try {
                        request?.abort?.();
                      } catch {
                      }
                    }, 15e3);
                  })
                ]);
                if (!current() || Number(this.page ?? 0) + 1 !== page2) return false;
                const raw = prepareRootPage(data, page2, topic.id);
                const nodes = host.processNodes ? host.processNodes(topic, raw) : raw.map((n) => host.process(topic, n));
                if (!current()) return false;
                const incoming = host.rebuild?.(topic.id) ? nodes.map(rebuildBranch) : nodes;
                this.rootNodes = dedupeRoots([...this.rootNodes, ...incoming]);
                this.page = page2;
                this.hasMoreRoots = Boolean(data.has_more_roots);
                for (const key of ["suggested_topics", "related_topics", "related_messages", "suggested_group_name"]) {
                  if (data[key] !== void 0) topic[key] = data[key];
                }
                return true;
              } catch (error) {
                if (current() && Number(this.page ?? 0) + 1 === page2) pausePaging(this, state, page2, error);
                else if (current()) console.warn("[LINUX DO 树形评论] 分页附加数据更新失败", error);
                return current() && Number(this.page) === page2;
              } finally {
                clearTimeout(timer);
                if (state.pending === task) {
                  state.pending = null;
                  this.loadingMore = false;
                }
              }
            })();
            return task.promise;
          }.bind(controller)
        );
        restores.push(() => {
          clearFailure2(state);
          if (state.pending) {
            state.pending = null;
            controller.loadingMore = false;
          }
        });
        host.notify?.(controller, "loadMoreRoots");
      }
      sync(controller);
    }
    function resume(controller) {
      const state = states.get(controller);
      if (!state || disposed2) return;
      sync(controller);
      clearFailure2(state);
    }
    return {
      bind,
      resume,
      destroy() {
        disposed2 = true;
        restores.reverse().forEach((restore) => restore());
      }
    };
  }

  // src/routing.js
  var VALID_SORTS = /* @__PURE__ */ new Set(["top", "new", "old"]);
  var SORT_LABELS = { top: "热门", new: "最新", old: "最早" };
  function parseReplyPostNumber(segment) {
    if (!/^\d+$/.test(segment || "")) return null;
    const postNumber2 = Number(segment);
    return Number.isSafeInteger(postNumber2) && postNumber2 >= 1 ? postNumber2 : null;
  }
  function parsePath(pathname) {
    const segments = pathname.split("/").filter(Boolean);
    if (segments[0] !== "t") return null;
    if (/^\d+$/.test(segments[1] || "")) {
      return {
        basePath: `/t/${segments[1]}`,
        id: Number(segments[1]),
        slug: "topic",
        postNumber: parseReplyPostNumber(segments[2])
      };
    }
    if (!/^\d+$/.test(segments[2] || "")) return null;
    return {
      basePath: `/t/${segments[1]}/${segments[2]}`,
      id: Number(segments[2]),
      slug: segments[1],
      postNumber: parseReplyPostNumber(segments[3])
    };
  }
  function fullTopicUrl(route, href = location.href) {
    const base = typeof location !== "undefined" ? location.href : href;
    const url = new URL(href, base);
    url.pathname = route.basePath;
    url.searchParams.delete("context");
    url.searchParams.delete("collapse_replies");
    return url.href;
  }
  function formatRouteUrl(href, mode, sort) {
    const url = new URL(href);
    if (mode === "tree") {
      url.searchParams.set("sort", sort);
    } else {
      url.searchParams.delete("sort");
      url.searchParams.delete("context");
      url.searchParams.delete("collapse_replies");
    }
    return `${url.pathname}${url.search}${url.hash}`;
  }
  function shouldPreactivateTopicLink(link, currentRoute, topic, pathname = location.pathname) {
    const topicRow = link.closest?.(".topic-list-item, .latest-topic-list-item");
    if (!topicRow || topicRow.matches?.(".bookmark-list-item")) return false;
    if (/^\/(?:my|u\/[^/]+)\/(?:messages|activity\/bookmarks)(?:\/|$)/.test(pathname)) {
      return false;
    }
    if (currentRoute) {
      return Number(topic?.id) === currentRoute.id && topic?.archetype === "regular";
    }
    return true;
  }

  // src/reader.css
  var reader_default = '#ldr-native-tree-toolbar {\n  align-items: center;\n  background: var(--secondary, #fff);\n  border: 1px solid var(--primary-low, #d7dadc);\n  border-radius: 8px;\n  display: flex;\n  flex-wrap: wrap;\n  gap: .55rem;\n  justify-content: space-between;\n  margin: .75rem 0;\n  padding: .55rem .7rem;\n}\n#ldr-native-tree-toolbar .ldr-toolbar__status {\n  color: var(--primary-medium, #6a6a6b);\n  font-size: .82rem;\n}\n#ldr-native-tree-toolbar .ldr-toolbar__title {\n  color: var(--primary, #1a1a1b);\n  font-size: .88rem;\n  font-weight: 700;\n  margin-right: .35rem;\n}\n#ldr-native-tree-toolbar button {\n  background: var(--primary-very-low, #f6f7f8);\n  border: 1px solid var(--primary-low, #d7dadc);\n  border-radius: 999px;\n  color: var(--primary, #1a1a1b);\n  cursor: pointer;\n  font: inherit;\n  font-size: .8rem;\n  padding: .35rem .68rem;\n}\n#ldr-native-tree-toolbar button:hover {\n  border-color: var(--tertiary, #0088cc);\n  color: var(--tertiary, #0088cc);\n}\n.nested-view__controls-right {\n  align-items: center;\n  display: flex;\n  gap: .5rem;\n}\n.nested-view__controls .ldr-new-replies-btn {\n  margin: 0;\n  white-space: nowrap;\n}\n#ldr-native-tree-loading {\n  align-items: center;\n  color: var(--primary-medium, #6a6a6b);\n  display: flex;\n  gap: .55rem;\n  justify-content: center;\n  min-height: 10rem;\n}\n#ldr-native-tree-loading::before {\n  animation: ldr-loading-spin .8s linear infinite;\n  border: 2px solid var(--primary-low, #d7dadc);\n  border-radius: 50%;\n  border-top-color: var(--tertiary, #0088cc);\n  content: "";\n  height: 1rem;\n  width: 1rem;\n}\n#ldr-native-tree-topic-preview {\n  border-bottom: 1px solid var(--primary-low, #d7dadc);\n  margin: 0 0 .75rem;\n  overflow-wrap: anywhere;\n  padding: .25rem 0 1rem;\n}\n#ldr-native-tree-topic-preview > .cooked {\n  margin: 0;\n}\n.ldr-native-tree-false-empty {\n  display: none !important;\n}\n.nested-view__new-replies.ldr-new-replies-source {\n  display: none;\n}\n.nested-view .cooked .ldr-clamped-content {\n  max-height: var(--ldr-max-height);\n  overflow: hidden;\n  position: relative;\n}\n.nested-view .cooked .ldr-clamped-content::after {\n  background: linear-gradient(transparent, var(--secondary, #fff));\n  bottom: 0;\n  content: "";\n  height: 3rem;\n  left: 0;\n  pointer-events: none;\n  position: absolute;\n  right: 0;\n}\n.nested-view .cooked .ldr-clamped-content.ldr-expanded {\n  max-height: none;\n}\n.nested-view .cooked .ldr-clamped-content.ldr-expanded::after {\n  display: none;\n}\n.nested-view .cooked .ldr-expand-content {\n  background: transparent;\n  border: 0;\n  color: var(--tertiary, #0088cc);\n  cursor: pointer;\n  display: block;\n  font: inherit;\n  font-size: .78rem;\n  margin: .2rem 0 .45rem;\n  padding: .2rem 0;\n}\n.nested-view .cooked img:not(.avatar):not(.emoji) {\n  height: auto;\n  max-width: 100%;\n  object-fit: contain;\n}\n.nested-view .cooked pre {\n  overflow: auto;\n}\n.nested-view .ldr-original-floor-number {\n  color: var(--tertiary, #0088cc);\n  margin-left: .45em;\n  white-space: nowrap;\n}\n.ldr-native-tree-error {\n  background: var(--danger-low, #ffebe6);\n  border: 1px solid var(--danger-medium, #e45735);\n  border-radius: 6px;\n  color: var(--primary, #1a1a1b);\n  margin: .75rem 0;\n  padding: .65rem .8rem;\n}\n.ldr-floor-target-error {\n  align-items: center;\n  color: var(--danger, #c14924);\n  display: flex;\n  font-size: .8rem;\n  gap: .5rem;\n  margin: .35rem 0;\n}\n.ldr-floor-target-error button {\n  background: transparent;\n  border: 0;\n  color: var(--tertiary, #0088cc);\n  cursor: pointer;\n  font: inherit;\n  padding: .2rem;\n}\n.nested-post__article.ldr-floor-target {\n  animation: ldr-floor-target-pulse 2.4s ease-out;\n  outline: 2px solid var(--tertiary, #0088cc);\n  outline-offset: 4px;\n}\n@keyframes ldr-floor-target-pulse {\n  0%, 35% { background: color-mix(in srgb, var(--tertiary, #0088cc) 16%, transparent); }\n  100% { background: transparent; }\n}\n@keyframes ldr-loading-spin {\n  to { transform: rotate(360deg); }\n}\n\n/* 保留网站主题与布局，只约束阅读区域的排版和操作热区。 */\n.nested-view .nested-post__main { min-width: 0; }\n/* 与 main-container 的全局横幅共享 main-outlet 的内容宽度。 */\n#main-outlet .nested-view {\n  width: 100%;\n  max-width: none !important;\n  padding-inline: 0;\n  margin-inline: auto;\n  box-sizing: border-box;\n}\n.ldr-native-tree-error, .ldr-pagination-error { display: flex; flex-wrap: wrap; gap: .6rem; align-items: center; }\n.ldr-pagination-error { padding: 1rem; color: var(--danger, #b22); justify-content: center; align-items: center; }\n.ldr-native-tree-error button { cursor: pointer; min-height: 32px; }\n.nested-view .nested-post__article { scroll-margin-top: 96px; }\n.nested-view .nested-post__content .cooked {\n  line-height: 1.75;\n  overflow-wrap: anywhere;\n}\n.nested-view .cooked p { margin-block: .65em; }\n.nested-view .cooked pre {\n  max-width: 100%;\n  line-height: 1.5;\n  tab-size: 4;\n  overscroll-behavior-x: contain;\n  scroll-margin-top: 96px;\n}\n.nested-view .cooked pre code { overflow-wrap: normal; word-break: normal; }\n.nested-view .cooked pre.ldr-expanded > code { max-height: none; }\n.nested-view .cooked .ldr-expand-content { min-height: 36px; padding-inline: .4em; }\n.nested-view .ldr-original-floor-number { text-decoration: none; font-variant-numeric: tabular-nums; }\n.nested-view .ldr-original-floor-number:hover { text-decoration: underline; }\n#ldr-native-tree-toolbar button:focus-visible,\n.nested-view .ldr-expand-content:focus-visible,\n.nested-view .ldr-original-floor-number:focus-visible {\n  outline: 2px solid var(--tertiary, #0088cc);\n  outline-offset: 3px;\n}\n#ldr-native-tree-toolbar .ldr-resume { margin-inline-start: auto; }\n@media (max-width: 600px) {\n  #ldr-native-tree-toolbar { align-items: stretch; gap: .5rem; }\n  #ldr-native-tree-toolbar > div { flex-basis: 100%; }\n  #ldr-native-tree-toolbar button { min-height: 40px; }\n  .nested-view__controls-right { flex-wrap: wrap; }\n  .nested-view .cooked { font-size: 1rem; }\n}\n@media (prefers-reduced-motion: reduce) {\n  #ldr-native-tree-loading::before,\n  .nested-post__article.ldr-floor-target { animation: none; }\n  .nested-view { scroll-behavior: auto; }\n}\n\n@media screen and (min-width: 925px) {\n  #main-outlet .nested-view-layout.--with-minimap {\n    grid-template-columns: minmax(0, 1fr) 104px !important;\n  }\n  #main-outlet .nested-view-layout > .nested-view { min-width: 0; }\n}\n/* Keep each reply in its parent branch, without accumulating extra indent. */\n#main-outlet .nested-view .nested-post.--depth-5 .nested-post {\n  margin-inline-start: calc(0px - var(--nested-avatar-size, 24px) - var(--nested-column-gap, 8px)) !important;\n}\n/* The floor retry resumes the same paused page. Show one action. */\n.nested-view:has(.ldr-floor-target-error button) .ldr-pagination-error { display: none !important; }\n/* Keep a full-height hit area for the smaller switch. */\n#ldr-native-tree-switch {\n  position: relative;\n  display: inline-flex;\n  align-self: center;\n  flex: 0 0 46px;\n  box-sizing: border-box;\n  width: 46px;\n  height: 40px;\n  margin: 0;\n  margin-inline-start: 6px;\n  padding: 0;\n  border: 0;\n  background: transparent;\n  color: white;\n  cursor: pointer;\n  touch-action: manipulation;\n}\n#ldr-native-tree-switch.ldr-outside { margin-inline-end: -52px; }\n#ldr-native-tree-switch.ldr-floating {\n  position: fixed;\n  inset-block-start: calc(var(--header-offset, 52px) + 4px);\n  inset-inline-end: 12px;\n  z-index: 999;\n}\n#ldr-native-tree-switch::before, #ldr-native-tree-switch::after {\n  content: "";\n  position: absolute;\n  border-radius: 999px;\n}\n#ldr-native-tree-switch::before {\n  inset: 7px 0;\n  background: #687581;\n  box-shadow: inset 0 0 0 1px #0001;\n}\n#ldr-native-tree-switch[aria-checked="true"]::before { background: #168454; }\n#ldr-native-tree-switch::after {\n  top: 10px;\n  left: 3px;\n  width: 20px;\n  height: 20px;\n  background: #fff;\n  box-shadow: 0 1px 3px #0003;\n}\n#ldr-native-tree-switch[aria-checked="true"]::after { transform: translateX(20px); }\n#ldr-native-tree-switch svg {\n  position: absolute;\n  top: 12px;\n  left: 25px;\n  width: 16px;\n  height: 16px;\n  pointer-events: none;\n}\n#ldr-native-tree-switch[aria-checked="true"] svg { left: 5px; }\n#ldr-native-tree-switch:hover::before { filter: brightness(1.1); }\n#ldr-native-tree-switch:focus-visible { outline: none; }\n#ldr-native-tree-switch:focus-visible::before {\n  outline: 2px solid var(--tertiary, #0088cc);\n  outline-offset: 3px;\n}\n@media (prefers-reduced-motion: no-preference) {\n  #ldr-native-tree-switch::after { transition: transform .15s ease; }\n  #ldr-native-tree-switch::before { transition: background-color .15s ease; }\n}\n@media (forced-colors: active) {\n  #ldr-native-tree-switch::before { border: 1px solid ButtonText; }\n  #ldr-native-tree-switch::after { background: ButtonText; }\n}\n';

  // src/main.js
  var localStore = safeStorage("localStorage");
  var sessionStore = safeStorage("sessionStorage");
  var page = typeof unsafeWindow === "undefined" ? window : unsafeWindow;
  page[/* @__PURE__ */ Symbol.for("ldr-native-tree:runtime")]?.destroy?.();
  var PREFIX = "ldr-native-tree";
  var MODE_KEY = `${PREFIX}:mode`;
  var SORT_KEY = `${PREFIX}:sort`;
  var STYLE_ID = `${PREFIX}-style`;
  var TOOLBAR_ID = `${PREFIX}-toolbar`;
  var NESTED_LOADING_ID = `${PREFIX}-loading`;
  var TOPIC_PREVIEW_ID = `${PREFIX}-topic-preview`;
  var TOPIC_COOKED_SELECTOR = '.post-stream #post_1 .cooked, .post-stream [data-post-number="1"] .cooked';
  var NESTED_TOPIC_COOKED_SELECTOR = [
    ".topic-post .cooked",
    "#post_1 .cooked",
    '[data-post-number="1"] .cooked',
    '.cooked[data-post-number="1"]'
  ].join(", ");
  var FALSE_EMPTY_CLASS = `${PREFIX}-false-empty`;
  var TARGET_KEY_PREFIX = `${PREFIX}:target:`;
  var TARGET_TTL_MS = 5 * 60 * 1e3;
  var INITIALIZATION_TIMEOUT_MS = 8e3;
  var TOPIC_PREVIEW_WAIT_MS = 1e3;
  var SORT_SYNC_TIMEOUT_MS = 12e3;
  var RETRY_DELAY_MS = 100;
  var NESTED_ROUTE_PATCH = /* @__PURE__ */ Symbol.for(`${PREFIX}:nested-route-patch`);
  var NESTED_POST_COLLAPSE_PATCH = /* @__PURE__ */ Symbol.for(`${PREFIX}:nested-post-collapse-patch`);
  var NAVIGATION_STATE = /* @__PURE__ */ Symbol.for(`${PREFIX}:navigation-state`);
  var JUMP_PATCH = /* @__PURE__ */ Symbol.for(`${PREFIX}:jump-patch`);
  var HISTORY_PATCH = /* @__PURE__ */ Symbol.for(`${PREFIX}:history-patch`);
  var TREE_FAILURE_MESSAGE = "树形评论暂时无法加载，请刷新重试或使用原始视图。";
  var navigationState = page[NAVIGATION_STATE] ||= {
    pendingTopicId: null,
    pendingToken: 0,
    preactivatedTopicId: null
  };
  var scheduled = false;
  var disposed = false;
  var restorePatches = [];
  var isolatedPrototypes = /* @__PURE__ */ new WeakSet();
  var isolatedBuses = /* @__PURE__ */ new WeakSet();
  function getEmberNotify() {
    try {
      return page.require?.("@ember/object")?.notifyPropertyChange;
    } catch {
      return null;
    }
  }
  var controllerIsolation = createControllerIsolation({
    routeId: () => parseTopicPath()?.id,
    rebuild: rebuildingTopic,
    notify: (target, key) => getEmberNotify()?.(target, key),
    ajax: (url) => page.require("discourse/lib/ajax").ajax(url),
    onRetry: () => {
      floorNavigation.resetFailure();
      scheduleReconcile();
    },
    processNodes: (topic, raw) => {
      const store = discourseContext().discourseUrl.container.lookup("service:store");
      const process = page.require("discourse/lib/process-node").default;
      return raw.map((node) => process(store, topic, node));
    }
  });
  var routeInProgress = false;
  var lastLocation = location.href;
  var lastTopicId = null;
  var failureTimer = null;
  var failedTopicId = null;
  var contextRetryTimer = null;
  var contextWaitStartedAt = 0;
  var contextWaitTopicId = null;
  var mutationObserver = null;
  var mutationObserverRoot = null;
  var topicPreview = null;
  var topicPreviewTopicId = null;
  var topicPreviewWaitStartedAt = 0;
  var topicPreviewWaitTopicId = null;
  var topicPreviewWaitTimer = null;
  var normalizing = null;
  function stopNormalizing() {
    if (normalizing) clearTimeout(normalizing.timer);
    normalizing = null;
  }
  var nestedReadyTopicId = null;
  var nestedReadySort = null;
  var nestedReadyStartedAt = 0;
  var nestedReadyTimer = null;
  var cachedMode = null;
  var cachedSort = null;
  var cachedPathname = null;
  var cachedRoute = null;
  var lastSearch = null;
  var params = null;
  function searchParams() {
    if (location.search !== lastSearch) {
      lastSearch = location.search;
      params = new URLSearchParams(lastSearch);
    }
    return params;
  }
  function resetPreferences(event) {
    if (!event?.key || event.key === MODE_KEY) cachedMode = null;
    if (!event?.key || event.key === SORT_KEY) cachedSort = null;
  }
  function keyboardNavigation(event) {
    if (notice && event.isTrusted && ["#", "Enter", "Escape"].includes(event.key)) releaseNotice();
  }
  var capturedFloorLocation = null;
  var notice = null;
  var locatingTarget = null;
  function protectsNotice(id) {
    return notice?.id === id && Date.now() < notice.until;
  }
  function releaseNotice() {
    if (notice && !notice.done) clearFloorTarget(notice.id, notice.postNumber);
    notice = null;
  }
  function rememberNotice(route) {
    releaseNotice();
    notice = { id: route.id, postNumber: route.postNumber, until: Date.now() + TARGET_TTL_MS };
    requestFloorTarget(route);
  }
  function finishNotice(number) {
    if (notice && notice.postNumber === number && notice.id === parseTopicPath()?.id) {
      notice.done = true;
      notice.until = Date.now() + 2e3;
    }
  }
  var rootNodeSnapshots = /* @__PURE__ */ new WeakMap();
  var resumeOffset = null;
  var reading = createReadingSession({
    context: () => {
      const route = parseTopicPath();
      const { discourseUrl } = discourseContext();
      let account = "anonymous";
      try {
        account = discourseUrl?.container.lookup("service:current-user")?.username || account;
      } catch {
      }
      return route ? { topicId: route.id, account, sort: currentSort() } : null;
    },
    resume: (saved) => {
      const route = parseTopicPath();
      if (!route) return;
      requestFloorTarget({ ...route, postNumber: saved.postNumber }, saved.offset);
      if (saved.sort !== currentSort()) {
        const { discourseUrl } = discourseContext();
        routeWithinDiscourse(discourseUrl, route.basePath + "?sort=" + saved.sort);
      }
    },
    interrupt: () => {
      releaseNotice();
      const task = floorNavigation.current;
      if (task) {
        clearFloorTarget(task.topicId, task.target);
        floorNavigation.cancel();
      }
    }
  });
  var branchViews = createBranchViews();
  var presentation = createPresentation({
    recover(el) {
      const topicId = parseTopicPath()?.id;
      const controller = getNestedController(discourseContext().discourseUrl);
      if (!topicId || preferredMode() !== "tree" || Number(controller?.topic?.id) !== topicId) return false;
      const sort = VALID_SORTS.has(controller.effectiveSort) ? controller.effectiveSort : VALID_SORTS.has(controller.sort) ? controller.sort : currentSort();
      return branchViews.refresh({ controller, topicId, sort }, el, getEmberNotify());
    },
    onArticle: (article) => reading.register(article),
    onRemove: (root) => reading.remove(root),
    topicUrl: (number) => (parseTopicPath()?.basePath || "/t/topic") + "/" + number + "?sort=" + currentSort()
  });
  var floorNavigation = createFloorNavigation({
    page,
    views: branchViews,
    notify: (view, key) => getEmberNotify()?.(view, key),
    deepReplies: canExtendReplies,
    pending: pendingFloorTarget,
    clearTarget: clearFloorTarget,
    route: parseTopicPath,
    mode: preferredMode,
    sort: currentSort,
    controller: getNestedController,
    context: discourseContext,
    navigate: routeWithinDiscourse,
    inContext: (task) => searchParams().has("context") && parseTopicPath()?.postNumber === task.target && task.controller.contextMode && !!document.querySelector(".nested-view.nested-context-view"),
    onError: (postNumber2, key, retryable) => {
      if (locatingTarget !== null) {
        locatingTarget = null;
        refreshToolbarStatus();
      }
      showFloorTargetFailure(postNumber2, key, retryable);
    },
    onClearError: clearFloorTargetFailure,
    onStart: (target) => {
      clearFloorTargetFailure();
      locatingTarget = target > 1 ? target : null;
      refreshToolbarStatus();
    },
    onSettled: () => {
      if (locatingTarget !== null) {
        locatingTarget = null;
        refreshToolbarStatus();
      }
    },
    align: (element) => reading.align(element, resumeOffset ?? 96),
    onSuccess: (number) => {
      finishNotice(number);
      resumeOffset = null;
      if (locatingTarget !== null) {
        locatingTarget = null;
        refreshToolbarStatus();
      }
    }
  });
  function parseTopicPath(pathname = location.pathname) {
    if (pathname !== location.pathname) return parsePath(pathname);
    if (cachedPathname !== pathname) {
      cachedPathname = pathname;
      cachedRoute = parsePath(pathname);
    }
    return cachedRoute;
  }
  function handleTopicNavigation(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    const link = event.target?.closest?.("a[href]");
    if (!link || event.target?.closest?.("button,input,select,textarea,label,summary,[role=button],[contenteditable=true]")) {
      return;
    }
    if (!link || link.hasAttribute("download") || link.target && link.target !== "_self") {
      return;
    }
    let destination;
    try {
      destination = new URL(link.href, location.href);
    } catch {
      return;
    }
    if (destination.hash) return;
    if (destination.origin !== location.origin) return;
    const currentRoute = parseTopicPath();
    const destinationRoute = parseTopicPath(destination.pathname);
    if (!destinationRoute) return;
    if (preferredMode() !== "tree") return;
    const { discourseUrl, topic } = discourseContext();
    releaseNotice();
    if (destinationRoute.postNumber && !destination.searchParams.has("context") && link.closest(".notification, .notifications, [data-notification-id]")) {
      rememberNotice(destinationRoute);
      return;
    }
    if (destination.searchParams.has("context")) {
      clearFloorTarget(destinationRoute.id);
      invalidateFocusTask();
      return;
    }
    if (destinationRoute.id === currentRoute?.id) {
      const controller = getNestedController(discourseUrl);
      if (destinationRoute.postNumber && !destination.hash && Number(topic?.id) === currentRoute.id && topic?.archetype === "regular" && Number(controller?.topic?.id) === currentRoute.id && document.querySelector(".nested-view")) {
        requestFloorTarget(destinationRoute);
        const destinationSort = destination.searchParams.get("sort");
        if (currentRoute.postNumber || searchParams().has("context") || VALID_SORTS.has(destinationSort) && destinationSort !== currentSort()) {
          const normalized = new URL(fullTopicUrl(destinationRoute, destination.href));
          normalized.searchParams.set("sort", VALID_SORTS.has(destinationSort) ? destinationSort : currentSort());
          routeWithinDiscourse(discourseUrl, normalized.href);
        }
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    installNestedPostCollapsePatch();
    clearPendingTopicNavigation();
    const canPreactivate = shouldPreactivateTopicLink(link, currentRoute, topic);
    if (canPreactivate) {
      queuePendingTopicNavigation(destinationRoute.id);
    }
    installNestedRouteHooks(discourseUrl);
    if (!destinationRoute.postNumber) return;
    if (!canPreactivate) return;
    saveFloorTarget(destinationRoute);
    if (!routeWithinDiscourse(discourseUrl, fullTopicUrl(destinationRoute, destination.href))) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function clearPendingTopicNavigation() {
    navigationState.pendingTopicId = null;
    navigationState.pendingToken = Number(navigationState.pendingToken || 0) + 1;
  }
  function queuePendingTopicNavigation(topicId) {
    navigationState.pendingTopicId = topicId;
    const token = navigationState.pendingToken;
    window.setTimeout(() => {
      if (navigationState.pendingToken === token) {
        navigationState.pendingTopicId = null;
      }
    }, INITIALIZATION_TIMEOUT_MS);
  }
  function requestFloorTarget(route, offset = null) {
    resumeOffset = offset;
    invalidateFocusTask();
    floorNavigation.resetFailure();
    clearFloorTargetFailure();
    capturedFloorLocation = location.href;
    saveFloorTarget(route);
    scheduleReconcile();
  }
  function installJumpHook(discourseUrl) {
    if (!discourseUrl || discourseUrl[JUMP_PATCH]) return;
    const original = discourseUrl.jumpToPost;
    if (typeof original !== "function") return;
    try {
      discourseUrl.jumpToPost = function(number, options) {
        const route = parseTopicPath();
        const { topic } = discourseContext();
        const postNumber2 = parseReplyPostNumber(String(number));
        if (preferredMode() === "tree" && route && postNumber2 && Number(topic?.id) === route.id && topic?.archetype === "regular" && !options?.anchor && document.querySelector(".nested-view")) {
          if (protectsNotice(route.id) || notice && !notice.done && Date.now() < notice.until) return;
          requestFloorTarget({ ...route, postNumber: postNumber2 });
          if (route.postNumber || searchParams().has("context")) {
            routeWithinDiscourse(this, fullTopicUrl(route));
          }
          return;
        }
        return original.apply(this, arguments);
      };
      discourseUrl[JUMP_PATCH] = true;
      const wrapped = discourseUrl.jumpToPost;
      restorePatches.push(() => {
        if (discourseUrl.jumpToPost === wrapped) discourseUrl.jumpToPost = original;
        delete discourseUrl[JUMP_PATCH];
      });
    } catch {
    }
  }
  function installHistoryHooks() {
    for (const name of ["pushState", "replaceState"]) {
      const original = page.history[name];
      if (original[HISTORY_PATCH]) continue;
      const wrapped = function(...args) {
        const result = original.apply(this, args);
        scheduleReconcile();
        return result;
      };
      wrapped[HISTORY_PATCH] = true;
      try {
        page.history[name] = wrapped;
        restorePatches.push(() => {
          if (page.history[name] === wrapped) page.history[name] = original;
        });
      } catch {
      }
    }
  }
  function targetKey(topicId) {
    return `${TARGET_KEY_PREFIX}${topicId}`;
  }
  function saveFloorTarget(route) {
    if (!route?.postNumber) return;
    if (protectsNotice(route.id) && (notice.done || notice.postNumber !== route.postNumber)) return;
    sessionStore.setItem(
      targetKey(route.id),
      JSON.stringify({
        postNumber: route.postNumber,
        savedAt: Date.now()
      })
    );
  }
  function pendingFloorTarget(route) {
    try {
      const raw = sessionStore.getItem(targetKey(route.id));
      if (!raw) return null;
      const value = JSON.parse(raw);
      if (!Number.isInteger(value?.postNumber) || value.postNumber < 1 || !Number.isFinite(value.savedAt) || Date.now() - value.savedAt > TARGET_TTL_MS) {
        sessionStore.removeItem(targetKey(route.id));
        return null;
      }
      return value.postNumber;
    } catch {
      sessionStore.removeItem(targetKey(route.id));
      return null;
    }
  }
  function clearFloorTarget(topicId, expectedPostNumber = null) {
    if (expectedPostNumber !== null && pendingFloorTarget({ id: topicId }) !== expectedPostNumber) {
      return false;
    }
    sessionStore.removeItem(targetKey(topicId));
    return true;
  }
  function captureFloorTarget(route = parseTopicPath()) {
    if (capturedFloorLocation === location.href) return false;
    capturedFloorLocation = location.href;
    if (location.hash) return false;
    if (searchParams().has("context")) {
      const active = floorNavigation.current;
      if (active?.openingContext && active.topicId === route?.id && active.target === route?.postNumber) return false;
      if (route) clearFloorTarget(route.id);
      if (floorNavigation.current) invalidateFocusTask();
      return false;
    }
    if (!route?.postNumber || preferredMode() !== "tree") return false;
    saveFloorTarget(route);
    return true;
  }
  function routeWithinDiscourse(discourseUrl, href, onFailure) {
    if (typeof discourseUrl?.routeTo !== "function") return false;
    try {
      const destination = new URL(href, location.href);
      const transition = discourseUrl.routeTo(destination.pathname + destination.search + destination.hash);
      if (transition?.then) Promise.resolve(transition).catch(() => {
        if (!disposed) onFailure?.();
      });
      return transition !== false;
    } catch {
      return false;
    }
  }
  function collapseNestedPostReplies(component) {
    if (!component?.hasReplies || !component.expanded) return false;
    component.expanded = false;
    component.collapsed = false;
    component.lineHighlighted = false;
    component.args.expansionState?.set(component.args.post.post_number, {
      expanded: false,
      collapsed: false
    });
    return true;
  }
  function wrappedActionDescriptor(descriptor, intercept) {
    if (typeof descriptor?.get === "function") {
      const handlers = /* @__PURE__ */ new WeakMap();
      return {
        configurable: descriptor.configurable,
        enumerable: descriptor.enumerable,
        get() {
          let handler = handlers.get(this);
          if (!handler) {
            const original = descriptor.get.call(this);
            handler = (...args) => intercept(this, original, args);
            handlers.set(this, handler);
          }
          return handler;
        }
      };
    }
    if (typeof descriptor?.value === "function") {
      return {
        ...descriptor,
        value(...args) {
          const original = (...originalArgs) => descriptor.value.apply(this, originalArgs);
          return intercept(this, original, args);
        }
      };
    }
    return null;
  }
  var depthGetter = null;
  var cloakGetter = null;
  var childRebuildReady = false;
  function rebuildingTopic(topicId) {
    return childRebuildReady && Number(topicId) === parseTopicPath()?.id && preferredMode() === "tree";
  }
  function canExtendReplies(settings) {
    return Boolean(depthGetter && (!settings?.nested_replies_cap_nesting_depth || childRebuildReady));
  }
  function installDepthPatch() {
    if (preferredMode() !== "tree") return;
    try {
      const proto = page.require?.("discourse/components/nested/post")?.default?.prototype;
      if (!proto) return;
      const descriptor = Object.getOwnPropertyDescriptor(proto, "atMaxDepth");
      if (descriptor?.configurable && descriptor.get && descriptor.get !== depthGetter) {
        const get = function() {
          if (this.args?.topic?.id != null && Number(this.args.topic.id) === parseTopicPath()?.id && preferredMode() === "tree" && Number.isInteger(this.args.depth) && canExtendReplies(this.siteSettings)) {
            return false;
          }
          return descriptor.get.call(this);
        };
        Object.defineProperty(proto, "atMaxDepth", { ...descriptor, get });
        depthGetter = get;
        restorePatches.push(() => {
          if (Object.getOwnPropertyDescriptor(proto, "atMaxDepth")?.get === get) {
            Object.defineProperty(proto, "atMaxDepth", descriptor);
          }
          depthGetter = null;
        });
      }
      const cloak = Object.getOwnPropertyDescriptor(proto, "isCloakable");
      if (cloak?.configurable && cloak.get && cloak.get !== cloakGetter) {
        const canCloak = function() {
          branchViews.remember(this, "post", Number(this.args?.post?.post_number));
          return cloak.get.call(this);
        };
        Object.defineProperty(proto, "isCloakable", { ...cloak, get: canCloak });
        cloakGetter = canCloak;
        restorePatches.push(() => {
          if (Object.getOwnPropertyDescriptor(proto, "isCloakable")?.get === canCloak) {
            Object.defineProperty(proto, "isCloakable", cloak);
          }
          cloakGetter = null;
        });
      }
    } catch {
    }
  }
  function installNestedPostCollapsePatch() {
    installDepthPatch();
    if (preferredMode() !== "tree") return false;
    let NestedPost;
    try {
      NestedPost = page.require?.("discourse/components/nested/post")?.default;
    } catch {
      return false;
    }
    const prototype = NestedPost?.prototype;
    if (!prototype) return false;
    if (prototype[NESTED_POST_COLLAPSE_PATCH]) return true;
    const depthLineDescriptor = Object.getOwnPropertyDescriptor(prototype, "handleDepthLine");
    const toggleDescriptor = Object.getOwnPropertyDescriptor(prototype, "toggleExpanded");
    const wrappedDepthLine = wrappedActionDescriptor(depthLineDescriptor, (component, original, args) => {
      if (!component.site?.mobileView && collapseNestedPostReplies(component)) {
        return;
      }
      return original(...args);
    });
    const wrappedToggle = wrappedActionDescriptor(toggleDescriptor, (component, original, args) => {
      const target = args[0]?.currentTarget;
      const clickedParentLine = target?.classList?.contains("nested-post__parent-line-btn");
      if (clickedParentLine && !component.site?.mobileView && collapseNestedPostReplies(component)) {
        return;
      }
      return original(...args);
    });
    if (!wrappedDepthLine || !wrappedToggle) return false;
    try {
      Object.defineProperty(prototype, "handleDepthLine", wrappedDepthLine);
      Object.defineProperty(prototype, "toggleExpanded", wrappedToggle);
      Object.defineProperty(prototype, NESTED_POST_COLLAPSE_PATCH, {
        configurable: true,
        value: true
      });
      restorePatches.push(() => {
        if (Object.getOwnPropertyDescriptor(prototype, "handleDepthLine")?.get === wrappedDepthLine.get && Object.getOwnPropertyDescriptor(prototype, "handleDepthLine")?.value === wrappedDepthLine.value) {
          Object.defineProperty(prototype, "handleDepthLine", depthLineDescriptor);
        }
        if (Object.getOwnPropertyDescriptor(prototype, "toggleExpanded")?.get === wrappedToggle.get && Object.getOwnPropertyDescriptor(prototype, "toggleExpanded")?.value === wrappedToggle.value) {
          Object.defineProperty(prototype, "toggleExpanded", toggleDescriptor);
        }
        delete prototype[NESTED_POST_COLLAPSE_PATCH];
      });
      return true;
    } catch {
      try {
        Object.defineProperty(prototype, "handleDepthLine", depthLineDescriptor);
        Object.defineProperty(prototype, "toggleExpanded", toggleDescriptor);
      } catch {
      }
      return false;
    }
  }
  function installNestedRouteHooks(discourseUrl) {
    const container = discourseUrl?.container;
    if (!container?.lookup) return false;
    let installed = false;
    for (const routeName of ["route:topic.from-params", "route:topic.from-params-near"]) {
      let topicRoute;
      try {
        topicRoute = container.lookup(routeName);
      } catch {
        continue;
      }
      if (!topicRoute || typeof topicRoute.model !== "function") continue;
      if (topicRoute[NESTED_ROUTE_PATCH]) {
        installed = true;
        continue;
      }
      const originalModel = topicRoute.model;
      try {
        topicRoute.model = function(params2, transition) {
          let topic;
          let activated = false;
          let token;
          const rollback = () => {
            if (disposed || !activated || navigationState.pendingToken !== token || navigationState.preactivatedTopicId !== Number(topic?.id)) {
              return;
            }
            navigationState.preactivatedTopicId = null;
            routeInProgress = false;
            try {
              topic.set?.("is_nested_view", false);
            } catch {
            }
            scheduleReconcile();
          };
          try {
            topic = this.modelFor?.("topic");
            const topicId = Number(topic?.id);
            const shouldPreactivate = navigationState.pendingTopicId === topicId;
            if (shouldPreactivate) {
              navigationState.pendingTopicId = null;
            }
            if (shouldPreactivate && preferredMode() === "tree" && (!topic?.archetype || topic.archetype === "regular") && typeof topic?.set === "function") {
              token = navigationState.pendingToken;
              activated = true;
              topic.set("is_nested_view", true);
              navigationState.preactivatedTopicId = topicId;
              routeInProgress = true;
              const queryParams = transition?.to?.queryParams;
              if (queryParams && !VALID_SORTS.has(queryParams.sort)) {
                try {
                  queryParams.sort = preferredSort();
                } catch {
                }
              }
            }
            const result = originalModel.call(this, params2, transition);
            if (activated && result?.then) Promise.resolve(result).catch(rollback);
            return result;
          } catch (error) {
            rollback();
            throw error;
          }
        };
        topicRoute[NESTED_ROUTE_PATCH] = true;
        const wrapped = topicRoute.model;
        restorePatches.push(() => {
          if (topicRoute.model === wrapped) topicRoute.model = originalModel;
          delete topicRoute[NESTED_ROUTE_PATCH];
        });
        installed = true;
      } catch {
      }
    }
    return installed;
  }
  function normalizeRegularFloorUrl(route, discourseUrl) {
    if (!route?.postNumber || preferredMode() !== "tree") return false;
    if (location.hash || searchParams().has("context")) return false;
    if (normalizing?.href === location.href) return !normalizing.failed;
    stopNormalizing();
    const attempt = normalizing = { href: location.href, failed: false };
    const fallback = () => {
      if (disposed || normalizing !== attempt || location.href !== attempt.href) return;
      attempt.failed = true;
      scheduleReconcile();
    };
    if (!pendingFloorTarget(route)) saveFloorTarget(route);
    if (!routeWithinDiscourse(discourseUrl, fullTopicUrl(route), fallback)) {
      attempt.failed = true;
      return false;
    }
    attempt.timer = setTimeout(fallback, 1800);
    return true;
  }
  function preferredMode() {
    return cachedMode ??= localStore.getItem(MODE_KEY) === "native" ? "native" : "tree";
  }
  function preferredSort() {
    if (cachedSort == null) {
      const stored = localStore.getItem(SORT_KEY);
      cachedSort = VALID_SORTS.has(stored) ? stored : "top";
    }
    return cachedSort;
  }
  function currentSort() {
    const fromUrl = searchParams().get("sort");
    return VALID_SORTS.has(fromUrl) ? fromUrl : preferredSort();
  }
  function routeUrl(mode) {
    return formatRouteUrl(location.href, mode, currentSort());
  }
  function discourseContext() {
    let discourseUrl;
    try {
      discourseUrl = page.require?.("discourse/lib/url")?.default;
    } catch {
      return {};
    }
    let topicController;
    try {
      topicController = discourseUrl?.container?.lookup("controller:topic");
    } catch {
    }
    return { discourseUrl, topicController, topic: topicController?.model };
  }
  function getNestedController(discourseUrl) {
    try {
      return discourseUrl?.container?.lookup("controller:nested") || null;
    } catch {
      return null;
    }
  }
  function modelValue(model, ...keys) {
    for (const key of keys) {
      const direct = model?.[key];
      if (direct !== void 0 && direct !== null) return direct;
      try {
        const value = model?.get?.(key);
        if (value !== void 0 && value !== null) return value;
      } catch {
      }
    }
    return null;
  }
  function topicHasReplies(topic) {
    let known = false;
    const replyValue = modelValue(topic, "reply_count", "replyCount");
    if (replyValue !== null) {
      const replyCount = Number(replyValue);
      if (Number.isFinite(replyCount)) {
        known = true;
        if (replyCount > 0) return true;
      }
    }
    const postsValue = modelValue(topic, "posts_count", "postsCount");
    if (postsValue !== null) {
      const postsCount = Number(postsValue);
      if (Number.isFinite(postsCount)) {
        known = true;
        if (postsCount > 1) return true;
      }
    }
    return known ? false : null;
  }
  function clearNestedReadyTimer() {
    clearTimeout(nestedReadyTimer);
    nestedReadyTimer = null;
  }
  function resetNestedReadiness() {
    clearNestedReadyTimer();
    nestedReadyTopicId = null;
    nestedReadySort = null;
    nestedReadyStartedAt = 0;
  }
  function nestedViewIsReady(route, topic, nestedView, nestedController) {
    if (!route || !nestedView) return false;
    const expectedSort = currentSort();
    if (nestedReadyTopicId !== route.id || nestedReadySort !== expectedSort) {
      resetNestedReadiness();
      nestedReadyTopicId = route.id;
      nestedReadySort = expectedSort;
      nestedReadyStartedAt = Date.now();
    }
    const scheduleCheck = () => {
      if (nestedReadyTimer) return;
      nestedReadyTimer = window.setTimeout(() => {
        nestedReadyTimer = null;
        scheduleReconcile();
      }, 250);
    };
    if (Number(modelValue(topic, "id")) !== route.id || !nestedController || Number(modelValue(nestedController.topic, "id")) !== route.id) {
      scheduleCheck();
      return false;
    }
    const elapsed = Date.now() - nestedReadyStartedAt;
    const sortWaitTimedOut = elapsed >= SORT_SYNC_TIMEOUT_MS;
    const controllerSort = modelValue(nestedController, "sort", "sortOrder", "sort_order");
    if (!sortWaitTimedOut && VALID_SORTS.has(controllerSort) && controllerSort !== expectedSort) {
      scheduleCheck();
      return false;
    }
    const roots = nestedController.rootNodes;
    const hasRoots = Number(roots?.length) > 0;
    const hasRenderedPosts = Boolean(nestedView.querySelector?.(".nested-post__article"));
    const hasReplies = topicHasReplies(topic);
    const busy = nestedController.loading || nestedController.isLoading || nestedController.loadingMore;
    const empty = !hasRoots && !busy && Array.isArray(roots) && !nestedController.hasMoreRoots && (hasReplies === false || elapsed >= 600 && (nestedController.hasMoreRoots === false || !!nestedView.querySelector(".nested-view__empty, .nested-view__no-replies")));
    if (hasRoots && (hasRenderedPosts || pendingFloorTarget(route) && nestedView.querySelector(".nested-post--cloaked[data-cloaked-post-number]")) || nestedController.contextMode && hasRenderedPosts || empty) {
      clearNestedReadyTimer();
      return true;
    }
    if (elapsed >= SORT_SYNC_TIMEOUT_MS) {
      clearNestedReadyTimer();
      setNestedLoadingState(nestedView, false);
      showFailure("评论加载较慢，可刷新重试或切换原始视图。");
      return false;
    }
    scheduleCheck();
    return false;
  }
  var loadingView = null;
  var hiddenEmpty = /* @__PURE__ */ new Set();
  function setNestedLoadingState(nestedView, loading) {
    if (loadingView && (loadingView !== nestedView || !loading)) {
      document.getElementById(NESTED_LOADING_ID)?.remove();
      loadingView.removeAttribute("aria-busy");
      for (const el of hiddenEmpty) el.classList.remove(FALSE_EMPTY_CLASS);
      hiddenEmpty.clear();
      loadingView = null;
    }
    if (!loading || !nestedView) return;
    loadingView = nestedView;
    nestedView.setAttribute("aria-busy", "true");
    const existing = document.getElementById(NESTED_LOADING_ID);
    const visit = (el) => {
      if (el.matches(".cooked, .nested-post, [data-ldr-owned], .nested-view__controls, .nested-view__title")) return;
      if (el.firstElementChild) {
        for (const child of el.children) visit(child);
      } else if (el.matches("div,p,span") && /^(暂无回复。?|No replies yet\.?)$/i.test(el.textContent.trim())) {
        el.classList.add(FALSE_EMPTY_CLASS);
        hiddenEmpty.add(el);
      }
    };
    for (const child of nestedView.children) visit(child);
    const status = existing || document.createElement("div");
    if (!existing) {
      status.id = NESTED_LOADING_ID;
      status.dataset.ldrOwned = "loading";
      status.setAttribute("role", "status");
      status.textContent = "评论加载中…";
    }
    const controls = nestedView.querySelector(".nested-view__controls");
    if (controls) {
      if (status.previousElementSibling !== controls) controls.after(status);
    } else if (status.parentElement !== nestedView) {
      nestedView.prepend(status);
    }
  }
  function removeTopicPreview() {
    topicPreview?.remove();
    topicPreview = null;
    topicPreviewTopicId = null;
  }
  function clearTopicPreviewWait() {
    clearTimeout(topicPreviewWaitTimer);
    topicPreviewWaitTimer = null;
    topicPreviewWaitStartedAt = 0;
    topicPreviewWaitTopicId = null;
  }
  function resetTopicPreview() {
    clearTopicPreviewWait();
    removeTopicPreview();
  }
  function captureTopicPreview(route) {
    const cooked = document.querySelector(TOPIC_COOKED_SELECTOR);
    const number = cooked?.closest("[data-post-number]")?.dataset.postNumber;
    if (!route || !cooked || number && number !== "1") return false;
    const content = cooked.cloneNode(true);
    content.removeAttribute?.("id");
    content.querySelectorAll?.("[id]").forEach((node) => node.removeAttribute("id"));
    const preview = document.createElement("div");
    preview.id = TOPIC_PREVIEW_ID;
    preview.dataset.ldrOwned = "preview";
    preview.dataset.topicId = String(route.id);
    preview.append(content);
    resetTopicPreview();
    topicPreview = preview;
    topicPreviewTopicId = route.id;
    return true;
  }
  function topicPreviewSourceIsReady(route) {
    if (document.querySelector(TOPIC_COOKED_SELECTOR)) {
      clearTopicPreviewWait();
      return true;
    }
    if (pendingFloorTarget(route) && document.querySelector(".post-stream .topic-post .cooked")) {
      clearTopicPreviewWait();
      return true;
    }
    if (topicPreviewWaitTopicId !== route.id) {
      clearTopicPreviewWait();
      topicPreviewWaitTopicId = route.id;
      topicPreviewWaitStartedAt = Date.now();
    }
    const elapsed = Date.now() - topicPreviewWaitStartedAt;
    if (elapsed >= TOPIC_PREVIEW_WAIT_MS) {
      clearTopicPreviewWait();
      return true;
    }
    if (!topicPreviewWaitTimer) {
      topicPreviewWaitTimer = window.setTimeout(() => {
        topicPreviewWaitTimer = null;
        scheduleReconcile();
      }, Math.min(RETRY_DELAY_MS, TOPIC_PREVIEW_WAIT_MS - elapsed));
    }
    return false;
  }
  function placeTopicPreview(route, nestedView) {
    if (!nestedView || topicPreviewTopicId !== route?.id || !topicPreview) {
      return false;
    }
    if (nestedView.querySelector(NESTED_TOPIC_COOKED_SELECTOR)) {
      resetTopicPreview();
      return false;
    }
    if (nestedView.firstElementChild !== topicPreview) {
      nestedView.prepend(topicPreview);
    }
    return true;
  }
  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return true;
    if (!document.head) return false;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = reader_default;
    document.head.append(style);
    return true;
  }
  var headerSwitch = null;
  var headerWatch = null;
  var headerResize = null;
  function removeHeaderSwitch() {
    headerWatch?.disconnect();
    headerResize?.disconnect();
    headerWatch = headerResize = null;
    headerSwitch?.remove();
    headerSwitch = null;
  }
  function mountHeaderSwitch() {
    const button = headerSwitch;
    if (disposed || !button || !document.body) return;
    const panel = document.getElementById("toggle-current-user")?.closest(".panel") || document.querySelector(".d-header .panel, .d-header .contents > .header-buttons");
    const host = panel || document.body;
    if (button.parentElement === host && host.isConnected) return;
    headerWatch?.disconnect();
    headerResize?.disconnect();
    button.classList.remove("ldr-outside");
    button.classList.toggle("ldr-floating", !panel);
    host.append(button);
    headerWatch = new MutationObserver(() => {
      if (!button.isConnected || button.parentElement !== host || !panel) mountHeaderSwitch();
    });
    if (!panel) {
      headerWatch.observe(document.body, { childList: true, subtree: true });
      return;
    }
    for (let node = panel; node; node = node.parentElement) {
      headerWatch.observe(node, { childList: true });
    }
    const row = panel.closest(".contents");
    const header = panel.closest(".d-header");
    if (row && header && typeof ResizeObserver === "function") {
      headerResize = new ResizeObserver(() => {
        if (!button.isConnected || button.parentElement !== panel) return;
        const free = document.documentElement.clientWidth - row.getBoundingClientRect().right;
        button.classList.toggle("ldr-outside", free >= 60 && !row.matches('[dir="rtl"]'));
      });
      headerResize.observe(row);
      headerResize.observe(header);
    }
  }
  function setHeaderMode(mode) {
    if (!headerSwitch) {
      const button = headerSwitch = document.createElement("button");
      button.id = PREFIX + "-switch";
      button.dataset.ldrOwned = "switch";
      button.type = "button";
      button.setAttribute("role", "switch");
      button.setAttribute("aria-label", "树形评论");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 20 20");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", "M10 5v5M4 14v-4h12v4M8 2h4v4H8zM2 14h4v4H2zM14 14h4v4h-4z");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.8");
      path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("fill", "none");
      svg.append(path);
      button.append(svg);
      button.addEventListener("click", () => {
        if (disposed || button !== headerSwitch || !parseTopicPath()) return;
        switchMode(button.getAttribute("aria-checked") === "true" ? "native" : "tree");
      });
    }
    const enabled = mode === "tree";
    if (headerSwitch.getAttribute("aria-checked") !== String(enabled)) {
      headerSwitch.setAttribute("aria-checked", String(enabled));
      headerSwitch.title = enabled ? "树形评论已开启，点击切换到原始视图" : "树形评论已关闭，点击启用树形评论";
    }
    if (!headerSwitch.isConnected) mountHeaderSwitch();
  }
  function toolbarStatusText(mode) {
    if (mode !== "tree") return "按楼层顺序阅读";
    if (locatingTarget) return `${SORT_LABELS[currentSort()]}排序 · 正在定位 #${locatingTarget}（滚动可取消）`;
    return `${SORT_LABELS[currentSort()]}排序 · 点击楼层可定位`;
  }
  function refreshToolbarStatus() {
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (!toolbar?.isConnected || preferredMode() !== "tree") return;
    const status = toolbar.querySelector(".ldr-toolbar__status");
    if (!status) return;
    const text = toolbarStatusText("tree");
    if (status.textContent !== text) status.textContent = text;
    toolbar.dataset.signature = `tree:${currentSort()}:${locatingTarget || ""}`;
  }
  function makeToolbar(mode) {
    let toolbar = document.getElementById(TOOLBAR_ID);
    if (!toolbar) {
      toolbar = document.createElement("div");
      toolbar.id = TOOLBAR_ID;
    }
    const signature = `${mode}:${currentSort()}:${mode === "tree" && locatingTarget ? locatingTarget : ""}`;
    if (!toolbar.dataset.ldrOwned) toolbar.dataset.ldrOwned = "toolbar";
    if (toolbar.dataset.signature === signature) return toolbar;
    toolbar.dataset.signature = signature;
    toolbar.replaceChildren();
    const summary = document.createElement("div");
    const title = document.createElement("span");
    title.className = "ldr-toolbar__title";
    title.textContent = mode === "tree" ? "🌳 树状评论" : "原始评论视图";
    const status = document.createElement("span");
    status.className = "ldr-toolbar__status";
    status.textContent = toolbarStatusText(mode);
    summary.append(title, status);
    toolbar.append(summary);
    return toolbar;
  }
  function placeToolbar(mode) {
    setHeaderMode(mode);
    const toolbar = makeToolbar(mode);
    reading.attach(toolbar);
    if (mode === "tree") {
      const view = document.querySelector(".nested-view");
      const anchor = view?.querySelector(".nested-view__controls") || view?.querySelector(".nested-view__header");
      if (anchor && toolbar.nextElementSibling !== anchor) anchor.before(toolbar);
      return Boolean(anchor);
    }
    const stream = document.querySelector(".post-stream");
    if (stream && toolbar.nextElementSibling !== stream) stream.before(toolbar);
    return Boolean(stream);
  }
  function placeNewRepliesButton() {
    const controlsRight = document.querySelector(".nested-view__controls-right");
    const source = document.querySelector(".nested-view > .nested-view__new-replies .nested-view__new-replies-btn");
    let proxy = document.querySelector(".ldr-new-replies-btn");
    if (!controlsRight || !source) {
      proxy?.remove();
      return;
    }
    source.closest(".nested-view__new-replies")?.classList.add("ldr-new-replies-source");
    if (!proxy) {
      proxy = document.createElement("button");
      proxy.type = "button";
      proxy.dataset.ldrOwned = "new-replies";
      proxy.className = "btn btn-primary ldr-new-replies-btn";
      proxy.addEventListener("click", () => {
        const liveSource = document.querySelector(
          ".nested-view > .nested-view__new-replies .nested-view__new-replies-btn"
        );
        if (!liveSource) return;
        proxy.disabled = true;
        liveSource.click();
        window.setTimeout(scheduleReconcile, RETRY_DELAY_MS);
      });
    }
    const text = source.textContent.trim();
    if (proxy.textContent !== text) proxy.textContent = text;
    proxy.disabled = source.disabled;
    const label = source.getAttribute("aria-label");
    if (label) proxy.setAttribute("aria-label", label);
    else proxy.removeAttribute("aria-label");
    if (proxy.parentElement !== controlsRight) controlsRight.append(proxy);
  }
  function showFailure(message) {
    if (document.querySelector(".ldr-native-tree-error")) return;
    const stream = document.querySelector(".post-stream, .nested-view");
    if (!stream) return;
    const error = document.createElement("div");
    error.className = "ldr-native-tree-error";
    error.dataset.ldrOwned = "error";
    error.setAttribute("role", "status");
    const text = document.createElement("span");
    text.textContent = message;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "刷新重试";
    retry.addEventListener("click", () => location.reload());
    const native = document.createElement("button");
    native.type = "button";
    native.textContent = "原始视图";
    native.addEventListener("click", () => switchMode("native"));
    error.append(text, retry, native);
    stream.before(error);
  }
  function clearFailure() {
    document.querySelector(".ldr-native-tree-error")?.remove();
  }
  function clearActivationTimer() {
    clearTimeout(failureTimer);
    failureTimer = null;
  }
  function clearContextWait() {
    clearTimeout(contextRetryTimer);
    contextRetryTimer = null;
    contextWaitStartedAt = 0;
    contextWaitTopicId = null;
  }
  function invalidateFocusTask() {
    floorNavigation.cancel();
  }
  function switchMode(mode) {
    releaseNotice();
    stopNormalizing();
    locatingTarget = null;
    cachedMode = mode;
    localStore.setItem(MODE_KEY, mode);
    setHeaderMode(mode);
    failedTopicId = null;
    routeInProgress = false;
    clearActivationTimer();
    clearContextWait();
    resetNestedReadiness();
    invalidateFocusTask();
    floorNavigation.clearHighlight();
    resetTopicPreview();
    floorNavigation.resetFailure();
    setNestedLoadingState(document.querySelector(".nested-view"), false);
    clearFloorTargetFailure();
    clearFailure();
    document.getElementById(TOOLBAR_ID)?.remove();
    if (mode === "native") {
      const target = routeUrl("native");
      if (target === location.pathname + location.search + location.hash) location.reload();
      else location.assign(target);
      return;
    }
    scheduleReconcile();
  }
  function rememberSort(nestedVisible) {
    const sort = searchParams().get("sort");
    if (nestedVisible && VALID_SORTS.has(sort) && sort !== preferredSort()) {
      localStore.setItem(SORT_KEY, sort);
      cachedSort = sort;
    }
  }
  function dedupeRootNodes(controller) {
    if (!controller) return;
    const roots = controller.rootNodes || [];
    const previous = rootNodeSnapshots.get(controller);
    if (previous?.roots === roots && previous.length === roots.length) return;
    const deduped = dedupeRoots(roots);
    if (deduped !== roots) controller.rootNodes = deduped;
    rootNodeSnapshots.set(controller, { roots: deduped, length: deduped.length });
  }
  function clearFloorTargetFailure() {
    document.querySelectorAll(".ldr-floor-target-error").forEach((node) => node.remove());
  }
  function showFloorTargetFailure(postNumber2, key, retryable = true) {
    if (notice?.id === parseTopicPath()?.id && notice?.postNumber === postNumber2) notice = null;
    clearFloorTargetFailure();
    const toolbar = document.getElementById(TOOLBAR_ID) || document.querySelector(".nested-view__title, .nested-view");
    if (!toolbar) return;
    const message = document.createElement("div");
    message.dataset.ldrOwned = "floor-error";
    message.className = "ldr-floor-target-error";
    const text = document.createElement("span");
    text.textContent = `楼层 #${postNumber2} 定位失败。`;
    message.append(text);
    if (retryable) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重试定位";
      retry.addEventListener("click", () => {
        const route2 = parseTopicPath();
        if (!message.isConnected || !route2 || key !== route2.id + ":" + postNumber2) return;
        const { discourseUrl } = discourseContext();
        controllerIsolation.resume(getNestedController(discourseUrl));
        rememberNotice({ ...route2, postNumber: postNumber2 });
        if (searchParams().has("context")) routeWithinDiscourse(discourseUrl, fullTopicUrl(route2));
      });
      message.append(retry);
    }
    const route = parseTopicPath();
    if (route) {
      const link = document.createElement("a");
      link.href = `${route.basePath}/${postNumber2}?context=0&sort=${currentSort()}`;
      link.textContent = "打开该回复";
      message.append(link);
    }
    toolbar.after(message);
    message.scrollIntoView({ block: "center", behavior: "instant" });
  }
  function focusPendingFloor(route, topic, discourseUrl) {
    return floorNavigation.focus(route, topic, discourseUrl);
  }
  function presentTreeFailure() {
    resetTopicPreview();
    showFailure(TREE_FAILURE_MESSAGE);
    placeToolbar("native");
  }
  function failTreeActivation(route, topic) {
    routeInProgress = false;
    if (navigationState.preactivatedTopicId === route.id) {
      navigationState.preactivatedTopicId = null;
    }
    failedTopicId = route.id;
    clearActivationTimer();
    clearContextWait();
    resetNestedReadiness();
    setNestedLoadingState(document.querySelector(".nested-view"), false);
    invalidateFocusTask();
    try {
      topic?.set?.("is_nested_view", false);
    } catch {
    }
    presentTreeFailure();
  }
  function armTreeActivationFailure(route, topic) {
    clearActivationTimer();
    failureTimer = window.setTimeout(() => {
      failureTimer = null;
      const currentRoute = parseTopicPath();
      const nestedVisible = Boolean(document.querySelector(".nested-view"));
      const { discourseUrl } = discourseContext();
      const nestedController = getNestedController(discourseUrl);
      const nestedTopicMatches = Number(modelValue(nestedController?.topic, "id")) === route.id;
      if (currentRoute?.id !== route.id || preferredMode() !== "tree" || nestedVisible && nestedTopicMatches) {
        return;
      }
      failTreeActivation(route, topic);
    }, INITIALIZATION_TIMEOUT_MS);
  }
  function waitForDiscourseContext(route) {
    if (contextWaitTopicId !== route.id) {
      clearContextWait();
      contextWaitTopicId = route.id;
      contextWaitStartedAt = Date.now();
    }
    const elapsed = Date.now() - contextWaitStartedAt;
    if (elapsed >= INITIALIZATION_TIMEOUT_MS) {
      failTreeActivation(route, null);
      return;
    }
    if (contextRetryTimer) return;
    contextRetryTimer = window.setTimeout(() => {
      contextRetryTimer = null;
      scheduleReconcile();
    }, Math.min(RETRY_DELAY_MS, INITIALIZATION_TIMEOUT_MS - elapsed));
  }
  function activateTree(route, topic, discourseUrl) {
    routeInProgress = true;
    try {
      if (typeof topic?.set !== "function" || typeof discourseUrl?.routeTo !== "function") {
        throw new Error("nested routing API unavailable");
      }
      captureTopicPreview(route);
      topic.set("is_nested_view", true);
      discourseUrl.routeTo(routeUrl("tree"));
    } catch {
      failTreeActivation(route, topic);
      return;
    }
    window.setTimeout(scheduleReconcile, RETRY_DELAY_MS);
    armTreeActivationFailure(route, topic);
  }
  function reconcile() {
    updateMutationObserverTarget();
    const context = discourseContext();
    for (const name of ["discourse/components/nested/post-children"]) {
      try {
        const prototype = page.require(name)?.default?.prototype;
        if (prototype && !isolatedPrototypes.has(prototype)) {
          restorePatches.push(installChildIsolation(prototype, rebuildingTopic, branchViews));
          childRebuildReady = typeof prototype._hydrateFromArgs === "function" && typeof prototype._reportToCache === "function";
          isolatedPrototypes.add(prototype);
        }
      } catch {
      }
    }
    if (context.discourseUrl?.container?.lookup && getEmberNotify()) {
      let bus;
      try {
        bus = context.discourseUrl.container.lookup("service:app-events");
      } catch {
      }
      if (bus && !isolatedBuses.has(bus)) {
        restorePatches.push(installReplyEventIsolation(bus, () => parseTopicPath()?.id));
        isolatedBuses.add(bus);
      }
      controllerIsolation.bind(getNestedController(context.discourseUrl));
    }
    installJumpHook(context.discourseUrl);
    installNestedPostCollapsePatch();
    installNestedRouteHooks(context.discourseUrl);
    const route = parseTopicPath();
    if (!route) {
      removeHeaderSwitch();
      reading.bind(null);
      presentation.bind(null);
      resetTopicPreview();
      resetNestedReadiness();
      setNestedLoadingState(document.querySelector(".nested-view"), false);
      document.getElementById(TOOLBAR_ID)?.remove();
      if (floorNavigation.current) invalidateFocusTask();
      return;
    }
    injectStyles();
    const mode = preferredMode();
    const { discourseUrl, topic } = context;
    const nestedView = document.querySelector(".nested-view");
    const nestedController = getNestedController(discourseUrl);
    rememberSort(Boolean(nestedView));
    const nestedVisible = Boolean(nestedView);
    reading.bind(mode === "tree" ? nestedView : null);
    presentation.bind(mode === "tree" ? nestedView : null, `${route.id}:${currentSort()}`);
    const streamVisible = mode === "native" && Boolean(document.querySelector(".post-stream"));
    lastTopicId = route.id;
    if (!discourseUrl || !topic || Number(topic.id) !== route.id) {
      if (mode === "native") {
        routeInProgress = false;
        clearActivationTimer();
        clearContextWait();
        if (streamVisible) placeToolbar("native");
        return;
      }
      if (failedTopicId === route.id) {
        presentTreeFailure();
        return;
      }
      waitForDiscourseContext(route);
      return;
    }
    clearContextWait();
    if (topic.archetype && topic.archetype !== "regular") {
      removeHeaderSwitch();
      routeInProgress = false;
      if (navigationState.preactivatedTopicId === route.id) {
        navigationState.preactivatedTopicId = null;
      }
      clearFloorTarget(route.id);
      resetTopicPreview();
      resetNestedReadiness();
      setNestedLoadingState(nestedView, false);
      document.getElementById(TOOLBAR_ID)?.remove();
      clearActivationTimer();
      if (floorNavigation.current) invalidateFocusTask();
      return;
    }
    if (navigationState.preactivatedTopicId === route.id && !failureTimer) {
      armTreeActivationFailure(route, topic);
    }
    if (!headerSwitch) setHeaderMode(failedTopicId === route.id ? "native" : mode);
    if (normalizeRegularFloorUrl(route, discourseUrl)) return;
    if (mode === "tree") {
      if (nestedVisible) {
        placeToolbar("tree");
        const nestedReady = nestedViewIsReady(route, topic, nestedView, nestedController);
        if (nestedReady) resetTopicPreview();
        else placeTopicPreview(route, nestedView);
        setNestedLoadingState(nestedView, !nestedReady && Date.now() - nestedReadyStartedAt < SORT_SYNC_TIMEOUT_MS);
        if (!nestedReady) return;
        routeInProgress = false;
        if (navigationState.preactivatedTopicId === route.id) {
          navigationState.preactivatedTopicId = null;
        }
        failedTopicId = null;
        clearActivationTimer();
        clearFailure();
        placeNewRepliesButton();
        dedupeRootNodes(nestedController);
        if (!searchParams().has("context") && !location.hash) {
          focusPendingFloor(route, topic, discourseUrl);
        }
        return;
      }
      if (failedTopicId === route.id) {
        routeInProgress = false;
        presentTreeFailure();
        return;
      }
      if (routeInProgress || !topicPreviewSourceIsReady(route)) return;
      activateTree(route, topic, discourseUrl);
      return;
    }
    resetNestedReadiness();
    resetTopicPreview();
    setNestedLoadingState(nestedView, false);
    if (floorNavigation.current) invalidateFocusTask();
    if (streamVisible) {
      routeInProgress = false;
      clearActivationTimer();
      clearFailure();
      placeToolbar("native");
      return;
    }
    if (nestedVisible && !routeInProgress) {
      try {
        topic.set("is_nested_view", false);
        routeInProgress = true;
        discourseUrl.routeTo(routeUrl("native"));
        window.setTimeout(scheduleReconcile, RETRY_DELAY_MS);
      } catch {
        routeInProgress = false;
        location.reload();
      }
    }
  }
  function handleMutations(mutations) {
    if (presentation.mutations(mutations)) scheduleReconcile();
  }
  function updateMutationObserverTarget() {
    if (!mutationObserver) return;
    if (!parseTopicPath()) {
      mutationObserver.disconnect();
      mutationObserverRoot = null;
      return;
    }
    const target = document.querySelector("#main-outlet") || document.body || document.documentElement || document;
    if (target === mutationObserverRoot) return;
    mutationObserver.disconnect();
    mutationObserver.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-cloaked-post-number"]
    });
    mutationObserverRoot = target;
  }
  function scheduleReconcile() {
    if (scheduled || disposed) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      if (disposed) return;
      if (location.href !== lastLocation) {
        lastLocation = location.href;
        if (normalizing?.href !== location.href) stopNormalizing();
        const route2 = parseTopicPath();
        const preactivated = route2?.id === navigationState.preactivatedTopicId;
        if (floorNavigation.current && floorNavigation.current.sort !== currentSort()) invalidateFocusTask();
        if (route2?.postNumber && !protectsNotice(route2.id) && capturedFloorLocation !== location.href) {
          floorNavigation.resetFailure();
        }
        if (notice && lastTopicId === notice.id && route2?.id !== notice.id) releaseNotice();
        if (route2?.id !== lastTopicId) {
          resetPreferences();
          floorNavigation.clearHighlight();
          resetTopicPreview();
          resetNestedReadiness();
          setNestedLoadingState(document.querySelector(".nested-view"), false);
          floorNavigation.resetFailure();
          clearFloorTargetFailure();
          document.getElementById(TOOLBAR_ID)?.remove();
          routeInProgress = preactivated;
          failedTopicId = null;
          if (!preactivated) {
            navigationState.preactivatedTopicId = null;
            clearActivationTimer();
          }
          clearContextWait();
          if (floorNavigation.current) invalidateFocusTask();
        }
      }
      const route = parseTopicPath();
      captureFloorTarget(route);
      reconcile();
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(run);
    } else {
      window.setTimeout(run, 0);
    }
  }
  page[/* @__PURE__ */ Symbol.for("ldr-native-tree:runtime")] = {
    version: "2.0.9",
    metrics: presentation.metrics,
    destroy() {
      if (disposed) return;
      disposed = true;
      stopNormalizing();
      removeHeaderSwitch();
      setNestedLoadingState(null, false);
      floorNavigation.clearHighlight();
      window.removeEventListener("storage", resetPreferences);
      window.removeEventListener("keydown", keyboardNavigation, true);
      controllerIsolation.destroy();
      clearPendingTopicNavigation();
      mutationObserver?.disconnect();
      invalidateFocusTask();
      reading.destroy();
      presentation.destroy();
      clearActivationTimer();
      clearContextWait();
      resetNestedReadiness();
      resetTopicPreview();
      document.removeEventListener("click", handleTopicNavigation, true);
      window.removeEventListener("popstate", scheduleReconcile);
      window.removeEventListener("hashchange", scheduleReconcile);
      document.removeEventListener("discourse:navigation-complete", scheduleReconcile);
      for (const restore of restorePatches.reverse()) {
        try {
          restore();
        } catch {
        }
      }
      document.getElementById(STYLE_ID)?.remove();
      document.getElementById(TOOLBAR_ID)?.remove();
      document.getElementById(NESTED_LOADING_ID)?.remove();
      document.querySelector(".nested-view")?.removeAttribute("aria-busy");
      document.querySelectorAll(".ldr-new-replies-btn,.ldr-native-tree-error,.ldr-floor-target-error").forEach((node) => node.remove());
      document.querySelectorAll(".ldr-new-replies-source").forEach((node) => node.classList.remove("ldr-new-replies-source"));
    }
  };
  window.addEventListener("storage", resetPreferences);
  window.addEventListener("keydown", keyboardNavigation, true);
  captureFloorTarget();
  installHistoryHooks();
  document.addEventListener("click", handleTopicNavigation, true);
  mutationObserver = new MutationObserver(handleMutations);
  updateMutationObserverTarget();
  window.addEventListener("popstate", scheduleReconcile);
  window.addEventListener("hashchange", scheduleReconcile);
  document.addEventListener("discourse:navigation-complete", scheduleReconcile);
  scheduleReconcile();
})();
