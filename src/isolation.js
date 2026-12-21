import { rebuildReplies, rebuildBranch, dedupeRoots } from "./tree.js";

// Only normalize deleted placeholders in a response tied to the current topic.
export function prepareRootPage(data, expectedPage, topicId) {
  if (Number(data?.page) !== expectedPage || !Array.isArray(data.roots)) {
    throw new Error("评论分页响应无效");
  }
  const stack = [...data.roots];
  const seen = new Set();
  while (stack.length) {
    const node = stack.pop();
    if (!node || seen.has(node) || (node.children != null && !Array.isArray(node.children))) {
      throw new Error("评论节点结构无效");
    }
    seen.add(node);
    if (node.deleted_post_placeholder === true && node.topic_id == null && node.topic?.id == null) {
      node.topic_id = topicId;
    }
    if (!belongsToTopic(node, topicId) || (node.topic?.id != null && String(node.topic.id) !== String(topicId))) {
      throw new Error("评论分页所属话题不匹配");
    }
    stack.push(...(node.children || []));
  }
  return data.roots;
}

export function belongsToTopic(post, topicId) {
  const id = post?.topic_id ?? post?.topic?.id;
  return id != null && String(id) === String(topicId);
}

export function nodesBelongToTopic(nodes, topicId, raw = false) {
  const stack = [...(nodes || [])];
  const seen = new Set();
  while (stack.length) {
    const node = stack.pop();
    if (!node || seen.has(node)) return false;
    seen.add(node);
    const post = raw ? node : node.post;
    const placeholder = !raw && post?.deleted_post_placeholder === true && post.topic_id == null && post.topic?.id == null;
    if (!placeholder && !belongsToTopic(post, topicId)) return false;
    stack.push(...(node.children || []));
  }
  return true;
}

