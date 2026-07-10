# Changelog

All notable changes to this project will be documented in this file.

> **This is the exhibition fork.** `uniba/hyper-icc-kids2026-pigeon-link`,
> branch `kids2026`, published as `@circuitlab/pigeon-link-kids2026`. It exists
> because ICC Kids 2026「みかんの木」runs six screens unattended for five weeks
> (2026-07-25 – 08-30) and cannot wait on upstream review. Every delta below is
> meant to go back to `uniba/pigeon-link` after the run, with the exhibition as
> its evidence. Do not let this fork drift into a permanent home: the decision
> is `decision-2026-07-10-pigeon-fork` in
> `uniba/hyper-icc-kids2026-mikan-tree-prototype`.

## [0.3.0-kids2026.2] - 2026-07-10

### Added

- `package.json` and a committed `dist/mod.js` (one ESM file, `deno task dist`),
  so pnpm can install this fork as a git dependency:

  ```jsonc
  "@circuitlab/pigeon-link": "github:uniba/hyper-icc-kids2026-pigeon-link#<sha>"
  ```

  Canary's rollup has no TypeScript plugin — the JSR npm shim used to hand it
  compiled JS, and without a registry someone has to keep doing that. A
  committed artifact is boring and deterministic; a `prepare` build script would
  run a TS toolchain inside every `pnpm install`, including a deploy runner
  already tight enough on disk to need a free-space step. **If you edit any
  `.ts` here, re-run `deno task dist` and commit the result** — the bundle logs
  its version on construction, so a stale one identifies itself.

  Dropped when this goes back upstream; upstream publishes through JSR.

## [0.3.0-kids2026.1] - 2026-07-10

### Fixed

