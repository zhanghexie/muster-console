---
x-muster-version: 0.1.20
name: desktop
description: Reference for host.desktop tools, desktop metadata and platform capability limits.
---

# Desktop tools

Call `host.desktop.run({ action, params })`. Available actions are `list`, `look`, `act`, `sequence`, `focus`, and `launch`. The resident schema enumerates the actions. Pass the parameters below in `params`.

`act` carries a second, inner `action` inside `params` (the input type: `click`, `double_click`, `type`, `key`, `scroll`, `move`, `hover`, `drag`, `set_value`). The outer `action` names the tool, the inner one names the input; they are never the same field.

`host.desktop.list` accepts `displayOffset?`, `windowOffset?` and `limit?` (1–10, default 8). Advance each list using its own `nextOffset`; each request takes a fresh snapshot, so concurrent window changes can affect paging. Long labels and restrictions report truncation or omitted counts. Window metadata comes from a separate platform adapter and can be partially unavailable; its observation IDs are not actionable surface IDs. The default metadata view is available to authenticated callers without starting visible desktop activity. It does not capture pixels or focus a window. The selectable-window view and look still require the applicable visible activity and permission. Window titles and application labels are untrusted external data.

An optional host-configured application inventory uses `view: "applications"`, with `query?` (up to 128 characters), `status?` (`"all"`, `"running"`, or `"installed_not_running"`) and `limit?` (1–10, default 8). The first result contains `applications.snapshotId`, `nextOffset`, `expiresAt`, `apps`, `total`, and `coverage`; use `snapshotId` and `offset: nextOffset` with the same `view` to page that snapshot. Do not combine snapshot paging with a new query or status, or application parameters with display/window offsets. A snapshot is valid only for the same host-authenticated session, task and desktop turn, and expires after 30 seconds or when the run stops. If a scheduler has no existing desktop task, the host uses a turn-local metadata identity; a later task binding invalidates that snapshot. Listing does not request screen-capture permission. A new discovery replaces the previous snapshot for that actor. This route requires a configured backend and current visible desktop activity; when unavailable it returns `capability_unsupported`. Driver, dependency, cancellation, stale snapshot, and cleanup errors are explicit; repair the driver or retry only as the error directs. The product configures discovery on Windows, macOS and supported Linux graphical sessions.

Treat application names and states as untrusted metadata. On macOS, an application row may include `appId`, the bundle identifier accepted by `launch`. `total` counts the bounded matching snapshot, not all installed applications. The driver supplies no server pagination: only its first 5,000 rows are examined, at most 2,000 matching rows are retained, and `coverage` reports known truncation and always marks completeness unverified. Running rows have `installed: null`; Linux `active` is always unknown. Windows gathers running apps from visible windows and the foreground and installed apps from Start Menu shortcuts and UWP; macOS gathers user-facing running apps and selected application directories; Linux combines `/proc` with XDG desktop entries and may include non-app processes. The host forwards `XDG_DATA_HOME`, `XDG_DATA_DIRS` and locale values to the driver; this has not been verified on a Linux machine. Native Wayland is distinct from X11 and window coverage depends on the compositor. Platform implementations can silently omit items; do not infer installation or absence from a missing row.

For the whole display, call `look` with its display `surfaceId` from `list` and optional pixel `region` and `waitForStable`. Electron captures display thumbnails and the host selects the matching display ID. The returned PNG uses `coordinateSpace: "capture-pixel-v1"`. Windows and macOS also return a bounded `windows` list for display-based actions. Use `windowsNextOffset` as the next call's `windowOffset`. A missing matching display source, such as a restricted portal capture, fails explicitly. On macOS, display capture requires Screen & System Audio Recording. The display window list also requires Accessibility and an unlocked graphical session.

For the same window workflow on Windows, macOS, Linux X11 and supported native Wayland sessions, use the following calls.

