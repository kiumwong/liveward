import assert from "node:assert/strict";
import test from "node:test";
import { STUDIO_SECTION_CONFIG_PATH, studioSectionConfig } from "../src/studio-section-config.mjs";
import { loadSectionEditingFlag } from "../public/studio-section-config-client.mjs";

const origin = "https://studio.example.test";
const request = (path = STUDIO_SECTION_CONFIG_PATH, init = {}) => new Request(origin + path, init);
const enabled = {
  studioOrigin: origin,
  workspaceReady: true,
  env: { WORKSPACE_SECTION_EDITING: "on" },
};
const value = async (response) => (await response.json()).sectionEditingEnabled;
const response = (body, headers = {}) =>
  new Response(body, {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  });
const load = (fetchFn, extra = {}) =>
  loadSectionEditingFlag({ fetchFn, workspaceMounted: true, ...extra });

test("server defaults off; both readiness and exact existing switch are required", async () => {
  assert.equal(await value(studioSectionConfig(request())), false);
  for (const flag of [undefined, true, "true", "ON", "off"]) {
    assert.equal(
      await value(
        studioSectionConfig(request(), { ...enabled, env: { WORKSPACE_SECTION_EDITING: flag } }),
      ),
      false,
    );
  }
  for (const workspaceReady of [undefined, false, "true", 1]) {
    assert.equal(
      await value(studioSectionConfig(request(), { ...enabled, workspaceReady })),
      false,
    );
  }
  const good = studioSectionConfig(request(), enabled);
  assert.equal(await value(good), true);
  assert.match(good.headers.get("Cache-Control"), /no-store/);
});
test("wrong path is not handled; invalid method, query, origin and bearer never turn on", async () => {
  assert.equal(studioSectionConfig(request("/api/studio/config"), enabled), null);
  for (const req of [
    request(STUDIO_SECTION_CONFIG_PATH + "?enable=1"),
    request(STUDIO_SECTION_CONFIG_PATH, { headers: { Origin: "https://other.test" } }),
    request(STUDIO_SECTION_CONFIG_PATH, { headers: { "Sec-Fetch-Site": "cross-site" } }),
    request(STUDIO_SECTION_CONFIG_PATH, { headers: { Authorization: "Bearer fixture" } }),
    request(STUDIO_SECTION_CONFIG_PATH, { method: "POST" }),
  ]) {
    const r = studioSectionConfig(req, enabled);
    assert.notEqual(r.status, 200);
    assert.equal(await value(r), false);
  }
});
test("client disabled workspace makes no request; trusted exact true uses one GET", async () => {
  let calls = 0;
  const fetchFn = async (path, init) => {
    calls++;
    assert.equal(path, STUDIO_SECTION_CONFIG_PATH);
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    return response('{"sectionEditingEnabled":true}');
  };
  assert.equal(await loadSectionEditingFlag({ fetchFn }), false);
  assert.equal(calls, 0);
  assert.equal(await load(fetchFn), true);
  assert.equal(calls, 1);
});
test("legacy config, missing/extra/duplicate/string keys, disabled and oversized are false", async () => {
  for (const body of [
    '{"workspaceMountEnabled":true}',
    "{}",
    '{"sectionEditingEnabled":false}',
    '{"sectionEditingEnabled":"true"}',
    '{"sectionEditingEnabled":true,"publishing":true}',
    '{"sectionEditingEnabled":false,"sectionEditingEnabled":true}',
    " ".repeat(129) + '{"sectionEditingEnabled":true}',
  ])
    assert.equal(await load(async () => response(body)), false);
});
test("failure, non no-store, invalid content type and late canceled true stay off", async () => {
  assert.equal(
    await load(async () => {
      throw Error("offline");
    }),
    false,
  );
  assert.equal(
    await load(async () =>
      response('{"sectionEditingEnabled":true}', { "Cache-Control": "public" }),
    ),
    false,
  );
  assert.equal(
    await load(async () =>
      response('{"sectionEditingEnabled":true}', { "Content-Type": "text/html" }),
    ),
    false,
  );
  const controller = new AbortController();
  let release;
  const result = load(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    { signal: controller.signal },
  );
  controller.abort();
  release(response('{"sectionEditingEnabled":true}'));
  assert.equal(await result, false);
});
