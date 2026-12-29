// Builds the hosted test Worker. The only change to src/static-sites.mjs is
// the target Worker name, so the test can never touch a real sites Worker.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export const TEST_SITES_SCRIPT = "liveward-throwaway-sites";
const REAL = "liveward-sites";

export async function buildRunner() {
  const out = await build({
    entryPoints: [fileURLToPath(new URL("runner.mjs", import.meta.url))],
    bundle: true,
    format: "esm",
    minify: true,
    write: false,
    charset: "utf8",
    // No template literals, so the code can be uploaded inside String.raw.
    supported: { "template-literal": false },
    plugins: [
      {
        name: "throwaway-target",
        setup(b) {
          // Only validDocument is used from here; leave out the unused schemas.
          b.onLoad({ filter: /src[\\/]publication\.mjs$/ }, ({ path }) => ({
            contents: readFileSync(path, "utf8").replace(
              /export const (SCHEMA\w*) = `[^`]*`;/g,
              'export const $1 = "";',
            ),
            loader: "js",
          }));
          b.onLoad({ filter: /src[\\/]static-sites\.mjs$/ }, ({ path }) => {
            const source = readFileSync(path, "utf8");
            const contents = source
              .replace(`SITES_SCRIPT = "${REAL}"`, `SITES_SCRIPT = "${TEST_SITES_SCRIPT}"`)
              .replace(`\\/\\/${REAL}\\.`, `\\/\\/${TEST_SITES_SCRIPT}\\.`);
            return { contents, loader: "js" };
          });
        },
      },
    ],
  });
  const code = out.outputFiles[0].text;
  // The deployer's ledger name is the one allowed mention of the real name.
  const left = code.replaceAll(REAL + "-deployer", "").includes(REAL);
  const targets = code.split(TEST_SITES_SCRIPT).length - 1;
  if (left || targets !== 2) throw Error("The test build must target only the throwaway Worker.");
  if (/`|\$\{/.test(code)) throw Error("The build must not contain template literals.");
  return { code, sha256: createHash("sha256").update(code).digest("hex") };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { code, sha256 } = await buildRunner();
  process.stdout.write(code);
  process.stderr.write(`${Buffer.byteLength(code)} bytes, sha256 ${sha256}\n`);
}
