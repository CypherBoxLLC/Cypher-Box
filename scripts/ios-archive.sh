#!/bin/bash
#
# Archives the iOS app in one of its two flavors and puts the archive where
# Xcode's Organizer lists it. It builds and signs for development as
# Product > Archive does; it does not export or upload anything.
#
#   scripts/ios-archive.sh without-strike [xcodebuild arguments]
#   scripts/ios-archive.sh with-strike    [xcodebuild arguments]
#
#   without-strike  the Strike rail is not in the build.
#                   Build number: the project's CURRENT_PROJECT_VERSION.
#   with-strike     the Strike rail is in the build, shown where the region
#                   gate allows it. Build number: the project's, plus one.
#
# Both read the project as committed, so the two archives of a release are
# the same commit without editing anything in between: the script refuses to
# run while tracked files have uncommitted changes, and records the commit
# in the app's Info.plist (CypherSourceCommit).
#
# IOS_ARCHIVE_DIR overrides where the archive goes (default: today's folder
# under ~/Library/Developer/Xcode/Archives).
#
# See RELEASE.md, "iOS build flavors".

set -euo pipefail

usage() {
    sed -n '3,14p' "$0" | sed 's/^# \{0,1\}//'
}

FLAVOR="${1:-}"
case "$FLAVOR" in
    without-strike) RAIL="" ;;
    with-strike) RAIL="enabled" ;;
    *) usage >&2; exit 2 ;;
esac
shift

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Tracked files have uncommitted changes. Commit or discard them first:" >&2
    echo "both flavors of a release are archived from one commit." >&2
    git status --short --untracked-files=no >&2
    exit 1
fi
COMMIT="$(git rev-parse HEAD)"

# node_modules as package-lock.json says, or the archive carries other modules than the commit it names
node "$ROOT/scripts/check-node-modules.js" "$ROOT"

setting() {
    xcodebuild -project ios/BlueWallet.xcodeproj -target BlueWallet -configuration Release -showBuildSettings 2>/dev/null \
        | awk -v name="$1" '$1 == name && $2 == "=" { print $3; exit }'
}
VERSION="$(setting MARKETING_VERSION)"
PROJECT_BUILD="$(setting CURRENT_PROJECT_VERSION)"
case "$PROJECT_BUILD" in
    '' | *[!0-9]*)
        echo "Could not read a whole-number CURRENT_PROJECT_VERSION from the project (got '$PROJECT_BUILD')." >&2
        exit 1
        ;;
esac
if [ "$FLAVOR" = "with-strike" ]; then
    BUILD=$((PROJECT_BUILD + 1))
else
    BUILD="$PROJECT_BUILD"
fi

ARCHIVE_DIR="${IOS_ARCHIVE_DIR:-$HOME/Library/Developer/Xcode/Archives/$(date +%Y-%m-%d)}"
ARCHIVE="$ARCHIVE_DIR/Cypher Box $VERSION ($BUILD) $FLAVOR.xcarchive"
if [ -e "$ARCHIVE" ]; then
    echo "Already there, not overwriting: $ARCHIVE" >&2
    exit 1
fi
mkdir -p "$ARCHIVE_DIR"

echo "Archiving Cypher Box $VERSION ($BUILD), $FLAVOR, at commit $COMMIT"

xcodebuild archive \
    -workspace ios/BlueWallet.xcworkspace \
    -scheme BlueWallet \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE" \
    CYPHER_STRIKE_RAIL="$RAIL" \
    CYPHER_SOURCE_COMMIT="$COMMIT" \
    CURRENT_PROJECT_VERSION="$BUILD" \
    "$@"

# The description Organizer shows beside the archive.
/usr/libexec/PlistBuddy -c "Add :Comment string $FLAVOR, commit ${COMMIT:0:12}" "$ARCHIVE/Info.plist" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Set :Comment $FLAVOR, commit ${COMMIT:0:12}" "$ARCHIVE/Info.plist"

echo
"$ROOT/scripts/ios-build-flavor.sh" --expect "$FLAVOR" "$ARCHIVE"
echo
echo "Archived. It is in Xcode > Window > Organizer as $VERSION ($BUILD)."