export function installChildIsolation(prototype, active = () => true, views) {
  const restores = [];
  const owners = new WeakMap();
  const waiting = new WeakMap();
  const flat = (view) => view.usesFlatDescendantPagination && active(view.args.topic?.id);
  // Native flat paging counts *all* descendants. After rebuilding, each
  // component owns its direct replies only. Other pages belong to its children.
  const count = Object.getOwnPropertyDescriptor(prototype, "expectedCount");
  if (count?.configurable && count.get) {
    const get = function () {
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
    // willDestroy also reports the last list. Reuse the normalized result and
    // keep the server's page state distinct from the direct-reply counter.
    if (owner.last === before) return;
    const capped = Boolean(view.usesFlatDescendantPagination);
    const saved = waiting.get(before);
    const previous = owner.pending || (saved?.identity === view.identityKey ? saved.pending : null);
    const hasNext =
      !view._fetchedFromServer || (cached?.hasMore ?? view.hasMore) || Boolean(cached && previous?.length);
    // An earlier page may have delivered a sibling before either parent.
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
  wrap("_reportToCache", (original) => function (...args) {
    const owner = owners.get(this);
    const key = `${this.args.topic?.id}:${this.args.parentPostNumber}`;
    if (
      !owner ||
      owner.identity !== this.identityKey ||
      owner.cache !== this.args.fetchedChildrenCache ||
      this._activeCacheKey !== key ||
      !nodesBelongToTopic(this.childNodes, this.args.topic?.id)
    ) {
      return;
    }
    arrange(this, owner);
    return original.apply(this, args);
  });
  wrap("_hydrateFromArgs", (original) => function (...args) {
    const topicId = this.args.topic?.id;
    views?.remember(this, "children", Number(this.args.parentPostNumber));
    const cache = this.args.fetchedChildrenCache;
    const key = `${topicId}:${this.args.parentPostNumber}`;
    const cached = cache?.get(key);
    const owner = owners.get(this);
    if (cached && !nodesBelongToTopic(cached.childNodes, topicId)) cache.delete(key);
    if (
      !owner ||
      owner.cache !== cache ||
      owner.identity !== this.identityKey ||
      !nodesBelongToTopic(this.childNodes, topicId)
    ) {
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

export function installReplyEventIsolation(bus, routeId) {
  const original = bus.trigger;
  const own = Object.getOwnPropertyDescriptor(bus, "trigger");
  const replacement = function (name, ...args) {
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

export function createControllerIsolation(host) {
  const states = new WeakMap();
  const restores = [];
  let disposed = false;
  function clearFailure(state) {
    state.failure?.panel.remove();
    state.failure = null;
  }
  function displayFailure(controller, state) {
    const failure = state.failure;
    if (!failure) return;
    if (
      failure.page !== Number(controller.page) + 1 ||
      !controller.hasMoreRoots ||
      host.routeId() !== Number(controller.topic?.id)
    ) {
      clearFailure(state);
      return;
    }
    const view = document.querySelector(".nested-view");
    if (view && failure.panel.parentNode !== view) view.append(failure.panel);
  }
  function pausePaging(controller, state, page, error) {
    console.warn("[LINUX DO 树形评论] 已暂停自动分页", { topicId: controller.topic.id, page }, error);
    const panel = document.createElement("div");
    panel.className = "ldr-pagination-error";
    panel.dataset.ldrOwned = "pagination";
    panel.setAttribute("role", "status");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn btn-default";
    retry.textContent = "重新加载";
    const failure = { page, panel, epoch: state.epoch };
    state.failure = failure;
    retry.addEventListener("click", () => {
      sync(controller);
      if (disposed || state.failure !== failure || controller.loadingMore || state.pending) return;
      retry.disabled = true;
      clearFailure(state);
      void controller.loadMoreRoots().then((ok) => {
        if (ok && !disposed && state.epoch === failure.epoch) host.onRetry?.(controller);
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
    // The native renderer already keys roots by post id. Binding can occur
    // after it has registered the viewport, including during SPA navigation.
    // Epochs isolate pending responses, not the identity of mounted posts.
    if (controller.topic && Array.isArray(controller.rootNodes) && host.rebuild?.(controller.topic.id)) {
      const roots = controller.rootNodes;
      const normalized = roots.map(rebuildBranch);
      if (normalized.some((node, i) => node !== roots[i])) controller.rootNodes = normalized;
    }
  }
  function sync(controller) {
    const state = states.get(controller);
    if (!state || disposed) return;
    const rebuild = Boolean(controller.topic && host.rebuild?.(controller.topic.id));
    const key = [controller.topic?.id, controller.sort, controller.contextMode, controller.context].join(":");
    if (
      state.key === key &&
      state.cache === controller.fetchedChildrenCache &&
      state.expansion === controller.expansionState
    ) {
      if (rebuild && !state.rebuilt) {
        state.rebuilt = true;
        normalizeControllerTrees(controller);
      }
      displayFailure(controller, state);
      return;
    }
    clearFailure(state);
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
    if (!controller || disposed) return;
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
      replace("setProperties", function (...args) {
        const result = original.apply(this, args);
        sync(this);
        return result;
      });
    }
    if (typeof controller.loadMoreRoots === "function") {
      replace(
        "loadMoreRoots",
        function () {
          sync(this);
          if (disposed || state.failure || !this.topic || host.routeId() !== Number(this.topic.id)) {
            return Promise.resolve(false);
          }
          if (state.pending) return state.pending.promise;
          if (this.loadingMore || !this.hasMoreRoots) return Promise.resolve(undefined);
          const topic = this.topic;
          const epoch = state.epoch;
          const page = Number(this.page ?? 0) + 1;
          const sort = this.effectiveSort || this.sort || "top";
          const task = {};
          const current = () =>
            !disposed &&
            state.pending === task &&
            state.epoch === epoch &&
            this.topic === topic &&
            host.routeId() === Number(topic.id) &&
            (this.effectiveSort || this.sort || "top") === sort;
          state.pending = task;
          this.loadingMore = true;
          task.promise = (async () => {
            let timer;
            let request;
            try {
              if (!Number.isSafeInteger(page) || page < 1) throw new Error("评论页码无效");
              const url =
                "/n/" + encodeURIComponent(topic.slug || "topic") + "/" + topic.id + ".json?" + new URLSearchParams({ page, sort });
              request = host.ajax(url);
              const data = await Promise.race([
                request,
                new Promise((_, reject) => {
                  timer = setTimeout(() => {
                    reject(new Error("评论分页超时"));
                    try {
                      request?.abort?.();
                    } catch {}
                  }, 15000);
                })
              ]);
              if (!current() || Number(this.page ?? 0) + 1 !== page) return false;
              const raw = prepareRootPage(data, page, topic.id);
              const nodes = host.processNodes ? host.processNodes(topic, raw) : raw.map((n) => host.process(topic, n));
              if (!current()) return false;
              const incoming = host.rebuild?.(topic.id) ? nodes.map(rebuildBranch) : nodes;
              this.rootNodes = dedupeRoots([...this.rootNodes, ...incoming]);
              this.page = page;
              this.hasMoreRoots = Boolean(data.has_more_roots);
              for (const key of ["suggested_topics", "related_topics", "related_messages", "suggested_group_name"]) {
                if (data[key] !== void 0) topic[key] = data[key];
              }
              return true;
            } catch (error) {
              if (current() && Number(this.page ?? 0) + 1 === page) pausePaging(this, state, page, error);
              else if (current()) console.warn("[LINUX DO 树形评论] 分页附加数据更新失败", error);
              return current() && Number(this.page) === page;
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
        clearFailure(state);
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
    if (!state || disposed) return;
    sync(controller);
    clearFailure(state);
  }
  return {
    bind,
    resume,
    destroy() {
      disposed = true;
      restores.reverse().forEach((restore) => restore());
    }
  };
}
