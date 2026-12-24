import assert from "node:assert/strict";
import test from "node:test";
import { STUDIO_LANDING_CONFIG_PATH, studioLandingConfig } from "../src/studio-landing-config.mjs";
import { loadLandingFlag } from "../public/studio-landing-config-client.mjs";

const req = (path = STUDIO_LANDING_CONFIG_PATH, init = {}) =>
  new Request("https://studio.example" + path, init);

test("landing gate is independent and default-off", async () => {
  assert.deepEqual(await studioLandingConfig(req()).json(), { r92LandingEnabled: false });
  assert.deepEqual(await studioLandingConfig(req(), { enabled: true }).json(), {
    r92LandingEnabled: true,
  });
  // No client input can enable it.
  assert.equal(studioLandingConfig(req(STUDIO_LANDING_CONFIG_PATH + "?x=true")).status, 403);
  assert.equal(
    studioLandingConfig(req(STUDIO_LANDING_CONFIG_PATH, { method: "POST" }), {
      enabled: true,
    }).status,
    405,
  );
  assert.equal(
    studioLandingConfig(
      req(STUDIO_LANDING_CONFIG_PATH, { headers: { Origin: "https://evil.example" } }),
      { enabled: true },
    ).status,
    403,
  );
  assert.equal(studioLandingConfig(req("/api/studio/config"), { enabled: true }), null);
});

const fakeFetch =
  (body, init = {}) =>
  async () =>
    new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store, private" },
      ...init,
    });

test("landing flag client is fail-closed on exact canonical body only", async () => {
  assert.equal(await loadLandingFlag({ fetchFn: fakeFetch('{"r92LandingEnabled":true}') }), true);
  for (const body of [
    '{"r92LandingEnabled":false}',
    '{"r92LandingEnabled":"true"}',
    '{"workspaceMountEnabled":true}',
    '{"r92LandingEnabled":true,"extra":1}',
    "true",
    "",
  ])
    assert.equal(await loadLandingFlag({ fetchFn: fakeFetch(body) }), false, body);
  assert.equal(
    await loadLandingFlag({
      fetchFn: async () => {
        throw Error("down");
      },
    }),
    false,
  );
  assert.equal(await loadLandingFlag({}), false);
});
