#!/usr/bin/env bash
# Sign the App Store IPA that the Release workflow built for a tag, and upload it with `nsh publish ios`.
#
# Run on the owner's Mac, once the tag's Release run has built `package (ios, store)`:
#
#   source ~/.appstoreconnect/noop.env   # NOOP_STORE_SIGN_IDENTITY, NOOP_STORE_PROFILE, NSH_APP_STORE_*
#   scripts/release-ios-app-store.sh v1.1.5 [build] [-- extra nsh publish flags, e.g. --submit]
#
# NOOP_STORE=<dir> replaces the tag's store/ (the listing, "What's New" and screenshots), for a release whose
# listing changed after it was tagged.
# The build defaults to the Release workflow's run number of the tag, which CI stamped into the IPA.
# The tag's files are read from a temporary worktree, so the current checkout is left as it is.
set -euo pipefail

tag="${1:?usage: release-ios-app-store.sh vX.Y.Z [build] [-- publish flags]}"
shift
build=""
if [ $# -gt 0 ] && [ "$1" != "--" ]; then build="$1"; shift; fi
[ "${1:-}" != "--" ] || shift
version="${tag#v}"
: "${NOOP_STORE_SIGN_IDENTITY:?set NOOP_STORE_SIGN_IDENTITY to the Apple Distribution identity}"
: "${NOOP_STORE_PROFILE:?set NOOP_STORE_PROFILE to the App Store provisioning profile}"

# The tag's Release run: its number is the build, and its artifact the IPA (there before the run publishes the release).
run=$(gh run list -R huacnlee/noop --workflow release.yml --branch "$tag" --limit 1 --json databaseId,number -q '.[0] | "\(.databaseId) \(.number)"')
[ -n "$run" ] || { echo "no Release run for $tag" >&2; exit 1; }
run_id="${run% *}"
build="${build:-${run#* }}"

repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
trap 'git -C "$repo" worktree remove --force "$work/noop" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
git -C "$repo" fetch --quiet origin "refs/tags/$tag:refs/tags/$tag"
git -C "$repo" worktree add --quiet --detach "$work/noop" "$tag"

# The Store channel's nsh.json (bundle ID dev.huacnlee.noop, this version and build), which `doctor` and `publish`
# compare with the App Store app, and the listing in store/.
entry="$work/noop"
(cd "$entry" && python3 scripts/prepare-client-release.py --version "$version" --build "$build" --channel store)
if [ -n "${NOOP_STORE:-}" ]; then rm -rf "$entry/store" && cp -R "$NOOP_STORE" "$entry/store"; fi

# The unsigned IPA the run built.
gh run download "$run_id" -R huacnlee/noop -n noop-ios-store-unsigned.ipa -D "$work/artifact"
mv "$(find "$work/artifact" -name '*.ipa' | head -1)" "$work/noop-ios-store-unsigned.ipa"
mkdir "$work/ipa"
(cd "$work/ipa" && unzip -q "$work/noop-ios-store-unsigned.ipa")
app=$(echo "$work"/ipa/Payload/*.app)
executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Info.plist")
shipped=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Info.plist")
[ "$shipped" = "$version" ] || { echo "the IPA is version $shipped, not $version" >&2; exit 1; }

# The entitlements an App Store build takes, from the profile: its team, this bundle ID, TestFlight, no debugging.
security cms -D -i "$NOOP_STORE_PROFILE" > "$work/profile.plist"
team=$(/usr/libexec/PlistBuddy -c 'Print :TeamIdentifier:0' "$work/profile.plist")
appid=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:application-identifier' "$work/profile.plist")
[ "$appid" = "$team.dev.huacnlee.noop" ] || { echo "the profile is for $appid, not $team.dev.huacnlee.noop" >&2; exit 1; }
expires=$(/usr/libexec/PlistBuddy -c 'Print :ExpirationDate' "$work/profile.plist")
echo "profile: $appid, expires $expires"
cat > "$work/entitlements.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>application-identifier</key><string>$appid</string>
  <key>com.apple.developer.team-identifier</key><string>$team</string>
  <key>beta-reports-active</key><true/>
  <key>get-task-allow</key><false/>
  <key>keychain-access-groups</key><array><string>$appid</string></array>
</dict>
</plist>
EOF

# Sign: what the app embeds first (frameworks, extensions), then the app with the profile and entitlements.
cp "$NOOP_STORE_PROFILE" "$app/embedded.mobileprovision"
find "$app" -mindepth 1 \( -name '*.framework' -o -name '*.dylib' -o -name '*.appex' \) -print0 2>/dev/null |
  xargs -0 -I{} codesign -f -s "$NOOP_STORE_SIGN_IDENTITY" {}
codesign -f -s "$NOOP_STORE_SIGN_IDENTITY" --entitlements "$work/entitlements.plist" --generate-entitlement-der "$app"
codesign --verify --strict "$app"
bash "$repo/scripts/check-ios-sdk.sh" "$app/$executable"

ipa="$work/Noop-$version-$build.ipa"
(cd "$work/ipa" && zip -qry "$ipa" Payload)

nsh publish doctor ios --entry "$entry"
nsh publish ios --entry "$entry" "$ipa" "$@"
nsh publish status ios --entry "$entry" || true
