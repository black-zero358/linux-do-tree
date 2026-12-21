import { dedupeRoots } from "./tree.js";
import { safeStorage } from "./storage.js";
import { createBranchViews, createFloorNavigation } from "./focus.js";
import { createPresentation } from "./presentation.js";
import { createReadingSession } from "./reading.js";
import {
  installChildIsolation,
  installReplyEventIsolation,
  createControllerIsolation
} from "./isolation.js";
import {
  VALID_SORTS,
  SORT_LABELS,
  parseReplyPostNumber,
  parsePath,
  fullTopicUrl,
  formatRouteUrl,
  shouldPreactivateTopicLink
} from "./routing.js";
import readerStyles from "./reader.css";

const localStore = safeStorage("localStorage");
const sessionStore = safeStorage("sessionStorage");
const page = typeof unsafeWindow === "undefined" ? window : unsafeWindow;
page[Symbol.for("ldr-native-tree:runtime")]?.destroy?.();

const PREFIX = "ldr-native-tree";
const MODE_KEY = `${PREFIX}:mode`;
const SORT_KEY = `${PREFIX}:sort`;
const STYLE_ID = `${PREFIX}-style`;
const TOOLBAR_ID = `${PREFIX}-toolbar`;
const NESTED_LOADING_ID = `${PREFIX}-loading`;
const TOPIC_PREVIEW_ID = `${PREFIX}-topic-preview`;
const TOPIC_COOKED_SELECTOR = '.post-stream #post_1 .cooked, .post-stream [data-post-number="1"] .cooked';
const NESTED_TOPIC_COOKED_SELECTOR = [
  ".topic-post .cooked",
  "#post_1 .cooked",
  '[data-post-number="1"] .cooked',
  '.cooked[data-post-number="1"]'
].join(", ");
const FALSE_EMPTY_CLASS = `${PREFIX}-false-empty`;
const TARGET_KEY_PREFIX = `${PREFIX}:target:`;
const TARGET_TTL_MS = 5 * 60 * 1e3;
const INITIALIZATION_TIMEOUT_MS = 8e3;
const TOPIC_PREVIEW_WAIT_MS = 1e3;
const SORT_SYNC_TIMEOUT_MS = 12e3;
const RETRY_DELAY_MS = 100;
const NESTED_ROUTE_PATCH = Symbol.for(`${PREFIX}:nested-route-patch`);
const NESTED_POST_COLLAPSE_PATCH = Symbol.for(`${PREFIX}:nested-post-collapse-patch`);
const NAVIGATION_STATE = Symbol.for(`${PREFIX}:navigation-state`);
const JUMP_PATCH = Symbol.for(`${PREFIX}:jump-patch`);
const HISTORY_PATCH = Symbol.for(`${PREFIX}:history-patch`);
const TREE_FAILURE_MESSAGE = "树形评论暂时无法加载，请刷新重试或使用原始视图。";

const navigationState = (page[NAVIGATION_STATE] ||= {
  pendingTopicId: null,
  pendingToken: 0,
  preactivatedTopicId: null
});
let scheduled = false;
let disposed = false;
const restorePatches = [];
const isolatedPrototypes = new WeakSet();
const isolatedBuses = new WeakSet();

function getEmberNotify() {
  try {
    return page.require?.("@ember/object")?.notifyPropertyChange;
  } catch {
    return null;
  }
}

const controllerIsolation = createControllerIsolation({
  routeId: () => parseTopicPath()?.id,
  rebuild: rebuildingTopic,
  notify: (target, key) => getEmberNotify()?.(target, key),
  ajax: (url) => page.require("discourse/lib/ajax").ajax(url),
  onRetry: () => {
    floorNavigation.resetFailure();
    scheduleReconcile();
  },
  processNodes: (topic, raw) => {
    const store = discourseContext().discourseUrl.container.lookup("service:store");
    const process = page.require("discourse/lib/process-node").default;
    return raw.map((node) => process(store, topic, node));
  }
});

let routeInProgress = false;
let lastLocation = location.href;
let lastTopicId = null;
let failureTimer = null;
let failedTopicId = null;
let contextRetryTimer = null;
let contextWaitStartedAt = 0;
let contextWaitTopicId = null;
let mutationObserver = null;
let mutationObserverRoot = null;

let topicPreview = null;
let topicPreviewTopicId = null;
let topicPreviewWaitStartedAt = 0;
let topicPreviewWaitTopicId = null;
let topicPreviewWaitTimer = null;
let normalizing = null;
function stopNormalizing() {
  if (normalizing) clearTimeout(normalizing.timer);
  normalizing = null;
}

let nestedReadyTopicId = null;
let nestedReadySort = null;
let nestedReadyStartedAt = 0;
let nestedReadyTimer = null;
let cachedMode = null;
let cachedSort = null;
let cachedPathname = null;
let cachedRoute = null;
let lastSearch = null;
let params = null;

function searchParams() {
  if (location.search !== lastSearch) {
    lastSearch = location.search;
    params = new URLSearchParams(lastSearch);
  }
  return params;
}
function resetPreferences(event) {
  if (!event?.key || event.key === MODE_KEY) cachedMode = null;
  if (!event?.key || event.key === SORT_KEY) cachedSort = null;
}
function keyboardNavigation(event) {
  if (notice && event.isTrusted && ["#", "Enter", "Escape"].includes(event.key)) releaseNotice();
}

let capturedFloorLocation = null;
let notice = null;
let locatingTarget = null;

function protectsNotice(id) {
  return notice?.id === id && Date.now() < notice.until;
}
function releaseNotice() {
  if (notice && !notice.done) clearFloorTarget(notice.id, notice.postNumber);
  notice = null;
}
function rememberNotice(route) {
  releaseNotice();
  notice = { id: route.id, postNumber: route.postNumber, until: Date.now() + TARGET_TTL_MS };
  requestFloorTarget(route);
}
function finishNotice(number) {
  if (notice && notice.postNumber === number && notice.id === parseTopicPath()?.id) {
    notice.done = true;
    notice.until = Date.now() + 2000;
  }
}

const rootNodeSnapshots = new WeakMap();
let resumeOffset = null;

const reading = createReadingSession({
  context: () => {
    const route = parseTopicPath();
    const { discourseUrl } = discourseContext();
    let account = "anonymous";
    try {
      account = discourseUrl?.container.lookup("service:current-user")?.username || account;
    } catch {}
    return route ? { topicId: route.id, account, sort: currentSort() } : null;
  },
  resume: (saved) => {
    const route = parseTopicPath();
    if (!route) return;
    requestFloorTarget({ ...route, postNumber: saved.postNumber }, saved.offset);
    if (saved.sort !== currentSort()) {
      const { discourseUrl } = discourseContext();
      routeWithinDiscourse(discourseUrl, route.basePath + "?sort=" + saved.sort);
    }
  },
  interrupt: () => {
    releaseNotice();
    const task = floorNavigation.current;
    if (task) {
      clearFloorTarget(task.topicId, task.target);
      floorNavigation.cancel();
    }
  }
});

