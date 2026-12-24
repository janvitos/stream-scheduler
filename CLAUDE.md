# CLAUDE.md

## Commands

- `node setup.js`: first-time setup, creates `data/config.json` (the server exits without it)
- `npm start`: run the server
- `npm test`: Node test runner on `test/`

There is no build step, bundler or framework.

## Layout

- `server.js`: config, auth, REST API, scheduler, live updates (SSE)
- `src/`: relay engine (FFmpeg), auto-scheduler (ESPN games), M3U parser
- `public/`: single-page app in plain HTML, CSS and JS
- `data/`: all state, as JSON files; includes the password hash and session secret

## Things to know

- Not deployed anywhere right now; it will run on a Linux home server. The restart route in `server.js` still uses Windows commands (`cmd.exe`, `nssm`) and must be replaced before then. FFmpeg pushes to SRS over RTMP (`srsUrl`); viewers watch HLS over HTTPS through nginx (`srsWatchUrl`).
- FFmpeg arguments live in `spawnRelay()` in `src/relay-engine.js`. Keep `-re`: the sources arrive in bursts, and without it SRS produces irregular HLS segments and the player stalls.
- FFmpeg is spawned detached on purpose, so streams survive a service stop or crash. At startup, relays still running are killed and relaunched on purpose, to get a process handle that detects crashes.
- Replacing an occupied slot pauses after the kill so SRS can release the RTMP slot. Keep that pause.
- Logs default to `logs/` inside the app folder; `ffmpegLogPath` in the settings changes that.
