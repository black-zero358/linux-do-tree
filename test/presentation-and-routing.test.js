import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseReplyPostNumber,
  parsePath,
  fullTopicUrl,
  formatRouteUrl,
  shouldPreactivateTopicLink
} from "../src/routing.js";
import { createPresentation } from "../src/presentation.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("routing helpers parse paths, normalize URLs, and guard preactivation", () => {
  assert.equal(parseReplyPostNumber("12"), 12);
  assert.equal(parseReplyPostNumber("0"), null);
  assert.equal(parseReplyPostNumber("abc"), null);

  assert.deepEqual(parsePath("/t/3370756/31"), {
    basePath: "/t/3370756",
    id: 3370756,
    slug: "topic",
    postNumber: 31
  });
  assert.deepEqual(parsePath("/t/my-topic/3370756/18"), {
    basePath: "/t/my-topic/3370756",
    id: 3370756,
    slug: "my-topic",
    postNumber: 18
  });
  assert.equal(parsePath("/latest"), null);

  const route = parsePath("/t/topic/42/13");
  assert.equal(
    fullTopicUrl(route, "https://linux.do/t/topic/42/13?context=0&collapse_replies=true&sort=old"),
    "https://linux.do/t/topic/42?sort=old"
  );
  assert.equal(formatRouteUrl("https://linux.do/t/topic/42?foo=1", "tree", "old"), "/t/topic/42?foo=1&sort=old");
  assert.equal(
    formatRouteUrl("https://linux.do/t/topic/42?sort=old&context=0&collapse_replies=1#x", "native", "old"),
    "/t/topic/42#x"
  );

  const row = { matches: () => false };
  const bookmarkRow = { matches: (sel) => sel === ".bookmark-list-item" };
  const link = { closest: () => row };
  const bookmarkLink = { closest: () => bookmarkRow };
  assert.equal(shouldPreactivateTopicLink(link, null, null, "/latest"), true);
  assert.equal(shouldPreactivateTopicLink(bookmarkLink, null, null, "/latest"), false);
  assert.equal(shouldPreactivateTopicLink(link, null, null, "/my/messages"), false);
  assert.equal(shouldPreactivateTopicLink(link, { id: 42 }, { id: 42, archetype: "regular" }, "/t/topic/42"), true);
  assert.equal(shouldPreactivateTopicLink(link, { id: 42 }, { id: 42, archetype: "private_message" }, "/t/topic/42"), false);
});

