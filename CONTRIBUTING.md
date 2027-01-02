<!-- BEGIN License & DCO preamble — relicensed under MIT, and the CLA replaced by the DCO, 2026-10-17 -->

## License & DCO

**Outside pull requests are not accepted at present.** Every change to this repository comes from a branch of this repository, pushed by the maintainer or the maintainer's automation, and a pull request from a fork will not be merged. The terms and steps below are the ones that apply if outside contributions open.

This project is licensed under the **MIT License** (`MIT`). See [`LICENSE`](LICENSE) for the full text.

Contributions are accepted under the **[Developer Certificate of Origin (DCO) 1.1](https://developercertificate.org)** — there is no Contributor License Agreement to sign. Certify that you wrote (or otherwise have the right to submit) your contribution by adding a `Signed-off-by` trailer to every commit:

```bash
git commit -s -m "your message"
```

`-s` appends `Signed-off-by: Your Name <your@email>` from your `git config user.name` / `user.email`. Your contributions are licensed under the same MIT License as the project (inbound = outbound), and you retain copyright in them.

The remainder of this document covers contribution mechanics specific to this repository.

<!-- END License & DCO preamble -->

# Contributing to UI Bridge

Thank you for your interest in contributing to UI Bridge! This document provides guidelines and instructions for contributing.

## Code of Conduct

By participating in this project, you agree to maintain a respectful and inclusive environment for everyone.

## Getting Started

### Prerequisites

- Node.js 20.19+ or 22.12+
- npm 9 or later
- Python 3.10+ (for ui-bridge-python)

### Setting Up the Development Environment

1. **Fork and clone the repository**

   ```bash
   git clone https://github.com/YOUR_USERNAME/ui-bridge.git
   cd ui-bridge
   ```

2. **Install dependencies**

   ```bash
   npm install
   ```

3. **Build all packages**

   ```bash
   npm run build
   ```

4. **Run tests**

   ```bash
   npm run test
   ```

### Project Structure

```
ui-bridge/
├── packages/
│   ├── ui-bridge/           # Main React package
│   │   ├── src/
│   │   │   ├── core/        # Element identification, registry
│   │   │   ├── render-log/  # DOM observation
│   │   │   ├── control/     # Action execution
│   │   │   ├── debug/       # DevTools, inspector
│   │   │   └── react/       # Hooks and providers
│   │   └── package.json
│   │
│   ├── ui-bridge-server/    # Server adapters
│   │   ├── src/
│   │   │   ├── express.ts
│   │   │   ├── nextjs.ts
│   │   │   └── standalone.ts
│   │   └── package.json
│   │
│   └── ui-bridge-python/    # Python client
│       ├── src/ui_bridge/
│       └── pyproject.toml
│
├── examples/                # Example applications
├── docs-site/              # Documentation (Docusaurus)
└── package.json            # Root workspace config
```

## Development Workflow

### Making Changes

1. **Create a branch**

   ```bash
   git checkout -b feature/your-feature-name
   # or
   git checkout -b fix/issue-description
   ```

2. **Make your changes**

   Follow the coding standards outlined below.

3. **Test your changes**

   ```bash
   # Run all tests
   npm run test

   # Run specific package tests
   npm run test -w packages/ui-bridge

   # Run type checking
   npm run typecheck
   ```

4. **Commit your changes**

   Use clear, descriptive commit messages, and sign off every commit (`-s`, see License & DCO above):

   ```bash
   git commit -s -m "feat: add workflow pause/resume functionality"
   git commit -s -m "fix: resolve element state not updating on blur"
   git commit -s -m "docs: add Tauri integration guide"
   ```

   Commit message format:
   - `feat:` - New features
   - `fix:` - Bug fixes
   - `docs:` - Documentation changes
   - `refactor:` - Code refactoring
   - `test:` - Test additions/changes
   - `chore:` - Build/tooling changes

5. **Push and create a PR**

   ```bash
   git push origin your-branch-name
   ```

   Then create a pull request on GitHub.

### Coding Standards

#### TypeScript

- Use TypeScript strict mode
- Export types alongside implementations
- Prefer `interface` over `type` for object shapes
- Use meaningful variable and function names
- Add JSDoc comments for public APIs
- Put every `@example` body in a fenced block, with the fence opening on its own
  line under the tag — as below. `npm run docs:check-symbols` name-checks the
  imports inside those fences against the real `exports` maps and export
  surfaces, so an example that drifts from the code fails CI; an example the
  fence does not enclose is read by nothing, and the same check fails on that
  too rather than passing over it in silence.
  `npm run docs:check-members` then type-checks the examples, there and in the
  Markdown docs, and fails on a member that does not exist
  (`useUIBridge().renderLog`). An example may stay a fragment: a name it leaves
  out is taken from the same page or from our packages.

````typescript
/**
 * Registers a UI element for control via UI Bridge.
 *
 * @param options - Element registration options
 * @returns Element control handle with ref and state access
 *
 * @example
 * ```tsx
 * const button = useUIElement({
 *   id: 'submit-btn',
 *   type: 'button',
 *   label: 'Submit Form',
 * });
 * ```
 */
export function useUIElement(options: UseUIElementOptions): UseUIElementReturn {
  // Implementation
}
````

#### React

- Use functional components with hooks
- Memoize expensive computations with `useMemo`
- Use `useCallback` for stable function references
- Follow React naming conventions (`use*` for hooks)

#### Python

- Follow PEP 8 style guidelines
- Use type hints for all function signatures
- Use Pydantic for data validation
- Write docstrings for public functions

```python
def click(
    self,
    element_id: str,
    *,
    wait_visible: bool = True,
    timeout: int = 10000,
) -> ActionResponse:
    """
    Click an element by its UI Bridge ID.

    Args:
        element_id: The element's data-ui-id or registered ID
        wait_visible: Wait for element to be visible before clicking
        timeout: Maximum wait time in milliseconds

    Returns:
        ActionResponse with success status and element state

    Raises:
        ElementNotFoundError: If element doesn't exist
        TimeoutError: If wait_visible times out
    """
```

### Testing

- Write tests for new features
- Maintain existing test coverage
- Use descriptive test names

```typescript
describe('useUIElement', () => {
  it('should register element with provided id', () => {
    // Test implementation
  });

  it('should update state when element changes', () => {
    // Test implementation
  });
});
```

### Documentation

- Update documentation for user-facing changes
- Add JSDoc comments for new APIs
- Include code examples where helpful
- Update README if adding new features

## Pull Request Guidelines

### Before Submitting

- [ ] Tests pass locally
- [ ] Code follows project style
- [ ] Documentation is updated
- [ ] Commit messages are clear
- [ ] No unnecessary files included

### Adding or removing a route in `UI_BRIDGE_ROUTES`

`UI_BRIDGE_ROUTES` (`packages/ui-bridge/src/server/types.ts`) is the source of
truth for the UI Bridge HTTP contract, and `qontinui-runner` must expose every
entry. A route added here with no runner handler simply 404s against a live
runner — silently, because both repos' CI can be green while it is true.

The `Runner Contract` check gates that on your PR. Run it locally first:

```bash
npm run contract:runner            # finds ../qontinui-runner automatically
npm run contract:runner -- --runner /path/to/qontinui-runner
```

It prints which runner ref it compared against, and how that tree was resolved
(`resolved by:`) — a green from a stale local checkout is not a green against
the ref CI will use, so read those two lines. Locally `resolved by:` reports
`UNKNOWN`, because provenance only exists when CI's sibling resolver produced
it; in CI it names the pin, a declared adaptation PR, or a default-branch
fall-through, and the job asserts which of those it was expecting.

If it fails, there are three legitimate answers and the allow-list is only one
of them; the failure message spells out all three. In short: land the runner
handler and bump `.github/sibling-pins.conf` in this PR, or declare the runner
adaptation PR with a `coord:` dep-edge label so the check resolves that tree
instead of the pin, or — for genuinely intentional divergence — add a line to
`.github/peer-contract-baseline.conf` **with a reason**.

### Adding an entry point to a package: `exports`, `bin`, `main`

A package's manifest is its public API and the build's `entry` is what actually
produces the files it names — two lists, in two files, that nothing reconciles
on its own. A target no `entry` emits is not a build error and not a publish
error: `npm publish` ships the manifest either way, and the name then throws
`ERR_MODULE_NOT_FOUND` in every installed copy — or, for a `bin`, fails `npx`
on the first command a new user runs.

So a new entry point is **two edits**: the manifest field in `package.json`, and
the matching entry in that package's `tsup.config.ts`.
`npm run docs:check-symbols` fails if you make only the first, and names both
files plus the field it is complaining about.

Every field that names a built file is read, not just `exports`:

| field                     | what a missing target breaks                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| `exports`                 | `import '<pkg>/<subpath>'` in an installed copy                                               |
| `bin`                     | `npx <pkg>` / the installed command                                                           |
| `main`, `module`, `types` | node10 resolvers, bundlers predating `exports`, and TypeScript under `moduleResolution: node` |
| `unpkg`, `jsdelivr`       | the CDN URL the README hands a reader                                                         |

A `types` target is asked one question further, because a declared entry does
not guarantee a declaration: an entry in a `dts: false` tsup block emits the
JavaScript and no `.d.ts`, so it satisfies the rule above while a TypeScript
consumer still gets `TS2307` in every installed copy. If your package's
`build` script runs a `tsc` pass, `dts: false` says nothing about the
published `.d.ts` and the check skips it rather than guessing.

That gate is also the reason the mistake is worth spelling out: it resolves
every published target back to `src` — which is exactly where an unbuilt target
still looks healthy — so before this check an `@example` importing one was
reported as _verified_. `@qontinui/ui-bridge` shipped `"./discovery"` in
precisely that state.

### Adding a picture or changing a colour: docs site and extension

`docs-site` and `packages/ui-bridge-extension` each have a `design/` folder:

- `design/assets.json` lists the app's pictures, videos and fonts.
- `design/language.dtcg.json` holds the named colours and typefaces, and some sizes.

CI fails when a picture is not listed, or when a file generated from `design/`
is out of date. Install the tool once, from the repository root. All commands
below run from there too:

```bash
npm ci --prefix design/kit
```

**A new picture, or a new version of one**

1. Put the file in the app's media folder, in `brand/`, `icons/`, `images/`,
   `video/` or `fonts/`. A new version replaces the file at the same path.

   | app       | media folder                              |
   | --------- | ----------------------------------------- |
   | docs site | `docs-site/static/media/`                 |
   | extension | `packages/ui-bridge-extension/src/media/` |

   The extension's own icons are the exception: they stay in
   `packages/ui-bridge-extension/src/icons/`, where `manifest.json` names them.
   `build.mjs` packs only those, so a picture in `src/media/` also needs a line
   in its `copyStatic()`.

2. Describe the file in the app's `design/assets.json`. A new file gets an entry
   in `files` (an extension icon: in `framework_placed`, with `required_by`).
   After replacing a picture, correct its entry too. `origin`, `licence` and
   `ai_generated` must be true of this file, and CI refuses a new file while one
   of them is not known. The path starts at the app's folder:

   ```json
   {
     "path": "static/media/images/registry.png",
     "category": "images",
     "title": "Element registry",
     "used_for": "Shows the registry in the getting started guide.",
     "alt": "A list of registered elements",
     "origin": "created",
     "licence": "own",
     "ai_generated": false
   }
   ```

3. Run these in order. The tool reads only files git knows, so `git add` comes
   first. `sync` fills in the hash and the size. For the docs site:

   ```bash
   git add docs-site/static/media
   design/kit/node_modules/.bin/design-kit assets sync --root docs-site
   design/kit/node_modules/.bin/design-kit compile --root docs-site
   git add docs-site/design docs-site/src/design
   npm run design:check -- docs-site
   ```

   For the extension:

   ```bash
   git add packages/ui-bridge-extension/src
   design/kit/node_modules/.bin/design-kit assets sync --root packages/ui-bridge-extension
   design/kit/node_modules/.bin/design-kit compile --root packages/ui-bridge-extension
   git add packages/ui-bridge-extension/design packages/ui-bridge-extension/src/design
   npm run design:check -- packages/ui-bridge-extension
   ```

**A colour, a typeface or a size**

1. Look for the value in the app's `design/language.dtcg.json`. If it is there,
   change its `$value`, and set its `source` to `declared` once the project's
   owner has decided it. An old `in_use(<repository>@<commit>)` must not stay
   beside a new value: it says that this value shipped at that commit, and no
   check notices when that is false.
2. Run the last three commands of the list above for that app: `compile`,
   `git add`, `design:check`.

Not every value is in that file. The docs site's dark mode colours are in
`docs-site/src/css/custom.css`, and its theme (Infima) brings the rest. The
extension's spacing, font weights and transition times are in its stylesheets
and in `packages/ui-bridge-extension/src/content/styles.ts`. Change those where
they are.

### PR Description

- Clearly describe what the PR does
- Reference related issues
- Include screenshots for UI changes
- List any breaking changes

### Review Process

1. Maintainers will review your PR
2. Address any requested changes
3. Once approved, your PR will be merged

## Reporting Issues

### Bug Reports

Include:

- Clear description of the bug
- Steps to reproduce
- Expected vs actual behavior
- Environment details (versions, OS, etc.)
- Minimal code sample if possible

### Feature Requests

Include:

- Problem statement or use case
- Proposed solution
- Example usage
- Alternatives considered

## Getting Help

- Check existing issues and documentation
- Ask questions in issue discussions
- Be patient and respectful

## License

UI Bridge is licensed under the **MIT License** (`MIT`); see [`LICENSE`](LICENSE). By contributing, you agree that your contributions are licensed under the MIT License, and you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org) by signing off every commit (`git commit -s`) — see License & DCO at the top of this document.
