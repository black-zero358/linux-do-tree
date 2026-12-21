import test from "node:test";
import assert from "node:assert/strict";
import { createBranchViews, createFloorNavigation } from "../src/focus.js";
import { createControllerIsolation } from "../src/isolation.js";

const REAL = {
  document: globalThis.document,
  window: globalThis.window,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  setTimeout: globalThis.setTimeout,
  DateNow: Date.now
};

const topic = { id: 3255849 };
const route = { ...topic, basePath: "/t/topic/3255849" };
const node = (n, ...children) => ({
  post: { post_number: n, topic_id: topic.id, id: n + 100 },
  children,
  _renderKey: n + 100
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setupFocusEnv(t, { fastTimers = true } = {}) {
  const sibling = node(18, node(25));
  const leaf = node(20);
  const folding = node(13, leaf);
  const parent = node(4, node(8), node(9, folding), sibling);
  const root = node(3, parent);
  const other = node(6);
  let roots = [root, other];
  let visible = false;
  let remounts = 0;
  let requests = 0;
  let wanted = 20;
  const hits = [];
  const errors = [];
  const toggles = [];
  const scrolls = [];
  const lifecycle = [];
  let frame = 0;
  let beforeFrame = () => {};
  let onQueryPlaceholders = null;

  const article = (n) => ({
    isConnected: true,
    dataset: { postNumber: String(n) },
    getClientRects: () => [1],
    scrollIntoView() {
      scrolls.push(`article:${n}`);
    },
    classList: {
      add(cls) {
        assert.equal(cls, "ldr-floor-target");
        hits.push(n);
      },
      remove() {}
    }
  });
  const first = article(20);
  const second = article(6);
  let current = first;
  let aligned;
  let placeholders = [];

  const doc = {
    hidden: false,
    querySelector(sel) {
      return sel.includes('="20"') && visible ? current : sel.includes('="6"') ? second : null;
    },
    querySelectorAll() {
      const snapshot = placeholders.slice();
      onQueryPlaceholders?.(snapshot);
      return snapshot;
    }
  };
  globalThis.document = doc;
  globalThis.window = { innerHeight: 855, scrollTo() {} };
  globalThis.requestAnimationFrame = (fn) =>
    setImmediate(() => {
      beforeFrame(++frame);
      fn();
    });
  globalThis.setTimeout = fastTimers
    ? (fn, ms, ...args) => REAL.setTimeout(fn, ms < 1000 ? 2 : ms, ...args)
    : REAL.setTimeout;
  Date.now = REAL.DateNow;

  const views = createBranchViews();
  const c = {
    topic,
    sort: "old",
    expansionState: new Map(),
    fetchedChildrenCache: new Map(),
    get rootNodes() {
      return roots;
    },
    set rootNodes(next) {
      if (next[0]._renderKey !== roots[0]._renderKey) remounts++;
      roots = next;
    },
    setFocusedPostNumber(n) {
      assert.equal(n, wanted);
    }
  };
  const url = { container: { lookup: () => ({}) } };
  const host = {
    views,
    route: () => route,
    pending: () => wanted,
    controller: () => c,
    sort: () => c.sort,
    mode: () => "tree",
    context: () => ({ discourseUrl: url }),
    page: {
      require(name) {
        if (name.endsWith("/ajax")) {
          return {
            ajax: async () => {
              requests++;
              return {
                target_post: leaf.post,
                ancestor_chain: [root, parent, parent.children[1], folding].map((n) => n.post)
              };
            }
          };
        }
        return { default: (_, tp, post) => ({ post, children: [], _renderKey: post.id }) };
      }
    },
    onStart(n) {
      lifecycle.push(["start", n]);
    },
    onSettled() {
      lifecycle.push(["settled"]);
    },
    onClearError() {},
    onError(...args) {
      errors.push(args);
    },
    clearTarget() {},
    align(el) {
      aligned = el;
    }
  };
  const nav = createFloorNavigation(host);
  const args = {
    topic,
    sort: "old",
    expansionState: c.expansionState,
    fetchedChildrenCache: c.fetchedChildrenCache
  };

  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    nav.cancel();
    nav.clearHighlight();
    globalThis.document = REAL.document;
    globalThis.window = REAL.window;
    globalThis.requestAnimationFrame = REAL.requestAnimationFrame;
    globalThis.setTimeout = REAL.setTimeout;
    Date.now = REAL.DateNow;
  }
  t.after(cleanup);

  return {
    c,
    views,
    nav,
    args,
    root,
    parent,
    sibling,
    leaf,
    folding,
    first,
    hits,
    toggles,
    scrolls,
    errors,
    lifecycle,
    doc,
    cleanup,
    focus(n = 20) {
      wanted = n;
      return nav.focus(route, topic, url);
    },
    replace() {
      current.isConnected = false;
      current = article(20);
    },
    get aligned() {
      return aligned;
    },
    show() {
      visible = true;
    },
    get remounts() {
      return remounts;
    },
    get requests() {
      return requests;
    },
    frames(fn) {
      beforeFrame = fn;
    },
    onQuery(fn) {
      onQueryPlaceholders = fn;
    },
    hold(n, onScroll, shown = true, rectFn = null) {
      const h = {
        dataset: { cloakedPostNumber: String(n) },
        getClientRects: () => (shown ? [1] : []),
        ...(rectFn ? { getBoundingClientRect: rectFn } : {}),
        classList: { contains: () => true },
        scrollIntoView() {
          scrolls.push(n);
          onScroll?.();
        }
      };
      placeholders.push(h);
      return {
        el: h,
        remove: () => {
          placeholders = placeholders.filter((x) => x !== h);
        },
        readd: () => {
          if (!placeholders.includes(h)) placeholders.push(h);
        }
      };
    },
    register(n, action, overrides = {}) {
      const view = {
        args: { ...args, post: node(n).post },
        expanded: false,
        collapsed: false,
        effectiveCollapsed: false,
        effectiveExpanded: false,
        hasReplies: true,
        toggleExpanded() {
          toggles.push(n);
          action?.call(this);
        },
        ...overrides
      };
      views.remember(view, "post", n);
      return view;
    }
  };
}

test("focus keeps root _renderKey stable on bind and focus and preserves sibling branches", async (t) => {
  const a = setupFocusEnv(t);
  const iso = createControllerIsolation({ routeId: () => topic.id, rebuild: () => true });
  iso.bind(a.c);
  const onBind = a.remounts;
  a.show();
  assert.equal(await a.focus(), true);
  assert.deepEqual([onBind, a.remounts - onBind], [0, 0]);
  assert.equal(a.requests, 0);
  assert.deepEqual(a.hits, [20]);
  assert.equal(a.c.rootNodes[0], a.root);
  assert.deepEqual(a.lifecycle, [
    ["start", 20],
    ["settled"]
  ]);
  iso.destroy();
});

test("focus scrolls only path placeholders, expands ancestors once, and rejects stale/destroying views", async (t) => {
  {
    const a = setupFocusEnv(t);
    a.hold(18);
    a.hold(20, null, false);
    const p9 = a.hold(9, () => {
      p9.remove();
      a.hold(13, () => a.show());
    });
    assert.equal(await a.focus(), true);
    assert.deepEqual(a.scrolls, [9, 13]);
    assert.deepEqual(a.hits, [20]);
    assert.equal(a.remounts, 0);
    assert.equal(a.parent.children[2], a.sibling);
    assert.deepEqual(Array.from(a.c.expansionState.keys()), [3, 4, 9, 13]);
    assert.deepEqual(a.errors, []);
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t);
    const mounted = [a.register(4), a.register(13, () => a.show()), a.register(18)];
    assert.equal(await a.focus(), true);
    assert.deepEqual(a.toggles, [4, 13]);
    assert.equal(a.remounts, 0);
    assert.equal(mounted[2].expanded, false);
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t);
    const task = { topicId: topic.id, controller: a.c, sort: "old" };
    const v = a.register(13);
    const get = () => a.views.get(task, "post", 13);
    assert.equal(get(), v);
    // Regression (P2): remember() ignores destroying views and cannot overwrite live view.
    const dying = { args: { ...a.args, post: node(13).post }, isDestroying: true };
    a.views.remember(dying, "post", 13);
    assert.equal(get(), v);
    v.isDestroying = true;
    assert.equal(get(), null);
    v.isDestroying = false;
    v.args.topic = { id: 99 };
    assert.equal(get(), null);
    v.args.topic = topic;
    v.args.sort = "top";
    assert.equal(get(), null);
    v.args.sort = "old";
    a.c.expansionState = new Map();
    assert.equal(get(), null);
    a.c.expansionState = v.args.expansionState;
    a.c.fetchedChildrenCache = new Map();
    assert.equal(get(), null);
    a.cleanup();
  }
});

