---
name: release
description: Publish a new Armada release with versioning, changelog, and git tagging. Triggered by "publish a new release", "cut a release", "tag a release", or similar requests.
---

# Release Skill (Armada)

This skill guides you through publishing a new release of Armada. Pushing a
version tag (`vX.Y.Z`) triggers CI, which builds the signed Android APK/AAB and
the desktop installers. CI now runs primarily on **ngit-ci** (Nostr-native,
workflows in `.ngit/act/workflows/`); the GitLab pipeline (`.gitlab-ci.yml`) is
kept as a mirror during the migration and still produces the macOS `.dmg` and
the GitLab Release/package links. Both fire on the same `vX.Y.Z` tag.

## Overview

- **Version format**: Marketing version `X.Y.Z`. **This is NOT strict semver.**
  The number reflects how significant the update looks to an end user, like an
  app-store version — not API compatibility.
- **Version source of truth**: the **git tag** (`vX.Y.Z`). Unlike many projects,
  Armada does **not** keep the version in `package.json` or `build.gradle`. CI
  derives it from the tag and stamps it into the Android build at build time:
  - `VERSION_NAME` ← the tag minus the leading `v` (`v0.2.0` → `0.2.0`)
  - `VERSION_CODE` ← `major*1_000_000 + minor*1_000 + patch`, derived from the
    tag (`v0.31.1` → `31001`). Deterministic and monotonic with semver;
    independent of checkout depth (ngit-ci shallow-fetches only the tagged
    commit, so `git rev-list --count HEAD` is always 1 and can't be used).
  - The Electron `package.json` `version` is likewise stamped from the tag.
  So you never hand-edit a version field; you just choose the tag.
- **Changelog**: `CHANGELOG.md` in the repo root, [Keep a Changelog](https://keepachangelog.com/)
  format. (Created on first release if absent.) It feeds the GitLab Release
  description (on the mirror).
- **Version bumping**:
  - **Patch (Z)**: Most releases. Bug fixes, tweaks, internal improvements, CI
    changes — anything a user wouldn't specifically seek out.
  - **Minor (Y)**: Headline features worth announcing.
  - **Major (X)**: Only when the user explicitly requests it (milestones,
    rebrands, major redesigns).
- **CI trigger**: a tag matching `/^v\d+\.\d+\.\d+$/`.

## Release Procedure

Follow these steps in order. Do NOT skip any step.

### Step 1: Pre-flight Checks

```bash
git fetch --tags origin    # CRITICAL: sync remote tags before anything else
git status                 # working tree should be clean (or commit/abort)
git branch --show-current  # should be main
npm run test               # full client suite: tsc + eslint + vitest + build
```

- **Always `git fetch --tags origin` first.** The version is carried by the git
  tag, and tags may exist on the remote that you don't have locally (e.g. a
  previous release tagged from another machine). Skipping this makes
  `git log <last-tag>..HEAD` report the wrong "latest tag", so you can
  misidentify the last released version, duplicate already-shipped changelog
  entries, or pick a version that's already taken. Fetch tags before Step 2.
- If the working directory has uncommitted changes, ask the user whether to
  commit them first or abort.
- If not on `main`, warn and ask whether to proceed.
- If tests or builds fail, stop and fix before continuing. The release must not
  contain broken code. (AGENTS.md: verify the client `npm run test` passes
  before committing.)

### Step 1b: Release Gate (accuracy AND cost against the last release)

```bash
npm run release:gate          # working tree vs the newest tag, ~30 min
```

A fresh install joining a large community whose owner just turned on approval
(writer keys delivered by the real duties, access planes flooded, three relays
that disagree: one stale, one slow, one rate-limiting), on this build and on the
last release, alternately. It fails (exit 1) when the median of any metric is
worse than the last release's: seconds until posting unlocks, MB served in the
first five minutes, REQs or KB per idle minute after them. See `scripts/release-gate.mjs`.

- **Do not release on a failed gate** without telling the user which metric
  regressed and by how much (`perf-reports/release-gate.json`), and getting an
  explicit go-ahead. A fix that buys memory or speed by losing accuracy, or the
  reverse, is exactly what this exists to catch.
- The gate is a desktop, headless measurement. It does not cover the Android
  native bridge or a phone's heap; say so when reporting a pass.

### Step 2: Determine What Changed

Make sure you ran `git fetch --tags origin` in Step 1 first, so the local tag
list reflects the remote.

```bash
# Latest release tag (empty if this is the first release)
git tag -l 'v*' | sort -V | tail -1

# Commits since that tag (or all history if none)
git log <last-tag>..HEAD --oneline
```

- If there are no commits since the last tag, inform the user there is nothing
  to release and stop.

### Step 3: Decide the Version Bump

| Bump | When to use | Example |
|------|-------------|---------|
| **Patch** | Bug fixes, minor tweaks, dependency updates, small UI polish, CI/build changes, infra | 0.2.0 → 0.2.1 |
| **Minor** | Significant new user-facing features you'd announce (e.g. voice, push notifications, a new surface) | 0.2.1 → 0.3.0 |
| **Major** | ONLY when the user explicitly instructs it | 0.3.0 → 1.0.0 |

**Default to patch** when in doubt: "Would a regular user notice and care?" If
no, it's a patch. Reset lower components on a bump (minor → patch 0; major →
minor and patch 0).

