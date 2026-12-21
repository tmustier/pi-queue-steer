# Contributor guidance

## Commands

- Install dependencies: `npm install`
- Type-check: `npm run check`
- Test: `npm test`
- Full verification: `npm run ci`

## Invariants

- Use Pi's public extension APIs; do not patch Pi core.
- Keep queue state and edit drafts session-local and out of the transcript.
- Preserve FIFO order, stable item IDs, image attachments, and failed-dispatch restoration.
- Preserve configured Pi keybindings by matching action IDs rather than hard-coded escape sequences.
- Compose with previously installed custom editors and retain their input behavior.
- Treat row edits as snapshots: save in place; Escape rolls back the entire editing session, including removal marks and lane toggles.
- Row saves never change delivery lanes implicitly; only the explicit lane toggle re-lanes a row, to the destination tail, on save.
- Dispatch pauses only when the oldest row has an unsaved edit.

Keep tests close to these invariants and visually verify TUI changes in a real Pi session.

## Releasing

Releases publish from GitHub Actions through npm trusted publishing, with provenance.
No npm token is involved, and npm refuses tokens for this package.

1. Merge a pull request to `main` that bumps `version` in `package.json` (and
   `package-lock.json` when present) and dates the `CHANGELOG.md` entry.
2. Tag that commit `vX.Y.Z` and push the tag.

[`publish.yml`](./.github/workflows/publish.yml) checks that the tag matches
`package.json`, is on `main` and is not yet published, runs the checks, then
publishes in the `npm` environment.
