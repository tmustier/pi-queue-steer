# Changelog

## 0.2.5 - 2026-12-22

### Added

- Report queued and edited rows on `pi.events`, and let another extension show a note under a row. The note folds to one line after 30 seconds and opens again while the row is selected.

## 0.2.4 - 2026-12-21

Includes 0.2.3, which was tagged but never published to npm.

### Fixed

- Keep each editable queue row's original sender, and report it when the message is delivered.

### Changed

- Simplify dispatch around Pi's fire-and-forget message handoff: one preparation and delivery path, without recovery branches for synchronous send failures that Pi's public API cannot produce. Prompt and Skill expansion failures still restore and pause the batch.
- Remove unused queue methods and unreachable guards, with their mock-only tests.
- Releases publish from GitHub Actions through npm trusted publishing, with provenance.

## 0.2.3 - 2026-12-14

### Fixed

- Capture steering and follow-ups that other extensions send with `pi.sendUserMessage` while the agent works, instead of letting them bypass the visible queue into Pi's native one.

## 0.2.2 - 2026-10-01

### Fixed

- Keep Pi's working, compaction and retry spinners in the editor border instead of above the input when queue-steer installs the editor ([#11](https://github.com/tmustier/pi-queue-steer/pull/11) by [@VinhLe1410](https://github.com/VinhLe1410)).
- Keep the embedded spinner visible below the queue while a queued row is edited inline.

## 0.2.1 - 2026-10-01

### Fixed

- Deliver steering at the next turn after automatic compaction, even when the agent continues making tool calls.
- Release compaction holds on success, failure and cancellation while preserving native post-compaction input ordering.

### Changed

- Replace native-input booleans with explicit pending and running states, and share one compaction completion path.
- Inline single-use dispatch helpers and remove unreachable synchronous compaction recovery.
- Test success, failure and cancellation through real Pi sessions and tools instead of fabricated lifecycle events.
- Publish the package on npm as `@tmustier/pi-queue-steer`.

## 0.2.0 - 2026-08-09

### Added

- Add independent steering and follow-up lanes in one delivery-ordered timeline, with stacked blue and yellow boxes and a compact looping demo.
- Add multi-row inline editing with visual navigation, stable row IDs, snapshot rollback, empty-row removal, image-only row support, safe head pinning and composer-draft restoration.
- Add `Option+X` removal marks and `Option+T` lane toggles, including destination previews and explicit save semantics.
- Add FIFO command rows for text-only `/compact [instructions]` and `/reload`; image-bearing matches remain normal messages so attachments are preserved.
- Expand queued prompt templates and Agent Skills at delivery, including arguments, images and non-shadowing short aliases such as `/bro`; unsupported extension commands pause for editing or removal.

### Changed

- Preserve Pi's native steering and continuation timing, independent `one-at-a-time` and `all` modes, normal transcript entries and explicit pause/resume after aborts.
- Coordinate command rows with manual and automatic compaction, retries and Pi-native post-compaction input. Native queued input can run before extension-owned command rows after compaction completes.
- Queue busy `/reload` submissions rather than surfacing Pi's wait warning, and hold `/reload` until direct or automatic compaction settles.
- Preserve committed row IDs, lanes, attachments and pause state across direct and repeated `/reload` runtime swaps, including rows added after reload scheduling. Unsaved edit drafts do not cross reload.
- Keep queue ownership TUI-only so RPC, JSON and print-mode input remain unchanged.
- Keep Pi package ranges unpinned so compatibility validation follows current Pi releases.

### Fixed

- Hold follow-ups while Pi decides whether errors, length stops or context overflows require retry or automatic compaction.
- Restore and pause `/compact` when compaction cannot start, restore expansion failures without reordering and restore only the unsent all-mode tail after a synchronous partial handoff failure.
- Rebind editor guards across runtime reloads, capture command rows while slash autocomplete is visible and normalize native-input classification so hidden or whitespace input cannot strand queued rows.

### Validation

- Add 81 automated tests plus a reproducible real-TUI evidence harness for manual and overflow compaction, abort recovery, native ordering, repeated reloads, resource expansion and all-mode delivery.

## 0.1.0 — 2026-07-16

- Add a visible, session-local FIFO for queued Pi follow-ups.
- Add inline row editing with stable queue positions and rollback on Escape.
- Preserve image attachments, editor integrations, and failed dispatches.
- Compose with existing Pi custom editors while removing nested editor chrome from the active row.
