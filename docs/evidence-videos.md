---
title: How evidence videos and screenshots are made
summary: The videos and screenshots attached to Cello pages come from real test runs against a real Cello server, recorded by Playwright and converted with ffmpeg, then published with cello doc publish.
---

## The short version

The videos and screenshots attached to Cello's pages aren't screen recordings of someone's desktop. They come from **automated end-to-end tests**: a headless browser (or the desktop app) drives the real Cello against a real server with a throwaway data folder, and records what it sees. The tests run in a **throwaway Linux container** (Docker, through OrbStack), so nothing opens a window on the human's Mac. ffmpeg turns the recording into an MP4 that plays everywhere. A page that links it goes up with `cello doc publish`, and a screenshot can go on a comment with `cello task comment --attach`.

```mermaid
flowchart TD
    A["① A test drives Cello in a Docker container<br/>Playwright: browser or desktop app (Xvfb)<br/>real server, temp data folder, its own ports"] --> B["② The page draws a cursor, click ripples and captions<br/>so the video shows what happens"]
    B --> C["③ Playwright records the run<br/>WebM, 1440×900"]
    C --> D["④ ffmpeg converts it to MP4<br/>H.264, plays on phones"]
    D --> E["⑤ A page links it<br/>cello doc publish evidence.md --task CEL-12"]
    E --> F["⑥ The server copies it into ~/.cello/assets<br/>and grabs a poster frame with ffmpeg"]
    F --> G(["⑦ It plays in the page<br/>in the side panel next to the board"])
```

## Tools

| Tool | Version | What it does here |
| --- | --- | --- |
| Playwright (`@playwright/test`) | 1.65.1 | Drives the browser and the desktop app, records video, takes screenshots |
| Chromium headless shell | from Playwright | The browser the web tests run in, with no window on screen |
| Electron + Playwright `_electron` | Electron 44 | Launches and drives the desktop app in its own tests |
| ffmpeg | 8.1.2 | Converts recordings to MP4, burns in captions for desktop videos, grabs poster frames |
| Bun | 1.4.4 | Runs the test servers, the build and the `cello` CLI |
| Docker (OrbStack) | `docker/test.Dockerfile` | The container the tests run in: Playwright's Ubuntu image for 1.65.1, plus Bun, ffmpeg, Xvfb and the Inter font |
| Xvfb | from Ubuntu | A virtual screen for the desktop app inside the container |
| `cello` CLI | this repo | `cello doc publish` uploads the files a page links; `cello task comment --attach` adds screenshots to a comment |

Every run (`bun run test:docker`, `test:docker:e2e`, `test:docker:desktop`) writes to its own folder, `test-results/docker/<time>-<label>-<pid>/`, and `test-results/docker/latest` points at the newest:

```
test-results/docker/latest/
  summary.txt            what ran, what passed, how long it took
  logs/<step>.log        each step's full output
  web/videos/            web e2e videos (MP4) and the screenshots the tests take (PNG)
  web/playwright/        Playwright's output (error context of failed tests)
  desktop/videos/*.mp4   desktop app videos
  desktop/screenshots/   desktop app screenshots
```

## 1. Web end-to-end videos

- **Where:** `e2e/*.spec.ts`, settings in `playwright.config.ts`.
- **Setup per run:** Playwright starts a real Cello server (`apps/server`) with a temporary data folder, plus `vite preview` serving the built web app. Each run uses its own ports (`CELLO_E2E_SERVER_PORT`, `CELLO_WEB_PORT`), so it never touches your board on 4747.
- **Recording:** every test is recorded (`video: { mode: "on", size: 1440×900 }`), as a WebM per browser tab.
- **What makes it readable:** `e2e/fixtures.ts` injects a small overlay into every page:
  - a pointer that follows the mouse (headless browsers draw no cursor), also over iframes such as the viewer's framed pages. It's Cello's teardrop agent (ink, orange eyes) with its tip on the mouse, and it squashes on a click; it comes from `apps/web/src/lib/agentMark.ts`, like the board's agent cursors
  - a ripple on every click, inside iframes too
  - a caption box at the bottom; tests call `caption(page, "Open it")` before each step. It stays through a reload.
  - `captionWithUrl(page, "Reload: the panel stays open")` adds the page's URL under the caption, kept up to date as the app navigates
  - footage that gets a narration instead turns the caption box off with `test.use({ captions: false })`; the cursor and ripples stay, and `caption()` and `hold()` still hold each beat with `CELLO_E2E_REVIEW=1`
- **Size:** a test that shrinks the viewport (a phone width, a short window) gets its MP4 cropped to the page in teardown, so there's no grey padding around it. A test that changes size midway keeps the largest size it used. A spec can also record at another size, 1920×1080 say (`test.use({ viewport, video: { mode: "on", size } })`); the crop then compares against that size, not the default 1440×900.
- **After the run:** `e2e/teardown.ts` converts each WebM to MP4 with ffmpeg (`-c:v libx264 -pix_fmt yuv420p -movflags +faststart -an`) into `e2e/videos/`, and deletes the temporary data folder.

### Slow videos: `CELLO_E2E_REVIEW=1`

At normal speed each state is on screen for a fraction of a second, too fast to follow. Record the videos you attach with `CELLO_E2E_REVIEW=1`:

```bash
CELLO_E2E_REVIEW=1 bun run test:docker:e2e -- e2e/board.spec.ts
# → test-results/docker/latest/web/videos/<test name>.mp4
```

