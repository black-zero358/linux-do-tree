import test from "node:test";
import assert from "node:assert/strict";
import { findPath } from "../src/tree.js";
import {
  prepareRootPage,
  nodesBelongToTopic,
  installChildIsolation,
  installReplyEventIsolation,
  createControllerIsolation
} from "../src/isolation.js";

const topic = { id: 3398177 };
const parents = { 8: 1, 13: 8, 20: 13, 43: 20, 45: 43, 53: 45, 55: 53, 56: 55, 59: 56, 60: 53, 61: 45 };
const ids = { 45: 26354011, 53: 26354331, 55: 26354400, 56: 26354513, 59: 26354602 };
const node = (n, children = [], p = parents[n], t = topic.id) => ({
  post: { id: ids[n] || n, topic_id: t, post_number: n, reply_to_post_number: p },
  children,
  _renderKey: ids[n] || n
});
const batch = (...ns) => ns.map((n) => node(n));
const pathNumbers = (nodes, n) => Array.from(findPath(nodes, n) || [], (x) => x.post.post_number);

function assertUnique(nodes, expected) {
  const found = [];
  const stack = [...nodes];
  while (stack.length) {
    const x = stack.pop();
    found.push(x.post.post_number);
    assert(found.length <= expected.length, "duplicate or cycle");
    stack.push(...x.children);
  }
  assert.deepEqual(found.sort((a, b) => a - b), expected);
}

function* permutations(list) {
  if (!list.length) {
    yield [];
    return;
  }
  for (const x of list) {
    for (const rest of permutations(list.filter((n) => n !== x))) yield [x, ...rest];
  }
}

class FakeElement {
  dataset = {};
  children = [];
  append(...items) {
    this.children.push(...items);
    for (const x of items) if (typeof x === "object") x.parentNode = this;
  }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
    this.parentNode = null;
  }
  setAttribute() {}
  addEventListener(name, fn) {
    this[name] = fn;
  }
}