const branchViews = createBranchViews();
const presentation = createPresentation({
  recover(el) {
    const topicId = parseTopicPath()?.id;
    const controller = getNestedController(discourseContext().discourseUrl);
    if (!topicId || preferredMode() !== "tree" || Number(controller?.topic?.id) !== topicId) return false;
    const sort = VALID_SORTS.has(controller.effectiveSort)
      ? controller.effectiveSort
      : VALID_SORTS.has(controller.sort)
        ? controller.sort
        : currentSort();
    return branchViews.refresh({ controller, topicId, sort }, el, getEmberNotify());
  },
  onArticle: (article) => reading.register(article),
  onRemove: (root) => reading.remove(root),
  topicUrl: (number) => (parseTopicPath()?.basePath || "/t/topic") + "/" + number + "?sort=" + currentSort()
});

const floorNavigation = createFloorNavigation({
  page,
  views: branchViews,
  notify: (view, key) => getEmberNotify()?.(view, key),
  deepReplies: canExtendReplies,
  pending: pendingFloorTarget,
  clearTarget: clearFloorTarget,
  route: parseTopicPath,
  mode: preferredMode,
  sort: currentSort,
  controller: getNestedController,
  context: discourseContext,
  navigate: routeWithinDiscourse,
  inContext: (task) =>
    searchParams().has("context") &&
    parseTopicPath()?.postNumber === task.target &&
    task.controller.contextMode &&
    !!document.querySelector(".nested-view.nested-context-view"),
  onError: (postNumber, key, retryable) => {
    if (locatingTarget !== null) {
      locatingTarget = null;
      refreshToolbarStatus();
    }
    showFloorTargetFailure(postNumber, key, retryable);
  },
  onClearError: clearFloorTargetFailure,
  onStart: (target) => {
    clearFloorTargetFailure();
    locatingTarget = target > 1 ? target : null;
    refreshToolbarStatus();
  },
  onSettled: () => {
    if (locatingTarget !== null) {
      locatingTarget = null;
      refreshToolbarStatus();
    }
  },
  align: (element) => reading.align(element, resumeOffset ?? 96),
  onSuccess: (number) => {
    finishNotice(number);
    resumeOffset = null;
    if (locatingTarget !== null) {
      locatingTarget = null;
      refreshToolbarStatus();
    }
  }
});

function parseTopicPath(pathname = location.pathname) {
  if (pathname !== location.pathname) return parsePath(pathname);
  if (cachedPathname !== pathname) {
    cachedPathname = pathname;
    cachedRoute = parsePath(pathname);
  }
  return cachedRoute;
}

