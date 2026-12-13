#!/bin/sh
# Packs @ommaworks/super-designer from a checkout of its repository into ./vendor, then installs the designer page's
# own dependencies. The tarball is not in git: the designer page is built only where this has run.
set -e
[ -n "$1" ] || { echo "usage: pnpm designer:vendor <path to the super-designer repository>" >&2; exit 1; }
source=$(cd "$1" && pwd)
here=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$here/vendor"
rm -f "$here"/vendor/ommaworks-super-designer-*.tgz
# Each repository runs its own pinned pnpm, so the pack runs from inside it.
(cd "$source" && pnpm install && pnpm --filter @ommaworks/super-designer build && pnpm pack:designer --pack-destination "$here/vendor")
mv "$here"/vendor/ommaworks-super-designer-*.tgz "$here/vendor/super-designer.tgz"
(cd "$here/designer" && pnpm install --ignore-workspace)
