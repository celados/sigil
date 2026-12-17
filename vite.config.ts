import { argc } from '@celados/argc/vite'
import { harness, ignore } from '@celados/harness'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite-plus'

const TEXT_IMPORT =
	/(\bfrom\s*)(['"])([^'"]+)\2\s*with\s*\{\s*type:\s*(['"])text\4\s*\}/g
// A virtual id ending in `.js`: a `.css` id, even with a query or prefix, is
// routed through the CSS pipeline, which Rolldown no longer bundles.
const TEXT_PREFIX = '\0bun-text:'
const TEXT_END = '.js'
const TEXT_SUFFIX = '?bun-text'

/**
 * Bun's `import x from './f.css' with { type: 'text' }` (the atlas
 * stylesheet), which Rolldown would parse as a JS module: the import resolves
 * as usual and loads as the file's text.
 */
function bunTextImports(): Plugin {
	return {
		name: 'sigil:bun-text-imports',
		enforce: 'pre',
		transform(code) {
			if (!code.includes('text')) return null
			const next = code.replace(
				TEXT_IMPORT,
				(_, from: string, q: string, spec: string) =>
					`${from}${q}${spec}${TEXT_SUFFIX}${q}`,
			)
			return next === code ? null : { code: next, map: null }
		},
		async resolveId(source, importer) {
			if (!source.endsWith(TEXT_SUFFIX)) return null
			const resolved = await this.resolve(
				source.slice(0, -TEXT_SUFFIX.length),
				importer,
				{ skipSelf: true },
			)
			return resolved ? `${TEXT_PREFIX}${resolved.id}${TEXT_END}` : null
		},
		load(id) {
			if (!id.startsWith(TEXT_PREFIX)) return null
			const text = readFileSync(
				id.slice(TEXT_PREFIX.length, -TEXT_END.length),
				'utf8',
			)
			return `export default ${JSON.stringify(text)}`
		},
	}
}

// `fixtures/` is test input (icon CSS/HTML samples), not source. The build
// compiles src/docs and commands.md into one executable bundle, dist/sigil.
export default defineConfig({
	...harness(ignore('fixtures/**')),
	plugins: [bunTextImports(), argc({ entry: 'src/index.ts', target: 'node' })],
	ssr: { noExternal: true },
	build: {
		ssr: 'src/main.ts',
		outDir: 'dist',
		emptyOutDir: false,
		minify: true,
		rolldownOptions: {
			output: { entryFileNames: 'sigil', codeSplitting: false },
		},
	},
})