test("installChildIsolation handles flat pagination, 720 3-page deliveries, cache remounts, topic isolation, and restore", () => {
  class View {
    constructor(parent, direct, preloaded, cache = new Map(), depth = 4) {
      this.args = {
        parentPostNumber: parent,
        topic,
        sort: "old",
        directReplyCount: direct,
        totalDescendantCount: 4,
        depth,
        preloadedChildren: preloaded,
        fetchedChildrenCache: cache
      };
      this._hydrateFromArgs();
    }
    get identityKey() {
      return [this.args.topic.id, this.args.parentPostNumber, this.args.sort].join(":");
    }
    get usesFlatDescendantPagination() {
      return this.args.depth + 1 >= 5;
    }
    get expectedCount() {
      return this.usesFlatDescendantPagination ? this.args.totalDescendantCount : this.args.directReplyCount;
    }
    _hydrateFromArgs() {
      if (this._identityKey === this.identityKey) return;
      this._identityKey = this.identityKey;
      this._activeCacheKey = [this.args.topic.id, this.args.parentPostNumber].join(":");
      const v = this.args.fetchedChildrenCache.get(this._activeCacheKey);
      this.childNodes = v?.childNodes || this.args.preloadedChildren || [];
      this.loaded = !!v || !!this.childNodes.length;
      this._fetchedFromServer = !!v?.fetchedFromServer;
      this.hasMore = this.expectedCount > this.childNodes.length;
    }
    loadChildren() {
      this.reloads = (this.reloads || 0) + 1;
    }
    _reportToCache() {
      this.args.fetchedChildrenCache.set(this._activeCacheKey, {
        childNodes: this.childNodes,
        hasMore: this.hasMore,
        fetchedFromServer: this._fetchedFromServer
      });
    }
    receive(list, more = false) {
      this.childNodes = [
        ...this.childNodes,
        ...list.filter((x) => !this.childNodes.some((y) => y.post.id === x.post.id))
      ];
      this.hasMore = more;
      this.loaded = this._fetchedFromServer = true;
      this._reportToCache();
    }
  }

  let active = true;
  const restore = installChildIsolation(View.prototype, (id) => active && id === topic.id);
  const raw53 = batch(55, 56, 59);
  const raw45 = batch(53, 55, 56, 59);

  const cache = new Map();
  const a = new View(45, 1, batch(53, 55, 56), cache);
  assert.equal(a.expectedCount, 1);
  assert.equal(a.hasMore, false);
  assert.deepEqual(pathNumbers(a.childNodes, 56), [53, 55, 56]);
  a._reportToCache();

  const again = new View(45, 1, [], cache);
  assert.equal(again.hasMore, false);
  assert.equal(again.childNodes, a.childNodes);

  const b = new View(53, 1, [], cache, 5);
  b.receive(raw53);
  assert.deepEqual(pathNumbers(b.childNodes, 59), [55, 56, 59]);
  assert.equal(b.hasMore, false);

  const controller = { topic, rootNodes: [node(45, raw45)], sort: "old", fetchedChildrenCache: cache };
  const isolation = createControllerIsolation({ routeId: () => topic.id, rebuild: () => true });
  isolation.bind(controller);
  const find = (n) => cache.get(topic.id + ":" + n.post.post_number)?.childNodes;
  assert.deepEqual(
    Array.from(findPath(controller.rootNodes, 59, find), (x) => x.post.post_number),
    [45, 53, 55, 56, 59]
  );
  isolation.destroy();

  for (const order of permutations([53, 55, 56, 59, 60, 61])) {
    const pages = new Map();
    let view = new View(45, 2, [], pages);
    for (let i = 0; i < order.length; i += 2) {
      view.receive(batch(...order.slice(i, i + 2)), i < 4);
      assert.equal(view.hasMore, view.childNodes.length < 2 && i < 4);
      view = new View(45, 2, [], pages);
    }
    assertUnique(view.childNodes, [53, 55, 56, 59, 60, 61]);
    assert.deepEqual(pathNumbers(view.childNodes, 59), [53, 55, 56, 59]);
    assert.deepEqual(
      Array.from(view.childNodes.find((n) => n.post.post_number === 53).children, (n) => n.post.post_number),
      order.filter((n) => parents[n] === 53)
    );
    assert.equal(view.hasMore, false);
  }

  const overlap = new View(45, 2, batch(53, 55, 56));
  assert.equal(overlap.hasMore, true);
  overlap.receive(batch(53, 55, 56, 59, 61));
  assertUnique(overlap.childNodes, [53, 55, 56, 59, 61]);
  assert.equal(overlap.hasMore, false);

  const split = new View(45, 1, []);
  split.receive(batch(53, 56), true);
  assert.equal(split.hasMore, false);
  assert.deepEqual(Array.from(split.childNodes, (n) => n.post.post_number), [53]);
  split._reportToCache();
  const restored = new View(45, 1, [], split.args.fetchedChildrenCache);
  assert.deepEqual(Array.from(restored.childNodes, (n) => n.post.post_number), [53]);
  assert.equal(restored.hasMore, false);
  const next = new View(53, 1, [], split.args.fetchedChildrenCache, 5);
  next.receive(raw53);
  assert.deepEqual(
    Array.from(
      findPath(
        restored.childNodes,
        59,
        (n) => split.args.fetchedChildrenCache.get(topic.id + ":" + n.post.post_number)?.childNodes
      ),
      (n) => n.post.post_number
    ),
    [53, 55, 56, 59]
  );

  const wrong = new Map([[topic.id + ":45", { childNodes: [node(53, [], 45, 12)] }]]);
  const isolated = new View(45, 1, raw45, wrong);
  assert.equal(wrong.size, 0);
  assert.deepEqual(pathNumbers(isolated.childNodes, 59), [53, 55, 56, 59]);
  const oldCache = isolated.args.fetchedChildrenCache;
  isolated.args.fetchedChildrenCache = new Map();
  isolated._reportToCache();
  assert.equal(oldCache.size + isolated.args.fetchedChildrenCache.size, 0);

  active = false;
  assert.equal(new View(45, 1, raw45).childNodes, raw45);
  active = true;
  restore();
  const native = new View(45, 1, raw45);
  assert.equal(native.childNodes, raw45);
  assert.equal(native.expectedCount, 4);
  assert.equal(nodesBelongToTopic([node(53)], topic.id), true);
});

test("installReplyEventIsolation blocks cross-topic child-created events and restores cleanly", () => {
  const seen = [];
  const bus = {
    trigger(name, payload) {
      seen.push([name, payload]);
      return "ok";
    }
  };
  const restore = installReplyEventIsolation(bus, () => 42);
  assert.equal(bus.trigger("nested-replies:child-created", { topicId: 99, post: { topic_id: 99 } }), undefined);
  assert.equal(bus.trigger("nested-replies:child-created", { topicId: 42, post: { topic_id: 99 } }), undefined);
  assert.equal(bus.trigger("nested-replies:child-created", { topicId: 42, post: { topic_id: 42 } }), "ok");
  assert.equal(bus.trigger("other:event", { topicId: 99 }), "ok");
  assert.equal(seen.length, 2);
  restore();
  assert.equal(bus.trigger("nested-replies:child-created", { topicId: 99, post: { topic_id: 99 } }), "ok");
});

