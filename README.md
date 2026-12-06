# CLI Utils

A collection of command-line utilities for development workflows in WSL (Windows Subsystem for Linux). These tools handle common tasks like file conversion, project setup, and audio transcription.

## Tools

### cleanZoneFiles

Removes `Zone.Identifier` metadata files that Windows creates when copying files into WSL.

```bash
cd /path/to/project
cleanZoneFiles
```

### initClaudeSettings

Bootstraps a project with [Claude Code](https://docs.anthropic.com/en/docs/claude-code) configuration. Creates a `.claude/settings.local.json` with standard permissions and a default `CLAUDE.md` guidelines file. If a settings file already exists, it merges permissions without overwriting your existing ones.

```bash
cd /path/to/project
initClaudeSettings
```

**Requires:** `jq`

### md2pdf

Converts Markdown files to PDF using pandoc. Accepts a single file or a directory (converts all `.md` files in it). Automatically tries multiple PDF engines (`pdflatex`, `xelatex`) for compatibility.

```bash
# Single file
md2pdf document.md

# All markdown files in a directory
md2pdf /path/to/docs/
```

**Requires:** `pandoc` and a LaTeX distribution (e.g., `texlive`)

### packme

Interactive script runner for Node.js projects. Reads `package.json`, detects your package manager (pnpm/npm/yarn), and presents an arrow-key navigable menu of available scripts.

```bash
cd /path/to/node-project
packme
```

Use arrow keys to select a script, then press Enter to run it.

**Requires:** `jq` and a Node.js package manager

### pdf2md

Converts PDF files to Markdown (plain text) using `pdftotext`. Accepts a single file or a directory.

```bash
# Single file
pdf2md document.pdf

# All PDFs in a directory
pdf2md /path/to/pdfs/
```

**Requires:** `poppler-utils` (`sudo apt install poppler-utils`)

### play

Drives the Google Play Developer API for our Expo/EAS apps after EAS has uploaded a build to the internal track: track status, promote internal to production with a staged rollout, per-locale release notes, store listing text, screenshots and feature graphic. Each app keeps its config and fastlane-style metadata in `store/play/`. Every mutating command is validate-only unless you pass `--commit`.

```bash
cd ~/dev/noldor/rebleep
play status
play promote --version-code 1005 --rollout 0.1            # validate only
play promote --version-code 1005 --rollout 0.1 --commit
```

See [play/README.md](play/README.md) for setup, the config file and every command.

**Requires:** Node.js 20+ and `pnpm` (to build), `doppler` (for the service-account key)

### appstore

The iOS counterpart of `play`. It drives the App Store Connect API after EAS has uploaded a build:
`status`, creating the version and attaching the build, store listing, What's New, screenshots
(through the App Asset Library), review submission and release, including phased release. Each
app keeps its config and fastlane-deliver-style metadata in `store/appstore/`. Every mutating
command is validate-only unless you pass `--commit`.

```bash
cd ~/dev/noldor/holodek
appstore status
appstore push-listing                     # validate only: diff against App Store Connect
appstore push-listing --commit
```

See [appstore/README.md](appstore/README.md) for setup, the config file, the metadata layout and every command.

**Requires:** Node.js 20+ and `pnpm` (to build), `doppler` (for the API key)

### transcribe

Transcribes audio files to text using the OpenAI Whisper API. Handles format conversion and automatically splits large files into chunks to stay within API size limits.

```bash
transcribe recording.m4a output.txt
```

Supported audio formats: any format `ffmpeg` can read (mp3, m4a, wav, ogg, etc.).

**Requires:** `ffmpeg`, `jq`, and an `OPENAI_API_KEY` environment variable:
```bash
export OPENAI_API_KEY='your-api-key'
```

## Installation

Clone the repository and run the installer. It copies all tools to `/usr/local/bin` so they're available globally. `play` and `appstore` are built with pnpm (as you, not root) and each is installed as a single bundled file.

```bash
git clone <repo-url>
cd cli-utils
sudo bash install-utils.sh
```

Install only some tools, or install without sudo into a directory on your `PATH`:

```bash
sudo bash install-utils.sh play appstore
PREFIX=~/.local/bin bash install-utils.sh play appstore
```

To install a single tool manually:

```bash
sudo cp <tool-name> /usr/local/bin/
sudo chmod +x /usr/local/bin/<tool-name>
```

## Dependencies

Install all dependencies at once on Debian/Ubuntu:

```bash
sudo apt install jq pandoc poppler-utils ffmpeg texlive
```

Not all dependencies are required — each tool only needs its specific ones (listed above).

## Uninstallation

Remove any tool by deleting it from `/usr/local/bin`:

```bash
sudo rm /usr/local/bin/{appstore,cleanZoneFiles,initClaudeSettings,md2pdf,packme,pdf2md,play,transcribe}
```

## License

MIT
