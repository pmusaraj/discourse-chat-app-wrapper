import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

test("injected links and Ember transitions open outside chat without navigating away", async () => {
  const listeners = {};
  const opened = [];
  const window = { addEventListener: (name, handler) => { listeners[name] = handler; } };
  window.top = window;
  window.tiny = { win: { id: "main" }, api: { call: async (name, payload) => { if (name !== "siteContext") opened.push({ name, ...payload }); } } };
  const context = vm.createContext({ window, tiny: window.tiny, URL, console, MutationObserver: class { observe() {} },
    location: { protocol: "https:", origin: "https://dev.discourse.org", href: "https://dev.discourse.org/chat/c/general/1", pathname: "/chat/c/general/1" },
    document: { createElement: () => ({}), readyState: "loading", addEventListener() {} },
  });
  const source = readFileSync(new URL("../src/inject.js", import.meta.url), "utf8");
  await vm.runInContext(source.replace(/\}\)\(\);\s*$/, "window.testConnectRouter = connectRouter; })();"), context);
  function click(href, button = 0) {
    let prevented = false;
    const anchor = { href, matches: () => true, hasAttribute: () => false };
    listeners[button ? "auxclick" : "click"]({ button, composedPath: () => [anchor],
      preventDefault: () => { prevented = true; }, stopImmediatePropagation() {} });
    return prevented;
  }
  assert.equal(click("https://dev.discourse.org/chat/c/other/2"), false);
  assert.equal(click("https://dev.discourse.org/t/topic/123"), true);
  assert.equal(click("https://example.com/chat", 1), true);
  assert.equal(click("https://dev.discourse.org/login"), true);
  assert.equal(opened.length, 3);
  assert.equal(opened.at(-1).name, "sessionExpired");
  const routerHandlers = {};
  const router = { on(name, handler) { routerHandlers[name] = handler; },
    urlFor(name, ...args) {
      assert.equal(name, "topic.fromParamsNear");
      assert.deepEqual(args.slice(0, -1), ["topic", "123", "4"]);
      return "/t/topic/123/4?test=1";
    } };
  window.testConnectRouter({ lookup: () => router });
  let aborted = false;
  routerHandlers.routeWillChange({ to: { name: "topic.fromParamsNear", params: { nearPost: "4" },
    parent: { params: { slug: "topic", id: "123" } } }, abort() { aborted = true; } });
  assert.ok(aborted);
  assert.equal(opened.at(-1).url, "https://dev.discourse.org/t/topic/123/4?test=1");
  const channelRoute = { name: "chat.channel" };
  const threadRoute = { name: "chat.channel.thread" };
  const callsBeforeRouteDidChange = opened.length;
  routerHandlers.routeDidChange({ from: null, to: channelRoute });
  routerHandlers.routeDidChange({ from: channelRoute, to: channelRoute });
  assert.equal(opened.length, callsBeforeRouteDidChange);
  routerHandlers.routeDidChange({ from: channelRoute, to: threadRoute });
  assert.equal(opened.length, callsBeforeRouteDidChange + 1);
  assert.equal(opened.at(-1).name, "resetUndo");
});

test("layout MutationObserver ignores high-frequency chat message and composer mutations when active", async () => {
  let chatActive = false;
  let bodyObserver;
  const scheduled16 = [];
  const noopEl = () => ({
    id: "",
    style: {},
    textContent: "",
    hidden: false,
    content: { textContent: "" },
    remove() {},
    setAttribute() {},
    append() {},
    prepend() {},
    attachShadow() { return { innerHTML: "", querySelector: () => noopEl() }; },
    querySelector: () => noopEl(),
  });
  const documentElement = {
    style: { setProperty() {} },
    classList: { contains: (cls) => cls === "has-full-page-chat" },
    append() {},
    hasAttribute: (name) => (name === "data-dev-chat-poc" ? chatActive : false),
    toggleAttribute(name, force) {
      if (name === "data-dev-chat-poc") chatActive = force ?? !chatActive;
    },
  };
  const body = { prepend() {} };
  const window = { addEventListener() {}, dispatchEvent() {} };
  window.top = window;
  window.tiny = { win: { id: "main" }, api: { call: async () => true } };
  const context = vm.createContext({
    window,
    tiny: window.tiny,
    URL,
    console,
    Event: class { constructor(type) { this.type = type; } },
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe(target) { if (target === body) bodyObserver = this.cb; }
      disconnect() {}
    },
    setTimeout: (fn, delay) => {
      if (delay === 16) scheduled16.push(fn);
      return scheduled16.length;
    },
    clearTimeout: () => {},
    location: { protocol: "https:", origin: "https://dev.discourse.org", href: "https://dev.discourse.org/chat/c/general/1", pathname: "/chat/c/general/1" },
    document: {
      readyState: "complete",
      documentElement,
      head: { append() {} },
      body,
      createElement: noopEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
  });
  const source = readFileSync(new URL("../src/inject.js", import.meta.url), "utf8");
  await vm.runInContext(source, context);
  assert.ok(bodyObserver, "registers document.body MutationObserver");
  assert.equal(chatActive, true);

  bodyObserver([{ target: { closest: (sel) => (sel.includes(".chat-messages-container") ? {} : null) } }]);
  bodyObserver([{ target: { closest: (sel) => (sel.includes(".chat-composer") ? {} : null) } }]);
  assert.equal(scheduled16.length, 0);

  bodyObserver([{ target: {} }]);
  assert.equal(scheduled16.length, 1);
  scheduled16.shift()();

  bodyObserver([{ target: { closest: () => null } }]);
  assert.equal(scheduled16.length, 1);
  scheduled16.shift()();

  documentElement.toggleAttribute("data-dev-chat-poc", false);
  bodyObserver([{ target: { closest: () => ({}) } }]);
  assert.equal(scheduled16.length, 1);
});
