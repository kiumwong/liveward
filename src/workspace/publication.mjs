// Publishing from the private workspace (#62 over #60). The router
// serves it only on the schema of migrations/0013_publication.sql.
//
// The publication core reads ownership and saved versions from `projects` and
// `revisions`. Here those are read-only views over the workspace tables, so
// there is one source of truth and every ownership check inside the core's
// atomic batches sees the current workspace row. A founder ownership transfer
// writes to `projects`, so it fails closed on this schema.
import {
  accountSites,
  HOLDS,
  operationStatus,
  prepareArtifact,
  publicationStatus,
  PublicationError,
  runChange,
  SCHEMA_PUBLICATION,
} from "../publication.mjs";
import { formIdFor, validContact } from "../site-forms.mjs";
import { validateManifest } from "../section.mjs";
import { createWorkspaceActorScope } from "./actor-scope.mjs";
import { createFormReplies } from "./form-replies.mjs";
import { contractRevisionId } from "./revisions.mjs";
import { revisionHtml } from "./section-edit.mjs";

// One statement per entry. A saved version is a whole document or a section
// manifest; `html` holds the document or, for a manifest, its stored content.
export const workspacePublicationSchema = [
  "CREATE VIEW projects AS SELECT id AS project_id, owner FROM workspace_projects",
  `CREATE VIEW revisions AS
    SELECT project_id, id AS revision_id,
      CASE WHEN json_extract(content,'$.documentContractVersion')=1
        THEN json_extract(content,'$.html') ELSE content END AS html
    FROM workspace_revisions`,
  ...SCHEMA_PUBLICATION.replaceAll("IF NOT EXISTS ", "")
    .split(";")
    .map((sql) => sql.trim())
    .filter(Boolean),
  // Neither project deletion nor account erasure may outrun a site's removal.
  `CREATE TRIGGER publication_project_delete_guard BEFORE DELETE ON workspace_projects
    WHEN EXISTS (SELECT 1 FROM publications x WHERE x.project_id=OLD.id AND ${HOLDS})
    BEGIN SELECT RAISE(ABORT,'site removal is not confirmed'); END`,
  // An account with publishing records must be closed to publishing before it
  // is erased, so forgetAccount can find and clear them afterwards.
  `CREATE TRIGGER publication_account_delete_guard BEFORE DELETE ON auth_accounts
    WHEN EXISTS (SELECT 1 FROM publication_ops WHERE owner=OLD.id)
      AND NOT EXISTS (SELECT 1 FROM publication_closures WHERE owner=OLD.id)
    BEGIN SELECT RAISE(ABORT,'account sites are not closed'); END`,
];

// The core's store interface over a Workers D1 binding.
export const d1Adapter = (d1) => ({
  async batch(statements) {
    const results = await d1.batch(statements.map((s) => d1.prepare(s.sql).bind(...s.params)));
    return results.map((r) => {
      if (r?.success !== true || !Array.isArray(r.results)) throw Error("Unconfirmed result");
      return r.results;
    });
  },
  async first(sql, params = []) {
    return (
      (await d1
        .prepare(sql)
        .bind(...params)
        .first()) ?? null
    );
  },
});

const digest = /^[A-Za-z0-9_-]{43}$/;

// The page of a saved version, as Studio shows it. A stored document always
// starts with its <html> tag or doctype, so "{" can only be a section manifest.
function savedPage(stored, revisionId) {
  if (!stored.startsWith("{")) return stored;
  let html = null;
  try {
    const manifest = { ...JSON.parse(stored), id: contractRevisionId(revisionId) };
    validateManifest(manifest);
    html = revisionHtml(manifest);
  } catch {
    // Refused below.
  }
  if (html) return html;
  throw new PublicationError("unsupported_content", "The page has content we can't publish.");
}

