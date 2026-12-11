# How to make a release

## Build log

Maps every public (TestFlight / App Store) build to the commit it was built
from. Apple assigns the build number at upload time (Xcode "Automatically
manage version and build number"), so it is never written back to the repo, and
this table is the only record of which commit a build came from. Add a row on
every upload, and tag the commit `tf-<version>-b<build>`.

| Build | Version | Commit | Date (UTC) | Branch | Notes |
|------:|---------|--------|------------|--------|-------|
| 15 | 0.0.10 | `50a0ced` | 2026-06-06 | `bark-0.6.3-upgrade` | bark 0.6.3 upgrade + ark->LN swap fixes; hot-vault orphan auto-adopt |
| 26 | 0.1.13 | `fcf73f8` | 2026-11-18 | `release/v0.1.13` | Offline Seed-Signing mode (dice seeds, SeedQR, multisig co-signer), expired Bark capsule recovery, Arabic, security fixes; same commit as Android `v0.1.13-vc44` (`v0.1.13-vc45` adds only the Android portrait-feature fix) |
| 27 | 0.1.14 | not recorded | 2026-11-27 | not recorded | Archived by hand in Xcode, which records no commit. The repo's bump to build 27 is `3cc0eb0` |
| 28 | 0.1.15 | not recorded | 2026-11-29 | not recorded | Archived by hand in Xcode, which records no commit. The repo's bump to build 28 is `5eb051a`. Replaced by 29 the same day |
| 29 | 0.1.15 | `6eb2d58` | 2026-11-29 | `integration/v0.1.15` | TestFlight only, never submitted to App Review. Electrum server certificate checks (#411) |
| 30 | 0.1.16 | `ebac186` | 2026-12-01 | `integration/v0.1.16` (merged as `0635fac`) | App Store build, `without-strike` flavor (see "iOS build flavors"). First archive made with `scripts/ios-archive.sh` |
| 31 | 0.1.16 | `ebac186` | 2026-12-01 | `integration/v0.1.16` (merged as `0635fac`) | TestFlight build, `with-strike` flavor. Same commit and JS bundle as 30 |

Builds before 15 (including 0.0.10 (12) and (14), seen in a user report) predate
this log and were uploaded without committing the build number, so their commits
can't be recovered. Closing that gap is exactly why this log exists.

## iOS build flavors

The iOS app is archived in two flavors from the same commit. The flavor is the
`CYPHER_STRIKE_RAIL` build setting, written into the app's `Info.plist` as
`CypherStrikeRail` when the archive is made. Nothing in the app changes it
afterwards.

| Flavor | Strike rail | Build number | Goes to |
|---|---|---|---|
| `without-strike` | not in the build | the project's `CURRENT_PROJECT_VERSION` | App Store |
| `with-strike` | in the build, shown where the region gate allows it | that number plus one | TestFlight |

Since the two share a version, a release takes two build numbers: bump
`CURRENT_PROJECT_VERSION` by two each release.

From a clean checkout of the release commit (the script refuses to run with
uncommitted changes to tracked files), with `npm ci` and `pod install` done (the
script also refuses a `node_modules` that is not what `package-lock.json` says):

1. `scripts/ios-archive.sh without-strike`
2. `scripts/ios-archive.sh with-strike`
3. Check the two archives. The paths are printed by steps 1 and 2:

   ```
   scripts/ios-build-flavor.sh <without-strike .xcarchive> <with-strike .xcarchive>
   ```

   It must show `flavor: without-strike` on the lower build number,
   `flavor: with-strike` on the higher one, `same commit: yes` and
   `same js bundle: yes`. The same command reads an exported `.ipa`.
4. Xcode > Window > Organizer lists both, told apart by build number and by the
   description (`without-strike` or `with-strike`). Upload the lower build
   number first, then the higher one.
5. In App Store Connect, the build attached to the App Store version is the
   `without-strike` one. TestFlight groups get the `with-strike` one.
6. Add a Build log row for each, naming its flavor.

Notes:

- **A TestFlight build always comes from `scripts/ios-archive.sh with-strike`.**
  The Release configuration has no marker, so Product > Archive in Xcode makes
  the `without-strike` flavor, with the project's build number. If an archive
  made that way is uploaded to TestFlight, Strike is gone for every tester, and
  their saved Strike session is signed out the first time the build starts.
  They have to sign in to Strike again on the next `with-strike` build. So run
  `scripts/ios-build-flavor.sh` on every archive before it is uploaded.
- Only the script, or `CYPHER_STRIKE_RAIL = enabled` in the target's build
  settings, makes `with-strike`. An archive made in Xcode has no recorded
  commit.
- The Debug configuration sets `CYPHER_STRIKE_RAIL = enabled`, so development
  builds carry the rail. To run a Debug build without it, pass
  `CYPHER_STRIKE_RAIL=` to `xcodebuild`.
- On a phone, a vault's Settings shows the flavor on the "App version" row:
  `+ Strike` after the build number in the `with-strike` flavor, nothing in the
  other.
- To put the rail back in the App Store build, submit the `with-strike`
  archive. No code changes.
- Android has one flavor and does not read the setting.

## Apple

- test the build on a real device. It is imperative that you run selftest and it gives you OK
- if necessary, up version number in all relevant files (you can use `./edit-version-number.sh`)
- run `./scripts/release-notes.sh` - it prints changelog between latest tag and now, put this output under
  new version in file `ios/fastlane/metadata/en-US/release_notes.txt` (on top); if file got too big
  delete the oldest version from the bottom of the file
- now is a good time to commit a ver bump and release notes changes
- create this release version in App Store Connect (iTunes) and attach appropriate build. note
  last 4 digits of the build and announce it - this is now a RC. no need to fill release notes yet
- `cd ios/` and then run `DELIVER_USERNAME="my_itunes_email@example.com" DELIVER_PASSWORD="my_itunes_password" fastlane deliver --force  --skip_binary_upload --skip_screenshots --ignore_language_directory_validation -a io.cypherbox.btc --app_version "6.6.6"`
  but replace `6.6.6` with your version number - this will upload release notes to all locales in itunes
- go back to App Store Connect and press `Submit for Review`. choose Yes, we use identifiers - for installs tracking
- once its approved and released it is safe to cut a release tag: run `git tag -m "REL v6.6.6: 76ed479" v6.6.6 -s`
  where `76ed479` is a latest commit in this version. replace the version as well. then run `git push origin --tags`; alternative way to tag: `git tag -a v6.0.0 2e1a00609d5a0dbc91bcda2421df0f61bdfc6b10 -m "v6.0.0" -s`
- you are awesome!

## Android

- do android after ios usually
- test the build on a real device. We have accounts with browserstack where you can do so.
- its imperative that you run selftest and it gives you OK. note which build you are testing
- go to appcenter.ms, find this exact build under `master` builds, and press `Distribute` -> `Store` -> `Production`.
  in `Release notes` write the release, this field is to smaller than iOS, so you need to keep it bellow 500 characters.
- now just wait till appcenter displays a message that it is succesfully distributed
- noice!
