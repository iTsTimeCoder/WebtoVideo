# html2video

Build a scene as a web page (HTML/CSS/JS), then render it to MP4 at up to 4K or 8K.
A headless Chrome opens the page, jumps to each moment in time, takes a screenshot,
and pipes the frames to FFmpeg. You control everything; nothing depends on real time.

<video src="demo-4k.mp4" controls width="100%"></video>

## Setup
1. Install Node.js 18+ and FFmpeg (`ffmpeg -version` must work in a terminal).
2. `npm install`   (downloads Puppeteer and its own Chrome)

## Render
    node render.mjs scene.html out.mp4 --4k --duration 6          # 3840x2160, 30 fps
    node render.mjs scene.html out.mp4 --4k --fps 60 --duration 6 # smoother
    node render.mjs scene.html out.mp4 --codec h265 --4k          # smaller files
    node render.mjs scene.html out.mov --codec prores --4k        # for video editors
    node render.mjs scene.html out.mp4 --audio music.mp3 --4k     # add sound
    node render.mjs scene.html preview.png --still 3.2 --4k       # one frame, fast check

Run `node render.mjs --help` for every option. Always check a still before a long render.

## How to write a scene
- The page is a fixed-size canvas (default 1920x1080). `--4k` renders it at 2x density,
  so text and CSS shapes become truly sharp instead of upscaled.
- **CSS animations and Web Animations are seeked automatically.** Use `animation-delay`
  and `animation-fill-mode: both` to place things on the timeline.
- **For JavaScript or canvas drawing**, define `window.seek = (t) => { ... }` where `t` is
  seconds, and draw the whole state as a pure function of `t`.
  Do not use `Date.now()`, `setTimeout`, or `Math.random()` for animation; use `t` and a seeded generator.
- Size canvases with `window.devicePixelRatio` (see `scene.html`), or they look blurry in 4K.
- Wait-free assets only: local images, fonts, and files. Embedded `<video>` elements
  are not frame-accurate and are not supported.

## Quality notes
- Frames are lossless PNG; the only loss happens in the final encode.
- Default H.264 uses CRF 16 and slow preset (visually near-lossless). Lower `--crf` = bigger and better.
- Colors are tagged BT.709, so what you see in the browser matches the video player.
- Cost: roughly 0.5 to 1.5 seconds per 4K frame on a normal PC (60 fps doubles the frame count).
- `--format jpeg` is faster but adds a little loss. Keep `png` for the final render.
