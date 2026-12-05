# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Ontime is a browser-based application for managing event rundowns, scheduling, and cueing in live events (broadcast, theatre, conferences, houses of worship). A Node server holds the canonical rundown/runtime state and pushes it over WebSocket to many browser-based "views" (timer, backstage, public, operator, cuesheet, etc.) on the local network. Electron wraps the same client+server for desktop distribution.

This is a **fork** (`lifenz-prod/ontime`, upstream `cpvalente/ontime`) carrying custom features for a specific church/worship workflow — see "Fork-specific features" below.

## Monorepo layout

pnpm + turbo workspace (`pnpm-workspace.yaml`, `turbo.json`). Node ~20, pnpm ~9.

- `apps/client` — React UI and all browser views (Vite). The bulk of frontend work happens here.
- `apps/server` — Node app; owns rundown data, runtime/playback engine, integrations (OSC/HTTP/WS), Google Sheets import.
- `apps/electron` — Electron wrapper for cross-platform desktop builds. Not needed for local dev.
- `apps/cli`, `apps/spec` — CLI launcher and OpenAPI/spec assets.
- `packages/types` — shared TypeScript types (rundown entries, API DTOs, definitions). Source of truth for data shapes shared across client/server.
- `packages/utils` — shared pure logic (date/time, rundown, cue, playback, validation utilities). Prefer putting cross-cutting pure functions here.

Shared dep versions are pinned via the pnpm `catalog:` mechanism in `pnpm-workspace.yaml` — reference `catalog:` in package.json rather than hardcoding versions for catalogued deps.

## Commands

All run from the project root unless noted.

- Install: `pnpm i`
- Dev (client + server together): `turbo dev` or `pnpm dev`
- Dev server only: `pnpm dev:server` · client only: `cd apps/client && pnpm dev`
- Backend debug (breakpoints): `cd apps/server && pnpm dev:inspect`
- Lint: `pnpm lint` (turbo across workspaces)
- Typecheck: `turbo run typecheck` (CI uses the workspace-pinned tsc; see commit 17ffec68)
- Build for local run: `pnpm build:local` (required before E2E)
- Unit tests (all, single run): `turbo test:pipeline`
- Unit tests (watch, single app): `cd apps/client && pnpm test` (or `apps/server`, `packages/utils`)
- Run a single unit test: vitest — `cd apps/server && pnpm test path/to/file.test.ts` or `pnpm test -t "test name"`
- E2E (Playwright): `pnpm e2e` (build first); interactive `pnpm e2e:i` (start server with `pnpm dev:server`); `pnpm e2e --ui` / `pnpm e2e --headed`
- Electron dist: `turbo build:electron` then `turbo dist-mac:local` / `dist-win` / `dist-linux` (notarised `dist-mac` only works in CI)

Default dev server runs at `http://localhost:4001`. Views are reached as path routes, e.g. `/timer`, `/backstage`, `/public`, `/editor`, plus the fork's `/ipad-editor`.

## Architecture

### Server (`apps/server/src`)
- The server is the single source of truth. The **rundown cache** (`services/rundown-service/rundownCache.ts`) holds the normalised rundown and is recomputed on edits; `RundownService.ts` is the orchestration entry point for rundown mutations.
- The **runtime/playback engine** (`services/runtime-service`, `EventTimer.ts`, `Clock.ts`, `timerUtils.ts`, `rollUtils.ts`) tracks the live state: what's playing, elapsed/remaining time, roll mode, added time, delays. `effectiveSchedule.ts` computes projected times.
- State is broadcast to clients over WebSocket; integrations (OSC, HTTP, Websocket API, qlab-service, mitti-service) live under `api-integration` / `services`. QLab is polled, Mitti pushes its own OSC feedback; `countdown-service` holds both and publishes whichever one `viewSettings.countdownSource` selects, which is the only countdown the views read. Both only read, and are built to share a device with Bitfocus Companion, which also controls it: QLab takes a reply port of its own via `/udpReplyPort` (it keeps one per client), and Mitti, which feeds a single destination, is relayed onward verbatim by `MittiService`. `ableton-service` follows Session View clips through AbletonOSC (replies always go to port 11001 on whichever machine spoke last): each timer in `ableton.timers` points at a track, clip and time in it, and while one is running `countdown-service` puts Ableton on screen over the selected source, handing back when the clip passes that point or stops. `timecode-service` does the same against incoming LTC (decoder and encoder in `ontime-utils`); timers there are a timecode range with a zero point. Frames come from one of two readers. In the macOS desktop app, `NativeTimecodeReader` runs `ltc-capture` (`apps/electron/native`, a Swift CoreAudio helper built by `native/build.sh` into `extraResources/native`; Electron passes its path as `ONTIME_LTC_CAPTURE`), which streams one chosen channel of any input, so any of Dante Virtual Soundcard's channels works. Elsewhere the `/timecode-reader` page (an AudioWorklet in `features/timecode-reader`) decodes in the browser and sends frames over the websocket (`timecode-frame`, plus `timecode-reader` status); the desktop app keeps it in a hidden window when there is no helper. Chromium gives a page at most two channels of an input, which is why the helper exists. Ableton takes precedence over timecode when both are running. `sheet-service` handles Google Sheets import/export.
- Data persists to a project file DB; E2E runs against a separate test-db.
- Entry: built from `app.js` → output `index.cjs` (an Electron quirk; `index.ts` only takes over init when Electron is absent). See `DEVELOPMENT.md` "APP Building".

