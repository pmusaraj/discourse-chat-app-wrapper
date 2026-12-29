import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { chatDestination, createNotifications, notificationNavigationScript } from "../src/notifications.js";

const ORIGIN = "https://dev.discourse.org";
const site = { origin: ORIGIN };
const caller = { origin: ORIGIN, window: "main" };
const payload = { messageId: 42, title: "Alice mentioned you", body: "Hello!", url: "/chat/c/general/1/42" };
function mockApp({ focused = false, bundleId = "other.app" } = {}) {
  const sent = [], scripts = [];
  return {
    sent, scripts,
    getWinState: async () => ({ focused }),
    frontmostApp: async () => ({ bundleId }),
    notify: async (value) => { sent.push(value); return true; },
    restore() { this.restored = true; },
    show() { this.shown = true; },
    eval(value) { scripts.push(value); },
  };
}

test("only background chat alerts are delivered, even with concurrent duplicates", async () => {
  const service = createNotifications(site);
  const app = mockApp();
  const results = await Promise.all([service.receive(payload, app, caller), service.receive(payload, app, caller)]);
  assert.deepEqual(results, [{ delivered: true }, { delivered: false, reason: "duplicate" }]);
  assert.equal(app.sent.length, 1);
  assert.equal(app.sent[0].body, "Hello!");
  assert.equal(app.sent[0].sound, true);
  service.click(app.sent[0].id, app);
  assert.equal(app.shown, true);
  assert.equal(app.restored, true);
  const transitioned = [];
  const assigned = [];
  vm.runInNewContext(app.scripts[0], {
    URL,
    location: { origin: ORIGIN, href: `${ORIGIN}/chat`, pathname: "/chat", assign: (url) => assigned.push(url) },
    window: { Discourse: { __container__: { lookup: (name) => name === "service:router" ? {
      transitionTo: (path) => { transitioned.push(path); return Promise.resolve(); },
    } : null } } },
  });
  assert.deepEqual(transitioned, [payload.url]);
  assert.deepEqual(assigned, []);
});

test("notificationNavigationScript uses router transition when safe and falls back cleanly", async () => {
  const run = (destination, { href = `${ORIGIN}/chat/c/general/1`, router } = {}) => {
    const current = new URL(href);
    const transitioned = [];
    const assigned = [];
    vm.runInNewContext(notificationNavigationScript(destination), {
      URL,
      location: {
        origin: current.origin,
        href: current.href,
        pathname: current.pathname,
        assign: (url) => assigned.push(url),
      },
      window: router === undefined ? {} : {
        Discourse: { __container__: { lookup: (name) => (name === "service:router" ? router : null) } },
      },
    });
    return { transitioned, assigned };
  };

  // Preserves query string via Ember router.
  const okDest = `${ORIGIN}/chat/c/general/1/42?filter=unread`;
  const seenPaths = [];
  const ok = run(okDest, {
    router: { transitionTo: (path) => { seenPaths.push(path); return Promise.resolve(path); } },
  });
  assert.deepEqual(seenPaths, ["/chat/c/general/1/42?filter=unread"]);
  assert.deepEqual(ok.assigned, []);

  // Async rejection (e.g. TransitionAborted) is swallowed without full reload.
  let rejected = false;
  const asyncReject = run(okDest, {
    router: {
      transitionTo() {
        return { catch(handler) { rejected = true; handler(new Error("TransitionAborted")); } };
      },
    },
  });
  assert.equal(rejected, true);
  assert.deepEqual(asyncReject.assigned, []);

  // Sync throw falls back to location.assign.
  const syncThrow = run(okDest, {
    router: { transitionTo() { throw new Error("boom"); } },
  });
  assert.deepEqual(syncThrow.assigned, [okDest]);

  // Missing router falls back to location.assign.
  assert.deepEqual(run(okDest).assigned, [okDest]);

  // Non-chat current pathname falls back.
  assert.deepEqual(run(okDest, {
    href: `${ORIGIN}/t/topic/1`,
    router: { transitionTo() { assert.fail("should not use router outside chat"); } },
  }).assigned, [okDest]);

  // Cross-origin destination falls back.
  const crossOrigin = "https://other.test/chat/c/general/1";
  assert.deepEqual(run(crossOrigin, {
    router: { transitionTo() { assert.fail("should not use router across origins"); } },
  }).assigned, [crossOrigin]);

  // Hash URL falls back.
  const hashDest = `${ORIGIN}/chat/c/general/1#latest`;
  assert.deepEqual(run(hashDest, {
    router: { transitionTo() { assert.fail("should not use router for hash URL"); } },
  }).assigned, [hashDest]);
});