test("focus hydrates mounted child lists from context, tolerates missing _reportToCache, handles cancel/frame-swap/refresh/hidden", async (t) => {
  {
    const a = setupFocusEnv(t);
    a.folding.children = [];
    const old = node(19);
    const list = {
      args: { ...a.args, parentPostNumber: 13 },
      loaded: true,
      childNodes: [old],
      _identityKey: "live",
      identityKey: "live",
      page: 2,
      hasMore: true,
      _reportToCache() {
        this.reported = (this.reported || 0) + 1;
        a.c.fetchedChildrenCache.set(topic.id + ":13", { childNodes: this.childNodes });
        a.show();
      }
    };
    a.views.remember(list, "children", 13);
    assert.equal(await a.focus(), true);
    assert.equal(list.reported, 1);
    assert.equal(list.page, 2);
    assert.equal(list.hasMore, true);
    assert.deepEqual(
      Array.from(list.childNodes, (n) => n.post.post_number),
      [19, 20]
    );
    assert.equal(list.childNodes[0], old);
    assert.equal(a.c.rootNodes[0]._renderKey, a.root._renderKey);
    assert.equal(await a.focus(), true);
    assert.equal(a.requests, 1);
    a.cleanup();
  }
  {
    // Regression (P2): mounted child list without _reportToCache does not throw.
    const a = setupFocusEnv(t);
    a.folding.children = [];
    const list = {
      args: { ...a.args, parentPostNumber: 13 },
      loaded: true,
      childNodes: [node(19)],
      _identityKey: "live",
      identityKey: "live"
    };
    a.views.remember(list, "children", 13);
    a.show();
    assert.equal(await a.focus(), true);
    assert.deepEqual(
      Array.from(list.childNodes, (n) => n.post.post_number),
      [19, 20]
    );
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t);
    a.hold(9);
    const first = a.focus();
    await tick();
    await tick();
    assert.equal(await a.focus(6), true);
    assert.equal(await first, false);
    assert.deepEqual(a.hits, [6]);
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t);
    a.hold(9, () => a.show());
    a.frames((f) => {
      if (f === 1) a.replace();
    });
    assert.equal(await a.focus(), true);
    assert.deepEqual(a.hits, [20]);
    assert.notEqual(a.aligned, a.first);
    assert.equal(a.aligned.isConnected, true);
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t);
    const task = { topicId: topic.id, controller: a.c, sort: "old" };
    let y = 433;
    const el = {
      isConnected: true,
      dataset: { cloakedPostNumber: "18" },
      getBoundingClientRect: () => ({ top: y, bottom: y + 369, height: 369 })
    };
    const v = a.register(18);
    v.cloakingData = { active: true };
    let refreshes = 0;
    const refresh = () =>
      a.views.refresh(task, el, (view, key) => {
        assert.equal(view, v);
        assert.equal(key, "cloakingData");
        refreshes++;
      });
    assert.equal(refresh(), false);
    v.cloakingData.active = false;
    y = 900;
    assert.equal(refresh(), false);
    y = 433;
    assert.equal(refresh(), true);
    el.isConnected = false;
    assert.equal(refresh(), false);
    assert.equal(refreshes, 1);
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t);
    a.doc.hidden = true;
    a.show();
    const jump = a.focus();
    await tick();
    await tick();
    assert.deepEqual(a.hits, []);
    a.doc.hidden = false;
    assert.equal(await jump, true);
    assert.deepEqual(a.hits, [20]);
    a.cleanup();
  }
});

