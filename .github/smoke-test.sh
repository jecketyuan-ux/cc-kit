#!/usr/bin/env bash
# Install the package with npm, the way a user would, and run the command it installs.
# Usage: smoke-test.sh <tarball | name@version>
set -euo pipefail

package=$1
project=$(mktemp -d)
if [[ -f $package ]]; then
  cp "$package" "$project/package.tgz"
  package=./package.tgz
fi
cd "$project"
export HOME=$project/home USERPROFILE=$project/home
mkdir "$HOME"

npm init --yes > npm-init.log
npm install --no-audit --no-fund --prefer-online "$package"

cc_kit() {
  echo "\$ cc-kit $*"
  npx --no-install cc-kit "$@"
}
cc_kit --version
cc_kit init
cc_kit skill add pr-review
cc_kit skill list
cc_kit doctor
node --input-type=module --eval 'import { runDoctor } from "@jecket_ai/cc-kit"; if (!runDoctor().ok) process.exit(1)'