test("presentation decorates floor links, clamps long code blocks, and recovers stale cloaked placeholders", async (t) => {
  const prev = {
    document: globalThis.document,
    IntersectionObserver: globalThis.IntersectionObserver,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    setTimeout: globalThis.setTimeout
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.IntersectionObserver = prev.IntersectionObserver;
    globalThis.ResizeObserver = prev.ResizeObserver;
    globalThis.requestAnimationFrame = prev.requestAnimationFrame;
    globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
    globalThis.setTimeout = prev.setTimeout;
  });

  class FakeNode {
    constructor(tag, classes = [], attrs = {}) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.classSet = new Set(classes);
      this.attrs = { ...attrs };
      this.dataset = {};
      this.children = [];
      this.parentElement = null;
      this.isConnected = true;
      this.style = {
        props: new Map(),
        setProperty(k, v) {
          this.props.set(k, v);
        },
        removeProperty(k) {
          this.props.delete(k);
        }
      };
      this.classList = {
        add: (...cs) => cs.forEach((c) => this.classSet.add(c)),
        remove: (...cs) => cs.forEach((c) => this.classSet.delete(c)),
        contains: (c) => this.classSet.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this.classSet.has(c) : Boolean(force);
          next ? this.classSet.add(c) : this.classSet.delete(c);
          return next;
        }
      };
    }
    get className() {
      return [...this.classSet].join(" ");
    }
    set className(v) {
      this.classSet = new Set(String(v).split(/\s+/).filter(Boolean));
    }
    get firstElementChild() {
      return this.children[0] || null;
    }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return this.parentElement.children[idx + 1] || null;
    }
    append(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    after(node) {
      if (!this.parentElement) return;
      const list = this.parentElement.children;
      const existing = list.indexOf(node);
      if (existing !== -1) list.splice(existing, 1);
      node.parentElement = this.parentElement;
      list.splice(list.indexOf(this) + 1, 0, node);
    }
    remove() {
      if (!this.parentElement) return;
      const list = this.parentElement.children;
      const idx = list.indexOf(this);
      if (idx !== -1) list.splice(idx, 1);
      this.parentElement = null;
      this.isConnected = false;
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    getAttribute(k) {
      return this.attrs[k] ?? null;
    }
    removeAttribute(k) {
      delete this.attrs[k];
    }
    hasAttribute(k) {
      if (k === "data-ldr-owned") return Boolean(this.dataset.ldrOwned);
      if (k === "data-cloaked-post-number") return Boolean(this.dataset.cloakedPostNumber);
      return k in this.attrs;
    }
    addEventListener(k, fn) {
      this["on_" + k] = fn;
    }
    getBoundingClientRect() {
      return { top: 100 };
    }
    scrollIntoView() {}
    contains(other) {
      for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    matches(sel) {
      return sel.split(",").some((part) => {
        const s = part.trim();
        if (s === "[data-ldr-owned]") return Boolean(this.dataset.ldrOwned);
        if (s === ".nested-post--cloaked[data-cloaked-post-number]") {
          return this.classSet.has("nested-post--cloaked") && Boolean(this.dataset.cloakedPostNumber);
        }
        if (s === ".nested-post__article[data-post-number]") {
          return this.classSet.has("nested-post__article") && Boolean(this.dataset.postNumber);
        }
        if (s === ".nested-post__article") return this.classSet.has("nested-post__article");
        if (s === ".cooked") return this.classSet.has("cooked");
        if (s === ".relative-date") return this.classSet.has("relative-date");
        if (s === "time") return this.tagName === "TIME";
        if (s === "a") return this.tagName === "A";
        if (s === ".ldr-original-floor-number") return this.classSet.has("ldr-original-floor-number");
        return false;
      });
    }
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentElement) if (cur.matches(sel)) return cur;
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    getElementsByTagName(tag) {
      const upper = tag.toUpperCase();
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.tagName === upper) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  let ioCb;
  const observed = new Set();
  globalThis.IntersectionObserver = class {
    constructor(cb) {
      ioCb = cb;
    }
    observe(el) {
      observed.add(el);
    }
    unobserve(el) {
      observed.delete(el);
    }
    disconnect() {
      observed.clear();
    }
  };
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  globalThis.requestAnimationFrame = (fn) => setImmediate(fn);
  globalThis.cancelAnimationFrame = () => {};
  globalThis.setTimeout = (fn) => prev.setTimeout(fn, 2);
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag),
    querySelectorAll: () => []
  };

  let recoverCalls = 0;
  let resolveThirdRecover;
  const thirdRecover = new Promise((r) => (resolveThirdRecover = r));
  const seenArticles = [];
  const p = createPresentation({
    onArticle: (el) => seenArticles.push(el.dataset.postNumber),
    topicUrl: (n) => `/t/topic/42/${n}?sort=old`,
    recover() {
      recoverCalls++;
      if (recoverCalls >= 3) {
        resolveThirdRecover();
        return true;
      }
      return false;
    }
  });

  const view = new FakeNode("div", ["nested-view"]);
  const article = view.append(new FakeNode("article", ["nested-post__article"]));
  article.dataset.postNumber = "12";
  article.append(new FakeNode("time"));
  const cooked = article.append(new FakeNode("div", ["cooked"]));
  const pre = cooked.append(new FakeNode("pre"));
  pre.scrollHeight = 600;

  const cloaked = view.append(new FakeNode("div", ["nested-post", "nested-post--cloaked"]));
  cloaked.dataset.cloakedPostNumber = "18";

  p.bind(view, "42:old");
  await new Promise((r) => setImmediate(r));

  assert.deepEqual(seenArticles, ["12"]);
  const floorLink = article.querySelector(".ldr-original-floor-number");
  assert.equal(floorLink.textContent, "#12");
  assert.equal(floorLink.getAttribute("href"), "/t/topic/42/12?sort=old");
  assert.equal(pre.classList.contains("ldr-clamped-content"), true);
  assert.equal(pre.nextElementSibling.textContent, "展开代码");
  pre.nextElementSibling.on_click();
  assert.equal(pre.classList.contains("ldr-expanded"), true);
  assert.equal(pre.nextElementSibling.textContent, "收起代码");

  assert.equal(observed.has(cloaked), true);
  ioCb([{ target: cloaked, isIntersecting: true }]);
  await thirdRecover;
  assert.equal(recoverCalls, 3);

  p.mutations([{ type: "attributes", target: cloaked }]);
  assert.equal(observed.has(cloaked), true);
  delete cloaked.dataset.cloakedPostNumber;
  p.mutations([{ type: "attributes", target: cloaked }]);
  assert.equal(observed.has(cloaked), false);

  p.destroy();
  assert.equal(observed.size, 0);
});

test("built dist/LINUX-DO-Tree.user.js matches package.json version, preserves UTF-8, and is unminified", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const outPath = path.join(rootDir, "dist/LINUX-DO-Tree.user.js");
  assert.equal(fs.existsSync(outPath), true, "dist/LINUX-DO-Tree.user.js should exist after build");
  const code = fs.readFileSync(outPath, "utf8");
  const lines = code.split(/\r?\n/);

  assert.equal(lines[0], "// ==UserScript==");
  assert.match(code, new RegExp(`^// @version\\s+${pkg.version.replaceAll(".", "\\.")}$`, "m"));
  assert.ok(code.includes(`version: "${pkg.version}"`), "runtime version should be injected from package.json");
  assert.ok(code.includes("🌳 树状评论"), "UTF-8 Chinese/emoji strings should remain unescaped");
  assert.ok(code.includes("正在定位 #"), "toolbar locating status should be included");
  assert.ok(lines.length > 500, "output must remain unminified for Greasy Fork readability");
});
