# appstore

One CLI for the App Store Connect API (v4.6.1), shared by the Expo/EAS apps with an iOS app
(holodek, MAT, rebleep). It is the iOS counterpart of [`play`](../play/README.md).

## What it does, and what it doesn't

EAS still builds the IPA and uploads it to App Store Connect (`eas build`, `eas submit`), and
TestFlight stays with EAS. `appstore` handles everything after that:

- `version`: create the App Store version, and attach the uploaded build.
- `push-listing`: app name, subtitle, privacy policy URL, description, keywords, promotional text,
  marketing and support URLs, copyright, categories and App Review information.
- `notes`: set What's New on the editable version.
- `push-screenshots`: upload screenshots through the App Asset Library.
- `submit`: submit the version for App Review, with its release type and phased release, or
  resubmit it after App Review rejects it.
- `release`: release a version that waits for a manual release, and pause, resume or complete a
  phased release.
- `pull`: mirror the live listing into the metadata dir.
- `status`: versions and their states, attached build, phased release and review submissions.

Every command that writes is **validate-only unless you pass `--commit`**. Validate-only runs the
local checks, reads App Store Connect, prints the diff and the preflight problems, and never sends
anything but GET requests. The HTTP client refuses every other method unless the command was given
`--commit`.

It does not create apps, upload binaries, touch TestFlight, or set anything that is web-only
(see [Web-only](#web-only-things-the-api-cant-do)).

## Setup

Requirements: Node >= 20 and pnpm.

### Install

```bash
sudo bash install-utils.sh appstore                    # build appstore/, install /usr/local/bin/appstore
PREFIX=~/.local/bin bash install-utils.sh appstore     # no sudo: any dir on your PATH
```

The installer runs `pnpm install --frozen-lockfile && pnpm build` in `appstore/`, then installs
`dist/appstore.cjs` as `$PREFIX/appstore`.

### API key

- Key: App Store Connect API key `J4CV9U47LW` (team TJYTL46B99). It needs the App Manager or Admin
  role: the App Asset Library refuses anything less.
- Stored in Doppler project `play-publisher` (shared with `play`), config `prd`, secret
  `ASC_API_KEY_JSON`.
- The value is fastlane's `api_key` JSON: `{"key_id": "...", "issuer_id": "...", "key": "-----BEGIN PRIVATE KEY-----\n..."}`,
  where `key` holds the `.p8` file's contents.
- Key source, in order: `--key`, then the config's `key`, then the env var `ASC_API_KEY_JSON`. A
  source is `doppler:<project>/<config>/<SECRET>` or `env:<VAR>`. A named source that fails never
  falls back to the env var.
- `appstore` reads the key into memory and signs a short-lived ES256 token (15 minutes, renewed
  before it expires). The key is never written to disk or printed.
- Doppler is scoped by folder. Run `appstore` from inside `~/dev/noldor/...` or `~/dev/private/...`.

## Config: `store/appstore/appstore.config.json`

The metadata lives at the app repo root, in `store/appstore/`, not under `apps/mobile/`. Unknown
fields, wrong types and empty strings are rejected.

| Field | Required | Meaning |
|---|---|---|
| `ascAppId` | yes | The app's numeric Apple ID (App Information > Apple ID) |
| `bundleId` | yes | Every command checks that App Store Connect agrees, so a wrong `ascAppId` fails at once |
| `defaultLocale` | yes | Must have a locale folder; release notes are required for it |
| `key` | no | API key source (see above) |
| `demoPasswordKey` | no | Key source of the App Review demo account password |

```json
{
  "ascAppId": "6771384064",
  "bundleId": "app.holodek.app",
  "defaultLocale": "en-US",
  "key": "doppler:play-publisher/prd/ASC_API_KEY_JSON",
  "demoPasswordKey": "doppler:holodek/prd/APP_REVIEW_DEMO_PASSWORD"
}
```

| App | `ascAppId` | `bundleId` | Primary locale |
|---|---|---|---|
| holodek | 6771384064 | app.holodek.app | en-US |
| MAT | 6449674897 | online.meetingtool.app | en-GB |
| rebleep | 6472890776 | app.rebleep.app | en-US |

Run any command from anywhere in the app repo: `appstore` walks up to find
`store/appstore/appstore.config.json`. `--dir <path>` points at a metadata dir or a repo root.
Ad-hoc mode (`--app <ascAppId> --key <source>`) needs no config: `defaultLocale` is then the app's
primary locale and the `bundleId` check is skipped.

## Metadata layout

fastlane deliver file names, so existing fastlane metadata drops in:

```
store/appstore/
  appstore.config.json
  copyright.txt
  primary_category.txt               e.g. GAMES
  primary_first_sub_category.txt     e.g. GAMES_CARD
  primary_second_sub_category.txt
  secondary_category.txt             e.g. UTILITIES
  secondary_first_sub_category.txt
  secondary_second_sub_category.txt
  review_information/
    first_name.txt  last_name.txt  phone_number.txt  email_address.txt
    demo_user.txt   notes.txt
  en-US/
    name.txt  subtitle.txt  privacy_url.txt                         (app info)
    description.txt  keywords.txt  promotional_text.txt
    marketing_url.txt  support_url.txt  release_notes.txt           (version)
  screenshots/
    en-US/
      IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE/01-home.png  02-play.png ...
      IPAD_13_PROFILE/01-home.png ...  pulled.json   (written by pull --screenshots)
```

Rules:

- **An absent file leaves the live value alone. An empty file clears it.** A file is read with one
  trailing newline stripped.
- Anything the layout doesn't know is an error (`en_US/`, `decription.txt`, a stray root file), so a
  typo is never read as "not managed". That includes hidden entries (`.en-US/`, `.notes.txt`): only
  `.DS_Store`, `.gitignore`, `.gitkeep` and `.keep` are ignored.
- **The demo password is never stored in the repo.** `review_information/demo_password.txt` is
  rejected, hidden or not. Set `demoPasswordKey` instead. An empty `demo_user.txt` turns the demo
  account off. When `demoPasswordKey` is unset, the live password is left alone.
- When App Review requires a demo account but has no user name for it, `pull` writes no
  `demo_user.txt` and says so, so the next `push-listing` leaves the demo account on.
- `push-listing` shows a change to `notes.txt` by length only, since review notes often hold demo
  credentials.
- `release_notes.txt` is pushed by `notes`, not by `push-listing`.
- Category values are App Store Connect category ids (`GAMES`, `GAMES_CARD`, `PRODUCTIVITY`, ...).

### Screenshots

Screenshots go in `screenshots/<locale>/<PLACEMENT_GROUP>/`. A placement group is the App Asset
Library's name for a device class. Resolution alone can't pick the group (2732x2048 fits both
`IPAD_13_PROFILE` and `IPAD_129_PROFILE`), so the folder names it. The groups you will use:

| Group | Sizes (portrait; landscape also accepted) |
|---|---|
| `IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE` | 1260x2736, 1290x2796, 1320x2868 (6.9") |
| `IPHONE_FACE_ID_LARGE_PROFILE` | 1242x2688, 1284x2778 (6.5") |
| `IPAD_13_PROFILE` | 2048x2732, 2064x2752 (13") |

`push-screenshots` reads the full list of groups, sizes, alpha rules and the 10-per-group limit
from `appAssetLibraryRefData` at runtime. An unknown group name is an error that lists the valid
ones.

- Display order is filename order (byte order, so zero-pad: `01-`, `02-`).
- **Only the groups that have a folder are managed.** With no `screenshots/` folder, or no folder
  for a locale or a group, those live screenshots are left alone: `push-screenshots` names each
  such live group in a note and prints `No changes` for it. An empty group folder is an error,
  because a group cannot be emptied. A folder name that is not a known placement group
  (`IPAD_13_PROFLE`, `ipad_13_profile`) or not a locale (`en_US`) is an error, never "not managed".
- **How "unchanged" is decided.** App Store Connect never serves the uploaded bytes back, only
  re-encoded renditions, and the App Asset Library exposes no checksum of the original. A live
  image counts as the local file when either:
  - the group's `pulled.json` says `pull` wrote exactly these bytes (by sha256) for that live image;
    or
  - its `fileName` and `fileSize` match the local file. Every image `appstore` uploads also gets
    `sha256:<first 16 hex>` in its reference name; when that tag is present, it must match too.

  An unchanged group is skipped. A group whose images are only reordered (renamed) gets a new
  order and no uploads. Otherwise only the new or edited images are uploaded, and the live images
  no local file maps to are removed.
- **`pulled.json`** is written by `pull --screenshots` into each group folder, and only `pull`
  should write it. Each entry names the file pull wrote, the sha256 of its bytes, and the live
  image (`imageId`, `fileName`, `fileSize`) it came from. A file still maps to its live image
  after a rename, so renaming reorders. Once the file's bytes change, the entry no longer applies
  and the file is uploaded as a new image. Entries for deleted files are ignored. Leave it in the
  repo: deleting it turns every pulled rendition into a new image. A `pulled.json` that does not
  parse, or whose entries lack a field, is an error.
- A pulled rendition is never uploaded. When it cannot keep its live image, `push-screenshots`
  stops with an error naming the file and the reason:
  - the live image has left the group since the pull (replaced in the App Store Connect web UI,
    say): replace the file with the original, or pull again;
  - the live placement FAILED, or its image did (FAILED, REJECTED or ARCHIVED): replace the file
    with the original (a pull would write the same rendition again);
  - another file is a copy of it and already keeps that live image: delete the copy, or replace it
    with the original.

  For the same reason the upload checks (size, alpha, extension) skip pulled renditions and apply
  to every other file.
- `pull` writes each group into a hidden `.<GROUP>.pulling` folder and then swaps it in. If one is
  left behind, a pull was interrupted: `push-screenshots` stops until you delete it.
- `screenshots` must be a folder. A file of that name is an error, not "not managed".
- App preview videos are not managed. `pull --screenshots` and `push-screenshots` name each locale
  that has live previews in a note and leave them alone. When the preview check itself fails, the
  note says so ("could not check <locale> for app previews") and the command goes on. The preview
  read has not been checked against a real app with previews yet, so treat a missing note as
  best-effort.
- With `--commit`, a group is changed in this order:
  1. Upload every new image and wait for App Store Connect to process it (a FAILED image stops the
     run before any placement changes).
  2. Remove the placements that go.
  3. Place the new images.
  4. Set the order.
  5. Re-read the group and check it matches.
- `pull --screenshots` downloads renditions, not the originals, and writes `pulled.json` so that
  pushing them right back gives `No changes`. To replace a screenshot, overwrite its file with the
  new original.

## Commands

Global options: `--dir <path>`, `--app <ascAppId>`, `--key <source>`. Commands that work on a
version take `--version <versionString>`. Without it they use the one editable version
(`PREPARE_FOR_SUBMISSION`, `READY_FOR_REVIEW`, `DEVELOPER_REJECTED`, `REJECTED`,
`METADATA_REJECTED` or `INVALID_BINARY`).

Mutating commands print `MODE: validate-only (no --commit)` or `MODE: --commit (...)` first. A run
with nothing to do prints `No changes: live App Store Connect already matches.` Otherwise the run
lists `Changes (n):`. With `--commit` it applies them one by one, re-reads App Store Connect, and
fails if anything still differs. App Store Connect has no transaction: when a change fails, the
error lists what was applied before it and what was not. The failing change itself may be partly
applied (a screenshot group with some placements removed, say): re-run to see what is left.

### `status`

```bash
appstore status [--limit 5]
```

The editable and live versions (picked from every version, whatever `--limit` is), then the
newest versions, each with its state, release type, attached build (processing state,
expiry), phased release, and review submissions. Then the open review submissions.

### `pull`

```bash
appstore pull [--version 2.5.2] [--screenshots]
```

Writes the listing of the editable version (else the live one) into the metadata dir: every locale,
copyright, categories and review information (never the demo password). The app info comes from
the appInfo that goes with that version. Everything is read before anything is written, so a failed
pull leaves the dir as it was. Pull never deletes a local locale folder that is not live; it names
it, and `push-listing` would add that locale. A pull into a clean dir followed by `push-listing`
gives `No changes`. With `--screenshots`, it replaces each live group's folder with that group's
renditions and its `pulled.json` (see [Screenshots](#screenshots)); a pull into a clean dir
followed by `push-screenshots` gives `No changes`.

### `push-listing`

```bash
appstore push-listing [--version 2.5.2] [--commit]
```

Diffs and pushes app info localizations (name, subtitle, privacy URL), version localizations
(description, keywords, promotional text, marketing and support URL), copyright, categories and
App Review information. A locale that exists only locally is added. A live locale with no folder
is left alone.

App name, subtitle, privacy URL and categories change only while an editable version exists. When
no version is editable, `push-listing` targets the live version, where only promotional text can
change. Any other difference is reported as blocked and nothing is written.

Local checks run first: name and subtitle 30, keywords 100, description 4000, promotional text 170
(Unicode code points), URL format, category ids.

### `notes`

```bash
appstore notes [--version 2.5.2] [--commit]
```

Sets What's New per locale from `<locale>/release_notes.txt` (max 4000 chars) on the editable
version. The defaultLocale must have notes. Each locale must already exist on the version: add a
new locale with `push-listing` first. An app's first release has no What's New, so `notes`
refuses it.

### `push-screenshots`

```bash
appstore push-screenshots [--version 2.5.2] [--commit]
```

See [Screenshots](#screenshots). Every set is checked against the asset library specs before
anything is written. `--commit` needs an editable version, unless there are no screenshot folders
and so nothing to write. Without `--commit`, it diffs any version read-only: the one `--version`
names, else the editable one, else the live one.

### `version`

```bash
appstore version 2.5.3 --build 75            # validate only
appstore version 2.5.3 --build 75 --commit
```

Creates version 2.5.3 if it doesn't exist and attaches build 75, the CFBundleVersion EAS uploaded
under 2.5.3. The build must be `VALID`, unexpired and App Store eligible. App Store Connect allows
one editable version at a time, so creation is refused while another exists. A new version must be
higher than the newest existing one.

### `submit`

```bash
appstore submit [--release-type MANUAL|AFTER_APPROVAL|SCHEDULED] [--release-date 2026-12-24T08:00:00Z] \
                [--phased | --no-phased] [--version 2.5.3] [--commit]
```

Preflight lists every problem in one error:

- No build attached, or the build isn't valid.
- An empty description, keywords or support URL.
- Empty What's New, except on the first release.
- No screenshots for the primary locale, or a screenshot that FAILED processing.
- An empty app name, or no primary category.
- Missing App Review contact details, or a required demo account without a user name or password.
- A review submission already open: waiting for review or in review (wait, or cancel it in App
  Store Connect), or canceling or completing (re-run in a few minutes). A rejected submission
  (`UNRESOLVED_ISSUES`) is resubmitted instead, as below.

Then, in order:

1. Set the release type.
2. Create or remove the phased release (`--phased` creates it in `INACTIVE` state; `--no-phased`
   removes an `INACTIVE` one).
3. Create a review submission, or reuse the draft, and add the version to it.
4. Submit it. The run checks that the submission is `WAITING_FOR_REVIEW`.

#### Resubmitting after App Review rejects the version

After a rejection the version is `REJECTED` (still editable) and its review submission is
`UNRESOLVED_ISSUES`. Fix what App Review asked for (metadata with `push-listing`, a new build with
`appstore version <v> --build <n> --commit`), answer App Review in App Store Connect if it asked
a question, then run `submit` again. It reuses the `UNRESOLVED_ISSUES` submission rather than
creating one. The release type and phased release change as on a first submission, then:

1. Mark each `REJECTED` item resolved: `PATCH /v1/reviewSubmissionItems/{id}` with
   `resolved: true`. Items already `READY_FOR_REVIEW` are left alone.
2. Submit the same submission again: `PATCH /v1/reviewSubmissions/{id}` with `submitted: true`.
   The run checks that it is `WAITING_FOR_REVIEW`.

**Unverified.** Both request shapes match the App Store Connect API spec (v4.6.1), but the call
order, whether `resolved: true` is required, and the item state after it have not been tried
against a live rejected submission. Run the first real resubmit validate-only, read the plan, and
check `appstore status` after `--commit`. Update this note once one has gone through.

`submit` refuses, writing nothing, when it would have to guess:

- the `UNRESOLVED_ISSUES` submission lists no items, holds an item for another version or a
  non-version item (an in-app event, a custom product page), or holds an item in a state other
  than `REJECTED` or `READY_FOR_REVIEW`;
- more than one submission is `UNRESOLVED_ISSUES`, or a draft or another open submission sits
  next to it.

Answer and resubmit those in App Store Connect. The version must still be in an editable state,
and the preflight above still runs.

The run prints the state App Store Connect reports for each item after `resolved: true`. If a step
fails under `--commit`, the error names the items App Store Connect accepted `resolved: true` for,
and says whether the submission was resubmitted. A 2xx whose result could not be read (its body
stalled, was empty or was unusable) was applied, and a 4xx was not, even when its error body
stalled. Only a 5xx, or no answer at all, may or may not have applied: check `appstore status`
first. After a resubmit whose 2xx was not read, `WAITING_FOR_REVIEW` or `IN_REVIEW` in
`appstore status` means it was resubmitted; `UNRESOLVED_ISSUES` means re-run. Otherwise re-run
`appstore submit --commit` to finish (an item no longer `REJECTED` is not marked again), or
resubmit it from App Review in App Store Connect.

### `release`

```bash
appstore release [--commit]                    # release a PENDING_DEVELOPER_RELEASE version
appstore release pause|resume|complete [--commit]
```

`release` alone releases the version in `PENDING_DEVELOPER_RELEASE`. With a phased release, the
rollout starts then. `pause` (ACTIVE to PAUSED), `resume` (PAUSED to ACTIVE) and `complete` (to
everyone now) act on the version whose phased release is `ACTIVE` or `PAUSED`.

## A release, end to end

```bash
cd ~/dev/noldor/holodek
eas build -p ios --profile production && eas submit -p ios      # EAS: build and upload
appstore status
appstore version 2.5.3 --build 75 --commit
appstore push-listing --commit
appstore notes --commit
appstore push-screenshots --commit
appstore submit --release-type MANUAL --phased                   # validate: preflight + plan
appstore submit --release-type MANUAL --phased --commit
# after approval
appstore release --commit
appstore release pause --commit                                  # if something goes wrong
```

## Web-only things the API can't do

Do these in App Store Connect:

- Create the app record.
- Fill in the App Privacy labels.
- Accept agreements, and set up tax and banking.
- Reply to App Review's messages about a rejection.

Not managed by this CLI (use App Store Connect): pricing and availability, age rating, app
previews (videos), in-app purchases and subscriptions.

## Development

```bash
pnpm install
pnpm test          # vitest run (test/), against an in-memory fake of the API
pnpm typecheck
pnpm build         # tsc --noEmit, then esbuild bundles src/bin.ts to dist/appstore.cjs
node dist/appstore.cjs --help
```

`src/http.ts` is the only file that talks to App Store Connect, and `src/api.ts` maps its JSON:API
documents. Everything else goes through the `AscApi` interface. `buildProgram(deps)` in
`src/cli.ts` takes `makeApi`, so tests pass the fake in `test/helpers/fakeAsc.ts`.