- A clean close made by the **peer** no longer keeps the client down. Pigeon
  Room sweeps every 30 s and closes any peer silent for 75 s with a bare
  `socket.close()`, which a browser delivers as `code: 1005, wasClean: true` —
  and `close`'s `if (e.wasClean) return` meant `scheduleReconnect()` was never
  called. `autoReconnect: true` did not help: the client had not given up, it
  had never tried. A venue screen is exactly the peer that goes quiet, and it
  must come back. Only the side that decided to leave (`intentionalClose`) knows
  a close is final. Upstream carries the opposite behaviour deliberately
  ([#7](https://github.com/uniba/pigeon-link/pull/7)) — correct for a
  short-lived tab, wrong for a screen left running for five weeks — so this
  should return upstream as an option rather than a reversal.

- Binary frames no longer take the malformed-message path. They were run through
  `JSON.parse`, which throws, so every one of them produced a
  `console.error("Pigeon: dropping malformed incoming message", err, e.data)` —
  with the frame itself as an argument, keeping it alive. A room carrying a
  depth-camera stream measured **141 dropped frames a second, each a 246 KB Blob
  handed to the console**, on a screen that only wanted the text messages.

### Added

- `addReceiveBinaryListener` / `removeReceiveBinaryListener`: subscribe to the
  binary frames Pigeon Room sends on the same socket as text ones. The frame is
  handed over as the `ArrayBuffer` it arrived as, for the application to decode.
  A `pigeon:receive-binary` event is also broadcast on `globalThis`, mirroring
  the bare `pigeon:receive` broadcast.

### Changed

- The socket's `binaryType` is now `"arraybuffer"` rather than the default
  `"blob"`, so a frame's header can be read in place instead of through an
  asynchronous `Blob` read. This is visible to anyone reading `pigeon.socket`
  directly.

## [0.3.0] - 2026-05-29

### Added

- `addReceiveMessageListener` / `removeReceiveMessageListener` /
  `addSendMessageListener` / `removeSendMessageListener`: removable listener
  APIs that follow the standard `addEventListener` pattern.
- Type-segmented event dispatching: messages are dispatched as
  `pigeon:receive:{...filter}` / `pigeon:send:{...filter}` events, so native
  EventAPI options (`once`, `signal`, etc.) work as expected when a string
  `type` filter is used.
- `"*"` literal as the first argument of the listener APIs to match every
  message (e.g.
  `pigeon.addReceiveMessageListener("*", handler, { once: true })`).
- `close()`: deliberately closes the socket and stops auto-reconnect while
  keeping the instance and its listeners intact, for an app-initiated disconnect
  where listeners should still observe the `disconnect` event.
- `reopen()`: re-opens the connection after a `close()`, reusing the same
  options and already-registered listeners. No-op while a socket is still `OPEN`
  or `CONNECTING`, so it cannot orphan a live socket. The counterpart to
  `close()`.
- `destroy()`: closes the socket and unregisters every listener this instance
  has added. Use it to release resources when the Pigeon will not be used again.
- `addConnectListener` / `removeConnectListener`: subscribe to a
  `pigeon:connect` event fired when the `init` handshake from the host
  completes.
- `addDisconnectListener` / `removeDisconnectListener`: subscribe to a
  `pigeon:disconnect` event fired when the underlying WebSocket closes (cleanly,
  mid-stream, or because the initial connection attempt failed). The handler
  receives `{ code, reason, wasClean }` extracted from the `CloseEvent`. This
  also gives callers a way to detect a failed initial connection, which
  previously had no observable signal.
- `DisconnectReason` type exported from `types.ts` for the disconnect handler
  payload.
- `autoReconnect` option on `PigeonOptions`: pass `true` (or `{ maxAttempts }`)
  to automatically re-open the WebSocket on an unclean close using exponential
  backoff (500ms doubling up to 30s). A clean close (this instance's `close()`,
  or a clean close initiated by the peer) does not reconnect. Listeners are
  preserved across reconnects. The attempt counter resets when the `init`
  handshake completes. `close()` and `destroy()` stop reconnect attempts.
- `AutoReconnectOptions` type exported from `types.ts`.

### Fixed

- Multiple `Pigeon` instances no longer cross-pollute each other's internal
  state. Previously internal handlers (the `init` handshake, the ping responder)
  listened on the global event target, so a message arriving on instance A would
  overwrite `B.id`. Internal handlers and `add*Listener` registrations now live
  on each instance's private `EventTarget`. Bare `pigeon:receive` /
  `pigeon:send` events are still dispatched on `globalThis` (so
  `window.addEventListener("pigeon:receive", ...)` keeps working as in v0.2.0);
  the new type-segmented form (`pigeon:receive:{...}`) is per-instance only. As
  a side effect, `add*Listener`-registered handlers are released when the
  instance is garbage-collected, fixing the latent leak from `onReceiveMessage`
  callers who discarded a `Pigeon` without calling `destroy()`.
- `isConnected` is now reset to `false` when the underlying WebSocket emits
  `close` or `error`. Previously it stayed `true` after the socket dropped.
- Malformed incoming messages (invalid JSON, or JSON that doesn't match the
  message schema) are now logged via `console.error` and dropped, instead of
  surfacing as an uncaught error from the WebSocket message callback.
- `send()` now throws a clear, Pigeon-specific error when the underlying socket
  is not in the `OPEN` state, instead of letting the lower-level
  `InvalidStateError` from `WebSocket.send` propagate.
- `{ once: true }` was previously consumed by the first received/sent message
  regardless of its `type`, because a single `pigeon:receive` / `pigeon:send`
  event was used with internal filtering. String `type` filters now subscribe to
  type-specific events directly, so `once` behaves as expected.

### Deprecated

- `onReceiveMessage(target, handler, options?)`: use `addReceiveMessageListener`
  instead. Will be removed in v1.0.0.
- `onSendMessage(target, handler, options?)`: use `addSendMessageListener`
  instead. Will be removed in v1.0.0.
- `{ type: "*" }` as a wildcard target: pass `"*"` directly as the first
  argument instead. The legacy form still works with a `console.warn` and will
  be removed in v1.0.0.

### Changed

- `addReceiveMessageListener` / `addSendMessageListener` with a `RegExp` `type`
  no longer accept the `options` argument (enforced at the type level). Use a
  `string` `type` if you need native EventAPI option support.

## [0.2.0] - 2025-08-20

- Initial published version.
