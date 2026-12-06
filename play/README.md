# play

One CLI for the Google Play Developer API (androidpublisher v3), shared by the Expo/EAS apps
(holodek, MAT, rebleep, blaffie).

## What it does, and what it doesn't

EAS still builds the AAB and submits it to the **internal** track (`eas build`, `eas submit`).
`play` handles everything after that:

- `promote`: copy a release from internal to production, either full or as a staged rollout,
  with per-locale release notes from changelog files.
- `rollout raise|halt|complete`: manage the staged rollout.
- `notes`: set release notes on a release that is already on a track.
- `push-listing` and `push-images`: upload store listing text, screenshots, feature graphic and icon.
- `pull`: mirror the live listing, images and production notes into the metadata dir.
- `status`: every track and its releases.

It does not build, upload AABs, create apps or touch any Console-only setting (see
[Console-only](#console-only-things-the-api-cant-do)).

## Setup

Requirements: Node >= 20 and pnpm.

### Install

Run the installer from the repo root:

```bash
sudo bash install-utils.sh play                    # build play/, install /usr/local/bin/play
PREFIX=~/.local/bin bash install-utils.sh play     # no sudo: any dir on your PATH
```

The installer runs `pnpm install --frozen-lockfile && pnpm build` in `play/`, then installs the
single bundled file `dist/play.cjs` as `$PREFIX/play`.

- Under sudo it builds as the invoking user (`SUDO_USER`), in a login shell so that user's
  node and pnpm are on PATH. Without sudo it builds with your current PATH.
- It refuses to build as real root (root with no `SUDO_USER`, or `SUDO_USER=root`), so
  `node_modules` never ends up owned by root.
- Run it without arguments to install every utility in the repo. Then a failed `play` build, for
  example with node or pnpm missing from PATH, skips `play` with a warning and installs the rest.
  `install-utils.sh play` fails instead.

### Service account

- Account: `play-publisher@noldor-play-publisher.iam.gserviceaccount.com`, in GCP project
  `noldor-play-publisher`.
- Key: Doppler project `play-publisher`, config `prd`, secret `PLAY_SERVICE_ACCOUNT_JSON`.
- In Play Console, go to **Users and permissions** and invite the account. Give it access to each
  app, with permissions for releases and store listing.
- `play` reads the key with `doppler secrets get ... --plain` into memory. The key is never
  written to disk.
- Doppler is scoped by folder. Run `play` from inside `~/dev/noldor/...` or `~/dev/private/...`.
  Elsewhere Doppler refuses and `play` fails with `doppler exited N: ...`.

## Config: `store/play/play.config.json`

Each app repo has one config file. Unknown fields are rejected, and so are wrong types.

| Field | Type | Required | Ad-hoc default | Meaning |
|---|---|---|---|---|
| `packageName` | string | yes | `--package` | Android application id |
| `changesNotSentForReview` | boolean | yes | `false` | Commit without sending changes for review |
| `promoteRequiresVersionCode` | boolean | yes | `true` | `promote` refuses to run without `--version-code` |
| `defaultLocale` | string | yes | `en-US` | Must have a locale folder; release notes are required for it |
| `key` | string | no | `--key`, else env | Service-account key source |

```json
{
  "packageName": "com.example.app",
  "key": "doppler:play-publisher/prd/PLAY_SERVICE_ACCOUNT_JSON",
  "changesNotSentForReview": false,
  "promoteRequiresVersionCode": false,
  "defaultLocale": "en-US"
}
```

**`changesNotSentForReview`**: when `true`, a commit does **not** send changes for review. Open
Play Console and click **Send for review** yourself. Play forces this setting for some apps. For
example, rebleep fails every commit unless it is set, with
`Changes cannot be sent for review automatically`. When `play` sees that error, it tells you to
set the field.

**`promoteRequiresVersionCode`**: set it to `true` for holodek. holodek's internal track can carry
an internal-OTA-channel AAB on top, and that build must never be promoted. With this set, `promote`
refuses to run without an explicit `--version-code`.

### How the config is found

`play` walks up from `--dir` (else from the cwd). In each folder it checks `play.config.json` and
`store/play/play.config.json`, and the first match supplies the settings. When `--dir` is or passes
through a symlink, `play` also walks up from its real path; a config found only there supplies the
settings when the walk from `--dir` as given finds none, or finds one that `--package` sets aside.

- **Metadata dir:** the config's own folder. The exception is a `--dir` that holds no config itself,
  for example a scratch copy inside an app repo. Then `--dir` is the metadata dir, and the settings
  still come from the config above it. A `--dir` above the config's folder (`--dir store`) or inside
  it (`--dir store/play/en-US`), on either walk, is an error: pass the config's folder or the app
  repo root. When `--package` names another app than that config, pass a folder outside it.
- **`--package` matches the config:** the config is used. This is how holodek's
  `promoteRequiresVersionCode` holds even with `--package`.
- **`--package` differs from the config:** if the config is in `--dir` itself, `play` fails.
  Otherwise `play` sets that config aside. When `--dir` passes through a symlink, the config found
  walking up from its real path is tried next, by the same rule. When no config is used, `play`
  prints a note naming the first config it set aside and runs in ad-hoc mode.
- **No config found:** `--package <id>` gives ad-hoc mode. Without `--package`, `play` fails.
- **Ad-hoc mode:** `changesNotSentForReview` is `false` (override with
  `--changes-not-sent-for-review`) and `defaultLocale` is `en-US`. `promoteRequiresVersionCode` is
  `true`, so `promote` always needs `--version-code`. With no `--dir`, there is no metadata dir, so
  only `status` and `rollout` work.

More rules:

- `--key` overrides the config's `key`.
- A config path that cannot be checked is an error, in any folder on the walk up: for example a
  `store/` folder, yours or not, that you have no permission to enter. It never counts as "no
  config", so it never falls back to ad-hoc mode.
- An empty `--dir`, `--package`, `--key` or `--version-code` is an error. It never counts as "not given".
- `--changes-not-sent-for-review` can only switch the setting on. It cannot turn off a config `true`.
- Global options work before or after the command: `play status --dir ../app` works.

### Key sources

| Source | Reads |
|---|---|
| `doppler:<project>/<config>/<SECRET>` | `doppler secrets get <SECRET> --project <project> --config <config> --plain` |
| `env:<VAR>` | environment variable `<VAR>` |
| (none) | environment variable `PLAY_SERVICE_ACCOUNT_JSON` |

The value must be service-account JSON with `type: "service_account"`, `client_email` and
`private_key`. A named source (`--key` or config `key`) that fails never falls back to
`PLAY_SERVICE_ACCOUNT_JSON`.

## Metadata layout

The layout follows fastlane `supply`'s for the parts `play` manages, but it is stricter. `supply`'s
`images/promoGraphic.*`, `images/tvBanner.*`, `images/tvScreenshots/` and `images/wearScreenshots/`
are unrecognised entries, so `push-images` fails on a full `supply` download until they are removed.
It lives under `store/play/` next to the config:

```
store/play/
  play.config.json
  en-US/
    title.txt                  # listing: title, short and full are all-or-none
    short_description.txt
    full_description.txt
    video.txt                  # optional; absent = leave live value alone, empty = clear it
    changelogs/
      123.txt                  # notes for versionCode 123
      default.txt              # fallback for any versionCode
    images/
      icon.png                 # .png, .jpg or .jpeg; at most one per type
      featureGraphic.png
      phoneScreenshots/01.png 02.png ...
      sevenInchScreenshots/...
      tenInchScreenshots/...
  af/
    changelogs/default.txt     # a changelog-only locale is fine
```

- A locale folder name must match `^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$`. Any other folder is an error; dot folders are ignored.
- **Trailing newline**: one trailing newline (`\n` or `\r\n`) is stripped on read. `pull` writes
  every file with one trailing newline. A second newline counts as content.
- **Unrecognised entries are errors.** Each error names the path. Every command that reads the
  metadata dir checks:
  - a top-level file other than `play.config.json` (for example a misplaced `title.txt`);
  - a top-level folder that is not a locale (`en_US`);
  - an unknown file in a locale folder;
  - a `changelogs`/`images` that is a file, or a text file (`title.txt`, ...) that is a folder;
  - a changelog not named `<versionCode>.txt` or `default.txt` (`defualt.txt`, `1005.tx`,
    `01005.txt`, `0.txt`), or one with a valid name that is not a file.

  `push-images` also checks the names under `images/` (`phoneScreenshot/`, `featuregraphic.png`,
  `icon.webp`); the other commands do not read `images/`.

  A typo is never read as "not managed", and never makes `default.txt`'s notes go out in place of
  a misnamed `N.txt`. Dot files are ignored. A broken symlink, or a file or folder `play` has no
  permission to read, is an error too, never "absent".
- **Screenshot order** is filename byte order, the same order as `ls` and fastlane. Zero-pad your
  numbers: `01.png, 02.png, ... 10.png`, not `1.png, 10.png, 2.png`. Dotfiles are ignored. Any other
  non-PNG/JPEG file in a screenshot folder is an error.
- A missing image file or folder, or an empty screenshot folder, means `play` does not manage that
  type. The live images are left alone.
- **Changelog lookup** for version code N: `<locale>/changelogs/N.txt`, else
  `<locale>/changelogs/default.txt`. Files in `changelogs/` must match `^([1-9]\d*|default)\.txt$`.
- **Which locales need notes**: every locale folder in the metadata dir, including listing-only
  ones. Each must have `N.txt` or `default.txt`. `defaultLocale` must have a folder. Notes are sent
  for exactly these locales.
- Before any API call, `notes` and `promote` check every locale's `default.txt` and, when you pass
  `--version-code N`, its `N.txt`. A file that is empty or longer than 500 characters blocks the
  run. Older `<versionCode>.txt` files are history and are not checked.

## Safety model

Every mutating command (`push-listing`, `push-images`, `notes`, `promote`, `rollout ...`) works
like this:

1. Local checks run first, before any API call and before the key is loaded, so a metadata error
   shows even when the key cannot be read.
2. Insert an edit.
3. Apply the changes inside the edit and list each change.
4. Call `edits.validate`.
5. Without `--commit`, delete the edit. This is the default, so nothing is committed.
   With `--commit`, commit the edit.

- Before it starts, every mutating command prints `MODE: validate-only (no --commit), changesNotSentForReview=...`
  or `MODE: --commit (...)` to stderr.
- A commit always passes `changesInReviewBehavior=ERROR_IF_IN_REVIEW`. If a release is in review,
  the commit fails. Play's default, `CANCEL_IN_REVIEW_AND_SUBMIT`, would silently cancel that review.
- **No changes**: when live Play already matches, `play` prints `No changes: live Play already matches.`
  and deletes the edit. Nothing is validated or committed. This applies to `push-listing`,
  `push-images` and `notes`.
- **PARTIAL validation**: `edits.validate` cannot take `changesNotSentForReview`. For an app that
  needs it, Play stops at the review-send check and does not check the content. `play` reports
  `edits.validate: PARTIAL` and continues. Local checks passed and Play accepted every change call,
  but real content errors appear only at `--commit`.
- If any step fails, the edit is deleted. Uncommitted edits also expire on their own.
- `status` and `pull` use a read-only edit, which is always deleted.

**Exit codes**: `0` means success, including "No changes" and validate-only. `1` means any failure:
local check, config, key, API or usage error. Errors start with `play: error:` or
`play: Play API error:`.

## Commands

Global options: `--dir <path>`, `--package <id>`, `--key <source>`, `--changes-not-sent-for-review`.

### status

```bash
play status            # every track, release: [status] versionCodes=... userFraction=..., notes cut to 70 chars
play status --full     # notes in full
```

### pull

```bash
play pull
```

`pull` overwrites the metadata dir with live Play for every live listing locale:

- It writes `title.txt`, `short_description.txt`, `full_description.txt` and `video.txt`.
- It writes every image type. For each type, it first deletes the local files of that type.
  Screenshots are renamed `01.png`, `02.png`, and so on.
- It downloads original images (`=s0`) and fails if a download does not match Play's sha256.
- It writes the notes of the newest production release as `<locale>/changelogs/<versionCode>.txt`.
  A release with no version code gets no changelog, with a message.
- It does not delete locale folders that are not live.
- It reads and verifies everything before it writes, so a failure while reading or verifying leaves
  the dir untouched. A write error can leave some files written. So can a failure to delete the
  read-only edit at the end: the files are written, and `pull` still exits 1.

Commit or stash local edits before you run it.

### push-listing

```bash
play push-listing             # validate only
play push-listing --commit
```

- Checks: each locale with listing files needs all 3 files, none empty, all within the limits.
- `push-listing` compares each field with live Play and updates only locales that differ. It adds
  locales that are not live yet.
- Live locales with no local listing are left unchanged, with a note.

### push-images

```bash
play push-images
play push-images --commit
```

- Each set is one locale plus one type (for example `en-US/phoneScreenshots`).
- A set is skipped when its live images have the same count, order and sha256 values.
- Any other set is replaced: delete all live images of that type, then upload the local files in order.
- Local checks run on every set first. A failed check blocks only sets that would be uploaded.
- A failing set that is byte-identical to live is skipped with
  `warning: ... fails local checks but matches live exactly: not uploaded`. Play's live images can
  predate its current rules.
- All live sets are read before the first write, so a blocked push changes nothing.

### notes

```bash
play notes --track production                       # newest release on the track
play notes --track internal --version-code 123 --commit
```

- `notes` updates the notes of a release that is already on `--track`. It does not change the
  status or the fraction.
- Without `--version-code`, it uses the release with the highest version code and looks up notes
  for that version code.
- It fails if the track or the version code does not exist.
- If the live notes already match, it reports "No changes".

### promote

```bash
play promote --version-code 123 --rollout 0.1             # validate: staged 10% to production
play promote --version-code 123 --rollout 0.1 --commit
play promote --version-code 123 --commit                  # full release (status completed)
play promote --from internal --to beta --version-code 123
```

`promote` copies one version code from `--from` (default `internal`) to `--to` (default
`production`). The new release keeps the source release's name, takes the notes from changelogs,
and gets status `inProgress` with `userFraction` (with `--rollout`) or `completed` (without it).

Play's `tracks.update` replaces a track's whole release list, so `promote`, `notes` and `rollout`
always send the full list. A staged release keeps the currently serving `completed` release
alongside it, for everyone outside the rollout fraction. A full release replaces the `completed`
release and any `halted` one. Drafts are kept. The output shows the track before and after, as
Play returned it.

`--rollout` must be a number strictly between 0 and 1.

`promote` refuses when:

- `--from` equals `--to`.
- `promoteRequiresVersionCode` is `true` and you did not pass `--version-code`.
- A locale has no notes for the version code, or its notes are empty or longer than 500
  characters. With `--version-code`, this is checked before any API call.
- Either track does not exist.
- `--from` has no release with that version code. The error lists the releases it does have.
- You did not pass `--version-code`, and the newest `--from` release has no version code or more
  than one.
- The version code is already on `--to`.
- `--to` has a staged rollout in progress. Run `play rollout complete` or `play rollout halt` first.

### rollout

```bash
play rollout raise 0.5 --commit             # in-progress: new fraction must be higher
play rollout raise 0.2 --commit             # halted: resumes at any fraction
play rollout halt --commit
play rollout complete --commit              # to 100%, status completed
play rollout raise 0.5 --track beta
```

- The default track is `production`.
- `raise` and `complete` act on the single `inProgress` or `halted` release on the track.
- `halt` acts only on an `inProgress` release.
- The command fails if the track has no such release, or more than one.
- `complete` drops the previously serving `completed` release, which the completed rollout
  replaces. Every other release on the track is sent back unchanged.
- `raise` needs a fraction strictly between 0 and 1. On an in-progress release, the new fraction
  must be above the current one.

## Local checks

These checks run before any API call. Lengths count Unicode code points, as Play does.

| Item | Rule |
|---|---|
| Title | 1-30 characters (not empty or whitespace-only) |
| Short description | 1-80 characters |
| Full description | 1-4000 characters |
| Release notes | 1-500 characters, per locale and per file |
| Phone screenshots | 2-8 per locale |
| 7" / 10" tablet screenshots | 1-8, checked only when the folder exists |
| Screenshot file | PNG or JPEG (by content), <= 8 MB, each side 320-3840 px, long side <= 2.3x short side |
| Feature graphic | exactly 1024x500, no transparent pixels |
| Icon | exactly 512x512 |

Every image, of any type, must be a readable PNG or JPEG. For a PNG of any colour type, the image
data must inflate to the size its header needs and not much more (over 64 KiB extra is refused),
every row must have a valid filter, and a palette PNG needs its palette. Chunk CRCs are not checked.
A JPEG is checked by its header only.

All problems are reported together in one error.

## Typical release flow

```bash
# 1. EAS builds and submits versionCode 123 to the internal track (eas build / eas submit)

# 2. Write the notes, then commit them to git
$EDITOR store/play/en-US/changelogs/123.txt        # or update default.txt
play status                                        # confirm 123 is on internal

# 3. Promote to production at 10%: validate first, then commit
play promote --version-code 123 --rollout 0.1
play promote --version-code 123 --rollout 0.1 --commit

# 4. Widen, then finish
play rollout raise 0.5 --commit
play rollout complete --commit
```

If something goes wrong mid-rollout, run `play rollout halt --commit`. To resume, run
`play rollout raise <fraction> --commit`.

For a `changesNotSentForReview` app (rebleep), every `--commit` above only stages the change.
Open Play Console and click **Send for review**.

## Console-only things the API can't do

Do these in Play Console:

- Create the app.
- Set up the first release.
- Set availability by country or region.
- Fill in the content rating questionnaire.
- Fill in the data safety form.
- Complete the target audience, ads and app access declarations.
- Set pricing.
- Send changes for review when `changesNotSentForReview` is `true`.

## Development

```bash
pnpm install
pnpm test          # vitest run (test/)
pnpm typecheck
pnpm build         # tsc --noEmit, then esbuild bundles src/bin.ts to dist/play.cjs
node dist/play.cjs --help
```

`src/api.ts` is the only file that talks to Play. Everything else goes through the `PlayApi`
interface, and `buildProgram(deps)` in `src/cli.ts` takes `makeApi`, so tests can pass a fake.
