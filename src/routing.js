export const VALID_SORTS = new Set(["top", "new", "old"]);
export const SORT_LABELS = { top: "热门", new: "最新", old: "最早" };

export function parseReplyPostNumber(segment) {
  if (!/^\d+$/.test(segment || "")) return null;
  const postNumber = Number(segment);
  return Number.isSafeInteger(postNumber) && postNumber >= 1 ? postNumber : null;
}

export function parsePath(pathname) {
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

export function fullTopicUrl(route, href = location.href) {
  const base = typeof location !== "undefined" ? location.href : href;
  const url = new URL(href, base);
  url.pathname = route.basePath;
  url.searchParams.delete("context");
  url.searchParams.delete("collapse_replies");
  return url.href;
}

export function formatRouteUrl(href, mode, sort) {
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

export function shouldPreactivateTopicLink(link, currentRoute, topic, pathname = location.pathname) {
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