test("focus suppresses alerts and they are not replayed later", async () => {
  const service = createNotifications(site);
  const app = mockApp({ focused: true });
  assert.equal((await service.receive(payload, app, caller)).reason, "focused");
  app.getWinState = async () => ({ focused: false });
  assert.equal((await service.receive(payload, app, caller)).reason, "duplicate");
  assert.equal(app.sent.length, 0);
});

test("an active app popup, disabled preference, and unknown focus suppress delivery", async () => {
  assert.equal((await createNotifications(site).receive(payload,
    mockApp({ bundleId: "org.discourse.dev.chat.tinyjs.poc" }), caller)).reason, "focused");
  const service = createNotifications(site);
  service.setEnabled(false);
  assert.equal((await service.receive(payload, mockApp(), caller)).reason, "disabled");
  const app = mockApp();
  app.getWinState = async () => null;
  assert.equal((await createNotifications(site).receive(payload, app, caller)).reason, "unknown-focus");
});

test("untrusted origins/windows and non-chat destinations cannot send notifications", async () => {
  const service = createNotifications(site);
  const app = mockApp();
  assert.throws(() => service.receive(payload, app, { ...caller, origin: "https://evil.test" }));
  assert.throws(() => service.receive(payload, app, { ...caller, window: "popup1" }));
  for (const url of ["https://evil.test/chat/", "//evil.test/chat/", "javascript:alert(1)", "/admin", "/chatty", "/chat/../../admin"]) {
    assert.equal(chatDestination(url, site), null);
    assert.equal((await service.receive({ ...payload, url }, app, caller)).reason, "invalid");
  }
  assert.equal(chatDestination("/chat/channel/1/thread/2", site), ORIGIN + "/chat/channel/1/thread/2");
  assert.equal(app.sent.length, 0);
  service.click("unknown-id", app);
  assert.equal(app.scripts.length, 0);
});

test("malformed messages are ignored and text lengths are bounded", async () => {
  const service = createNotifications(site);
  const app = mockApp();
  assert.equal((await service.receive({ ...payload, messageId: -1 }, app, caller)).reason, "invalid");
  await service.receive({ ...payload, title: "x".repeat(1000), body: "y".repeat(1000) }, app, caller);
  assert.equal(app.sent[0].title.length, 160);
  assert.equal(app.sent[0].body.length, 500);
});

test("disposing a site's listener suppresses queued alerts and old notification clicks", async () => {
  const service = createNotifications(site);
  const app = mockApp();
  let finishFocus;
  app.getWinState = () => new Promise((resolve) => { finishFocus = resolve; });
  const pending = service.receive(payload, app, caller);
  await Promise.resolve();
  service.dispose();
  finishFocus({ focused: false });
  assert.equal((await pending).reason, "inactive-site");
  assert.equal(app.sent.length, 0);
});

test("Linux null frontmostApp still delivers unfocused alerts and suppresses focused ones", async () => {
  const service = createNotifications(site);
  const unfocused = mockApp({ focused: false });
  unfocused.frontmostApp = async () => null;
  assert.deepEqual(await service.receive(payload, unfocused, caller), { delivered: true });
  assert.equal(unfocused.sent.length, 1);

  const focused = mockApp({ focused: true });
  focused.frontmostApp = async () => null;
  assert.equal((await service.receive({ ...payload, messageId: 43 }, focused, caller)).reason, "focused");
  assert.equal(focused.sent.length, 0);
});