test("slow advancing path exceeds 12s while stuck single-level replacements time out", async (t) => {
  for (const stuck of [false, true]) {
    const a = setupFocusEnv(t, { fastTimers: false });
    let elapsed = 0;
    Date.now = () => elapsed;
    const levels = stuck ? [3, 3, 3, 3] : [3, 4, 9, 13];
    const step = (i) => {
      const p = a.hold(levels[i], () => {
        p.remove();
        if (i + 1 < levels.length) step(i + 1);
        else a.show();
      });
    };
    globalThis.setTimeout = (fn, ms) =>
      REAL.setTimeout(() => {
        if (ms === 80) elapsed += 5000;
        fn();
      }, 2);
    step(0);
    assert.equal(await a.focus(), !stuck);
    if (stuck) {
      assert.equal(elapsed, 15000);
      assert.deepEqual(a.errors, [[20, "3255849:20", true]]);
    } else {
      assert.ok(elapsed >= 20000);
      assert.deepEqual(a.errors, []);
    }
    a.cleanup();
  }
});

test("regression (P1): reveal clears collapsed BEFORE toggleExpanded when ancestor is collapsed and unexpanded", async (t) => {
  const a = setupFocusEnv(t);
  let collapsedInsideToggle = null;
  const v = a.register(
    13,
    function () {
      collapsedInsideToggle = this.collapsed;
      this.expanded = true;
      this.effectiveExpanded = true;
      this.effectiveCollapsed = this.collapsed;
      if (!this.collapsed) a.show();
    },
    { collapsed: true, effectiveCollapsed: true, expanded: false, effectiveExpanded: false }
  );
  assert.equal(await a.focus(), true);
  assert.equal(collapsedInsideToggle, false);
  assert.equal(v.collapsed, false);
  assert.equal(v.expanded, true);
  assert.deepEqual(a.toggles, [13]);
  assert.deepEqual(a.hits, [20]);
});

