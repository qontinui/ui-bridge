# Release fragments

A feature PR does not set a package version. It adds one file here, a
**fragment**, saying which packages the change releases and at what level.
`scripts/release.mjs` turns every pending fragment into versions, co-release
floors, lockfile entries and `CHANGELOG.md` sections, all in one release PR.
Because no two PRs write the same line, concurrent feature PRs stop colliding
on a version number.

These files are read by `scripts/release.mjs`, not by `@changesets/cli`. The
file format is changesets-compatible, but that tool is not installed and does
not run here.

## Format

```markdown
---
'@qontinui/ui-bridge': minor
'@qontinui/ui-bridge-server': patch
---

Add `foo()` to the control API, and serve it from the server's `/foo` route.
```

- **Frontmatter**: one line per package, `"<name>": patch|minor|major` (single
  quotes or a bare name also parse). npm packages use their npm name
  (`@qontinui/ui-bridge`, `create-ui-bridge-wrapper`). The Python package uses
  `ui-bridge-python`.
  Only publishable packages may be named: a private workspace
  (`@qontinui/ui-bridge-extension`, the examples, `e2e`) or an unknown name
  fails, naming the file and line.
- **Empty frontmatter** (`---` then `---`) means "this change needs no
  release". The fragment is still consumed by the next release.
- **Body**: the changelog text. It becomes this package's entry under the new
  version in `packages/<dir>/CHANGELOG.md`, its opening paragraph followed by the
  12-character sha of the commit that added the fragment (on its own line first, when
  the body opens with a list, code fence, table, quote, rule, HTML block or `#` heading). A "Breaking in"
  note belongs here.
- **Name**: after the branch or topic, e.g. `.changeset/drag-modifiers.md`.
  The name must be unique, which is what keeps concurrent PRs from touching the
  same file. This `README.md` is never read as a fragment.

## Never write a future version number

A feature PR never writes a future version number anywhere: not into
`package.json`, not into the lockfile, not into prose, docs or code. The number
is decided at release time and nobody can know it earlier.

A runtime message that must name a floor reads it from the package's own
`package.json` at build time, through a tsup `define`, as
`packages/ui-bridge/tsup.config.ts` already does for `__SDK_VERSION__`:

```ts
define: {
  __SDK_VERSION__: JSON.stringify(pkg.version),
},
```

## What the release does

`npm run release:plan` prints, and `npm run release:apply` writes:

- each released package's next version: its current version raised by the
  highest level any fragment names it at;
- **co-release floors**: when a package and one of its in-repo
  `dependencies` / `peerDependencies` / `optionalDependencies` are released
  together, the dependent's range becomes `>=<new version> <<next major>>`
  (the next major of a 0.x version is 1);
- **out-of-range dependents**: a published dependent whose range would exclude
  a dependency's new version joins the release with its range rewritten, at a
  patch through `dependencies` / `optionalDependencies` and at its breaking
  level (minor on 0.x, major from 1.0) through `peerDependencies`. A raised
  peer floor in a co-release lifts the dependent to that breaking level too;
- the same range rewrite, with no version bump, in `devDependencies` and in
  private workspaces, wherever a range excludes the new version;
- the lockfile's workspace entries, `CHANGELOG.md`, and the deletion of the
  consumed fragments.

Commit the result as `chore(release): <name>@<version>, …` and land it. After
it lands, `npm run release:tag` tags each version at the landed release commit,
in dependency order, and reads each one back from the registry. Several pending
versions of one npm package go out one at a time, each once npm answers the one
before it, because every publish moves npm's `latest`. When npm does not answer
in time, the run stops there for that package (exit 5). Check that version's
`publish.yml` run before you rerun: the rerun waits once more, then pushes the
next version anyway. The run fails (exit 7) when `latest` ends below the highest
version it pushed. A package npm has never held is reported as
`first-publish-pending` and left untagged until it has been bootstrapped
(`publish.yml`'s `first-publish` job).

**Tag a landed release before you change what `release:apply` writes.**
`release:tag` re-runs the current script's apply on the release commit's parent
and refuses the commit when the result differs. A change to the changelog
format, for example, that lands while a release is still untagged makes
`release:tag` on current main refuse that version. To recover, land a fragment
naming each refused package, then cut a new release and tag it.

## What CI checks

`npm run release:check` (CI's `Release fragments and version cells` step)
refuses a PR that writes a version cell, unless it is one commit equal to
`release:apply` run on its own parent. It also refuses a PR that changes a
published package's non-test files under `packages/<dir>/` when no fragment it
adds names that package (test files, including the Python package's `tests/`,
need none). A fragment with an empty frontmatter satisfies it for a change
that needs no release. Only a release commit may delete a pending fragment.