The very first tagged release is whatever the user asks for (e.g. `v0.1.0`).

### Step 4: Write the Changelog Entry

Prepend a new section to `CHANGELOG.md` directly below the `# Changelog`
heading (create the file with a `# Changelog` heading if it does not exist).

```markdown
## [X.Y.Z] - YYYY-MM-DD

A short single-paragraph plain-prose summary of this release (≤ ~500 chars).
This is the headline for the GitLab Release.

### Added
- New features

### Changed
- Changes to existing features

### Fixed
- Bug fixes

### Removed
- Removed features
```

#### Changelog quality rules

- **Diff the code, not just the commit log.** `git diff <prev>..HEAD` reveals
  intra-release churn (bugs introduced then fixed, reverted features) that
  commit messages hide.
- **Only ship what the user sees.** If a bug was introduced AND fixed within
  this release, the user never saw it — omit it. Same for features added then
  reverted. Apply the test: "Did a user on the previous published version
  experience this exact thing?"
- **Collapse related work into one entry.** Present the finished result, not the
  development history. Never list a feature as "Added" and then also list fixes
  for that same feature.
- Write **user-facing descriptions**, not raw commit messages. One line each.
- Use present tense ("Add push notifications", not "Added").
- Only include categories that have entries.
- **No Nostr jargon.** Don't put NIP numbers or kind numbers in the changelog
  (e.g. write "push notifications for messages", not "Web Push for kind-9
  events"). The audience is end users.
- **Omit purely internal changes** (CI tweaks, build pipeline, dev tooling)
  unless they have a direct, visible user impact.

### Step 5: Commit the Changelog

The tag carries the version, so the file to commit is the changelog (plus any
release-prep changes the user asked for). Distribution to Flatpak/APT/F-Droid is
handled downstream by npkg (`pkg.soapbox.pub`), which reads the release event —
there is no per-release Flathub metainfo or manifest to update here.

```bash
git add CHANGELOG.md
git commit -m "Release vX.Y.Z"
```

Commit message style: concise, imperative, sentence case (matches `git log`).

### Step 6: Pull Latest Changes

```bash
git pull origin main
```

**CRITICAL**: Always use `git pull` (merge), NEVER `git pull --rebase`. Rebasing
rewrites commit hashes and would orphan a tag pointing at the original commit.
Resolve any conflicts before proceeding.

### Step 7: Tag the Release

```bash
git tag vX.Y.Z
```

Tag format is `v` + the version, no suffix (e.g. `v0.2.0`, `v0.2.1`).

### Step 8: Push

Once the repo has been published to Nostr with `ngit init`, `origin` is the
`nostr://` remote and `git push` fans out to the configured git servers (and
announces the new state to the relays). Push the branch and the tag:

```bash
git push origin main vX.Y.Z
```

**CRITICAL**: Push only the specific tag being released. NEVER use `--tags` —
that pushes ALL local tags, including stale or deleted ones.

This triggers ngit-ci's `release.yml` (on the tag) and `deploy-nsite.yml` (on
the `main` push that carries the same commit).