- It slows every browser action by 400 ms (`CELLO_E2E_SLOWMO` still sets it alone when given) and holds each state about 1.5 s: the previous step's result before a new caption, the new caption before its step, the page before and after each `page.reload()`, and the final state.
- It's a recording aid. Without it nothing waits, and the tests never rely on the holds, so the no-sleeps rule still holds for them.
- What each step needs to read well in the video:
  - **a caption** before it, saying what happens and what to look for ("Drag the card to Done: it moves in tab 2 too")
  - **a hold**, which `CELLO_E2E_REVIEW=1` adds after each caption; split a long step into captioned steps so each result gets its own
  - **the URL** when the step is about it (`?open=` surviving a reload, a redirect): use `captionWithUrl`
  - **a reload caption** of its own before `page.reload()` ("Reload: the width stays"), so the reloaded state is labelled

- The container has its own network, so the default ports (server 4791, web 5199) are its own and never meet the Mac's.
- These tests open no window, so `bun run test:e2e:local` can run them on the Mac too (headless Chromium, videos in `e2e/videos/`) when Docker isn't an option. Use free ports there: `CELLO_WEB_PORT=5491 CELLO_E2E_SERVER_PORT=4791`.

## 2. Desktop app videos

- **Where:** `apps/desktop/e2e/desktop.spec.ts`, recorder in `apps/desktop/e2e/recorder.ts`.
- **Why a custom recorder:** the app window is three web views side by side (the board, the panel's toolbar, the panel's page), and Playwright records one page at a time. The recorder captures each visible view, puts them together into one frame of the whole window, and saves JPEG frames with timestamps.
- **Encoding:** ffmpeg joins the frames into an MP4 and burns the step captions into the picture.
- **Limits:** no cursor or click ripples in these videos, and the screen itself is never recorded, so other windows can't leak in.
- **Only in Docker:** the app runs under Xvfb in the container, never on the Mac (its Playwright config refuses there). Keys use the platform's CommandOrControl, so the panel toggle is Ctrl+\ in these videos where the Mac uses ⌘\. In the container Electron also gets:
  - `--no-sandbox`, because the container runs as root, which Chromium's sandbox refuses
  - `--force-device-scale-factor=2`, so screenshots are 2× like a Retina Mac's (2880 px wide)
  - `--hide-scrollbars`, as headless Chromium does, since Linux would draw classic scrollbars in every frame
- **Pace:** each step's result is held for 1.2 s, so these videos are watchable as they are; `CELLO_E2E_REVIEW` and `CELLO_E2E_SLOWMO` only change the web tests.

```bash
bun run test:docker:desktop
# → test-results/docker/latest/desktop/videos/<test name>.mp4 and desktop/screenshots/*.png
```

## 3. Screenshots and demo recordings

- **Screenshots** come from Playwright's `page.screenshot`, usually at 2× scale, in both themes (`colorScheme: "dark" | "light"`). Before-and-after pairs are taken against your real board on 4747, **view only**: the script opens pages and clicks nothing that changes data.
- **Demo walkthroughs** (like "setting up the Cello project") are one-off Playwright scripts with the same cursor, ripple and caption overlay, recorded the same way and converted with the same ffmpeg command.

## 4. From a file to a page or comment

Link the files from a markdown page and publish it against the task:

```markdown
# Sidebar resize

![Dragging the edge](test-results/docker/latest/web/videos/sidebar.mp4)

![After, dark](shots/after-dark.png)
```

```bash
cello doc publish evidence.md --task CEL-12
cello task comment CEL-12 "The empty state" --attach shots/empty.png   # a screenshot on a comment
```

- `cello doc publish` uploads every file the page links; the server **copies** each one into `~/.cello/assets/` (up to 50 MB each; images, videos and text files only).
- For each video the server grabs a **poster frame** with ffmpeg, if ffmpeg is installed.
- A linked video plays inline in the page, in the side panel next to the board.
- The copy in `~/.cello/assets` is the one that's kept. The raw recordings in `test-results/docker/` (the last five runs of each mode) and in agents' worktrees are temporary.

## Rendered in Linux

Videos and screenshots from the container are drawn by Chromium on Linux, so they're close to the app on the Mac but not identical:

- **Fonts:** the board asks for Inter first, then the system font, but doesn't ship Inter as a web font. The Mac has no Inter installed, so the real app shows San Francisco. The image installs Inter, so container shots show Inter, a close match, instead of a Linux fallback like DejaVu Sans. Bundling Inter with the web app would make the two identical.
- **Other text:** pages with no font of their own (the desktop tests' local page) show DejaVu Sans, monospace is DejaVu Sans Mono instead of SF Mono or Menlo, and emoji are Noto Color Emoji instead of Apple's.
- **Glyph rendering:** FreeType draws the text, not Core Text, so weight and antialiasing differ slightly.
- **Scrollbars:** none, where the Mac shows overlay scrollbars while scrolling.
- **Keys:** Ctrl where the Mac has ⌘, in desktop videos and captions.

Checks that only macOS can do (the Dock icon, `cello://` through LaunchServices, the app menu) aren't in the e2e suite; `CELLO_ALLOW_LOCAL_DESKTOP=1` runs the desktop tests on the Mac for one, only when the human asks.

## Known limits

- **Headless runs:** frame rates are measured in a headless browser, not on a real display.
- **Short videos:** at full speed a test finishes in seconds; record the videos you attach with `CELLO_E2E_REVIEW=1`.
- **First frame:** some posters show a white frame because recording starts while the page is still loading.
- **Codecs:** Playwright's Chromium can't play H.264, so the one test that plays a video in the browser attaches a VP9 file; everything else is H.264.
- **Backups:** evidence lives in `~/.cello` on this Mac, and the daily backups copy it.