function handleTopicNavigation(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  // Never turn a checkbox, menu or blank cell into a topic link.
  const link = event.target?.closest?.("a[href]");
  if (!link || event.target?.closest?.("button,input,select,textarea,label,summary,[role=button],[contenteditable=true]")) {
    return;
  }
  if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) {
    return;
  }
  let destination;
  try {
    destination = new URL(link.href, location.href);
  } catch {
    return;
  }
  if (destination.hash) return;
  if (destination.origin !== location.origin) return;
  const currentRoute = parseTopicPath();
  const destinationRoute = parseTopicPath(destination.pathname);
  if (!destinationRoute) return;
  if (preferredMode() !== "tree") return;
  const { discourseUrl, topic } = discourseContext();
  releaseNotice();
  // Let Discourse mark the notification read and close the menu itself.
  if (
    destinationRoute.postNumber &&
    !destination.searchParams.has("context") &&
    link.closest(".notification, .notifications, [data-notification-id]")
  ) {
    rememberNotice(destinationRoute);
    return;
  }
  if (destination.searchParams.has("context")) {
    clearFloorTarget(destinationRoute.id);
    invalidateFocusTask();
    return;
  }
  if (destinationRoute.id === currentRoute?.id) {
    const controller = getNestedController(discourseUrl);
    if (
      destinationRoute.postNumber &&
      !destination.hash &&
      Number(topic?.id) === currentRoute.id &&
      topic?.archetype === "regular" &&
      Number(controller?.topic?.id) === currentRoute.id &&
      document.querySelector(".nested-view")
    ) {
      requestFloorTarget(destinationRoute);
      const destinationSort = destination.searchParams.get("sort");
      if (
        currentRoute.postNumber ||
        searchParams().has("context") ||
        (VALID_SORTS.has(destinationSort) && destinationSort !== currentSort())
      ) {
        const normalized = new URL(fullTopicUrl(destinationRoute, destination.href));
        normalized.searchParams.set("sort", VALID_SORTS.has(destinationSort) ? destinationSort : currentSort());
        routeWithinDiscourse(discourseUrl, normalized.href);
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    return;
  }
  installNestedPostCollapsePatch();
  clearPendingTopicNavigation();
  const canPreactivate = shouldPreactivateTopicLink(link, currentRoute, topic);
  if (canPreactivate) {
    queuePendingTopicNavigation(destinationRoute.id);
  }
  installNestedRouteHooks(discourseUrl);
  if (!destinationRoute.postNumber) return;
  if (!canPreactivate) return;
  saveFloorTarget(destinationRoute);
  if (!routeWithinDiscourse(discourseUrl, fullTopicUrl(destinationRoute, destination.href))) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
}

function clearPendingTopicNavigation() {
  navigationState.pendingTopicId = null;
  navigationState.pendingToken = Number(navigationState.pendingToken || 0) + 1;
}
function queuePendingTopicNavigation(topicId) {
  navigationState.pendingTopicId = topicId;
  const token = navigationState.pendingToken;
  window.setTimeout(() => {
    if (navigationState.pendingToken === token) {
      navigationState.pendingTopicId = null;
    }
  }, INITIALIZATION_TIMEOUT_MS);
}
function requestFloorTarget(route, offset = null) {
  resumeOffset = offset;
  invalidateFocusTask();
  floorNavigation.resetFailure();
  clearFloorTargetFailure();
  capturedFloorLocation = location.href;
  saveFloorTarget(route);
  scheduleReconcile();
}
function installJumpHook(discourseUrl) {
  if (!discourseUrl || discourseUrl[JUMP_PATCH]) return;
  const original = discourseUrl.jumpToPost;
  if (typeof original !== "function") return;
  try {
    discourseUrl.jumpToPost = function (number, options) {
      const route = parseTopicPath();
      const { topic } = discourseContext();
      const postNumber = parseReplyPostNumber(String(number));
      if (
        preferredMode() === "tree" &&
        route &&
        postNumber &&
        Number(topic?.id) === route.id &&
        topic?.archetype === "regular" &&
        !options?.anchor &&
        document.querySelector(".nested-view")
      ) {
        if (protectsNotice(route.id) || (notice && !notice.done && Date.now() < notice.until)) return;
        requestFloorTarget({ ...route, postNumber });
        if (route.postNumber || searchParams().has("context")) {
          routeWithinDiscourse(this, fullTopicUrl(route));
        }
        return;
      }
      return original.apply(this, arguments);
    };
    discourseUrl[JUMP_PATCH] = true;
    const wrapped = discourseUrl.jumpToPost;
    restorePatches.push(() => {
      if (discourseUrl.jumpToPost === wrapped) discourseUrl.jumpToPost = original;
      delete discourseUrl[JUMP_PATCH];
    });
  } catch {}
}
function installHistoryHooks() {
  for (const name of ["pushState", "replaceState"]) {
    const original = page.history[name];
    if (original[HISTORY_PATCH]) continue;
    const wrapped = function (...args) {
      const result = original.apply(this, args);
      scheduleReconcile();
      return result;
    };
    wrapped[HISTORY_PATCH] = true;
    try {
      page.history[name] = wrapped;
      restorePatches.push(() => {
        if (page.history[name] === wrapped) page.history[name] = original;
      });
    } catch {}
  }
}
function targetKey(topicId) {
  return `${TARGET_KEY_PREFIX}${topicId}`;
}
function saveFloorTarget(route) {
  if (!route?.postNumber) return;
  if (protectsNotice(route.id) && (notice.done || notice.postNumber !== route.postNumber)) return;
  sessionStore.setItem(
    targetKey(route.id),
    JSON.stringify({
      postNumber: route.postNumber,
      savedAt: Date.now()
    })
  );
}
function pendingFloorTarget(route) {
  try {
    const raw = sessionStore.getItem(targetKey(route.id));
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (
      !Number.isInteger(value?.postNumber) ||
      value.postNumber < 1 ||
      !Number.isFinite(value.savedAt) ||
      Date.now() - value.savedAt > TARGET_TTL_MS
    ) {
      sessionStore.removeItem(targetKey(route.id));
      return null;
    }
    return value.postNumber;
  } catch {
    sessionStore.removeItem(targetKey(route.id));
    return null;
  }
}
function clearFloorTarget(topicId, expectedPostNumber = null) {
  if (expectedPostNumber !== null && pendingFloorTarget({ id: topicId }) !== expectedPostNumber) {
    return false;
  }
  sessionStore.removeItem(targetKey(topicId));
  return true;
}
function captureFloorTarget(route = parseTopicPath()) {
  if (capturedFloorLocation === location.href) return false;
  capturedFloorLocation = location.href;
  if (location.hash) return false;
  if (searchParams().has("context")) {
    const active = floorNavigation.current;
    if (active?.openingContext && active.topicId === route?.id && active.target === route?.postNumber) return false;
    if (route) clearFloorTarget(route.id);
    if (floorNavigation.current) invalidateFocusTask();
    return false;
  }
  if (!route?.postNumber || preferredMode() !== "tree") return false;
  saveFloorTarget(route);
  return true;
}
function routeWithinDiscourse(discourseUrl, href, onFailure) {
  if (typeof discourseUrl?.routeTo !== "function") return false;
  try {
    const destination = new URL(href, location.href);
    const transition = discourseUrl.routeTo(destination.pathname + destination.search + destination.hash);
    if (transition?.then) Promise.resolve(transition).catch(() => {
      if (!disposed) onFailure?.();
    });
    return transition !== false;
  } catch {
    return false;
  }
}
function collapseNestedPostReplies(component) {
  if (!component?.hasReplies || !component.expanded) return false;
  component.expanded = false;
  component.collapsed = false;
  component.lineHighlighted = false;
  component.args.expansionState?.set(component.args.post.post_number, {
    expanded: false,
    collapsed: false
  });
  return true;
}
function wrappedActionDescriptor(descriptor, intercept) {
  if (typeof descriptor?.get === "function") {
    const handlers = new WeakMap();
    return {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get() {
        let handler = handlers.get(this);
        if (!handler) {
          const original = descriptor.get.call(this);
          handler = (...args) => intercept(this, original, args);
          handlers.set(this, handler);
        }
        return handler;
      }
    };
  }
  if (typeof descriptor?.value === "function") {
    return {
      ...descriptor,
      value(...args) {
        const original = (...originalArgs) => descriptor.value.apply(this, originalArgs);
        return intercept(this, original, args);
      }
    };
  }
  return null;
}

// Modify the view getter only. Never change the shared site settings.
let depthGetter = null;
let cloakGetter = null;
let childRebuildReady = false;
function rebuildingTopic(topicId) {
  return childRebuildReady && Number(topicId) === parseTopicPath()?.id && preferredMode() === "tree";
}
function canExtendReplies(settings) {
  return Boolean(depthGetter && (!settings?.nested_replies_cap_nesting_depth || childRebuildReady));
}
function installDepthPatch() {
  if (preferredMode() !== "tree") return;
  try {
    const proto = page.require?.("discourse/components/nested/post")?.default?.prototype;
    if (!proto) return;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "atMaxDepth");
    if (descriptor?.configurable && descriptor.get && descriptor.get !== depthGetter) {
      const get = function () {
        if (
          this.args?.topic?.id != null &&
          Number(this.args.topic.id) === parseTopicPath()?.id &&
          preferredMode() === "tree" &&
          Number.isInteger(this.args.depth) &&
          canExtendReplies(this.siteSettings)
        ) {
          return false;
        }
        return descriptor.get.call(this);
      };
      Object.defineProperty(proto, "atMaxDepth", { ...descriptor, get });
      depthGetter = get;
      restorePatches.push(() => {
        if (Object.getOwnPropertyDescriptor(proto, "atMaxDepth")?.get === get) {
          Object.defineProperty(proto, "atMaxDepth", descriptor);
        }
        depthGetter = null;
      });
    }
    // Observe mounts without changing Discourse's cloaking/registration.
    const cloak = Object.getOwnPropertyDescriptor(proto, "isCloakable");
    if (cloak?.configurable && cloak.get && cloak.get !== cloakGetter) {
      const canCloak = function () {
        branchViews.remember(this, "post", Number(this.args?.post?.post_number));
        return cloak.get.call(this);
      };
      Object.defineProperty(proto, "isCloakable", { ...cloak, get: canCloak });
      cloakGetter = canCloak;
      restorePatches.push(() => {
        if (Object.getOwnPropertyDescriptor(proto, "isCloakable")?.get === canCloak) {
          Object.defineProperty(proto, "isCloakable", cloak);
        }
        cloakGetter = null;
      });
    }
  } catch {
    /* The component may still be loading. */
  }
}
function installNestedPostCollapsePatch() {
  installDepthPatch();
  if (preferredMode() !== "tree") return false;
  let NestedPost;
  try {
    NestedPost = page.require?.("discourse/components/nested/post")?.default;
  } catch {
    return false;
  }
  const prototype = NestedPost?.prototype;
  if (!prototype) return false;
  if (prototype[NESTED_POST_COLLAPSE_PATCH]) return true;
  const depthLineDescriptor = Object.getOwnPropertyDescriptor(prototype, "handleDepthLine");
  const toggleDescriptor = Object.getOwnPropertyDescriptor(prototype, "toggleExpanded");
  const wrappedDepthLine = wrappedActionDescriptor(depthLineDescriptor, (component, original, args) => {
    if (!component.site?.mobileView && collapseNestedPostReplies(component)) {
      return;
    }
    return original(...args);
  });
  const wrappedToggle = wrappedActionDescriptor(toggleDescriptor, (component, original, args) => {
    const target = args[0]?.currentTarget;
    const clickedParentLine = target?.classList?.contains("nested-post__parent-line-btn");
    if (clickedParentLine && !component.site?.mobileView && collapseNestedPostReplies(component)) {
      return;
    }
    return original(...args);
  });
  if (!wrappedDepthLine || !wrappedToggle) return false;
  try {
    Object.defineProperty(prototype, "handleDepthLine", wrappedDepthLine);
    Object.defineProperty(prototype, "toggleExpanded", wrappedToggle);
    Object.defineProperty(prototype, NESTED_POST_COLLAPSE_PATCH, {
      configurable: true,
      value: true
    });
    restorePatches.push(() => {
      if (
        Object.getOwnPropertyDescriptor(prototype, "handleDepthLine")?.get === wrappedDepthLine.get &&
        Object.getOwnPropertyDescriptor(prototype, "handleDepthLine")?.value === wrappedDepthLine.value
      ) {
        Object.defineProperty(prototype, "handleDepthLine", depthLineDescriptor);
      }
      if (
        Object.getOwnPropertyDescriptor(prototype, "toggleExpanded")?.get === wrappedToggle.get &&
        Object.getOwnPropertyDescriptor(prototype, "toggleExpanded")?.value === wrappedToggle.value
      ) {
        Object.defineProperty(prototype, "toggleExpanded", toggleDescriptor);
      }
      delete prototype[NESTED_POST_COLLAPSE_PATCH];
    });
    return true;
  } catch {
    try {
      Object.defineProperty(prototype, "handleDepthLine", depthLineDescriptor);
      Object.defineProperty(prototype, "toggleExpanded", toggleDescriptor);
    } catch {}
    return false;
  }
}
function installNestedRouteHooks(discourseUrl) {
  const container = discourseUrl?.container;
  if (!container?.lookup) return false;
  let installed = false;
  for (const routeName of ["route:topic.from-params", "route:topic.from-params-near"]) {
    let topicRoute;
    try {
      topicRoute = container.lookup(routeName);
    } catch {
      continue;
    }
    if (!topicRoute || typeof topicRoute.model !== "function") continue;
    if (topicRoute[NESTED_ROUTE_PATCH]) {
      installed = true;
      continue;
    }
    const originalModel = topicRoute.model;
    try {
      topicRoute.model = function (params, transition) {
        let topic;
        let activated = false;
        let token;
        const rollback = () => {
          if (
            disposed ||
            !activated ||
            navigationState.pendingToken !== token ||
            navigationState.preactivatedTopicId !== Number(topic?.id)
          ) {
            return;
          }
          navigationState.preactivatedTopicId = null;
          routeInProgress = false;
          try {
            topic.set?.("is_nested_view", false);
          } catch {}
          scheduleReconcile();
        };
        try {
          topic = this.modelFor?.("topic");
          const topicId = Number(topic?.id);
          const shouldPreactivate = navigationState.pendingTopicId === topicId;
          if (shouldPreactivate) {
            navigationState.pendingTopicId = null;
          }
          if (
            shouldPreactivate &&
            preferredMode() === "tree" &&
            (!topic?.archetype || topic.archetype === "regular") &&
            typeof topic?.set === "function"
          ) {
            token = navigationState.pendingToken;
            activated = true;
            topic.set("is_nested_view", true);
            navigationState.preactivatedTopicId = topicId;
            routeInProgress = true;
            const queryParams = transition?.to?.queryParams;
            if (queryParams && !VALID_SORTS.has(queryParams.sort)) {
              try {
                queryParams.sort = preferredSort();
              } catch {}
            }
          }
          const result = originalModel.call(this, params, transition);
          if (activated && result?.then) Promise.resolve(result).catch(rollback);
          return result;
        } catch (error) {
          rollback();
          throw error;
        }
      };
      topicRoute[NESTED_ROUTE_PATCH] = true;
      const wrapped = topicRoute.model;
      restorePatches.push(() => {
        if (topicRoute.model === wrapped) topicRoute.model = originalModel;
        delete topicRoute[NESTED_ROUTE_PATCH];
      });
      installed = true;
    } catch {}
  }
  return installed;
}
function normalizeRegularFloorUrl(route, discourseUrl) {
  if (!route?.postNumber || preferredMode() !== "tree") return false;
  if (location.hash || searchParams().has("context")) return false;
  if (normalizing?.href === location.href) return !normalizing.failed;
  stopNormalizing();
  const attempt = (normalizing = { href: location.href, failed: false });
  const fallback = () => {
    if (disposed || normalizing !== attempt || location.href !== attempt.href) return;
    attempt.failed = true;
    scheduleReconcile();
  };
  if (!pendingFloorTarget(route)) saveFloorTarget(route);
  if (!routeWithinDiscourse(discourseUrl, fullTopicUrl(route), fallback)) {
    attempt.failed = true;
    return false;
  }
  // Allow one attempt per URL. Continue initialization after a no-op route.
  attempt.timer = setTimeout(fallback, 1800);
  return true;
}
function preferredMode() {
  return (cachedMode ??= localStore.getItem(MODE_KEY) === "native" ? "native" : "tree");
}
function preferredSort() {
  if (cachedSort == null) {
    const stored = localStore.getItem(SORT_KEY);
    cachedSort = VALID_SORTS.has(stored) ? stored : "top";
  }
  return cachedSort;
}
function currentSort() {
  const fromUrl = searchParams().get("sort");
  return VALID_SORTS.has(fromUrl) ? fromUrl : preferredSort();
}
function routeUrl(mode) {
  return formatRouteUrl(location.href, mode, currentSort());
}
function discourseContext() {
  let discourseUrl;
  try {
    discourseUrl = page.require?.("discourse/lib/url")?.default;
  } catch {
    return {};
  }
  let topicController;
  try {
    topicController = discourseUrl?.container?.lookup("controller:topic");
  } catch {}
  return { discourseUrl, topicController, topic: topicController?.model };
}
function getNestedController(discourseUrl) {
  try {
    return discourseUrl?.container?.lookup("controller:nested") || null;
  } catch {
    return null;
  }
}
function modelValue(model, ...keys) {
  for (const key of keys) {
    const direct = model?.[key];
    if (direct !== void 0 && direct !== null) return direct;
    try {
      const value = model?.get?.(key);
      if (value !== void 0 && value !== null) return value;
    } catch {}
  }
  return null;
}
function topicHasReplies(topic) {
  let known = false;
  const replyValue = modelValue(topic, "reply_count", "replyCount");
  if (replyValue !== null) {
    const replyCount = Number(replyValue);
    if (Number.isFinite(replyCount)) {
      known = true;
      if (replyCount > 0) return true;
    }
  }
  const postsValue = modelValue(topic, "posts_count", "postsCount");
  if (postsValue !== null) {
    const postsCount = Number(postsValue);
    if (Number.isFinite(postsCount)) {
      known = true;
      if (postsCount > 1) return true;
    }
  }
  return known ? false : null;
}
function clearNestedReadyTimer() {
  clearTimeout(nestedReadyTimer);
  nestedReadyTimer = null;
}
function resetNestedReadiness() {
  clearNestedReadyTimer();
  nestedReadyTopicId = null;
  nestedReadySort = null;
  nestedReadyStartedAt = 0;
}
function nestedViewIsReady(route, topic, nestedView, nestedController) {
  if (!route || !nestedView) return false;
  const expectedSort = currentSort();
  if (nestedReadyTopicId !== route.id || nestedReadySort !== expectedSort) {
    resetNestedReadiness();
    nestedReadyTopicId = route.id;
    nestedReadySort = expectedSort;
    nestedReadyStartedAt = Date.now();
  }
  const scheduleCheck = () => {
    if (nestedReadyTimer) return;
    nestedReadyTimer = window.setTimeout(() => {
      nestedReadyTimer = null;
      scheduleReconcile();
    }, 250);
  };
  if (
    Number(modelValue(topic, "id")) !== route.id ||
    !nestedController ||
    Number(modelValue(nestedController.topic, "id")) !== route.id
  ) {
    scheduleCheck();
    return false;
  }
  const elapsed = Date.now() - nestedReadyStartedAt;
  const sortWaitTimedOut = elapsed >= SORT_SYNC_TIMEOUT_MS;
  const controllerSort = modelValue(nestedController, "sort", "sortOrder", "sort_order");
  if (!sortWaitTimedOut && VALID_SORTS.has(controllerSort) && controllerSort !== expectedSort) {
    scheduleCheck();
    return false;
  }
  const roots = nestedController.rootNodes;
  const hasRoots = Number(roots?.length) > 0;
  const hasRenderedPosts = Boolean(nestedView.querySelector?.(".nested-post__article"));
  const hasReplies = topicHasReplies(topic);
  const busy = nestedController.loading || nestedController.isLoading || nestedController.loadingMore;
  const empty =
    !hasRoots &&
    !busy &&
    Array.isArray(roots) &&
    !nestedController.hasMoreRoots &&
    (hasReplies === false ||
      (elapsed >= 600 &&
        (nestedController.hasMoreRoots === false ||
          !!nestedView.querySelector(".nested-view__empty, .nested-view__no-replies"))));
  if (
    (hasRoots &&
      (hasRenderedPosts ||
        (pendingFloorTarget(route) && nestedView.querySelector(".nested-post--cloaked[data-cloaked-post-number]")))) ||
    (nestedController.contextMode && hasRenderedPosts) ||
    empty
  ) {
    clearNestedReadyTimer();
    return true;
  }
  if (elapsed >= SORT_SYNC_TIMEOUT_MS) {
    clearNestedReadyTimer();
    setNestedLoadingState(nestedView, false);
    showFailure("评论加载较慢，可刷新重试或切换原始视图。");
    return false;
  }
  scheduleCheck();
  return false;
}

