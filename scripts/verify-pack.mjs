#!/usr/bin/env node
/**
 * Ensures npm pack ships the published bin entrypoints under dist/
 * (guards against regressing the package "files" field).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const required = [
  "dist/cli.js",
  "dist/cli.d.ts",
  "dist/cliArgs.js",
  "dist/cliArgs.d.ts",
  "dist/lib/fetch.js",
  "dist/lib/fetch.d.ts",
  "package.json",
  "LICENSE",
  "README.md",
];
const forbiddenPrefixes = ["src/", "tests/", "scripts/"];

const dir = mkdtempSync(join(tmpdir(), "base-yield-lens-pack-"));
try {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const out = execFileSync(npmCmd, ["pack", "--pack-destination", dir], {
    encoding: "utf8",
  });
  const line = out
    .trim()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  if (!line || !line.endsWith(".tgz")) {
    throw new Error(`unexpected npm pack output: ${out}`);
  }
  const tarball = join(dir, line);
  const listing = execFileSync("tar", ["-tzf", tarball], {
    encoding: "utf8",
  })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    // npm pack prefixes with package-name-version/
    .map((l) => l.replace(/^[^/]+\//, ""));

  for (const file of required) {
    if (!listing.includes(file)) {
      throw new Error(
        `pack missing required file: ${file}\n${listing.join("\n")}`,
      );
    }
  }
  for (const entry of listing) {
    if (
      forbiddenPrefixes.some(
        (p) => entry === p.slice(0, -1) || entry.startsWith(p),
      )
    ) {
      throw new Error(`pack unexpectedly includes ${entry}`);
    }
  }
  const extracted = execFileSync(
    "tar",
    ["-xOf", tarball, "package/package.json"],
    { encoding: "utf8" },
  );
  const pkg = JSON.parse(extracted);
  if (pkg.bin?.["base-yield-lens"] !== "./dist/cli.js") {
    throw new Error(
      `pack package.json bin must point at dist/cli.js: ${JSON.stringify(pkg.bin)}`,
    );
  }
  if (!Array.isArray(pkg.files) || !pkg.files.includes("dist")) {
    throw new Error(
      `pack package.json files must include "dist": ${JSON.stringify(pkg.files)}`,
    );
  }
  if (pkg.main !== "./dist/lib/fetch.js" || pkg.types !== "./dist/lib/fetch.d.ts") {
    throw new Error(
      `pack package.json main/types must point at dist/lib/fetch: main=${pkg.main} types=${pkg.types}`,
    );
  }
  const exp = pkg.exports?.["."];
  if (!exp || exp.import !== "./dist/lib/fetch.js" || exp.types !== "./dist/lib/fetch.d.ts") {
    throw new Error(`pack package.json exports["."] must point at dist/lib/fetch.js`);
  }
  if (pkg.license !== "MIT") {
    throw new Error(
      `pack package.json license must be MIT: ${JSON.stringify(pkg.license)}`,
    );
  }
  if (pkg.scripts?.prepack !== "npm run build") {
    throw new Error(
      `pack package.json scripts.prepack must build dist (npm pack/publish from a clean checkout): ${JSON.stringify(pkg.scripts?.prepack)}`,
    );
  }
  if (pkg.engines?.node !== ">=18") {
    throw new Error(
      `pack package.json engines.node must be ">=18": ${JSON.stringify(pkg.engines)}`,
    );
  }
  if (pkg.sideEffects !== false) {
    throw new Error(
      `pack package.json sideEffects must be false: ${JSON.stringify(pkg.sideEffects)}`,
    );
  }
  if (pkg.type !== "module") {
    throw new Error(
      `pack package.json type must be "module": ${JSON.stringify(pkg.type)}`,
    );
  }
  const expectedRepo = "git+https://github.com/fdssdffsdfsdxvc/base-yield-lens.git";
  if (pkg.repository?.type !== "git" || pkg.repository?.url !== expectedRepo) {
    throw new Error(
      `pack package.json repository must be ${expectedRepo}: ${JSON.stringify(pkg.repository)}`,
    );
  }
  if (pkg.homepage !== "https://github.com/fdssdffsdfsdxvc/base-yield-lens#readme") {
    throw new Error(
      `pack package.json homepage must point at the README: ${JSON.stringify(pkg.homepage)}`,
    );
  }
  if (pkg.bugs?.url !== "https://github.com/fdssdffsdfsdxvc/base-yield-lens/issues") {
    throw new Error(
      `pack package.json bugs.url must point at issues: ${JSON.stringify(pkg.bugs)}`,
    );
  }

  const cli = execFileSync(
    "tar",
    ["-xOf", tarball, "package/dist/cli.js"],
    { encoding: "utf8" },
  );
  if (!cli.startsWith("#!/usr/bin/env node")) {
    throw new Error("pack dist/cli.js must start with a node shebang");
  }

  console.log(
    "verify-pack: ok —",
    required.join(", "),
    "+ bin + files + exports + license + engines + sideEffects + type + prepack + repository metadata",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
