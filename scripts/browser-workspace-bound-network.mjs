// Real loopback HTTPS + local Workerd/D1 + Chromium contract, not a Studio
// mount. Only synthetic accounts; no network calls beyond loopback.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare } from "miniflare";
import { Agent } from "undici";
import { chromium } from "playwright-core";
import { stageWorkspaceBrowserAssets } from "./stage-workspace-browser.mjs";
import { googleAccountSchema } from "../src/auth/google-account-store.mjs";
import { publicOAuthSchema } from "../src/auth/public-oauth-allocation.mjs";
import { publicCallbackSchema } from "../src/auth/public-oauth-callback-store.mjs";
import { digestToken } from "../src/auth/session.mjs";
import { createBoundWorkspaceHttp } from "../src/workspace/bound-http.mjs";
import { workspaceSchema } from "../tests/fixtures/workspace-d1-schema.mjs";
import { sectionRevisionSchema } from "../tests/fixtures/section-revisions-schema.mjs";

const nodeOnly = process.argv[2] === "--node-only";
const root = await mkdtemp(join(tmpdir(), "lw-bound-network-"));
let mf, server, agent, browser;
const html = "<html><body>Synthetic private A</body></html>";
const id = () => crypto.randomUUID();
const token = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const stagedPath = join(root, "generated", "workspace");
let stagedModules = [];
const stagedPrefix = "/generated/workspace/";
const faults = new Map();
const counts = new Map();
let handle;
let origin;
function count(path, key) {
  const row = counts.get(path) ?? { posts: 0, receipts: 0, stalls: 0, aborts: 0 };
  counts.set(path, row);
  row[key]++;
}
const observed = async (predicate, message) => {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await delay(20);
  }
  throw Error(message);
};
// This module is shared by the Node preflight and browser fixture. The host
// supplies actual fetch (not a mocked response), a synthetic project ID, and
// synchronous hide/presentation callbacks.
function makeClient({
  projectId,
  readBinding,
  transport,
  hide,
  paint,
  imports,
  deadlineMs = 1500,
  readIndexedDB,
}) {
  const { createStudioBindingController, captureBoundStudioTransport, createStudioSaveClient } =
    imports;
  let pending = null;
  const controller = createStudioBindingController({ mode: "test", readBinding, hide });
  const localJournal = {
    read: async () => pending,
    reserve: async (value) => {
      if (pending) return false;
      pending = value;
      return true;
    },
    clear: async () => {
      pending = null;
      return true;
    },
  };
  const capture = async () => {
    if (readIndexedDB)
      return imports.captureBoundWorkspaceClient({
        mode: "test",
        controller,
        transport,
        deadlineMs,
        readIndexedDB,
        name: "lw-test-bound-network",
        allowTransfer: () => true,
      });
    const captured = captureBoundStudioTransport({
      mode: "test",
      controller,
      transport,
      deadlineMs,
    });
    if (!captured) return null;
    return {
      client: createStudioSaveClient({
        mode: "test",
        ...captured,
        allowTransfer: () => true,
        journal: localJournal,
      }),
      journal: localJournal,
      contextIsCurrent: captured.contextIsCurrent,
      close: captured.close,
    };
  };
  const run = async (fn) => {
    const session = await capture();
    if (!session) return { status: "session_changed" };
    try {
      return await fn(session);
    } finally {
      await session.close();
    }
  };
  let abandoned;
  return {
    async openForCloseTest() {
      abandoned = await capture();
      if (!abandoned) return "session_changed";
      return (await abandoned.client.reopen(projectId)).status;
    },
    async closeForTest() {
      if (!abandoned) throw Error("No captured request");
      await abandoned.close();
      abandoned = null;
    },
    async refresh() {
      return (await controller.refresh()).status;
    },
    async save(html) {
      return (
        await run(({ client }) =>
          client.save({ projectId, baseRevisionId: null, draftVersion: 0, html }),
        )
      ).status;
    },
    async check() {
      return (await run(({ client }) => client.check(projectId))).status;
    },
    async reopen() {
      const captured = controller.current();
      const result = await run(({ client }) => client.reopen(projectId));
      // Miniature presentation fence only, NOT the production Studio mount.
      if (result.status === "ok" && controller.current() === captured)
        paint(result.project.revision.html);
      return result.status;
    },
    invalidate: () => controller.invalidate(),
    pending: () =>
      run(async ({ journal }) => {
        const value = await journal.read(projectId);
        return value ? { operationId: value.operationId, hasHtml: "html" in value } : null;
      }),
    dispose: () => controller.dispose(),
  };
}
const browserModule = `
import {createStudioBindingReader,createStudioBindingController,captureBoundWorkspaceClient} from "/generated/workspace/entry.mjs";
const makeClient = ${makeClient.toString()};
window.fixture = makeClient({
  projectId: new URLSearchParams(location.search).get("project"),
  readBinding: createStudioBindingReader({mode:"test",transport:(path,init)=>fetch(path,init)}),
  transport: (path, init) => fetch(path, init),
  hide: () => { document.querySelector("#editor").value=""; document.querySelector("#preview").removeAttribute("srcdoc"); },
  paint: html => { document.querySelector("#editor").value=html; document.querySelector("#preview").setAttribute("srcdoc",html); },
  readIndexedDB: () => globalThis.indexedDB,
  imports: {createStudioBindingController,captureBoundWorkspaceClient}
});
`;