let loadingView = null;
const hiddenEmpty = new Set();
function setNestedLoadingState(nestedView, loading) {
  if (loadingView && (loadingView !== nestedView || !loading)) {
    document.getElementById(NESTED_LOADING_ID)?.remove();
    loadingView.removeAttribute("aria-busy");
    for (const el of hiddenEmpty) el.classList.remove(FALSE_EMPTY_CLASS);
    hiddenEmpty.clear();
    loadingView = null;
  }
  if (!loading || !nestedView) return;
  loadingView = nestedView;
  nestedView.setAttribute("aria-busy", "true");
  const existing = document.getElementById(NESTED_LOADING_ID);
  const visit = (el) => {
    if (el.matches(".cooked, .nested-post, [data-ldr-owned], .nested-view__controls, .nested-view__title")) return;
    if (el.firstElementChild) {
      for (const child of el.children) visit(child);
    } else if (el.matches("div,p,span") && /^(暂无回复。?|No replies yet\.?)$/i.test(el.textContent.trim())) {
      el.classList.add(FALSE_EMPTY_CLASS);
      hiddenEmpty.add(el);
    }
  };
  for (const child of nestedView.children) visit(child);
  const status = existing || document.createElement("div");
  if (!existing) {
    status.id = NESTED_LOADING_ID;
    status.dataset.ldrOwned = "loading";
    status.setAttribute("role", "status");
    status.textContent = "评论加载中…";
  }
  const controls = nestedView.querySelector(".nested-view__controls");
  if (controls) {
    if (status.previousElementSibling !== controls) controls.after(status);
  } else if (status.parentElement !== nestedView) {
    nestedView.prepend(status);
  }
}

