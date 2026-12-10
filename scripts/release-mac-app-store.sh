#!/usr/bin/env bash
# Package a released version of Noop for the Mac App Store and upload it with `nsh publish macos`.
#
# Run on a Mac that has the signing identities and an NSH CLI with `--format pkg` (nightly after 2026-12-01):
#
#   NOOP_MAS_SIGN="Apple Distribution: …" \
#   NOOP_MAS_INSTALLER_SIGN="3rd Party Mac Developer Installer: …" \
#   NOOP_MAS_PROFILE=~/path/Noop_Mac_App_Store.provisionprofile \
#   NSH_APP_STORE_KEY_ID=… NSH_APP_STORE_ISSUER_ID=… NSH_APP_STORE_KEY=… \
#   scripts/release-mac-app-store.sh v1.1.4 [build] [-- extra nsh publish flags, e.g. --submit]
#
# NOOP_STORE=<dir> replaces the tag's store/ (the listing, "What's New" and screenshots), for a release whose
# listing changed after it was tagged.
# The build defaults to the Release workflow's run number of the tag, the build the other stores got.
# The tag is packaged from a temporary worktree, so the current checkout is left as it is.
set -euo pipefail

tag="${1:?usage: release-mac-app-store.sh vX.Y.Z [build] [-- publish flags]}"
shift
build=""
if [ $# -gt 0 ] && [ "$1" != "--" ]; then build="$1"; shift; fi
[ "${1:-}" != "--" ] || shift
version="${tag#v}"
: "${NOOP_MAS_SIGN:?set NOOP_MAS_SIGN to the Apple Distribution identity}"
: "${NOOP_MAS_INSTALLER_SIGN:?set NOOP_MAS_INSTALLER_SIGN to the Mac Installer Distribution identity}"
: "${NOOP_MAS_PROFILE:?set NOOP_MAS_PROFILE to the Mac App Store provisioning profile}"

if [ -z "$build" ]; then
  build=$(gh run list -R huacnlee/noop --workflow release.yml --branch "$tag" --limit 1 --json number -q '.[0].number')
  [ -n "$build" ] || { echo "no Release run for $tag: pass the build number" >&2; exit 1; }
fi

repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'git -C "$repo" worktree remove --force "$work/noop" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
git -C "$repo" fetch --quiet origin "refs/tags/$tag:refs/tags/$tag"
git -C "$repo" worktree add --quiet --detach "$work/noop" "$tag"
cd "$work/noop"

# The Store channel: the App Store bundle ID and the sandbox the Mac App Store requires.
python3 scripts/prepare-client-release.py --version "$version" --build "$build" --channel store
if [ -n "${NOOP_STORE:-}" ]; then rm -rf store && cp -R "$NOOP_STORE" store; fi
nsh package --target macos --arch universal --format pkg --build "$build" --app-version "$version" \
  --sign "$NOOP_MAS_SIGN" --profile "$NOOP_MAS_PROFILE" --installer-sign "$NOOP_MAS_INSTALLER_SIGN" \
  -o "$work/out"
pkg="$work/out/Noop.pkg"
pkgutil --check-signature "$pkg"
nsh publish doctor macos
nsh publish macos "$pkg" "$@"
nsh publish status macos
