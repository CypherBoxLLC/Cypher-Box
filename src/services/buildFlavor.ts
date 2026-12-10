/**
 * buildFlavor: what this build was made with.
 *
 * The iOS app is built in two flavors from the same source: with the
 * Strike rail, and without it. The flavor is fixed when the build is
 * made. The Xcode build setting CYPHER_STRIKE_RAIL is written into
 * Info.plist as CypherStrikeRail, and the CypherStorefront native module
 * hands that value to JS as the constant `strikeRail`. Info.plist is part
 * of the signed app, so nothing changes the flavor after the build: there
 * is no setting, remote flag or gesture that does.
 *
 * Only the exact value "enabled" means the rail is in the build. A missing
 * key, an empty or different value, or a native module that cannot be read
 * all mean it is not, so an iOS build has to say so to carry Strike.
 *
 * Android has one flavor and always carries the rail; where it is shown
 * there is decided by the region gate alone (see featureFlags).
 *
 * How to make each flavor: RELEASE.md, "iOS build flavors".
 */

import { NativeModules, Platform } from 'react-native';

/** The one Info.plist value that puts the Strike rail in an iOS build. */
const STRIKE_RAIL_ENABLED = 'enabled';

// Taken when this module loads. React Native hands `Platform` and
// `NativeModules` out on first use, and the first caller here can be the
// auth store finishing its load, well after start-up. Holding them now
// keeps that late call from being the one that loads them.
const IS_IOS = Platform?.OS === 'ios';
const IS_ANDROID = Platform?.OS === 'android';
const nativeModules = NativeModules;

/** undefined = not read yet. */
let strikeInBuild: boolean | undefined;

/**
 * False only in an iOS build made without the Strike rail. In that build
 * Strike does not exist for the user: isStrikeAllowed() is false in every
 * country and in dev builds too, a Strike session saved by an earlier
 * version is signed out when the app starts, and the screens that would
 * name Strike to someone who cannot use it leave it out.
 *
 * Read once: the value is a constant of the installed build.
 */
export function isStrikeInBuild(): boolean {
    // Android has one flavor. Anything else has to show the marker.
    if (IS_ANDROID) return true;
    if (strikeInBuild === undefined) {
        try {
            const mod = nativeModules?.CypherStorefront;
            strikeInBuild = (mod?.strikeRail ?? mod?.getConstants?.()?.strikeRail) === STRIKE_RAIL_ENABLED;
        } catch {
            strikeInBuild = false;
        }
    }
    return strikeInBuild;
}

/**
 * Picks the wording for this build: `withStrike` where the rail is in the
 * build, `withoutStrike` (the same sentence with Strike left out) where
 * it is not.
 */
export function strikeCopy<T>(withStrike: T, withoutStrike: T): T {
    return isStrikeInBuild() ? withStrike : withoutStrike;
}

/**
 * A list of rails as this build shows it: without its Strike entry in a
 * build made without the Strike rail, unchanged otherwise. For the lists
 * that show every rail, greyed out when not connected: where there is no
 * Strike to connect, there is nothing to grey out.
 */
export function railsInBuild<T extends { id: string }>(rails: readonly T[]): readonly T[] {
    return isStrikeInBuild() ? rails : rails.filter(rail => rail.id !== 'strike');
}

/**
 * The flavor as a short tag for the "App version" row, after the version
 * and build number, so the two iOS flavors of one version can be told apart
 * on a phone: " + Strike" in an iOS build made with the rail. Empty in an
 * iOS build made without it, which names Strike nowhere, and on Android,
 * which has one flavor.
 */
export function buildFlavorTag(): string {
    return IS_IOS && isStrikeInBuild() ? ' + Strike' : '';
}

/** Test-only: forget the cached read. */
export function __resetBuildFlavorForTest(): void {
    strikeInBuild = undefined;
}