### Client (`apps/client/src`)
- `AppRouter.tsx` maps URL paths to views. Each view targets one role/task.
- `features/` holds the major UI areas: `rundown` (the editable event list + event blocks), `control` (playback controls), `editors`, `app-settings` (settings panels), `overview`, `operator`, `viewers`.
- State: Zustand stores in `common/stores` (notably `runtime.ts` for live runtime state, `appModeStore.ts`). Server data is fetched/synced via React Query hooks in `common/hooks-query` and `common/api`. Live updates arrive over WebSocket and update the runtime store.
- Mutations go through `useEventAction` and the API layer rather than editing local state directly.

### Time model
Events can be end-anchored ("Countdown to Time" / LockEnd) and count down to a time of day, or run as fixed-duration timers. Recent fork work **inverted the time-linking model** (commit 72aa007d): editing an event's start stretches the *previous* event. Keep this in mind when touching time linking / `link` logic.

## Fork-specific features

This fork serves a church running exact-replica 9am/11am Sunday services. Two interrelated features (see memory files for full design rationale):

### iPad Editor (`/ipad-editor`)
A simplified, touch-first editor for volunteers (the standard Mobile Editor was too complex). Components are prefixed `Ipad*` (`IpadEditor.tsx`, `IpadRundownWrapper.tsx`, `IpadRundownEventEditor.tsx`, `IpadPlaybackControl.tsx`, etc.). `RundownModeContext.tsx` gates UI affordances (e.g. hides row actions in iPad mode); `Rundown.tsx` adds a long-press TouchSensor for drag. Several global label/icon renames came with it (e.g. "External Message" → "Stage Message", "Count to end" → "Countdown to Time").

### Dual service mode
Generated 9am/11am replica service sections so playback runs continuously across both services.
- Both sections coexist in one rundown: rehearsal → **9am master** → generated **11am**. 9am END auto-plays into 11am "doors open" — it is NOT a flip-times toggle.
- **9am is master; 11am is fully re-derived (delete + rebuild) on any master edit.** Mirror is forward-only — 11am-only edits do not propagate back and are wiped on next re-derive. Guard logic for not disturbing a loaded/playing generated section lives in `RundownService.regenerateServiceInstances` (`serviceInstanceUtils.ts`).
- The boundary is a designated rundown block (`serviceProfiles.boundaryBlockId`); rehearsal entries before it run once and are never duplicated.
- Config flows primarily through **Google Sheet import** — morning/evening are tabs; service config is expressed inline via `service` timer-type rows (name + offset) and a `service boundary` column. The user relies heavily on sheet import, so any related feature must work through the import path.
- iPad/mobile PRE/9am/11am tabs are view filters only; the PRE tab is synthesized client-side.
- Settings UI: `features/app-settings/panel/service-profiles-panel`.

### Planning Center connector
Plans are pulled from PCO as an alternative rundown source to Google Sheets. Two
surfaces: the import page at `/pco-import` (`features/pco-import`) picks a plan and
sets what each run sheet item becomes, remembering the choices per PCO service type;
the settings panel (`features/app-settings/panel/pco-panel`) holds the connection,
credentials, pinned service types and defaults. Server side is
`services/pco-service` — see its README, which carries the API's quirks and the
timing model.

A PCO rundown does **not** use the dual-service mirror below: the plan states every
service's own start and its own per-item exclusions, so each one is built from
those and `serviceProfiles.mirrored` comes back `false`. Google Sheet imports and
hand-built rundowns still mirror.

An import stamps every entry with an `importedFrom` key and records what the plan
said in `pcoPlan` (a top-level `DatabaseModel` key, cleared whenever a rundown is
replaced from anywhere else). The editor then polls `/data/pco/plan-changes` and
offers a times-only update when Planning Center moves — compared against that
record rather than against the rundown, so an operator's own edits are not offered
back as changes.

## Releases (beta + stable)

Releases are driven entirely by the **git tag**. Pushing a tag triggers all three release workflows at once: `build.yml` builds the desktop binaries and creates the GitHub Release, and `build_cli.yml` (npm) and `build_docker.yml` (Docker Hub) run alongside it.

The tag string decides the channel: a tag containing `-` (e.g. `v3.19.0-beta.0`) is a **prerelease/beta**; a clean tag (`v3.19.0`) is **stable**.

| Channel | npm dist-tag | Docker tag | GH Release |
|---|---|---|---|
| Stable `v3.19.0` | `latest` | `:3.19.0` + `:latest` | normal |
| Beta `v3.19.0-beta.0` | `beta` | `:...-beta.0` + `:nightly` | prerelease |