try {
  const manifest = await stageWorkspaceBrowserAssets({ mode: "test", outputDir: stagedPath });
  stagedModules = Object.keys(manifest.files);
  const stagedEntry = await import(pathToFileURL(join(stagedPath, "entry.mjs")).href);
  const { createStudioBindingReader, createStudioBindingController } = stagedEntry;
  const { captureBoundStudioTransport } = await import(
    pathToFileURL(join(stagedPath, "studio-bound-transport.mjs")).href
  );
  const { createStudioSaveClient } = await import(
    pathToFileURL(join(stagedPath, "studio-save-client.mjs")).href
  );
  // Ephemeral local certificate. Node trusts only this cert for fixture fetch;
  // Chromium ignores its self-signed error only inside the isolated context.
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      join(root, "key.pem"),
      "-out",
      join(root, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  const cert = await readFile(join(root, "cert.pem"));
  agent = new Agent({ connect: { ca: cert } });
  mf = new Miniflare({
    resourcePersistencePath: join(root, "data"),
    unsafeDevRegistryPath: join(root, "registry"),
    workers: [
      {
        config: {
          name: "workspace-bound-network",
          compatibilityDate: "2025-05-05",
          env: { DB: { type: "d1", id: "workspace-bound-network" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default{fetch(){return new Response()}}",
              },
            },
          },
        },
      },
    ],
    cf: false,
  });
  const db = await mf.getD1Database("DB");
  await db.batch(
    [
      ...googleAccountSchema,
      ...publicOAuthSchema,
      ...publicCallbackSchema,
      ...workspaceSchema,
      ...sectionRevisionSchema,
    ].map((sql) => db.prepare(sql)),
  );
  const write = (sql, ...args) =>
    db
      .prepare(sql)
      .bind(...args)
      .run();
  server = https.createServer(
    { key: await readFile(join(root, "key.pem")), cert },
    async (req, res) => {
      try {
        const url = new URL(req.url, origin);
        if (url.pathname === "/fixture") {
          res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
          res.end(
            '<!doctype html><meta name="viewport" content="width=device-width"><title>Local bound network fixture</title><label>Draft<textarea id="editor"></textarea></label><iframe title="Preview" id="preview" sandbox></iframe><script type="module" src="/fixture.mjs"></script>',
          );
          return;
        }
        if (
          url.pathname === "/fixture.mjs" ||
          stagedModules.some((name) => url.pathname === stagedPrefix + name)
        ) {
          const contents =
            url.pathname === "/fixture.mjs"
              ? browserModule
              : await readFile(join(stagedPath, url.pathname.split("/").at(-1)));
          res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "no-store" });
          res.end(contents);
          return;
        }
        if (!url.pathname.startsWith("/api/")) {
          res.writeHead(404);
          res.end();
          return;
        }
        // Preserve actual HTTPS Origin, Cookie and Sec-Fetch-Site headers.
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
          if (typeof value === "string") headers.set(key, value);
        }
        const pieces = [];
        for await (const chunk of req) pieces.push(chunk);
        const response = await handle(
          new Request(url, {
            method: req.method,
            headers,
            ...(req.method === "GET" ? {} : { body: Buffer.concat(pieces) }),
          }),
        );
        if (!response) {
          res.writeHead(404);
          res.end();
          return;
        }
        const path = url.pathname;
        const projectPath = path.match(/^\/api\/projects\/[^/]+/)?.[0];
        if (projectPath && req.method === "POST") count(projectPath, "posts");
        if (projectPath && path.includes("/operations/")) count(projectPath, "receipts");
        const body = await response.text();
        const fault = faults.get(path);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (fault && fault.method === req.method && response.status === 200) {
          faults.delete(path);
          count(projectPath, "stalls");
          // Send a real incomplete body after the authoritative D1 action.
          // The socket must close from fetch abort; no synthetic rejected promise.
          res.on("close", () => {
            if (!res.writableEnded) count(projectPath, "aborts");
          });
          res.write(body.slice(0, 1));
        } else res.end(body);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    },
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "https://127.0.0.1:" + server.address().port;
  handle = await createBoundWorkspaceHttp({
    mode: "test",
    studioOrigin: origin,
    db,
    key: new Uint8Array(32).fill(4),
  });

  async function seed() {
    const accounts = [id(), id()],
      tokens = [token(), token()],
      now = Date.now();
    for (let i = 0; i < 2; i++) {
      const account = accounts[i],
        digest = await digestToken(tokens[i]),
        state = id();
      await write(
        "INSERT INTO auth_accounts VALUES (?,?,?,1)",
        account,
        "https://accounts.google.com",
        account,
      );
      await write(
        "INSERT INTO auth_account_sessions VALUES (?,?,?,0)",
        digest,
        account,
        now + 180000,
      );
      await write(
        "INSERT INTO public_oauth_flows VALUES (?,?,?,?,?,?,?,?,2)",
        state,
        id(),
        id(),
        id(),
        "",
        "",
        now - 1000,
        now + 1000,
      );
      await write("INSERT INTO public_oauth_session_links VALUES (?,?)", state, digest);
    }
    const get = (index, path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Cookie", "__Host-liveward_session=" + tokens[index]);
      headers.set("Origin", origin);
      return fetch(origin + path, { ...init, headers, dispatcher: agent });
    };
    const binding = await (await get(0, "/api/workspace/account-binding")).json();
    const created = await get(0, "/api/projects", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Liveward-Mutation": "1",
        "X-Liveward-Account-Ref": binding.accountRef,
      },
      body: JSON.stringify({ operationId: id(), title: "Synthetic", brief: "Synthetic only" }),
    });
    assert.equal(created.status, 201);
    const { project } = await created.json();
    return { tokens, projectId: project.id, path: "/api/projects/" + project.id, get };
  }

  async function scenario(f, ui) {
    const { path, projectId } = f;
    assert.equal(await ui.call("refresh"), "authenticated");
    faults.set(path + "/draft", { method: "POST" });
    assert.equal(await ui.call("save", html), "outcome_unconfirmed");
    await observed(() => counts.get(path)?.aborts === 1, "POST response was not aborted");
    assert.equal(counts.get(path).posts, 1);
    assert.equal(counts.get(path).stalls, 1);
    const pending = await ui.call("pending");
    assert.match(pending.operationId, /^[0-9a-f-]{36}$/);
    assert.equal(pending.hasHtml, false);
    assert.equal(await ui.call("save", html), "pending_operation");
    assert.equal(counts.get(path).posts, 1);
    assert.equal(await ui.call("check"), "confirmed");
    assert.equal(counts.get(path).receipts, 1);
    assert.equal(counts.get(path).posts, 1);
    assert.equal(await ui.call("pending"), null);
    assert.equal(await ui.call("reopen"), "ok");
    assert.equal(await ui.visible(), html);
    const stored = await db
      .prepare("SELECT draft_version FROM workspace_projects WHERE id=?")
      .bind(projectId)
      .first();
    assert.equal(stored.draft_version, 1);
    for (const table of ["workspace_revisions", "workspace_draft_operations"]) {
      const row = await db
        .prepare("SELECT COUNT(*) AS n FROM " + table + " WHERE project_id=?")
        .bind(projectId)
        .first();
      assert.equal(row.n, 1);
    }
    faults.set(path, { method: "GET" });
    const opening = ui.call("reopen");
    await observed(() => counts.get(path)?.stalls === 2, "GET did not stall");
    await ui.switchOwner(1);
    assert.equal(await ui.call("refresh"), "authenticated");
    assert.equal(await opening, "session_changed");
    await observed(() => counts.get(path)?.aborts === 2, "GET response was not aborted");
    assert.equal(await ui.visible(), "");
    assert.equal(await ui.call("reopen"), "not_found");
    assert.equal(await ui.visible(), "");
    assert.equal(counts.get(path).posts, 1);
    await ui.switchOwner(0);
    assert.equal(await ui.call("refresh"), "authenticated");
    assert.equal(await ui.call("reopen"), "ok");
    assert.equal(await ui.visible(), html);
    assert.equal(counts.get(path).posts, 1);
    // Discard just one client without revoking the verified account.
    // Keep the last editor display, cancel the actual stalled response,
    // and permit a fresh same-account client to reopen.
    faults.set(path, { method: "GET" });
    const discarded = ui.call("openForCloseTest");
    await observed(() => counts.get(path)?.stalls === 3, "explicit-close GET did not stall");
    await ui.call("closeForTest");
    assert.equal(await discarded, "session_changed");
    await observed(() => counts.get(path)?.aborts === 3, "explicit-close GET was not aborted");
    assert.equal(await ui.visible(), html);
    assert.equal(await ui.call("reopen"), "ok");
    assert.equal(counts.get(path).posts, 1);
  }

  // Real native HTTPS fetch preflight, also runnable without a Chrome binary.
  const f = await seed();
  let owner = 0,
    visible = "";
  const client = makeClient({
    projectId: f.projectId,
    readBinding: createStudioBindingReader({
      mode: "test",
      transport: (path, init) => f.get(owner, path, init),
    }),
    transport: (path, init) => f.get(owner, path, init),
    hide: () => {
      visible = "";
    },
    paint: (value) => {
      visible = value;
    },
    imports: { createStudioBindingController, captureBoundStudioTransport, createStudioSaveClient },
  });
  try {
    await scenario(f, {
      call: async (method, ...args) => client[method](...args),
      switchOwner: async (index) => {
        owner = index;
      },
      visible: async () => visible,
    });
    console.log(
      "PASS: native HTTPS fetch, real D1, lost POST body, read-only recovery, aborted old-account and explicitly closed GET",
    );
  } finally {
    client.dispose();
  }
  if (!nodeOnly) {
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN ?? "google-chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    for (const width of [1440, 390]) {
      const f = await seed();
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width, height: 844 },
      });
      try {
        const page = await context.newPage();
        const switchOwner = (index) =>
          context.addCookies([
            {
              name: "__Host-liveward_session",
              value: f.tokens[index],
              url: origin,
              secure: true,
              httpOnly: true,
              sameSite: "Strict",
            },
          ]);
        await switchOwner(0);
        await page.goto(origin + "/fixture?project=" + f.projectId);
        await page.waitForFunction(() => Boolean(globalThis.fixture));
        await scenario(f, {
          call: (method, ...args) =>
            page.evaluate(({ method, args }) => globalThis.fixture[method](...args), {
              method,
              args,
            }),
          switchOwner,
          visible: async () => {
            const editor = await page.locator("#editor").inputValue();
            const preview = await page.locator("#preview").getAttribute("srcdoc");
            assert.equal(preview ?? "", editor);
            return editor;
          },
        });
        console.log("PASS: actual Chromium HTTPS fetch and editor/preview isolation at " + width);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  await agent?.destroy();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await mf?.dispose();
  await rm(root, { recursive: true, force: true });
}
