#!/bin/sh
set -eu

# One-line release packager for Mempengy Work.
# Usage:
#   npm run release                  # local build (unsigned if no signing cert is configured)
#   CSC_LINK=... npm run release     # signed macOS build (+ notarized when APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID are set)
#   sh tools/scripts/release.sh --dir      # unpacked .app directory only (fast smoke test)

ROOT=$(CDPATH= cd -- "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

echo "==> Typechecking..."
npm run typecheck

echo "==> Building main, preload, and renderer..."
npm run build

# Verify bundled native search binaries are present before packaging.
node -e '
  const { createRequire } = require("node:module");
  const { existsSync } = require("node:fs");
  const req = createRequire(process.cwd() + "/package.json");
  const ext = process.platform === "win32" ? ".exe" : "";
  const rg = req.resolve(`@vscode/ripgrep-${process.platform}-${process.arch}/bin/rg${ext}`);
  const sgPkg = process.platform === "darwin" ? `@ast-grep/cli-darwin-${process.arch}`
    : process.platform === "win32" ? `@ast-grep/cli-win32-${process.arch}-msvc`
    : `@ast-grep/cli-linux-${process.arch}-gnu`;
  const sg = req.resolve(`${sgPkg}/ast-grep${ext}`);
  if (!existsSync(rg) || !existsSync(sg)) { console.error("Missing bundled binary:", { rg, sg }); process.exit(1); }
  const cg = req.resolve(`@colbymchenry/codegraph-${process.platform}-${process.arch}/lib/dist/mcp/tools.js`);
  if (!existsSync(cg)) { console.error("Missing CodeGraph library:", cg); process.exit(1); }
  console.log("==> Bundled binaries verified:\n  rg:      ", rg, "\n  ast-grep:", sg, "\n  codegraph:", cg);
'

EXTRA_ARGS="$*"
SIGN_ARGS=""
if [ "$(uname)" = "Darwin" ] && [ -z "${CSC_LINK:-}" ] && [ -z "${CSC_NAME:-}" ]; then
  echo "==> No macOS signing identity (CSC_LINK/CSC_NAME) set; building unsigned."
  SIGN_ARGS="-c.mac.identity=null"
fi

echo "==> Packaging with electron-builder..."
# shellcheck disable=SC2086
npx electron-builder --config apps/desktop/electron-builder.yml $SIGN_ARGS $EXTRA_ARGS

echo "==> Release artifacts in release/:"
ls -lh release/