Betas never move `latest`/`:latest`, so existing stable users are unaffected; testers opt in with `@getontime/cli@beta` or `getontime/ontime:nightly`.

**Cutting a release:**
1. `pnpm set-version 3.19.0-beta.0` — stamps the version into root + `apps/cli` + `apps/electron` (+ client/server) package.jsons. The root version also feeds the in-app version via the `addversion` hook → `ONTIME_VERSION.js` (generated, gitignored). `apps/cli` drives the npm version; `apps/electron` drives the desktop build.
2. **Write the release notes** in `release-notes/v3.19.0-beta.0.md` — every release, betas included. They become the GitHub Release body and are what the in-app updater (About → Updates) shows before anyone installs. Write them for the volunteers and operators who will read them: what changed for them, grouped under short headings, not a commit log. See `release-notes/README.md`.
3. `git add release-notes && git commit -am "release: v3.19.0-beta.0" && git tag v3.19.0-beta.0`
4. `git push && git push origin v3.19.0-beta.0` — push **only the new tag**, never `git push --tags`. The local clone carries ~185 upstream (`cpvalente/ontime`) tags that origin doesn't have, and every workflow runs on any tag, so `--tags` would set off a build for each of them.

`build.yml`'s `verify_version` job fails the build if the tag doesn't match the package versions, or if `release-notes/<tag>.md` is missing or empty — so if you forget step 1 or 2, nothing ships.

**If `verify_version` fails:** nothing was built or released. Don't move the pushed tag (that needs a force-push); cut the next number instead. Commit the fix (e.g. the missing notes), run `pnpm set-version` with the next `-beta.N`, rename the notes file to match, then commit, tag and push that new tag. The failed tag stays on origin without a release; that's harmless (e.g. `v4.0.3-beta.5`).

**Checking a release:** only the "Ontime build" run tells you whether it shipped. The CLI and Docker runs finish green even when they publish nothing (see below).

**In-app updates:** About → Updates checks GitHub Releases for the newest stable release (or newest beta, with "Opt in to beta releases" on), shows its notes, and in the desktop app installs it in one click (`apps/electron/src/updater.js`). It downloads the release's own assets — `ontime-macOS-<arch>.zip`, `ontime-win64.exe`, `ontime-linux.AppImage` — so those names must not change. Only CI builds (signed) can update; the macOS swap refuses a bundle that fails `codesign --verify`.

**Branching workflow:** active development happens on **`beta-releases`** (cut `-beta.N` tags from there for test builds). `master` is the stable line — merge `beta-releases` into it (or PR) only once a beta is proven, then cut a clean tag from `master` to promote to stable. A tag push triggers the build from whichever branch it points at; build.yml builds desktop binaries on any tag.

Note: only `build.yml` (desktop binaries + GitHub Release) actually ships anything today. `build_cli.yml` (npm) and `build_docker.yml` (Docker) run on every tag push, but each starts with a `check_secrets` job and skips publishing unless its secrets are set: `NPM_TOKEN` for npm, `DOCKERHUB_USERNAME` + `DOCKERHUB_TOKEN` for Docker. None of these are set on `lifenz-prod/ontime`, so both runs end green having published nothing. Add those repo secrets to turn on CLI/Docker publishing.

## Working conventions

- **Worktrees for parallel branches; the main repo stays the serving checkout.** `/Volumes/ALANS T7/Coding/ontime` is where the running app is served from, so leave it on whatever branch is live. To work on another branch at the same time, add a worktree:
  ```bash
  git worktree add "/Volumes/ALANS T7/Coding/ontime-wt/<branch>" <branch>
  ```
  Note that two sessions sharing one checkout share its branch — a checkout in one silently moves the ground under the other. Four things to get right:
  - **Keep worktrees outside the repo.** Worktrees under `.claude/worktrees/` were once committed as gitlinks, which made a bare `git status` walk two full checkouts and their `node_modules` and take minutes (see 13ee4579). A sibling `ontime-wt/` avoids this.
  - **Stay on the T7 volume.** pnpm's store is at `/Volumes/ALANS T7/.pnpm-store/v3`; a worktree on another volume cannot hardlink from it and falls back to copying. On-volume, `pnpm i` in a fresh worktree takes seconds.
  - **Give each worktree its own data dir.** `getAppDataPath()` (`apps/server/src/setup/index.ts`) resolves to `~/Library/Application Support/Ontime` regardless of which checkout the server runs from, so two dev servers otherwise share one `projects/` database, `pco-rules.json` and Sheets credentials — and the second server persists its fallback port over the first's `serverPort`. Run each with its own: `ONTIME_DATA=<worktree>/.ontime-data pnpm dev`.
  - **Copy `.env` across.** It is gitignored, so a fresh worktree has none and the PCO connector silently lists nothing.
- Shared types belong in `packages/types`; shared pure logic in `packages/utils` — don't duplicate these in apps.
- Linting/formatting: ESLint + Prettier (`.eslintrc`, `.prettierrc`). Keep CI green: lint, typecheck, and tests across workspaces.
- License: AGPL-3.0-only.
