import test from "node:test";
import assert from "node:assert/strict";
import { safeStorage, createReadingStore } from "../src/storage.js";
import { createReadingSession } from "../src/reading.js";

const tick = () => new Promise((r) => setImmediate(r));

test("createReadingStore handles legacy records, dual tabs, stale writes, 100-topic pruning, and 30-day TTL", () => {
  const m = new Map();
  const writes = [];
  const storage = {
    keys: (p) => Array.from(m.keys()).filter((k) => k.startsWith(p)),
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      m.set(k, v);
      writes.push(k);
    },
    removeItem: (k) => m.delete(k)
  };
  let now = 1000;
  const store = () => createReadingStore(storage, "read", () => now);
  const data = { postNumber: 7, offset: 42, sort: "old" };
  m.set("read", JSON.stringify({ 99: { ...data, savedAt: 500 } }));

  const a = store();
  const b = store();
  assert.equal(b.get(99).postNumber, 7);

  a.save(1, data);
  a.flush();
  b.flush();
  assert.equal(writes.length, 1);

  b.save(2, data);
  b.flush();
  assert.equal(a.get(2).postNumber, 7);
  assert.equal(b.get(1).postNumber, 7);

  a.save(1, data);
  now++;
  b.save(1, { ...data, postNumber: 9 });
  b.flush();
  a.flush();
  assert.equal(a.get(1).postNumber, 9);

  for (let i = 100; i < 201; i++) {
    now++;
    a.save(i, data);
  }
  a.flush();
  assert.equal(m.size, 101);
  assert.equal(b.get(100), null);
  assert.equal(b.get(101).postNumber, 7);

  now += 31 * 86400000;
  assert.equal(store().get(200), null);
});

test("safeStorage falls back to in-memory map when storage throws", (t) => {
  const prevWin = globalThis.window;
  globalThis.window = {};
  Object.defineProperty(globalThis.window, "localStorage", {
    get() {
      throw new Error("blocked");
    }
  });
  t.after(() => {
    globalThis.window = prevWin;
  });

  const fallback = safeStorage("localStorage");
  fallback.setItem("key", "ok");
  assert.equal(fallback.getItem("key"), "ok");
  assert.deepEqual(fallback.keys("k"), ["key"]);
  fallback.removeItem("key");
  assert.equal(fallback.getItem("key"), null);
});

test("createReadingSession flushes on visibilitychange without duplicate pagehide write and aligns across delayed resize", async (t) => {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  };
  t.after(() => {
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.ResizeObserver = prev.ResizeObserver;
    globalThis.requestAnimationFrame = prev.requestAnimationFrame;
    globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
  });

  globalThis.requestAnimationFrame = (fn) => setImmediate(fn);
  globalThis.cancelAnimationFrame = () => {};

  {
    const view = { isConnected: true };
    const listeners = {};
    const saved = new Map();
    let position = 33;
    globalThis.window = {
      innerHeight: 800,
      scrollY: 300,
      scrollBy() {
        this.scrollY = 330;
      },
      localStorage: {
        setItem: (k, v) => saved.set(k, JSON.parse(v)),
        getItem: () => null
      },
      addEventListener: (k, f) => (listeners[k] = f),
      removeEventListener() {}
    };
    globalThis.document = {
      hidden: false,
      addEventListener: globalThis.window.addEventListener,
      removeEventListener() {}
    };

    const read = createReadingSession({ context: () => ({ topicId: 42, account: "demo", sort: "old" }) });
    read.bind(view);
    read.register({
      isConnected: true,
      dataset: { postNumber: "8" },
      getBoundingClientRect: () => ({ top: position, bottom: 160 })
    });
    listeners.wheel({ isTrusted: true, type: "wheel" });
    listeners.scroll();
    globalThis.document.hidden = true;
    listeners.visibilitychange();
    assert.equal([...saved.values()][0].postNumber, 8);
    position = 64;
    listeners.pagehide();
    assert.equal([...saved.values()][0].offset, 33);
    read.destroy();
  }

  {
    let notify;
    let active = false;
    const events = {};
    let max = 330;
    let amount = 0;
    globalThis.document = {
      hidden: false,
      addEventListener: (k, f) => (events[k] = f),
      removeEventListener() {}
    };
    globalThis.ResizeObserver = class {
      constructor(fn) {
        notify = fn;
      }
      observe() {
        active = true;
      }
      disconnect() {
        active = false;
      }
    };
    globalThis.window = {
      innerHeight: 800,
      scrollY: 300,
      localStorage: { getItem: () => null },
      addEventListener: (k, f) => (events[k] = f),
      removeEventListener() {},
      scrollBy({ top }) {
        amount++;
        this.scrollY = Math.min(max, this.scrollY + top);
      }
    };

    const read = createReadingSession({ context: () => ({ topicId: 42, account: "x", sort: "old" }) });
    const atBottom = { isConnected: true, getBoundingClientRect: () => ({ height: 150, top: 900 - globalThis.window.scrollY }) };
    read.bind({ isConnected: true });
    read.align(atBottom, 96);
    assert.equal(globalThis.window.scrollY, 330);
    events.scroll();
    assert.equal(active, true);

    max = 1000;
    notify();
    await tick();
    assert.equal(globalThis.window.scrollY, 804);
    assert.equal(amount, 2);

    events.scroll();
    globalThis.window.scrollY -= 40;
    events.scroll();
    assert.equal(active, false);
    read.destroy();
  }
});
