# Releasing

1. Update `package.json` version and rename `## Unreleased` in `CHANGELOG.md`
   to that version with a date.
2. Run `npm run test:lint`, `npm run build`, `npm run test:unit` and
   `npm run test:smoke` (or let CI cover the last two).
3. Commit `release: X.Y.Z`, create the annotated tag `vX.Y.Z`, push `main` and
   the tag.
4. `.github/workflows/publish.yml` runs on the tag: it checks the tag against
   `package.json`, rebuilds, runs unit tests, publishes to npmjs.com with
   provenance, and mirrors `@zhanyao/dsh-code-view` to GitHub Packages.
5. **Check npm visibility.** Trusted publishing may route the release through
   npm **staged publishing**: the workflow exits successfully, but the version
   stays staged until a maintainer approves it with 2FA. The workflow now prints
   a warning with the approval link when that happens.
   - Web: open https://www.npmjs.com/package/@zhanyao666/dsh-code-view →
     **Staged publishes** → approve the pending version.
   - CLI (as the maintainer): `npm stage list` → `npm stage approve <stageId>`
     (asks for the 2FA code).
   Confirm with `npm view @zhanyao666/dsh-code-view version`.
6. Create the GitHub release for the tag (notes from `CHANGELOG.md`), then
   refresh the marketplace listings (dsh.so, dsh-plugin.org, dshhub, awesome-dsh).

A green publish workflow alone does not mean the version is installable; step 5
is the source of truth.