# Changelog

## Unreleased

### Changed

- Migrate to `@celados/argc` 15: one `defineArgc` entry (`src/index.ts`) with every command loaded lazily from `src/commands/`, built by `argc({ entry })` into `dist/sigil`.
- Replace `@skill` / `@schema` / `@search` with compiled `@doc` (`--help`, `@doc.list`, `@doc.toc`, `@doc.peek`); the usage guide and renderer reference now live in `src/docs/`.
- Errors print one `$sigil.error` header with UPPER_SNAKE codes (`INVALID_REF`, `ICON_NOT_FOUND`, …); usage errors go to stdout with exit 64, domain failures to stderr with exit 1. The `bin` now points at `dist/sigil`.

## 0.13.0

### Changed

- Upgrade `@celados/argc` from `12.x` to `13.1.x` (`defineBase` + `.input()` + `.provide()` + `defineRouter` + `createCli`).
- Replace the removed `--context` / `ARGC_CTX` mechanism with a shared `manifest` input field on manifest-scoped commands (`use`, `search`, `add`, `preset`, `remove`, `list`, `etch`), resolved to `ctx.manifestPath` via `.provide()`. `sources` no longer carries an unused `manifest` option.
- Fold lower-frequency commands (`sources`, `preset`) in bare `@schema` via `visibility: 'fold'` while keeping them expandable and searchable.
- Colocate command definitions and handlers in `src/router.ts`, remove legacy `src/schema.ts`, and add `verify(router)` + `createClient(router)` contract tests.

## 0.12.0

### Added

- `format: 'swift'` etch target: a Swift 6 `Sendable` SwiftUI library
  (`SigilIcons.swift`) that shares the web app's `icons.json` and depends only
  on `SwiftUI` — no Asset Catalog or Bundle setup required. Icons are static
  members on `SigilIconData` (`IconHome` → `.home`), with SVG shapes and
  elliptical arcs compiled to SwiftUI `Path` commands at etch time. Draw with
  `SigilIcon(.home, size:, color:, strokeWidth:, accessibilityLabel:)` or
  `paintSigilIcon(in:size:icon:color:strokeWidth:)`. Works with `atlas: true`
  (`SigilIconAtlas` + `#Preview`) and `modules: true` (`_shell.swift` + one
  file per icon).

### Changed

- Extract the SVG → paint tree IR from `src/render/dart.ts` into
  `src/render/paint-tree.ts`, shared by the `dart` and `swift` targets, and add
  `arcToCubics` to `src/render/geometry.ts`.

## 0.10.0

### Added

- `format: 'dart'` etch target: a Flutter library that shares the web app's
  `icons.json` and names (`IconHome` → `iconHome`). Shapes become `Path`
  commands at etch time; the library imports only
  `package:flutter/widgets.dart`. `SigilIcon(icon, size:, color:,
  strokeWidth:)` paints with `currentColor` bound to the ambient text color and
  `strokeWidth` replacing the inherited root width; `paintSigilIcon` and
  `SigilIconPainter` draw inside custom painters. Mask sets paint in one color,
  full-color sets keep authored colors, gradients, clips, masks and transforms,
  as the CSS target does; what Flutter cannot draw fails the etch with the
  reason. Works with `atlas: true` (`SigilIconAtlas`) and `modules: true`.

### Changed

- Shape-to-path conversion moved to `src/render/geometry.ts`, shared by the
  pencil and dart targets.

## 0.9.2

### Changed

- `@schema`: drop examples that repeat an input's shape (`use`, `search`, `add`,
  `remove`, the css `etch`), shorten the long `etch`/`preset` descriptions and
  describe `atlas` and `modules` on the fields themselves.

## 0.9.0

### Changed

- Upgrade `@celados/argc` to 11.0.0: `@schema` is flat Markdown (`## Commands`,
  one `### <path>` block per command). Examples that only repeated an input's
  type shape are removed; the rest show ref vocabulary and flag combinations.

## 0.8.2

### Changed

- Upgrade `@celados/argc` to 10.2.0: a command's input may also arrive as YAML
  (`sigil <cmd> - <<'EOF'` or `@file`); `@schema` lists both call forms. No
  command used the removed field-level `-`/`@path` convention.

## 0.8.1

### Changed

- Upgrade `@celados/argc` to 9.0.0: the output-capture guard is removed, so
  piping `@skill`, `@schema` and help works again. The test preload is gone.

## 0.8.0

### Changed

- Upgrade `@celados/argc` to 8.0.0: `sigil @run` and `--json` are removed.
  Output stays YAML, which is lossless; scripts call a command directly and
  parse stdout with `Bun.YAML.parse`.

## 0.7.1

### Changed

- Upgrade `@celados/argc` to 7.12.0: `@skill`, `@schema` and bare help are
  refused when an agent pipes stdout (`| head`, `$(…)`). Tests preload
  `@celados/argc/test-preload`.

## 0.7.0

### Added

- `jsx: 'pencil'` etch target: icons as `@celados/pencil` Path nodes for
  pen.dev designs written as TSX, sharing the app's `icons.json` and component
  names. Shapes become path data, `currentColor` binds to a `color` prop, and
  `strokeWidth` keeps the icon's own units. Paint Pen cannot draw fails the
  etch with the reason.

### Changed

- Generated Solid and pencil modules are typechecked in tests against
  `solid-js`/`@solidjs/web` 2.x and `@celados/pencil` (dev dependencies).

## 0.6.1

### Fixed

- `modules: true` also writes `package.json` with `sideEffects: false` into the
  output directory. Without it rolldown kept every re-exported icon in each
  chunk importing the barrel, so all icons still landed in one shared chunk.

## 0.6.0

### Added

- `etch` `modules: true` for `jsx` `react` and `solid`: one module per icon, a
  shared `_shell` module and a side-effect-free `index.ts` barrel in an output
  directory, so bundlers place each icon in the chunk that uses it instead of
  shipping every icon with the first page. Stale generated files are removed on
  re-etch.

## 0.5.0

### Breaking

- Generated components carry fill/stroke semantics as root `<svg>` attributes
  instead of an inner `<g>` or per-path attributes. Children only inherit, so
  CSS on the `<svg>` (e.g. `stroke-width: 2` on hover) now takes effect. The
  CSS and per-file SVG outputs carry the same root attributes.
- Solid, Octane, and Ripple components accept `strokeWidth` (React already
  did through `SVGProps`); it defaults to the icon set's own width.

### Added

- `sigil preset`: fill named semantic slots from one library; re-running with
  another set swaps every slot in place. Ships `ff`, Fluid Functionalism's 59
  icon slots, for `lucide`, `tabler`, `ph`, `hugeicons`, and `untitled-ui`.
- `untitled-ui` bundled adapter. Its free license forbids redistribution and
  derivative icon libraries; the generated license comment says so.

## 0.4.0

### Breaking

- Components are named `Icon` + (`as` | PascalCase(name)); library prefixes
  (`LuHouse`) and the set-level `prefix` field are gone. Manifests that still
  declare `prefix` fail on load. File names and CSS classes drop the prefix too
  (`house.svg`, `.sigil-house`). Cross-library duplicates now collide; resolve
  them with `as`.
