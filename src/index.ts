import { defineArgc } from '@celados/argc'

import packageJson from '../package.json' with { type: 'json' }

// The whole CLI in one declaration. Every command loads lazily, so `--help`
// and `@doc.*` (compiled at build time) initialize no renderer or source.
export default defineArgc({
	name: 'sigil',
	version: packageJson.version,
	description: 'Agent-friendly icon package manager: search → add → etch',
	summary: `Acts on the project in the current directory: declare icon libraries, add exact \`set/name\` refs to \`icons.json\`, etch source files from it. The manifest is durable project state; generated files are projections, never hand-edited.

- Choose libraries and names → \`sigil use\` / \`sigil search\` / \`sigil sources\`
- Declare icons → \`sigil add\` / \`remove\` / \`list\` / \`preset\`
- Generate SVG, CSS, React/Solid/Octane/Ripple, Pencil, Flutter or SwiftUI → \`sigil etch\`
- Input is one object: \`sigil add "{ refs: ['lucide/house'] }"\`; output is YAML on stdout, diagnostics on stderr.

Before your first call, run \`sigil @doc.peek guide.md\`; renderer semantics: \`sigil @doc.peek outputs.md\`. Preflight: \`sigil list '{}'\`.`,
	docs: ['./docs/**/*.md'],
	commands: {
		use: () => import('./commands/use.ts'),
		sources: () => import('./commands/sources.ts'),
		search: () => import('./commands/search.ts'),
		add: () => import('./commands/add.ts'),
		preset: () => import('./commands/preset.ts'),
		remove: () => import('./commands/remove.ts'),
		list: () => import('./commands/list.ts'),
		etch: () => import('./commands/etch.ts'),
	},
})
