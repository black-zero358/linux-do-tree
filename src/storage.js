export function safeStorage(name) {
  let storage;
  try {
    storage = window[name];
  } catch {
    /* blocked storage: use tab memory */
  }
  const memory = new Map();
  return {
    keys(prefix) {
      const keys = new Set(memory.keys());
      try {
        for (let i = 0; i < storage.length; i++) keys.add(storage.key(i));
      } catch {}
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

// One record per account/topic prevents stale tabs from overwriting other topics.
// The old aggregate is read-only, so downgrading does not destroy old progress.
export function createReadingStore(storage, key, now = Date.now) {
  const prefix = key + ":topic:";
  const dirty = new Map();
  function read(k) {
    try {
      return JSON.parse(storage.getItem(k));
    } catch {
      return null;
    }
  }
  function valid(v, at) {
    return (
      Number.isSafeInteger(v?.postNumber) &&
      v.postNumber > 1 &&
      Number.isFinite(v.offset) &&
      ["old", "new", "top"].includes(v.sort) &&
      Number.isFinite(v.savedAt) &&
      at - v.savedAt < 30 * 864e5
    );
  }
  function latest(id) {
    const saved = read(prefix + id);
    const pending = dirty.get(id);
    return pending && !(saved?.savedAt > pending.savedAt) ? pending : saved;
  }
  function prune(at) {
    const keys = storage.keys?.(prefix);
    if (!keys) return;
    const records = keys
      .filter((k) => /^\d+$/.test(k.slice(prefix.length)))
      .map((k) => [k, read(k)])
      .sort((a, b) => (b[1]?.savedAt || 0) - (a[1]?.savedAt || 0));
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
