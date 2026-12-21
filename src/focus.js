import {
  postNumber,
  rebuildBranch,
  findPath,
  mergeNode,
  NavigationCancelled,
  loadContextChain
} from "./tree.js";

// The expansion map initializes newly mounted components. Existing components
// keep their own state, so update them in place instead of replacing a root.
// A weak reference cannot keep an offscreen component or its DOM alive.
export function createBranchViews() {
  const scopes = new WeakMap();
  function remember(view, kind, number) {
    if (!view || view.isDestroying || view.isDestroyed) return;
    const cache = view.args?.fetchedChildrenCache;
    if (!cache || typeof WeakRef !== "function" || !Number.isSafeInteger(number)) return;
    let scope = scopes.get(cache);
    if (!scope) scopes.set(cache, (scope = { post: new Map(), children: new Map() }));
    const map = scope[kind];
    if (map.get(number)?.deref() !== view) map.set(number, new WeakRef(view));
  }
  function get(task, kind, number) {
    const c = task.controller;
    const view = scopes.get(c.fetchedChildrenCache)?.[kind].get(number)?.deref();
    if (!view || view.isDestroying || view.isDestroyed) return null;
    const args = view.args;
    if (
      Number(args.topic?.id) !== task.topicId ||
      args.fetchedChildrenCache !== c.fetchedChildrenCache ||
      args.expansionState !== c.expansionState ||
      (args.sort && args.sort !== task.sort)
    ) {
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
    // The tracker has already decided to show the post, but an earlier
    // render may still be bound to a discarded record. Re-read only this
    // property. Never force a genuinely offscreen post to render.
    if (view.cloakingData?.active !== false) return false;
    notify(view, "cloakingData");
    return true;
  }
  return { remember, get, refresh };
}

export function createFloorNavigation(host) {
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
      task.promise = run(task, route, topic, discourseUrl)
        .catch((error) => {
          if (error instanceof NavigationCancelled || !isCurrent(task)) return false;
          const terminal = [400, 401, 403, 404].includes(Number(error?.jqXHR?.status ?? error?.status));
          failed = { key, sort, controller };
          if (terminal) host.clearTarget(route.id, target);
          host.onError(target, key, !terminal);
          return false;
        })
        .finally(() => {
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
    return (
      current === task &&
      generation === task.generation &&
      host.mode() === "tree" &&
      route?.id === task.topicId &&
      host.sort() === task.sort &&
      host.controller(host.context().discourseUrl) === task.controller &&
      Number(task.controller?.topic?.id) === task.topicId &&
      host.pending(route) === task.target
    );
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
        // Respect rate limits. Keep 429 retryable by the user only.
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
      return !r || (r.top < window.innerHeight && r.bottom > 0);
    };
    const targetCollapsed = () =>
      Boolean(
        controller.expansionState?.get(task.target)?.collapsed ||
          host.views?.get(task, "post", task.target)?.effectiveCollapsed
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
        // Join the same controller request as the scroll sentinel. Cancelling a
        // focus must not abort a page another consumer is waiting for.
        const result = await controller.loadMoreRoots();
        assertCurrent(task);
        if (controller.loadingMore) await waitUntil(task, () => !controller.loadingMore, 12e3);
        assertCurrent(task);
        if (result === false || Number(controller.page ?? 0) <= before) {
          throw new Error("评论分页未完成，请重试");
        }
      }
      controller.rootNodes = controller.rootNodes.map((root) =>
        postNumber(root) === postNumber(chain) ? rebuildBranch(mergeNode(root, chain)) : root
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
    // Keep every _renderKey stable. Remounting a whole root can unregister
    // the new sibling's viewport state when its old component is destroyed.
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
      // A context response may extend a list that has already hydrated.
      // Preserve the post objects and the server's pagination state.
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
    const expanded = new Set();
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
    const clicked = new WeakSet();
    let candidate = null;
    let ready = false;
    let furthest = -1;
    return waitUntil(
      task,
      (progress) => {
        reveal();
        // A newly paged root can appear briefly before being virtualized.
        // Bring it into range, then check the live node again after paint.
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
        // The native viewport tracker replaces the placeholder in place.
        // Move only along this path and never scroll to a hidden descendant.
        const placeholder = Array.from(
          document.querySelectorAll(".nested-view .nested-post--cloaked[data-cloaked-post-number]")
        ).find((el) => branch.has(Number(el.dataset.cloakedPostNumber)) && el.getClientRects().length);
        if (!placeholder) {
          task.placeholder = null;
          task.refreshed = false;
        } else if (task.placeholder !== placeholder) {
          // Each deeper level may take several native frames to mount.
          // Repeated replacements at one level must still time out.
          const depth = numbers.indexOf(Number(placeholder.dataset.cloakedPostNumber));
          if (depth > furthest) {
            furthest = depth;
            progress();
          }
          task.placeholder = placeholder;
          task.refreshed = false;
          placeholder.scrollIntoView({ behavior: "instant", block: "center" });
        } else if (!inViewport(placeholder)) {
          // Layout shifts above (e.g. an uncloaked sibling expanding) can push
          // the active placeholder back offscreen before the tracker observes it.
          placeholder.scrollIntoView({ behavior: "instant", block: "center" });
        } else if (!task.refreshed) {
          task.refreshed = host.views?.refresh(task, placeholder, host.notify);
        }
        // Components mounted before the script was loaded have no weak ref.
        // Only operate a visible expand button belonging to the exact ancestor.
        if (!placeholder) {
          for (const number of branch) {
            if (number === task.target || host.views?.get(task, "post", number)) continue;
            const article = document.querySelector(`.nested-view .nested-post__article[data-post-number="${number}"]`);
            const owner = article?.closest(".nested-post");
            const button = owner?.querySelector(".nested-post__expand-replies");
            if (
              button &&
              button.closest(".nested-post") === owner &&
              !clicked.has(button) &&
              !button.disabled &&
              button.getClientRects().length
            ) {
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
    // routeTo merely starts a transition. Do not consume the target until
    // the context route and an actual visible article agree.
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
          // A background tab may suspend viewport observers. Keep cancellation
          // and the saved target's TTL active while waiting for visibility.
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