test("regression (P1): placeholder pushed offscreen by layout shift re-scrolls, and infinitely offscreen still times out", async (t) => {
  {
    const a = setupFocusEnv(t);
    let top = 1200;
    let scrollCount = 0;
    const p13 = a.hold(
      13,
      () => {
        scrollCount++;
        if (scrollCount === 1) {
          top = 1500;
        } else {
          top = 200;
          p13.remove();
          a.show();
        }
      },
      true,
      () => ({ top, bottom: top + 200, height: 200 })
    );
    assert.equal(await a.focus(), true);
    assert.equal(scrollCount, 2);
    assert.deepEqual(a.hits, [20]);
    a.cleanup();
  }
  {
    const a = setupFocusEnv(t, { fastTimers: false });
    let elapsed = 0;
    Date.now = () => elapsed;
    globalThis.setTimeout = (fn, ms) =>
      REAL.setTimeout(() => {
        if (ms === 80) elapsed += 5000;
        fn();
      }, 2);
    let scrollCount = 0;
    a.hold(
      13,
      () => {
        scrollCount++;
      },
      true,
      () => ({ top: 2000, bottom: 2200, height: 200 })
    );
    assert.equal(await a.focus(), false);
    assert.ok(scrollCount >= 2);
    assert.equal(elapsed, 15000);
    assert.deepEqual(a.errors, [[20, "3255849:20", true]]);
    a.cleanup();
  }
});

test("regression (P1): same placeholder element uncloaking then re-cloaking re-scrolls and refreshes", async (t) => {
  const a = setupFocusEnv(t);
  let scrolls13 = 0;
  let readded = false;
  let sawEmptyPoll = false;
  const p13 = a.hold(
    13,
    () => {
      scrolls13++;
      if (scrolls13 === 1) {
        p13.remove();
      } else {
        p13.remove();
        a.show();
      }
    },
    true,
    () => ({ top: 200, bottom: 400, height: 200 })
  );
  // Deterministically re-cloak the exact same DOM element after waitUntil observes a placeholder-free poll.
  a.onQuery((list) => {
    if (scrolls13 === 1 && list.length === 0 && !readded) {
      sawEmptyPoll = true;
      readded = true;
      setImmediate(() => p13.readd());
    }
  });
  assert.equal(await a.focus(), true);
  assert.equal(sawEmptyPoll, true);
  assert.equal(readded, true);
  assert.equal(scrolls13, 2);
  assert.deepEqual(a.hits, [20]);
});

test("regression (P2): fast path does not short-circuit when target post itself is collapsed", async (t) => {
  const a = setupFocusEnv(t);
  a.c.expansionState.set(20, { expanded: false, collapsed: true });
  const targetView = a.register(20, null, { collapsed: true, effectiveCollapsed: true });
  a.show();
  assert.equal(await a.focus(), true);
  assert.equal(targetView.collapsed, false);
  assert.equal(a.c.expansionState.get(20).collapsed, false);
  assert.deepEqual(a.hits, [20]);
});