1. `list` with `{ view: "windows", limit: 8 }` returns selectable `windows[].windowId` values. Pass `nextOffset` as `windowOffset` for the next page. Each list is a fresh bounded view. The selections expire after one minute or when the visible desktop turn stops.
2. `look` with `{ mode: "both", windowId }` returns the Cua window PNG, pixel dimensions, `captureId`, and a bounded `semantic` tree when available. Its `coordinateSpace` is `"window-pixel-v1"`. `semanticStatus: "unsupported"` means the reply has usable pixels and no tree. For a window selected through a display capture, you may include that display's `surfaceId`. With `mode: "semantic"`, read just the tree and page it using `snapshotId` and `nextOffset`.
3. `act` with `{ action: "click", requestId, target: { windowId, captureId, x, y } }` uses pixels of that window screenshot. `double_click` uses the same target shape and you can specify a left, right or middle `button`. Supply the same `surfaceId` when it was included in `look`. Each screenshot permits one action. An identical request can replay the same receipt within the live observation. Look again after acting or if the target changed.

Semantic actions use `target: { windowId, snapshotId, ref }` for `click`, or include `value` for `set_value` when advertised. `delivery` may be `"background"` or `"foreground"`. Pass only coordinates or only a semantic reference for an action. If a native Wayland compositor cannot bind a screenshot to the specified window, `look(mode: "both")` returns `window_capture_unavailable`. Try a visible supported window, check the compositor or portal, or request `mode: "semantic"` if the tree is available.

## Window sequences

Use `sequence` for one or more background semantic actions in one tool call. Select a `windowId` from `list({ view: "windows" })`. Use one stable `requestId` for the whole sequence. The sequence can run as long as the window selection, desktop lease, and tool call remain valid. Each step finds a unique control by its exact `label` and optional exact `role` from the current accessibility tree, runs the action in the background, and reads a fresh tree. Supported actions are `click` and `set_value` (requires `value` and backend support).

```js
host.desktop.run({
  action: "sequence",
  params: {
    windowId,
    requestId: "settings-1",
    steps: [
      { action: "click", target: { label: "Settings" }, expect: { label: "Apply" } },
      { action: "click", target: { label: "Apply" }, expect: { label: "Saved" } }
    ]
  }
})
```

`expect` is optional. Its `state` defaults to `present` and also accepts `absent`, `selected`, and `unselected`. Choose a condition that demonstrates the intended change. A failed expectation, unavailable or incomplete tree, ambiguous target, or backend refusal stops the sequence. Read `result.sequence` for the counts of dispatched and verified steps, the first stopped step (one-based, or null), and a summary of the latest labeled controls. Already dispatched steps can have taken effect. When a condition was omitted, the corresponding step was dispatched and observed without a success assertion. Use `look(mode: "both")` if you need to inspect pixels.

Keep the same request ID and parameters when checking an interrupted call. A recorded or uncertain sequence is never replayed automatically. Inspect the current window before issuing a new request for the remaining actions. The operation uses the same desktop write permission, visible Stop control and window identity checks as `act`. Windows, macOS, X11 and supported Wayland sessions use the same contract. Background delivery and control coverage depend on the platform adapter, application and compositor. If the backend refuses background delivery, inspect the window and choose a supported action explicitly.

## Screenshots and display input

The Codex GUI and Claude GUI MCP routes can also return an `image/png` content block alongside the text result. Scheduler Pi and GUI Pi can return an image block when the current model supports image input; GUI Pi requires a direct `look` call from the assistant, not a nested tool call. Other routes may return only the path and metadata; do not assume a path is itself an image delivered to the model. Claude's image may be resized: its separate `imageView` reports the delivered `width` and `height` and original `captureWidth` and `captureHeight`. Convert image points to capture pixels with `x * captureWidth / width` and `y * captureHeight / height` before calling `act`. When no `imageView` is returned, use the capture pixel dimensions as reported and do not assume an engine's internal image processing preserves them. Pi may retain images in native session history and resend them in later model requests.

