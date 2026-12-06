import { isBuiltin } from "node:module";

const [major, minor, patch] = process.versions.node.split(".").map(Number);
if (
  major !== 24 ||
  minor < 22 ||
  (minor === 22 && patch < 1) ||
  !isBuiltin("node:sqlite")
) {
  console.error(
    `Kinlet needs Node.js 24.22.1 or newer in the 24.x line. Found ${process.version}. Run nvm use from the repo root.`,
  );
  process.exitCode = 1;
}
