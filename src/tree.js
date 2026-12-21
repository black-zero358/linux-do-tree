export const postNumber = (node) => Number(node?.post?.post_number);

// At the site's depth cap, a single list can contain several generations.
// Rebuild one branch at a time. Post numbers are local to a topic, and a
// parent always precedes its replies, even if the selected sort does not.
export function rebuildReplies(nodes, parent, pending = null) {
  if (!nodes?.length || !Number.isSafeInteger(parent)) return nodes;
  const entries = new Map();
  const seen = new Set();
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
    else changed = true; // Still collect descendants from the other copy.
    queue(node.children || [], number);
  }
  const roots = [];
  for (const [number, entry] of entries) {
    const replyTo = Number(entry.node.post.reply_to_post_number);
    let owner = entry.owner;
    if (replyTo > parent && replyTo < number && Number.isSafeInteger(replyTo)) {
      if (entries.has(replyTo)) owner = replyTo;
      else if (pending && owner === parent) {
        // Newest/top sorting can deliver the child on an earlier page.
        entry.pending = true;
        changed = true;
        continue;
      }
    }
    if (owner !== entry.owner) changed = true;
    (owner === parent ? roots : entries.get(owner).children).push(number);
  }
  if (!changed) return nodes;
  // Materialize bottom-up without recursion or changes to Discourse models.
  // Rendering order is the first-seen order, not the construction order.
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

export function rebuildBranch(node) {
  const children = rebuildReplies(node.children, postNumber(node));
  return children === node.children ? node : { ...node, children };
}

export function findPath(roots, target, cachedChildren) {
  const stack = roots.map((node) => ({ node, parent: null })).reverse();
  const visited = new Set();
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

export function mergeNode(existing, incoming) {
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
      const next = existingChildren.slice();
      next.push(incomingChild);
      return { ...existing, children: next };
    }
    const merged = mergeNode(existingChildren[matchIndex], incomingChild);
    if (merged === existingChildren[matchIndex]) return existing;
    const next = existingChildren.slice();
    next[matchIndex] = merged;
    return { ...existing, children: next };
  }
  let children = existingChildren || [];
  let cloned = !existingChildren;
  const indexes = new Map();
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

export function dedupeRoots(roots) {
  const groups = new Map();
  roots.forEach((root, index) => {
    const number = postNumber(root);
    if (!Number.isSafeInteger(number)) return;
    const group = groups.get(number) || [];
    group.push({ root, index });
    groups.set(number, group);
  });
  const replacements = new Map();
  const removed = new Set();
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
  return roots.flatMap((root, index) => (removed.has(index) ? [] : [replacements.get(index) || root]));
}

export class NavigationCancelled extends Error {}

export async function loadContextChain({ target, topicId, request, process, assertCurrent }) {
  const visited = new Set();
  let requested = target;
  let tail = null;
  for (let hop = 0; hop < 32; hop++) {
    assertCurrent();
    if (visited.has(requested)) throw new Error("祖先链出现循环");
    visited.add(requested);
    const data = await request(requested);
    assertCurrent();
    if (Number(data?.target_post?.post_number) !== requested) throw new Error("楼层响应不匹配");
    const raw = [...(data.ancestor_chain || []), data.target_post];
    const numbers = new Set();
    for (const post of raw) {
      const number = Number(post.post_number);
      if (
        !Number.isSafeInteger(number) ||
        number < 1 ||
        numbers.has(number) ||
        (post.topic_id != null && Number(post.topic_id) !== topicId)
      ) {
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