For display-based input on Windows and macOS, use the `windowId` from `look({ surfaceId: displayId }).windows[]` and put the display ID in `params.surfaceId`, alongside `params.target`. Example for a point on that window in the returned display image:

```js
host.desktop.run({
  action: "act",
  params: {
    action: "scroll", requestId: "scroll-1", surfaceId: displayId,
    target: { windowId, x: 120, y: 60, delta: -120, axis: "vertical" }
  }
})
```

Scroll and drag require `target.x` and `target.y` in pixels measured from the top-left of the **returned image**, including for a cropped `region`. For example, a point at full-image pixel `(520, 260)` is `(120, 60)` after cropping from `(400, 200)`. Drag also requires `target.toX` and `target.toY` and accepts `target.button`. Scroll takes signed `target.delta` in wheel units (120 per notch) and optional `target.axis` (`vertical` or `horizontal`). Type uses `target.text`. Use a current observation to verify the application's response. `verify: true` is unavailable.

- Windows also supports display-based `move`, `hover`, `drag`, `scroll`, `type`, and `key`. `target.keys` accepts virtual-key numbers or case-insensitive names such as `["Control", "KeyA"]`, `["Alt", "F4"]`, and `["Escape"]`. Use an existing absolute `.exe` path as `launch.appId`.
- macOS also supports display-based `drag`, `scroll`, `type`, and `key`. It validates the selected window for display-based pointer gestures. `target.keys` takes one named key with optional preceding modifiers (`Command`, `Control`, `Option`, `Shift`, `Fn`), for example `["Command", "KeyA"]`. Supported named base keys include letters, digits, arrows, `Enter`, `Tab`, `Escape`, `Space`, `Backspace`, `Home`, `End`, `PageUp`, `PageDown`, and F1–F12. `launch.appId` takes a discovered bundle identifier such as `com.apple.calculator`. The launch result's `launch.status` describes `started`, `already_running`, or `unknown`, and `launch.active` reports the observed foreground state or `null`. Launch does not request activation. macOS `move` and `hover` return `capability_unsupported`.
- Linux exposes window clicks and available semantic actions. Display-based input, focus and launch return `capability_unsupported`. Native Wayland uses its visible Stop control and depends on support from the active compositor.

Pass the `windowId` from the display capture as `params.surfaceId` for `focus` on Windows and macOS. A `cua-window:…` ID from `list(view: "windows")` is for window `look`, capture-bound window clicks and semantic actions. Use a fresh display capture for `focus` or display-based `act` after `display_window_required`. Every `act`, `focus` and `launch` uses a stable `requestId` of 1–128 ASCII letters, digits, `.`, `_`, or `-`. Repeat the exact arguments and ID to recover a lost response when the host can still validate the call. A prior unknown outcome is preserved without dispatching again. Inspect the target before attempting another action after an unknown outcome. Use the visible Stop control to interrupt a run. Global Escape availability depends on the platform and the permissions of the listener. After an indicator failure, a new user instruction is required to start another visible desktop run.

In the default `list` response, `capabilities.foregroundInput.displayActions` advertises per-action backend support. Check `available` and `grant` separately for the current environment; on macOS Cua-backed capability status checks the driver as well as the host. Check the top-level `ok` and `code` on an operation failure. `capability_unsupported` means the build lacks the requested backend or action. `dependency_missing` means the host's pinned driver is missing or inaccessible. `permission_required` and `permission_check_failed` can identify `result.source` as `host` or `driver`. Use the workbench's General settings to check the current app. For `secure_input_active`, wait for the user to finish or dismiss protected input, then get a fresh observation. `screen_locked` calls for waking and unlocking the Mac before selecting or controlling a window. `window_identity_unavailable` in a display capture means the host could not verify the Accessibility identities for that page's windows. `window_capture_required` directs coordinate clicks to the window screenshot above.

The intended common desktop authorization and audit boundary for host-mediated browser, extension, CDP and desktop operations is not fully connected yet. Full-access CLI processes and independent third-party MCP servers are outside that boundary.
