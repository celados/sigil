import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import * as v from 'valibot'

import type { Manifest } from '../manifest.ts'
import type { NamedIcon } from '../render/types.ts'

import {
	assertNoCollisions,
	componentName,
	flatten,
	iconName,
	loadManifest,
} from '../manifest.ts'
import { formatRef, kebabCase } from '../ref.ts'
import { renderers } from '../render/registry.ts'
import { resolveRefs } from '../resolve.ts'
import { hoistPresentation } from '../svg-attrs.ts'
import { writeModules } from '../write-modules.ts'
import {
	attempt,
	cssModeFor,
	effectiveRef,
	fail,
	manifestCmd,
} from './shared.ts'

function atlasFileNameFor(out: string): string {
	const ext = extname(out)
	const base = basename(out, ext)
	return `${base}.atlas${ext}`
}

function importPathFor(out: string): string {
	const ext = extname(out)
	return `./${basename(out, ext)}`
}

/** 解析 manifest 全量;任何缺失 → 原子失败,不产出任何文件 */
async function resolveManifest(
	manifest: Manifest,
	vendorRoot: string,
): Promise<NamedIcon[]> {
	const entries = flatten(manifest)
	try {
		assertNoCollisions(entries)
	} catch (e) {
		fail('COMPONENT_COLLISION', (e as Error).message)
	}
	const refs = entries.map((entry) => effectiveRef(manifest, entry, vendorRoot))
	const { icons, missing } = await attempt(resolveRefs(refs, vendorRoot))
	if (missing.length > 0) {
		fail(
			'MISSING_UPSTREAM',
			`missing upstream: ${missing.map(formatRef).join(', ')}\n` +
				`  fix the name/variant or run \`sigil remove "{ refs: ['<ref>'] }"\``,
		)
	}
	const byRef = new Map(icons.map((icon) => [formatRef(icon.ref), icon]))
	return entries.map((entry, i) => {
		const resolved = byRef.get(formatRef(refs[i]!))!
		const { body, attrs } = hoistPresentation(resolved.body)
		return {
			...resolved,
			body,
			attrs,
			componentName: componentName(entry),
			// 文件名/CSS class 不带前缀:`house.svg`、`.sigil-house`
			fileName: kebabCase(iconName(entry)),
			cssMode: cssModeFor(manifest, entry.set, vendorRoot),
		}
	})
}

export default manifestCmd.command(
	{
		description:
			'Generate icon files from the manifest: one .svg per icon, a CSS stylesheet, Flutter or SwiftUI library (format), or component modules (jsx). Renderer semantics: sigil @doc.peek outputs.md',
		examples: [
			"sigil etch \"{ output: 'src/components', jsx: 'octane', atlas: true }\"",
			"sigil etch \"{ output: 'src/components/icons', jsx: 'react', modules: true }\"",
			"sigil etch \"{ output: 'lib/src/icons.dart', format: 'dart', atlas: true }\"",
			"sigil etch \"{ output: 'Sources/Icons/SigilIcons.swift', format: 'swift', atlas: true }\"",
		],
		input: v.object({
			output: v.string(),
			format: v.optional(
				v.pipe(
					v.picklist(['css', 'dart', 'swift']),
					v.description(
						'css: one stylesheet for standalone HTML; dart: a Flutter library of const icons, a SigilIcon widget and Path builders; swift: a SwiftUI library of Sendable SigilIconData constants, a SigilIcon view and Canvas/Path builders',
					),
				),
			),
			jsx: v.optional(
				v.pipe(
					v.picklist(['react', 'solid', 'octane', 'tsrx', 'pencil']),
					v.description(
						'Component target; pencil emits @celados/pencil Path nodes for pen.dev designs',
					),
				),
			),
			atlas: v.optional(
				v.pipe(
					v.boolean(),
					v.description(
						"Also emit a sidecar searchable IconAtlas preview component (any jsx target but pencil, or format 'dart'/'swift')",
					),
				),
				false,
			),
			modules: v.optional(
				v.pipe(
					v.boolean(),
					v.description(
						"One module per icon plus a shell/barrel, for code-split apps (react/solid or format 'dart'/'swift', directory output, no atlas)",
					),
				),
				false,
			),
		}),
	},
	async ({ input, ctx }) => {
		const manifest = loadManifest(ctx.manifestPath)
		if (!manifest || flatten(manifest).length === 0) {
			fail('MANIFEST_EMPTY', 'manifest is empty — add icons first')
		}
		const componentTarget =
			(input.jsx && input.jsx !== 'pencil') ||
			input.format === 'dart' ||
			input.format === 'swift'
		if (input.atlas && !componentTarget) {
			fail(
				'ATLAS_REQUIRES_COMPONENT_RENDERER',
				"atlas requires jsx react, solid, octane or tsrx, or format 'dart' or 'swift'",
			)
		}
		if (input.format && input.jsx) {
			fail('CONFLICTING_RENDERERS', 'format and jsx cannot be combined')
		}
		const named = await resolveManifest(manifest, ctx.vendorRoot)
		const renderer = renderers[input.format ?? input.jsx ?? 'svg']!

		if (input.modules) {
			if (!renderer.renderModules) {
				fail(
					'MODULES_UNSUPPORTED',
					"modules requires jsx react or solid, or format 'dart' or 'swift'",
				)
			}
			if (input.atlas) {
				fail('MODULES_ATLAS', 'modules and atlas cannot be combined')
			}
			if (/\.(tsrx|[cm]?[tj]sx?|dart|swift)$/.test(input.output)) {
				fail(
					'MODULES_OUTPUT_IS_DIRECTORY',
					'with modules, output is a directory (it receives _shell and one file per icon)',
				)
			}
			let files
			try {
				files = renderer.renderModules(named)
			} catch (e) {
				fail('RENDER_FAILED', (e as Error).message)
			}
			writeModules(input.output, files)
			return {
				icons: named.length,
				output: input.output,
				files: files.map((file) => join(input.output, file.path)),
			}
		}

		if (renderer.defaultFile) {
			// CSS 与组件模块各自只认自己的文件后缀，避免把带点号的目录误判成文件。
			const outputIsFile = input.format
				? extname(input.output) === `.${input.format}`
				: /\.(tsrx|[cm]?[tj]sx?)$/.test(input.output)
			const out = outputIsFile
				? input.output
				: join(input.output, renderer.defaultFile)
			let files
			try {
				files = renderer.render(named, {
					atlas: input.atlas,
					atlasFileName: atlasFileNameFor(out),
					// Octane's tsrx-tsc resolves sibling .tsrx modules only
					// with the authored extension; other targets keep their
					// established extensionless imports.
					atlasImportPath:
						renderer.id === 'octane'
							? `./${basename(out)}`
							: renderer.id === 'dart'
								? basename(out)
								: importPathFor(out),
				})
			} catch (e) {
				fail('RENDER_FAILED', (e as Error).message)
			}
			mkdirSync(dirname(out), { recursive: true })
			writeFileSync(out, files[0]!.content)
			const extraFiles = files.slice(1)
			for (const file of extraFiles) {
				writeFileSync(join(dirname(out), file.path), file.content)
			}
			return {
				icons: named.length,
				output: out,
				files: [
					out,
					...extraFiles.map((file) => join(dirname(out), file.path)),
				],
			}
		} else {
			const files = renderer.render(named)
			mkdirSync(input.output, { recursive: true })
			for (const file of files) {
				writeFileSync(join(input.output, file.path), file.content)
			}
			return {
				icons: files.length,
				output: input.output,
				files: files.map((file) => join(input.output, file.path)),
			}
		}
	},
)