function removeTopicPreview() {
  topicPreview?.remove();
  topicPreview = null;
  topicPreviewTopicId = null;
}
function clearTopicPreviewWait() {
  clearTimeout(topicPreviewWaitTimer);
  topicPreviewWaitTimer = null;
  topicPreviewWaitStartedAt = 0;
  topicPreviewWaitTopicId = null;
}
function resetTopicPreview() {
  clearTopicPreviewWait();
  removeTopicPreview();
}
function captureTopicPreview(route) {
  const cooked = document.querySelector(TOPIC_COOKED_SELECTOR);
  const number = cooked?.closest("[data-post-number]")?.dataset.postNumber;
  if (!route || !cooked || (number && number !== "1")) return false;
  const content = cooked.cloneNode(true);
  content.removeAttribute?.("id");
  content.querySelectorAll?.("[id]").forEach((node) => node.removeAttribute("id"));
  const preview = document.createElement("div");
  preview.id = TOPIC_PREVIEW_ID;
  preview.dataset.ldrOwned = "preview";
  preview.dataset.topicId = String(route.id);
  preview.append(content);
  resetTopicPreview();
  topicPreview = preview;
  topicPreviewTopicId = route.id;
  return true;
}
function topicPreviewSourceIsReady(route) {
  if (document.querySelector(TOPIC_COOKED_SELECTOR)) {
    clearTopicPreviewWait();
    return true;
  }
  if (pendingFloorTarget(route) && document.querySelector(".post-stream .topic-post .cooked")) {
    clearTopicPreviewWait();
    return true;
  }
  if (topicPreviewWaitTopicId !== route.id) {
    clearTopicPreviewWait();
    topicPreviewWaitTopicId = route.id;
    topicPreviewWaitStartedAt = Date.now();
  }
  const elapsed = Date.now() - topicPreviewWaitStartedAt;
  if (elapsed >= TOPIC_PREVIEW_WAIT_MS) {
    clearTopicPreviewWait();
    return true;
  }
  if (!topicPreviewWaitTimer) {
    topicPreviewWaitTimer = window.setTimeout(() => {
      topicPreviewWaitTimer = null;
      scheduleReconcile();
    }, Math.min(RETRY_DELAY_MS, TOPIC_PREVIEW_WAIT_MS - elapsed));
  }
  return false;
}
function placeTopicPreview(route, nestedView) {
  if (!nestedView || topicPreviewTopicId !== route?.id || !topicPreview) {
    return false;
  }
  if (nestedView.querySelector(NESTED_TOPIC_COOKED_SELECTOR)) {
    resetTopicPreview();
    return false;
  }
  if (nestedView.firstElementChild !== topicPreview) {
    nestedView.prepend(topicPreview);
  }
  return true;
}
function injectStyles() {
  if (document.getElementById(STYLE_ID)) return true;
  if (!document.head) return false;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = readerStyles;
  document.head.append(style);
  return true;
}