// `build(html, { owner, ... })` turns a saved document into the public page. `limits(owner)`
// resolves the plan and hosting limits on the server. `check` is the hosting
// evidence. Every call names a session, never an account: the owner is always
// the active account that session belongs to. `replies` is the database of
// form replies, once there is one, and `forms` says whether a page may have a
// working form (docs/V0.6-forms.md).
export function createWorkspacePublisher({
  db: d1,
  projection,
  build: buildPage,
  limits,
  check,
  replies = null,
  forms = false,
  expectedAccountId,
  sourceFence,
}) {
  if (typeof buildPage !== "function" || typeof limits !== "function")
    throw Error("A page builder and server limits are required");
  const build = (stored, context) =>
    buildPage(savedPage(stored, context.revisionId), {
      ...context,
      // The view emits raw HTML only for stored v1 documents; sections emit
      // their immutable JSON manifest. Do not accept this value from a request.
      documentContractVersion: stored.startsWith("{") ? null : 1,
    });
  const scope = createWorkspaceActorScope(expectedAccountId, sourceFence);
  const db = d1Adapter(d1);
  const publicDb = d1Adapter(projection);
  const inbox = replies && createFormReplies({ replies, projection });
  // The website's ID in the replies database, for its owner only.
  async function ownForm(session, projectId) {
    const owner = await account(session);
    const mine = await db.first(
      "SELECT 1 AS found FROM projects WHERE project_id = ?1 AND owner = ?2",
      [projectId, owner],
    );
    if (!inbox || !mine) throw new PublicationError("not_found", "Project not found.");
    return formIdFor(projectId);
  }
  async function account({ sessionDigest, now } = {}) {
    if (
      typeof sessionDigest !== "string" ||
      !digest.test(sessionDigest) ||
      !Number.isSafeInteger(now) ||
      now < 0
    )
      throw new PublicationError("session_ended", "Sign in again.");
    const row = await db.first(
      `WITH ${scope.actor(3)} SELECT id FROM actor`,
      scope.args(sessionDigest, now),
    );
    if (!row) throw new PublicationError("session_ended", "Sign in again.");
    return row.id;
  }
  return {
    // The page to review, and the digest a publish of it must name. `form` is
    // the owner's choice to turn the page's form on, { contact }. Without it,
    // `forms` says how many forms could be turned on.
    async review(session, { projectId, revisionId, form }) {
      const owner = await account(session);
      if (form && !validContact(form.contact))
        throw new PublicationError("invalid_contact", "Check the contact address.");
      let ready = 0;
      const page = await prepareArtifact(
        db,
        { owner, projectId, revisionId, form },
        async (stored, context) => {
          if (forms && inbox)
            ready = await buildPage.readyForms(savedPage(stored, revisionId), owner);
          return build(stored, context);
        },
      );
      if (!page) throw new PublicationError("not_found", "Project not found.");
      return { ...page, forms: ready };
    },
    async replies(session, { projectId, before }) {
      const formId = await ownForm(session, projectId);
      return inbox.list(formId, before);
    },
    async changeReplies(session, { projectId, ...change }) {
      const formId = await ownForm(session, projectId);
      return inbox.change(formId, change);
    },
    async change(session, request) {
      const owner = await account(session);
      return runChange(
        db,
        publicDb,
        { ...request, owner },
        { build, limits: request.kind === "publish" ? await limits(owner) : undefined },
      );
    },
    // What was recorded for an operation whose response was lost.
    async operation(session, { projectId, opKey }) {
      return operationStatus(db, { owner: await account(session), projectId, opKey });
    },
    async status(session, { projectId }) {
      const owner = await account(session);
      const site = await publicationStatus(db, { owner, projectId }, check);
      return {
        ...site,
        forms: forms && !!inbox,
        form: inbox && site.epoch > 0 ? await inbox.summary(await formIdFor(projectId)) : null,
        slots: { used: await accountSites(db, owner), limit: (await limits(owner)).accountSites },
      };
    },
  };
}