test("focus shares loadMoreRoots across consumers, handles cancellation, context fallback, and 429 manual-only retries", async (t) => {
  let clock = 1;
  let shown = false;
  let highlight = false;
  const article = {
    isConnected: true,
    getClientRects: () => [1],
    scrollIntoView() {},
    classList: {
      add() {
        highlight = true;
      },
      remove() {
        highlight = false;
      }
    }
  };
  Date.now = () => clock;
  globalThis.window = { innerHeight: 855, scrollTo() {} };
  globalThis.document = { hidden: false, querySelector: () => (shown ? article : null), querySelectorAll: () => [] };
  globalThis.requestAnimationFrame = (f) => setImmediate(f);
  globalThis.setTimeout = (f, ms) =>
    ms === 80
      ? REAL.setTimeout(() => {
          clock += 5000;
          f();
        }, 1)
      : REAL.setTimeout(f, ms);

  t.after(() => {
    globalThis.document = REAL.document;
    globalThis.window = REAL.window;
    globalThis.requestAnimationFrame = REAL.requestAnimationFrame;
    globalThis.setTimeout = REAL.setTimeout;
    Date.now = REAL.DateNow;
  });

  const post = (n) => ({ post_number: n, id: n, topic_id: 42 });
  const t42 = { id: 42 };
  const r42 = { id: 42, basePath: "/t/topic/42" };
  const discourseUrl = { container: { lookup: () => ({}) } };
  const processNode = (tp, n) => ({ post: n, children: (n.children || []).map((x) => processNode(tp, x)) });

  for (const kind of ["race", "raceCancel", "noop", "context", "limited"]) {
    const c = {
      topic: t42,
      rootNodes: [processNode(t42, post(2))],
      sort: "old",
      page: "0",
      hasMoreRoots: kind.startsWith("race"),
      loadMoreRoots() {},
      setFocusedPostNumber(n) {
        assert.equal(n, 77);
      }
    };
    const calls = [];
    const requests = [];
    const pending = [];
    const ajax = (url) => {
      if (kind === "limited") {
        requests.push(url);
        return Promise.reject({ jqXHR: { status: 429 } });
      }
      if (url.includes("/context/")) return Promise.resolve({ target_post: post(77) });
      requests.push(url);
      return new Promise((resolve) => pending.push(resolve));
    };
    const isolation = createControllerIsolation({ ajax, process: processNode, routeId: () => 42 });
    isolation.bind(c);
    const host = {
      route: () => r42,
      pending: () => 77,
      sort: () => c.sort,
      mode: () => "tree",
      controller: () => c,
      context: () => ({ discourseUrl }),
      page: {
        require: (name) =>
          name.endsWith("ajax") ? { ajax } : { default: (store, tp, n) => processNode(tp, n) }
      },
      onError: () => calls.push("error"),
      align: () => calls.push("align"),
      onClearError() {},
      inContext: () => kind === "context",
      navigate: () => {
        calls.push("navigate");
        return true;
      },
      clearTarget: () => calls.push("clear"),
      onSuccess: () => calls.push("success")
    };
    const nav = createFloorNavigation(host);
    shown = kind !== "noop";
    const locate = nav.focus(r42, t42, discourseUrl);
    await tick();
    if (kind.startsWith("race")) {
      assert.equal(c.loadingMore, true);
      const scroll = c.loadMoreRoots();
      assert.equal(scroll, c.loadMoreRoots());
      assert.equal(requests.length, 1);
      assert.match(requests[0], /page=1&sort=old/);
      if (kind === "raceCancel") nav.cancel();
      const newRoot = { ...post(2), children: [post(3)] };
      pending[0]({ page: 1, roots: [newRoot, structuredClone(newRoot), post(77)], has_more_roots: false });
      assert.equal(await scroll, true);
      assert.equal(c.page, 1);
      assert.equal(c.rootNodes.length, 2);
      assert.equal(c.rootNodes[0].children.length, 1);
      assert.equal(c.loadingMore, false);
    }
    const ok = await locate;
    if (kind === "limited") {
      assert.equal(ok, false);
      assert.deepEqual(calls, ["error"]);
      assert.equal(requests.length, 1);
      for (let i = 0; i < 100; i++) assert.equal(await nav.focus(r42, t42, discourseUrl), false);
      assert.equal(requests.length, 1);
      nav.resetFailure();
      await nav.focus(r42, t42, discourseUrl);
      assert.equal(requests.length, 2);
    } else if (kind === "raceCancel") {
      assert.equal(ok, false);
      assert.deepEqual(calls, []);
    } else if (kind === "noop") {
      assert.equal(ok, false);
      assert.deepEqual(calls, ["navigate", "error"]);
    } else {
      assert.equal(ok, true);
      assert.deepEqual(calls.slice(-3), ["align", "clear", "success"]);
      assert.equal(highlight, true);
    }
    nav.clearHighlight();
    assert.equal(highlight, false);
    isolation.destroy();
  }
});
