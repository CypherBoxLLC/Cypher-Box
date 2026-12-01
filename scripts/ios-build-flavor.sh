#!/bin/bash
#
# Reads which flavor an iOS build is: with the Strike rail, or without it.
#
#   scripts/ios-build-flavor.sh <path> [<path> ...]
#   scripts/ios-build-flavor.sh --expect without-strike <path>
#
# <path> is an .xcarchive, an .ipa or an .app. For each one it prints the
# flavor, the version and build number, the source commit the archive script
# recorded, and the SHA-256 of the JavaScript bundle. Given two or more, it
# also says whether they share one commit and one JavaScript bundle, which
# they do when both flavors were archived from the same commit.
#
# With --expect, exits 1 unless every path is that flavor.
#
# The flavor is the CypherStrikeRail value in the app's Info.plist. Only the
# exact value "enabled" is a build with the rail, as in
# src/services/buildFlavor.ts. See RELEASE.md, "iOS build flavors".

set -euo pipefail

usage() {
    sed -n '3,9p' "$0" | sed 's/^# \{0,1\}//'
}

EXPECT=""
if [ "${1:-}" = "--expect" ]; then
    EXPECT="${2:-}"
    case "$EXPECT" in
        with-strike | without-strike) ;;
        *) usage >&2; exit 2 ;;
    esac
    shift 2
fi
if [ "$#" -lt 1 ]; then
    usage >&2
    exit 2
fi

PLISTBUDDY=/usr/libexec/PlistBuddy
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Prints one Info.plist value, or nothing when the key is missing.
plist_value() {
    "$PLISTBUDDY" -c "Print :$2" "$1" 2>/dev/null || true
}

# Sets PLIST and JS_SHA for one path.
locate() {
    local path="$1" app
    PLIST=""
    JS_SHA=""
    case "$path" in
        *.ipa)
            [ -f "$path" ] || return 1
            PLIST="$WORK/Info-$RANDOM.plist"
            unzip -p "$path" 'Payload/*.app/Info.plist' > "$PLIST" 2>/dev/null || return 1
            [ -s "$PLIST" ] || return 1
            JS_SHA="$(unzip -p "$path" 'Payload/*.app/main.jsbundle' 2>/dev/null | shasum -a 256 | cut -d' ' -f1)"
            # shasum of nothing: the bundle is not in this build
            [ "$JS_SHA" = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" ] && JS_SHA=""
            return 0
            ;;
        *.xcarchive)
            app="$(find "$path/Products/Applications" -maxdepth 1 -name '*.app' 2>/dev/null | head -1)"
            ;;
        *.app)
            app="$path"
            ;;
        *)
            return 1
            ;;
    esac
    [ -n "${app:-}" ] && [ -f "$app/Info.plist" ] || return 1
    PLIST="$app/Info.plist"
    if [ -f "$app/main.jsbundle" ]; then
        JS_SHA="$(shasum -a 256 "$app/main.jsbundle" | cut -d' ' -f1)"
    fi
    return 0
}

STATUS=0
COMMITS=""
BUNDLES=""
COUNT=0

for path in "$@"; do
    path="${path%/}"
    echo "$path"
    if ! locate "$path"; then
        echo "  not an .xcarchive, .ipa or .app with an Info.plist" >&2
        STATUS=1
        continue
    fi
    marker="$(plist_value "$PLIST" CypherStrikeRail)"
    if [ "$marker" = "enabled" ]; then
        flavor="with-strike"
    else
        flavor="without-strike"
    fi
    version="$(plist_value "$PLIST" CFBundleShortVersionString)"
    build="$(plist_value "$PLIST" CFBundleVersion)"
    commit="$(plist_value "$PLIST" CypherSourceCommit)"
    bundle_id="$(plist_value "$PLIST" CFBundleIdentifier)"

    echo "  flavor:    $flavor   (CypherStrikeRail: ${marker:-not set})"
    echo "  version:   $version ($build)"
    echo "  bundle id: $bundle_id"
    echo "  commit:    ${commit:-not recorded (not made by scripts/ios-archive.sh)}"
    echo "  js bundle: ${JS_SHA:-none in this build}"

    if [ -n "$EXPECT" ] && [ "$flavor" != "$EXPECT" ]; then
        echo "  EXPECTED $EXPECT" >&2
        STATUS=1
    fi
    COMMITS="$COMMITS${commit:-none}"$'\n'
    BUNDLES="$BUNDLES${JS_SHA:-none}"$'\n'
    COUNT=$((COUNT + 1))
done

if [ "$COUNT" -ge 2 ]; then
    echo
    if [ "$(printf '%s' "$COMMITS" | sort -u | wc -l | tr -d ' ')" = "1" ] && ! printf '%s' "$COMMITS" | grep -q '^none$'; then
        echo "same commit:    yes"
    else
        echo "same commit:    NO, or not recorded"
    fi
    if [ "$(printf '%s' "$BUNDLES" | sort -u | wc -l | tr -d ' ')" = "1" ] && ! printf '%s' "$BUNDLES" | grep -q '^none$'; then
        echo "same js bundle: yes"
    else
        echo "same js bundle: NO, or missing"
    fi
fi

exit "$STATUS"