// The header is outside #main-outlet and can be replaced independently.
// Keep one switch for the active topic, separate from the reading toolbar.
let headerSwitch = null;
let headerWatch = null;
let headerResize = null;
function removeHeaderSwitch() {
  headerWatch?.disconnect();
  headerResize?.disconnect();
  headerWatch = headerResize = null;
  headerSwitch?.remove();
  headerSwitch = null;
}
function mountHeaderSwitch() {
  const button = headerSwitch;
  if (disposed || !button || !document.body) return;
  const panel =
    document.getElementById("toggle-current-user")?.closest(".panel") ||
    document.querySelector(".d-header .panel, .d-header .contents > .header-buttons");
  const host = panel || document.body;
  if (button.parentElement === host && host.isConnected) return;
  headerWatch?.disconnect();
  headerResize?.disconnect();
  button.classList.remove("ldr-outside");
  button.classList.toggle("ldr-floating", !panel);
  host.append(button);
  headerWatch = new MutationObserver(() => {
    if (!button.isConnected || button.parentElement !== host || !panel) mountHeaderSwitch();
  });
  if (!panel) {
    // The page can become ready before Discourse mounts its sticky header.
    headerWatch.observe(document.body, { childList: true, subtree: true });
    return;
  }
  // Watch only direct replacements along the header's parent chain.
  for (let node = panel; node; node = node.parentElement) {
    headerWatch.observe(node, { childList: true });
  }
  const row = panel.closest(".contents");
  const header = panel.closest(".d-header");
  if (row && header && typeof ResizeObserver === "function") {
    headerResize = new ResizeObserver(() => {
      if (!button.isConnected || button.parentElement !== panel) return;
      // Use spare space outside the centered header without shifting the avatar.
      const free = document.documentElement.clientWidth - row.getBoundingClientRect().right;
      button.classList.toggle("ldr-outside", free >= 60 && !row.matches('[dir="rtl"]'));
    });
    headerResize.observe(row);
    headerResize.observe(header);
  }
}
function setHeaderMode(mode) {
  if (!headerSwitch) {
    const button = (headerSwitch = document.createElement("button"));
    button.id = PREFIX + "-switch";
    button.dataset.ldrOwned = "switch";
    button.type = "button";
    button.setAttribute("role", "switch");
    button.setAttribute("aria-label", "树形评论");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", "M10 5v5M4 14v-4h12v4M8 2h4v4H8zM2 14h4v4H2zM14 14h4v4h-4z");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linejoin", "round");
    path.setAttribute("fill", "none");
    svg.append(path);
    button.append(svg);
    button.addEventListener("click", () => {
      if (disposed || button !== headerSwitch || !parseTopicPath()) return;
      switchMode(button.getAttribute("aria-checked") === "true" ? "native" : "tree");
    });
  }
  const enabled = mode === "tree";
  if (headerSwitch.getAttribute("aria-checked") !== String(enabled)) {
    headerSwitch.setAttribute("aria-checked", String(enabled));
    headerSwitch.title = enabled ? "树形评论已开启，点击切换到原始视图" : "树形评论已关闭，点击启用树形评论";
  }
  if (!headerSwitch.isConnected) mountHeaderSwitch();
}
function toolbarStatusText(mode) {
  if (mode !== "tree") return "按楼层顺序阅读";
  if (locatingTarget) return `${SORT_LABELS[currentSort()]}排序 · 正在定位 #${locatingTarget}（滚动可取消）`;
  return `${SORT_LABELS[currentSort()]}排序 · 点击楼层可定位`;
}
function refreshToolbarStatus() {
  const toolbar = document.getElementById(TOOLBAR_ID);
  if (!toolbar?.isConnected || preferredMode() !== "tree") return;
  const status = toolbar.querySelector(".ldr-toolbar__status");
  if (!status) return;
  const text = toolbarStatusText("tree");
  if (status.textContent !== text) status.textContent = text;
  toolbar.dataset.signature = `tree:${currentSort()}:${locatingTarget || ""}`;
}
function makeToolbar(mode) {
  let toolbar = document.getElementById(TOOLBAR_ID);
  if (!toolbar) {
    toolbar = document.createElement("div");
    toolbar.id = TOOLBAR_ID;
  }
  const signature = `${mode}:${currentSort()}:${mode === "tree" && locatingTarget ? locatingTarget : ""}`;
  if (!toolbar.dataset.ldrOwned) toolbar.dataset.ldrOwned = "toolbar";
  if (toolbar.dataset.signature === signature) return toolbar;
  toolbar.dataset.signature = signature;
  toolbar.replaceChildren();
  const summary = document.createElement("div");
  const title = document.createElement("span");
  title.className = "ldr-toolbar__title";
  title.textContent = mode === "tree" ? "🌳 树状评论" : "原始评论视图";
  const status = document.createElement("span");
  status.className = "ldr-toolbar__status";
  status.textContent = toolbarStatusText(mode);
  summary.append(title, status);
  toolbar.append(summary);
  return toolbar;
}
function placeToolbar(mode) {
  setHeaderMode(mode);
  const toolbar = makeToolbar(mode);
  reading.attach(toolbar);
  if (mode === "tree") {
    const view = document.querySelector(".nested-view");
    const anchor = view?.querySelector(".nested-view__controls") || view?.querySelector(".nested-view__header");
    if (anchor && toolbar.nextElementSibling !== anchor) anchor.before(toolbar);
    return Boolean(anchor);
  }
  const stream = document.querySelector(".post-stream");
  if (stream && toolbar.nextElementSibling !== stream) stream.before(toolbar);
  return Boolean(stream);
}
function placeNewRepliesButton() {
  const controlsRight = document.querySelector(".nested-view__controls-right");
  const source = document.querySelector(".nested-view > .nested-view__new-replies .nested-view__new-replies-btn");
  let proxy = document.querySelector(".ldr-new-replies-btn");
  if (!controlsRight || !source) {
    proxy?.remove();
    return;
  }
  source.closest(".nested-view__new-replies")?.classList.add("ldr-new-replies-source");
  if (!proxy) {
    proxy = document.createElement("button");
    proxy.type = "button";
    proxy.dataset.ldrOwned = "new-replies";
    proxy.className = "btn btn-primary ldr-new-replies-btn";
    proxy.addEventListener("click", () => {
      const liveSource = document.querySelector(
        ".nested-view > .nested-view__new-replies .nested-view__new-replies-btn"
      );
      if (!liveSource) return;
      proxy.disabled = true;
      liveSource.click();
      window.setTimeout(scheduleReconcile, RETRY_DELAY_MS);
    });
  }
  const text = source.textContent.trim();
  if (proxy.textContent !== text) proxy.textContent = text;
  proxy.disabled = source.disabled;
  const label = source.getAttribute("aria-label");
  if (label) proxy.setAttribute("aria-label", label);
  else proxy.removeAttribute("aria-label");
  if (proxy.parentElement !== controlsRight) controlsRight.append(proxy);
}
function showFailure(message) {
  if (document.querySelector(".ldr-native-tree-error")) return;
  const stream = document.querySelector(".post-stream, .nested-view");
  if (!stream) return;
  const error = document.createElement("div");
  error.className = "ldr-native-tree-error";
  error.dataset.ldrOwned = "error";
  error.setAttribute("role", "status");
  const text = document.createElement("span");
  text.textContent = message;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "刷新重试";
  retry.addEventListener("click", () => location.reload());
  const native = document.createElement("button");
  native.type = "button";
  native.textContent = "原始视图";
  native.addEventListener("click", () => switchMode("native"));
  error.append(text, retry, native);
  stream.before(error);
}
function clearFailure() {
  document.querySelector(".ldr-native-tree-error")?.remove();
}
function clearActivationTimer() {
  clearTimeout(failureTimer);
  failureTimer = null;
}
function clearContextWait() {
  clearTimeout(contextRetryTimer);
  contextRetryTimer = null;
  contextWaitStartedAt = 0;
  contextWaitTopicId = null;
}
function invalidateFocusTask() {
  floorNavigation.cancel();
}
function switchMode(mode) {
  releaseNotice();
  stopNormalizing();
  locatingTarget = null;
  cachedMode = mode;
  localStore.setItem(MODE_KEY, mode);
  setHeaderMode(mode);
  failedTopicId = null;
  routeInProgress = false;
  clearActivationTimer();
  clearContextWait();
  resetNestedReadiness();
  invalidateFocusTask();
  floorNavigation.clearHighlight();
  resetTopicPreview();
  floorNavigation.resetFailure();
  setNestedLoadingState(document.querySelector(".nested-view"), false);
  clearFloorTargetFailure();
  clearFailure();
  document.getElementById(TOOLBAR_ID)?.remove();
  if (mode === "native") {
    const target = routeUrl("native");
    if (target === location.pathname + location.search + location.hash) location.reload();
    else location.assign(target);
    return;
  }
  scheduleReconcile();
}
function rememberSort(nestedVisible) {
  const sort = searchParams().get("sort");
  if (nestedVisible && VALID_SORTS.has(sort) && sort !== preferredSort()) {
    localStore.setItem(SORT_KEY, sort);
    cachedSort = sort;
  }
}
function dedupeRootNodes(controller) {
  if (!controller) return;
  const roots = controller.rootNodes || [];
  const previous = rootNodeSnapshots.get(controller);
  if (previous?.roots === roots && previous.length === roots.length) return;
  const deduped = dedupeRoots(roots);
  if (deduped !== roots) controller.rootNodes = deduped;
  rootNodeSnapshots.set(controller, { roots: deduped, length: deduped.length });
}
function clearFloorTargetFailure() {
  document.querySelectorAll(".ldr-floor-target-error").forEach((node) => node.remove());
}
function showFloorTargetFailure(postNumber, key, retryable = true) {
  if (notice?.id === parseTopicPath()?.id && notice?.postNumber === postNumber) notice = null;
  clearFloorTargetFailure();
  const toolbar = document.getElementById(TOOLBAR_ID) || document.querySelector(".nested-view__title, .nested-view");
  if (!toolbar) return;
  const message = document.createElement("div");
  message.dataset.ldrOwned = "floor-error";
  message.className = "ldr-floor-target-error";
  const text = document.createElement("span");
  text.textContent = `楼层 #${postNumber} 定位失败。`;
  message.append(text);
  if (retryable) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "重试定位";
    retry.addEventListener("click", () => {
      const route = parseTopicPath();
      if (!message.isConnected || !route || key !== route.id + ":" + postNumber) return;
      const { discourseUrl } = discourseContext();
      controllerIsolation.resume(getNestedController(discourseUrl));
      rememberNotice({ ...route, postNumber });
      if (searchParams().has("context")) routeWithinDiscourse(discourseUrl, fullTopicUrl(route));
    });
    message.append(retry);
  }
  const route = parseTopicPath();
  if (route) {
    const link = document.createElement("a");
    link.href = `${route.basePath}/${postNumber}?context=0&sort=${currentSort()}`;
    link.textContent = "打开该回复";
    message.append(link);
  }
  toolbar.after(message);
  message.scrollIntoView({ block: "center", behavior: "instant" });
}
function focusPendingFloor(route, topic, discourseUrl) {
  return floorNavigation.focus(route, topic, discourseUrl);
}
function presentTreeFailure() {
  resetTopicPreview();
  showFailure(TREE_FAILURE_MESSAGE);
  placeToolbar("native");
}
function failTreeActivation(route, topic) {
  routeInProgress = false;
  if (navigationState.preactivatedTopicId === route.id) {
    navigationState.preactivatedTopicId = null;
  }
  failedTopicId = route.id;
  clearActivationTimer();
  clearContextWait();
  resetNestedReadiness();
  setNestedLoadingState(document.querySelector(".nested-view"), false);
  invalidateFocusTask();
  try {
    topic?.set?.("is_nested_view", false);
  } catch {}
  presentTreeFailure();
}
function armTreeActivationFailure(route, topic) {
  clearActivationTimer();
  failureTimer = window.setTimeout(() => {
    failureTimer = null;
    const currentRoute = parseTopicPath();
    const nestedVisible = Boolean(document.querySelector(".nested-view"));
    const { discourseUrl } = discourseContext();
    const nestedController = getNestedController(discourseUrl);
    const nestedTopicMatches = Number(modelValue(nestedController?.topic, "id")) === route.id;
    if (currentRoute?.id !== route.id || preferredMode() !== "tree" || (nestedVisible && nestedTopicMatches)) {
      return;
    }
    failTreeActivation(route, topic);
  }, INITIALIZATION_TIMEOUT_MS);
}
function waitForDiscourseContext(route) {
  if (contextWaitTopicId !== route.id) {
    clearContextWait();
    contextWaitTopicId = route.id;
    contextWaitStartedAt = Date.now();
  }
  const elapsed = Date.now() - contextWaitStartedAt;
  if (elapsed >= INITIALIZATION_TIMEOUT_MS) {
    failTreeActivation(route, null);
    return;
  }
  if (contextRetryTimer) return;
  contextRetryTimer = window.setTimeout(() => {
    contextRetryTimer = null;
    scheduleReconcile();
  }, Math.min(RETRY_DELAY_MS, INITIALIZATION_TIMEOUT_MS - elapsed));
}
function activateTree(route, topic, discourseUrl) {
  routeInProgress = true;
  try {
    if (typeof topic?.set !== "function" || typeof discourseUrl?.routeTo !== "function") {
      throw new Error("nested routing API unavailable");
    }
    captureTopicPreview(route);
    topic.set("is_nested_view", true);
    discourseUrl.routeTo(routeUrl("tree"));
  } catch {
    failTreeActivation(route, topic);
    return;
  }
  window.setTimeout(scheduleReconcile, RETRY_DELAY_MS);
  armTreeActivationFailure(route, topic);
}
function reconcile() {
  updateMutationObserverTarget();
  const context = discourseContext();
  for (const name of ["discourse/components/nested/post-children"]) {
    try {
      const prototype = page.require(name)?.default?.prototype;
      if (prototype && !isolatedPrototypes.has(prototype)) {
        restorePatches.push(installChildIsolation(prototype, rebuildingTopic, branchViews));
        childRebuildReady =
          typeof prototype._hydrateFromArgs === "function" && typeof prototype._reportToCache === "function";
        isolatedPrototypes.add(prototype);
      }
    } catch {}
  }
  if (context.discourseUrl?.container?.lookup && getEmberNotify()) {
    let bus;
    try {
      bus = context.discourseUrl.container.lookup("service:app-events");
    } catch {}
    if (bus && !isolatedBuses.has(bus)) {
      restorePatches.push(installReplyEventIsolation(bus, () => parseTopicPath()?.id));
      isolatedBuses.add(bus);
    }
    controllerIsolation.bind(getNestedController(context.discourseUrl));
  }
  installJumpHook(context.discourseUrl);
  installNestedPostCollapsePatch();
  installNestedRouteHooks(context.discourseUrl);
  const route = parseTopicPath();
  if (!route) {
    removeHeaderSwitch();
    reading.bind(null);
    presentation.bind(null);
    resetTopicPreview();
    resetNestedReadiness();
    setNestedLoadingState(document.querySelector(".nested-view"), false);
    document.getElementById(TOOLBAR_ID)?.remove();
    if (floorNavigation.current) invalidateFocusTask();
    return;
  }
  injectStyles();

  const mode = preferredMode();
  const { discourseUrl, topic } = context;
  const nestedView = document.querySelector(".nested-view");
  const nestedController = getNestedController(discourseUrl);
  rememberSort(Boolean(nestedView));
  const nestedVisible = Boolean(nestedView);
  reading.bind(mode === "tree" ? nestedView : null);
  presentation.bind(mode === "tree" ? nestedView : null, `${route.id}:${currentSort()}`);
  const streamVisible = mode === "native" && Boolean(document.querySelector(".post-stream"));
  lastTopicId = route.id;
  if (!discourseUrl || !topic || Number(topic.id) !== route.id) {
    if (mode === "native") {
      routeInProgress = false;
      clearActivationTimer();
      clearContextWait();
      if (streamVisible) placeToolbar("native");
      return;
    }
    if (failedTopicId === route.id) {
      presentTreeFailure();
      return;
    }
    waitForDiscourseContext(route);
    return;
  }
  clearContextWait();
  if (topic.archetype && topic.archetype !== "regular") {
    removeHeaderSwitch();
    routeInProgress = false;
    if (navigationState.preactivatedTopicId === route.id) {
      navigationState.preactivatedTopicId = null;
    }
    clearFloorTarget(route.id);
    resetTopicPreview();
    resetNestedReadiness();
    setNestedLoadingState(nestedView, false);
    document.getElementById(TOOLBAR_ID)?.remove();
    clearActivationTimer();
    if (floorNavigation.current) invalidateFocusTask();
    return;
  }
  if (navigationState.preactivatedTopicId === route.id && !failureTimer) {
    armTreeActivationFailure(route, topic);
  }
  if (!headerSwitch) setHeaderMode(failedTopicId === route.id ? "native" : mode);
  if (normalizeRegularFloorUrl(route, discourseUrl)) return;
  if (mode === "tree") {
    if (nestedVisible) {
      placeToolbar("tree");
      const nestedReady = nestedViewIsReady(route, topic, nestedView, nestedController);
      if (nestedReady) resetTopicPreview();
      else placeTopicPreview(route, nestedView);
      setNestedLoadingState(nestedView, !nestedReady && Date.now() - nestedReadyStartedAt < SORT_SYNC_TIMEOUT_MS);
      if (!nestedReady) return;
      routeInProgress = false;
      if (navigationState.preactivatedTopicId === route.id) {
        navigationState.preactivatedTopicId = null;
      }
      failedTopicId = null;
      clearActivationTimer();
      clearFailure();
      placeNewRepliesButton();

      dedupeRootNodes(nestedController);
      if (!searchParams().has("context") && !location.hash) {
        focusPendingFloor(route, topic, discourseUrl);
      }
      return;
    }
    if (failedTopicId === route.id) {
      routeInProgress = false;
      presentTreeFailure();
      return;
    }
    if (routeInProgress || !topicPreviewSourceIsReady(route)) return;
    activateTree(route, topic, discourseUrl);
    return;
  }
  resetNestedReadiness();
  resetTopicPreview();
  setNestedLoadingState(nestedView, false);
  if (floorNavigation.current) invalidateFocusTask();
  if (streamVisible) {
    routeInProgress = false;
    clearActivationTimer();
    clearFailure();
    placeToolbar("native");
    return;
  }
  if (nestedVisible && !routeInProgress) {
    try {
      topic.set("is_nested_view", false);
      routeInProgress = true;
      discourseUrl.routeTo(routeUrl("native"));
      window.setTimeout(scheduleReconcile, RETRY_DELAY_MS);
    } catch {
      routeInProgress = false;
      location.reload();
    }
  }
}
function handleMutations(mutations) {
  if (presentation.mutations(mutations)) scheduleReconcile();
}
function updateMutationObserverTarget() {
  if (!mutationObserver) return;
  if (!parseTopicPath()) {
    mutationObserver.disconnect();
    mutationObserverRoot = null;
    return;
  }
  const target = document.querySelector("#main-outlet") || document.body || document.documentElement || document;
  if (target === mutationObserverRoot) return;
  mutationObserver.disconnect();
  mutationObserver.observe(target, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-cloaked-post-number"]
  });
  mutationObserverRoot = target;
}
function scheduleReconcile() {
  if (scheduled || disposed) return;
  scheduled = true;
  const run = () => {
    scheduled = false;
    if (disposed) return;
    if (location.href !== lastLocation) {
      lastLocation = location.href;
      if (normalizing?.href !== location.href) stopNormalizing();
      const route2 = parseTopicPath();
      const preactivated = route2?.id === navigationState.preactivatedTopicId;
      if (floorNavigation.current && floorNavigation.current.sort !== currentSort()) invalidateFocusTask();
      // A delayed URL normalization can arrive after a 429. The pending
      // target, sort and controller have not changed; keep retries manual.
      if (route2?.postNumber && !protectsNotice(route2.id) && capturedFloorLocation !== location.href) {
        floorNavigation.resetFailure();
      }
      if (notice && lastTopicId === notice.id && route2?.id !== notice.id) releaseNotice();
      if (route2?.id !== lastTopicId) {
        resetPreferences();
        floorNavigation.clearHighlight();
        resetTopicPreview();
        resetNestedReadiness();
        setNestedLoadingState(document.querySelector(".nested-view"), false);
        floorNavigation.resetFailure();
        clearFloorTargetFailure();
        document.getElementById(TOOLBAR_ID)?.remove();
        routeInProgress = preactivated;
        failedTopicId = null;
        if (!preactivated) {
          navigationState.preactivatedTopicId = null;
          clearActivationTimer();
        }
        clearContextWait();
        if (floorNavigation.current) invalidateFocusTask();
      }
    }
    const route = parseTopicPath();
    captureFloorTarget(route);
    reconcile();
  };
  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(run);
  } else {
    window.setTimeout(run, 0);
  }
}

