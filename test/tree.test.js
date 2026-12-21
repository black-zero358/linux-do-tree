import test from "node:test";
import assert from "node:assert/strict";
import {
  rebuildReplies,
  rebuildBranch,
  findPath,
  mergeNode,
  dedupeRoots,
  loadContextChain
} from "../src/tree.js";
import { nodesBelongToTopic } from "../src/isolation.js";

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

test("rebuildReplies restores deep branches, deduplicates copies, preserves model identity, and is idempotent", () => {
  const raw43 = [node(45, batch(53, 55, 56))];
  const raw53 = batch(55, 56, 59);
  const raw45 = batch(53, 55, 56, 59);

  assert.deepEqual(pathNumbers(raw43, 56), [45, 56]);
  assert.deepEqual(pathNumbers(raw53, 56), [56]);

  const r43 = rebuildReplies(raw43, 43);
  const r53 = rebuildReplies(raw53, 53);
  const r45 = rebuildReplies(raw45, 45);
  assert.deepEqual(pathNumbers(r43, 56), [45, 53, 55, 56]);
  assert.deepEqual(pathNumbers(r53, 59), [55, 56, 59]);
  assert.deepEqual(pathNumbers(r45, 59), [53, 55, 56, 59]);
  assert.equal(r43[0].children[0].post, raw43[0].children[0].post);
  assert.equal(r43[0].children[0]._renderKey, ids[53]);
  assert.equal(raw43[0].children.length, 3);
  assert.equal(rebuildReplies(r43, 43), r43);

  const mixed = rebuildReplies([node(53, r53), ...raw45, node(56, [node(59)])], 45);
  assertUnique(mixed, [53, 55, 56, 59]);
  assert.deepEqual(pathNumbers(mixed, 59), [53, 55, 56, 59]);
});

test("rebuildReplies handles all 720 arrival permutations, 2000-level chains, malformed pointers, and deleted placeholders", () => {
  let trials = 0;
  for (const order of permutations([53, 55, 56, 59, 60, 61])) {
    const forest = rebuildReplies(batch(...order), 45);
    assertUnique(forest, [53, 55, 56, 59, 60, 61]);
    assert.deepEqual(pathNumbers(forest, 59), [53, 55, 56, 59]);
    assert.deepEqual(
      Array.from(forest, (n) => n.post.post_number),
      order.filter((n) => parents[n] === 45)
    );
    assert.deepEqual(
      Array.from(forest.find((n) => n.post.post_number === 53).children, (n) => n.post.post_number),
      order.filter((n) => parents[n] === 53)
    );
    trials++;
  }
  assert.equal(trials, 720);

  const deep = rebuildReplies(
    Array.from({ length: 2000 }, (_, i) => node(2001 - i, [], 2000 - i)),
    1
  );
  assert.equal(pathNumbers(deep, 2001).length, 2000);

  const malformed = [node(53, [], 55), node(55, [], 53), node(60, [], 60)];
  assertUnique(rebuildReplies(malformed, 45), [53, 55, 60]);

  const placeholder = node(53);
  placeholder.post.deleted_post_placeholder = true;
  delete placeholder.post.topic_id;
  const deleted = rebuildReplies([node(55), placeholder, node(56)], 45);
  assert.deepEqual(pathNumbers(deleted, 56), [53, 55, 56]);
  assert.equal(nodesBelongToTopic(deleted, topic.id), true);
});

test("mergeNode, rebuildBranch, and dedupeRoots preserve official roots and avoid redundant clones", () => {
  const official = node(8, [node(13)]);
  const focused = { ...node(8, [node(13, [node(20)])]), __ldrFocusedRoot: true };
  const other = node(45);

  const deduped = dedupeRoots([focused, official, other]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].post, official.post);
  assert.equal(deduped[0].__ldrFocusedRoot, undefined);
  assert.deepEqual(pathNumbers(deduped, 20), [8, 13, 20]);
  assert.equal(dedupeRoots(deduped), deduped);

  assert.equal(mergeNode(official, official), official);
  assert.equal(rebuildBranch(official), official);
});

test("loadContextChain stitches two-segment 9-level chains and rejects cycles and wrong-topic posts", async () => {
  const post = (n) => node(n).post;
  const process = (p) => ({ post: p, children: (p.children || []).map(process) });
  const requests = [];

  const expanded = await loadContextChain({
    topicId: topic.id,
    target: 59,
    process,
    assertCurrent() {},
    request: async (n) => {
      requests.push(n);
      if (n === 59) {
        return { ancestor_chain: [43, 45, 53, 55, 56].map(post), target_post: post(59), ancestors_truncated: true };
      }
      return {
        ancestor_chain: [1, 8, 13, 20].map(post),
        target_post: { ...post(43), children: [{ ...post(45), children: [56, 53].map(post) }] }
      };
    }
  });
  assert.deepEqual(requests, [59, 43]);
  assert.deepEqual(pathNumbers([expanded], 59), [8, 13, 20, 43, 45, 53, 55, 56, 59]);
  assertUnique([expanded], [8, 13, 20, 43, 45, 53, 55, 56, 59]);

  await assert.rejects(
    loadContextChain({
      target: 10,
      topicId: 42,
      process,
      assertCurrent() {},
      request: async (n) => ({ target_post: { post_number: n, id: n, topic_id: 42 }, ancestors_truncated: true })
    }),
    /循环/
  );
  await assert.rejects(
    loadContextChain({
      target: 10,
      topicId: 42,
      process,
      assertCurrent() {},
      request: async (n) => ({ target_post: { post_number: n, id: n, topic_id: 777 } })
    }),
    /数据无效/
  );
});