**NEVER push to the `gitlab` remote.** Push only to `origin`. Even though a
`gitlab` mirror remote exists and its pipeline would build the macOS `.dmg` and
the GitLab Release links, do not push there — the maintainer pushes GitLab
manually, if at all.

### Step 9: Confirm

After pushing, tell the user:
- The new version number
- A brief summary of what was released
- That CI will build and publish the artifacts: ngit-ci results and artifacts
  appear on gitworkshop.dev against the tagged commit, the AAB is published to
  Google Play (skipped if the Play service-account secret isn't provisioned),
  and every installer is named by a NIP-82 release of `buzz.armada.app`,
  which `/downloads`, the desktop updater, Zapstore and npkg all read
- That the **macOS** `.dmg` and the GitLab Release/package links would come from
  the GitLab mirror pipeline, but we do NOT push to GitLab — the maintainer
  handles GitLab manually, if at all

## CI Pipelines

### ngit-ci (primary) — `.ngit/act/workflows/`

Runs on the `vX.Y.Z` tag via `act` (GitHub Actions syntax), one Linux container
per job. Results/artifacts publish to Nostr and show on gitworkshop.dev.

`release.yml` is ONE workflow whose jobs are chained
`desktop → android → release`. They must stay chained: act
binds one checkout into every job container, so unchained jobs would run in
parallel over the same working tree, and `android` and `desktop` each build a
web bundle with different env. `android` goes LAST and is `if: always()`: it
publishes to Google Play, which can reject for reasons unrelated
to the artifacts, and `if: always()` rescues only the job carrying it — not
the jobs downstream — so when it ran first a Play rejection skipped the desktop
build and shipped a release with no desktop installers.

1. **desktop** — Electron AppImage, deb, Flatpak bundle (UNSIGNED — npkg
   re-signs on import), NSIS Setup + portable `.exe` (cross-built from Linux via
   wine), and ad-hoc-signed macOS `.zip`s per arch, all staged into
   `.release-artifacts/` for the release event. Nothing is signed or deployed
   over SSH; there is no separate `publish` job any more.
2. **android** — signed Android APK + AAB, then the Google Play publish, all
   in ONE job. `setup-node`/`setup-java`/`setup-android`, decode the JKS
   from `ANDROID_KEYSTORE_BASE64`, migrate to PKCS12,
   `versionCode = major*1_000_000 + minor*1_000 + patch` (from the tag), build web assets,
   `cap sync android`, then `assembleRelease bundleRelease`; the signed APK/AAB
   are uploaded to Blossom, the APK is staged into `.release-artifacts/`, then
   (same job, no cross-job artifact hand-off) `fastlane supply` uploads the AAB
   to Google
   Play (production track) with the changelog summary as the "What's new" text
   (extracted from CHANGELOG.md by `scripts/extract-release-notes.mjs
   --summary`, keyed to the tag-derived versionCode). The Play publish is
   skipped when `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` isn't provisioned.
   Build and publish share one job on purpose: act's local artifact
   server round-trips a multi-file wildcard upload back as a 3-byte stub.
3. **release** — first publishes the legacy kind-30622 release event
   (`scripts/publish-release.mjs`), which desktop builds up to v0.64.13 update
   from; it goes out even when a platform failed. Then it runs
   `ngit release publish` with `.ngit/release.yaml`,
   publishing all eight files as a NIP-82 release of `buzz.armada.app` (kinds
   32267/30063/3063, also sent to the Zapstore relay; `docs/releases.md`). A
   tag with a `-` goes out on the `beta` channel. `needs: [android, desktop]`,
   so it is the single writer of an addressable event that has no
   compare-and-swap. It is all-or-nothing: a missing artifact fails it. npkg
   (`pkg.soapbox.pub`) then reads the release and rebuilds the
   apt/flatpak/fdroid repositories from the `.deb`/`.flatpak`/`.apk` it names.
   Last, for stable tags only,
   `scripts/zapstore-compat.mjs` re-signs the app event and the APK asset so
   Zapstore's current client finds the release notes and installs the APK
   rather than a desktop build (see its header).

`deploy-nsite.yml` is a separate workflow on a separate trigger: it publishes
the web client to Blossom + relays as the nsite `armada` on **pushes to `main`
only**. A release tag carries the same commit as the `main` push beside it, so
the tagged bundle reaches the nsite through that run. It no longer publishes a
kind-5128 snapshot per tag — `nsyte snapshot` can only take its title from the
live manifest, so titling one meant retitling the live site and back; see the
comment at the top of the workflow.

macOS is not built on ngit-ci (act runs Linux containers only).

### GitLab mirror — `.gitlab-ci.yml`

Kept during the migration. Also runs on tags matching `/^v\d+\.\d+\.\d+$/`:

1. **build-apk** — signed Android APK + AAB (`eclipse-temurin:21-jdk` + Android
   SDK). Uploads to the generic package registry.
2. **build-desktop-linux** — Electron AppImage + deb (`electronuserland/builder`).
3. **build-desktop-windows** — Electron NSIS installer + portable `.exe`
   (`electronuserland/builder:wine`, cross-built from Linux).
4. **build-desktop-macos** — Electron `.dmg`. **Manual + `allow_failure`**;
   needs a runner tagged `macos`. Unsigned unless Apple signing secrets are set.
5. **release** — creates the GitLab Release with download links for the APK,
   AAB, and the Linux/Windows desktop installers.

### Required secrets (Android signing + release events)

The same secret values feed both CI systems, provisioned in two places:

- **ngit-ci**: the coordinator operator (currently Soapbox) provisions per-repo
  secrets keyed to this repo's `#ALIAS`. They inject only on maintainer-authored
  triggers; there is no `GITHUB_TOKEN` and nothing is injected by default.
- **GitLab mirror**: GitLab → Settings → CI/CD → Variables (Masked; Protected if
  tags are protected).

Generate the keystore with `keytool` (alias `upload`, JKS); see the project
secrets notes.

| Variable | What |
|----------|------|
| `ANDROID_KEYSTORE_BASE64` | base64 of the JKS upload keystore (single line) |
| `KEYSTORE_PASSWORD` | keystore store password |
| `KEY_PASSWORD` | key password (**must equal** the store password — CI migrates JKS→PKCS12, which uses one password) |
| `ZAPSTORE_BUNKER_URL` | `bunker://` URL of the NIP-46 signer that signs the kind-30622 release event and the Zapstore re-signs (`scripts/zapstore-compat.mjs`). |
| `ZAPSTORE_CLIENT_KEY` | the client secret key that bunker session was established with (hex or nsec). Both halves are needed: the URL's one-time `secret=` is long spent, and this is the key the bunker actually authorized. |

Optional (Google Play publish on tags, ngit-ci `release.yml`):

| Variable | What |
|----------|------|
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | base64 (one line) of the Play Console service-account JSON key with release permission on `buzz.armada.app`. Unprovisioned → the Play publish is skipped, not failed. |

Required (nsite deploy on push to `main`, ngit-ci `deploy-nsite.yml`; and the NIP-82 release, `release.yml`):

| Variable | What |
|----------|------|
| `NSYTE_BUNKER` | `nbunksec1...` NIP-46 session on the Soapbox key. The signing pubkey **is** the site address, and it owns `buzz.armada.app`, so it also signs the NIP-82 release (`.ngit/release.yaml`'s `pubkey` refuses any other key before uploading). Unprovisioned → the job fails rather than skipping, since nothing else publishes the client. |

Optional (GitLab mirror / macOS):

| Variable | What |
|----------|------|
| `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | macOS code signing / notarization (only for a Gatekeeper-friendly `.dmg`). |

Never commit the keystore, passwords, or any secret material. `.gitignore`
already excludes `*.jks`, `*.keystore`, and `key.properties`.

## Troubleshooting

### "Nothing to release"
If `git log <last-tag>..HEAD` shows no commits, there is genuinely nothing to
release.

### Tests or builds fail
Fix them before proceeding; the release must not contain broken code.

### Wrong version tagged (not yet pushed)
```bash
git tag -d vX.Y.Z          # delete the local tag
git reset --soft HEAD~1    # undo the release commit, keep changes staged
```
Then redo steps 3–7 with the correct version.

### Already pushed a bad release
Requires manual intervention. Tell the user; they may need to delete the tag and
Release in GitLab, then re-run. Note version tags are often **protected** and
can't be force-updated — avoid this by getting the version right before pushing.
```
