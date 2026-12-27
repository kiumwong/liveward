import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendCreditsFooter,
  curatedCreditsFooter,
  extractCreditsFooter,
  stripCreditsFooter,
} from "../public/curated-credits.js";

const complete = {
  title: "Cafe hero",
  creator: "Ada",
  license: "CC0",
  licenseVersion: "1.0",
};

test("credits footer fails closed on incomplete metadata and $-patterns", () => {
  // Missing fields must not fabricate "via undefined (undefined undefined)".
  assert.equal(curatedCreditsFooter([{ title: "X" }]), "");
  assert.equal(curatedCreditsFooter(null), "");
  assert.equal(curatedCreditsFooter([null, { ...complete, license: "  " }]), "");
  const mixed = curatedCreditsFooter([{ title: "X" }, complete]);
  assert.match(mixed, /Cafe hero/);
  assert.ok(!mixed.includes("undefined"));

  // "$&"/"$`" in a credit insert verbatim, never expand to the matched
  // </body> or duplicate the preceding document.
  const dollar = curatedCreditsFooter([{ ...complete, creator: "$& $` $'" }]);
  const appended = appendCreditsFooter("<body>hi</body>", dollar);
  assert.ok(appended.includes("$&amp; $` $'"));
  assert.equal((appended.match(/<\/body>/g) ?? []).length, 1);
  assert.equal((appended.match(/>hi</g) ?? []).length, 1);

  // Non-string input never throws into generation/preview.
  assert.equal(stripCreditsFooter(null), "");
  assert.equal(extractCreditsFooter(undefined), "");
  assert.equal(appendCreditsFooter("<body>hi</body>", null), "<body>hi</body>");
});