test("createControllerIsolation validates pages, pauses after failure, retries manually, and cleans up on route/sort changes", async (t) => {
  const prevDoc = globalThis.document;
  const view = new FakeElement();
  globalThis.document = {
    createElement: () => new FakeElement(),
    querySelector: () => view
  };
  t.after(() => {
    globalThis.document = prevDoc;
  });

  let route = 3370756;
  let calls = 0;
  let respond;
  const id = route;
  const post = (n) => ({ post_number: n, topic_id: id, id: n });
  const ph = {
    id: 26157271,
    post_number: 28,
    deleted_post_placeholder: true,
    children: [{ ...post(30), children: [post(31)] }]
  };
  const page = () => ({ page: 1, roots: [post(26), post(27), structuredClone(ph), post(29)], has_more_roots: false });
  const processNode = (tp, n) => ({ post: n, children: (n.children || []).map((x) => processNode(tp, x)) });
  const host = {
    routeId: () => route,
    process: processNode,
    ajax: async (url) => {
      calls++;
      assert.match(url, /page=1&sort=old/);
      return respond();
    }
  };
  const make = () => ({ topic: { id }, page: 0, sort: "old", rootNodes: [], hasMoreRoots: true, loadMoreRoots() {} });

  const iso = createControllerIsolation(host);
  const c = make();
  iso.bind(c);

  const nested = page();
  nested.roots[2].children[0].children = [structuredClone(ph)];
  assert.equal(prepareRootPage(nested, 1, id)[2].children[0].children[0].topic_id, id);
  for (const n of [
    { id: 5 },
    { ...ph, topic_id: 22 },
    { ...ph, topic: { id: 22 } },
    { ...ph, children: [post(3), { topic_id: 44 }] }
  ]) {
    assert.throws(() => prepareRootPage({ page: 1, roots: [n] }, 1, id), /所属话题/);
  }
  assert.throws(() => prepareRootPage(page(), 2, id), /分页响应/);

  respond = () => {
    throw new Error("offline");
  };
  await c.loadMoreRoots();
  assert.equal(view.children.length, 1);
  for (let i = 0; i < 100; i++) {
    iso.bind(c);
    await c.loadMoreRoots();
  }
  assert.equal(calls, 1);
  assert.equal(c.page, 0);
  assert.equal(c.loadingMore, false);

  const retry = () => view.children[0].children[1].click();
  const tick = () => new Promise((r) => setImmediate(r));
  respond = () => ({ ...page(), page: 3 });
  retry();
  await tick();
  assert.equal(calls, 2);
  assert.equal(view.children.length, 1);

  respond = page;
  const button = view.children[0].children[1];
  button.click();
  button.click();
  await tick();
  assert.equal(calls, 3);
  assert.equal(c.page, 1);
  assert.equal(c.hasMoreRoots, false);
  assert.equal(view.children.length, 0);
  assert.equal(c.rootNodes[2].post.topic_id, id);
  assert.equal(c.rootNodes[2].children[0].children[0].post.post_number, 31);

  const b = make();
  iso.bind(b);
  let finish;
  respond = () => new Promise((r) => (finish = r));
  const req = b.loadMoreRoots();
  route = 111;
  finish(page());
  await req;
  assert.equal(b.page, 0);
  assert.equal(b.loadingMore, false);
  assert.equal(view.children.length, 0);

  route = id;
  respond = () => Promise.reject(new Error("offline"));
  await b.loadMoreRoots();
  assert.equal(view.children.length, 1);
  b.sort = "top";
  iso.bind(b);
  assert.equal(view.children.length, 0);
  iso.destroy();
});

test("regression: sync(controller) rebuilds rootNodes and cache once host.rebuild becomes true without bumping epoch", async () => {
  let rebuildReady = false;
  let resolvePage;
  const notified = [];
  const raw45 = batch(53, 55, 56, 59);
  const cache = new Map([[`${topic.id}:45`, { childNodes: batch(53, 55, 56, 59) }]]);
  const controller = {
    topic,
    page: 0,
    sort: "old",
    hasMoreRoots: true,
    rootNodes: [node(45, raw45)],
    fetchedChildrenCache: cache,
    expansionState: new Map(),
    loadMoreRoots() {}
  };
  const iso = createControllerIsolation({
    routeId: () => topic.id,
    rebuild: () => rebuildReady,
    notify: (_, key) => notified.push(key),
    process: (_, p) => ({ post: p, children: [] }),
    ajax: () => new Promise((r) => (resolvePage = r))
  });

  // Initial bind occurs before post-children module finishes lazy-loading.
  iso.bind(controller);
  assert.deepEqual(pathNumbers(controller.rootNodes, 59), [45, 59]);
  assert.deepEqual(pathNumbers(cache.get(`${topic.id}:45`).childNodes, 59), [59]);

  // Start an in-flight loadMoreRoots request, then flip rebuildReady -> true and re-sync.
  const pendingPage = controller.loadMoreRoots();
  rebuildReady = true;
  iso.bind(controller);

  // Already-loaded rootNodes and cache are rebuilt without invalidating the in-flight page epoch.
  assert.deepEqual(pathNumbers(controller.rootNodes, 59), [45, 53, 55, 56, 59]);
  assert.deepEqual(pathNumbers(cache.get(`${topic.id}:45`).childNodes, 59), [53, 55, 56, 59]);
  assert.ok(notified.includes("fetchedChildrenCache"));

  resolvePage({ page: 1, roots: [{ id: 99, topic_id: topic.id, post_number: 99 }], has_more_roots: false });
  assert.equal(await pendingPage, true);
  assert.equal(controller.page, 1);
  assert.equal(controller.rootNodes.length, 2);
  iso.destroy();
});