page[Symbol.for("ldr-native-tree:runtime")] = {
  version: __VERSION__,
  metrics: presentation.metrics,
  destroy() {
    if (disposed) return;
    disposed = true;
    stopNormalizing();
    removeHeaderSwitch();
    setNestedLoadingState(null, false);
    floorNavigation.clearHighlight();
    window.removeEventListener("storage", resetPreferences);
    window.removeEventListener("keydown", keyboardNavigation, true);
    controllerIsolation.destroy();
    clearPendingTopicNavigation();
    mutationObserver?.disconnect();
    invalidateFocusTask();
    reading.destroy();
    presentation.destroy();
    clearActivationTimer();
    clearContextWait();
    resetNestedReadiness();
    resetTopicPreview();
    document.removeEventListener("click", handleTopicNavigation, true);
    window.removeEventListener("popstate", scheduleReconcile);
    window.removeEventListener("hashchange", scheduleReconcile);
    document.removeEventListener("discourse:navigation-complete", scheduleReconcile);
    for (const restore of restorePatches.reverse()) {
      try {
        restore();
      } catch {}
    }
    document.getElementById(STYLE_ID)?.remove();
    document.getElementById(TOOLBAR_ID)?.remove();
    document.getElementById(NESTED_LOADING_ID)?.remove();
    document.querySelector(".nested-view")?.removeAttribute("aria-busy");
    document
      .querySelectorAll(".ldr-new-replies-btn,.ldr-native-tree-error,.ldr-floor-target-error")
      .forEach((node) => node.remove());
    document
      .querySelectorAll(".ldr-new-replies-source")
      .forEach((node) => node.classList.remove("ldr-new-replies-source"));
  }
};

window.addEventListener("storage", resetPreferences);
window.addEventListener("keydown", keyboardNavigation, true);
captureFloorTarget();
installHistoryHooks();
document.addEventListener("click", handleTopicNavigation, true);
mutationObserver = new MutationObserver(handleMutations);
updateMutationObserverTarget();
window.addEventListener("popstate", scheduleReconcile);
window.addEventListener("hashchange", scheduleReconcile);
document.addEventListener("discourse:navigation-complete", scheduleReconcile);
scheduleReconcile();
