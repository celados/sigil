import { defineBase, defineRouter, domainError } from '@celados/argc'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import * as v from 'valibot'

import type { FlatEntry, Manifest } from './manifest.ts'
import type { IconRef } from './ref.ts'
import type { NamedIcon } from './render/types.ts'

import {
	assertNoCollisions,
	componentName,
	defaultManifest,
	effectiveName,
	entryName,
	flatten,
	iconName,
	loadManifest,
	saveManifest,
} from './manifest.ts'
import { FF_SETS, FF_SLOTS, ffRef, type FfSlot } from './preset/ff.ts'
import { formatRef, kebabCase, parseRef, pascalCase } from './ref.ts'
import { renderers } from './render/registry.ts'
import { resolveRefs } from './resolve.ts'
import { iconifySource } from './source/iconify.ts'
import { bundledSourceSets, sourceFor } from './source/registry.ts'
import { hoistPresentation } from './svg-attrs.ts'
import { writeModules } from './write-modules.ts'

type DomainCode =
	| 'alias_requires_single_ref'
	| 'atlas_requires_component_renderer'
	| 'modules_unsupported'
	| 'modules_atlas'
	| 'modules_output_is_directory'
	| 'component_collision'
	| 'conflicting_renderers'
	| 'icon_not_found'
	| 'invalid_ref'
	| 'invalid_set'
	| 'manifest_empty'
	| 'manifest_missing'
	| 'preset_invalid'
	| 'missing_upstream'
	| 'render_failed'
	| 'set_options_require_single_set'
	| 'upstream_error'

function fail(code: DomainCode, message: string): never {
	throw domainError(code, message)
}

function atlasFileNameFor(out: string): string {
	const ext = extname(out)
	const base = basename(out, ext)
	return `${base}.atlas${ext}`
}

function importPathFor(out: string): string {
	const ext = extname(out)
	return `./${basename(out, ext)}`
}

/** 网络/API 错误统一收口为 CLI 错误消息,不漏 stack trace */
async function attempt<T>(promise: Promise<T>): Promise<T> {
	try {
		return await promise
	} catch (e) {
		fail('upstream_error', (e as Error).message)
	}
}

function cssModeFor(manifest: Manifest, set: string, vendorRoot: string) {
	return manifest[set]?.cssMode ?? sourceFor(set, vendorRoot).cssMode?.(set)
}

/** Base 名 + set.variant → 上游实际 ref */
function effectiveRef(
	manifest: Manifest,
	entry: FlatEntry,
	vendorRoot: string,
): IconRef {
	const name = effectiveName(
		entry.name,
		manifest[entry.set]?.variant,
		sourceFor(entry.set, vendorRoot).defaultVariant,
	)
	return { set: entry.set, name }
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
		fail('component_collision', (e as Error).message)
	}
	const refs = entries.map((entry) => effectiveRef(manifest, entry, vendorRoot))
	const { icons, missing } = await attempt(resolveRefs(refs, vendorRoot))
	if (missing.length > 0) {
		fail(
			'missing_upstream',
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

function sourceRows(vendorRoot: string) {
	const bundled = bundledSourceSets.map((set) => {
		const source = sourceFor(set, vendorRoot)
		const cssMode = source.cssMode?.(set)
		return {
			set,
			...(cssMode ? { cssMode } : {}),
			...(source.defaultVariant
				? { defaultVariant: source.defaultVariant }
				: {}),
			mode: 'bundled' as const,
		}
	})
	return {
		bundled,
		fallback: {
			set: '<iconify-set>',
			cssMode: 'manifest-required',
			mode: 'iconify-api' as const,
		},
	}
}

const base = defineBase({
	jsonSchema: toStandardJsonSchema,
}).provide(() => ({
	// The vendor cache is user-level by design: projects share one copy and
	// never receive a transient node_modules-like directory.
	vendorRoot: join(
		process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'),
		'sigil',
		'icons',
	),
}))

const manifestCmd = base
	.input({
		manifest: v.pipe(
			v.optional(v.string(), 'icons.json'),
			v.description('Path to the icon manifest file'),
		),
	})
	.provide(({ input }) => ({
		manifestPath: resolve(input.manifest),
	}))

// Refs stay domain identifiers (`set/name`); command syntax is always an object.
export const router = defineRouter({
	use: manifestCmd.command(
		{
			description:
				'Declare icon libraries for this project and vendor them locally. Empty input lists supported sources',
			input: v.object({
				sets: v.optional(v.array(v.string()), []),
				variant: v.optional(v.string()),
				cssMode: v.optional(v.picklist(['mask', 'image'])),
			}),
		},
		async ({ input, ctx }) => {
			if (input.sets.length === 0) {
				if (input.variant || input.cssMode) {
					fail(
						'set_options_require_single_set',
						'variant and cssMode require exactly one set',
					)
				}
				return sourceRows(ctx.vendorRoot)
			}
			if ((input.variant || input.cssMode) && input.sets.length !== 1) {
				fail(
					'set_options_require_single_set',
					'variant and cssMode require exactly one set',
				)
			}
			const manifest = loadManifest(ctx.manifestPath) ?? defaultManifest()
			for (const set of input.sets) {
				if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(set)) {
					fail('invalid_set', `invalid set name "${set}"`)
				}
				const config = (manifest[set] ??= { icons: [] })
				if (input.variant) config.variant = input.variant
				if (input.cssMode) config.cssMode = input.cssMode
			}
			saveManifest(ctx.manifestPath, manifest)
			// use = 显式 provision:并发 clone 全部声明的库
			await attempt(
				Promise.all(
					input.sets.map((set) =>
						Promise.resolve(sourceFor(set, ctx.vendorRoot).vendor?.()),
					),
				),
			)
			return {
				used: input.sets.map((set) => {
					const source = sourceFor(set, ctx.vendorRoot)
					return {
						set,
						mode: source.vendored?.() ? 'vendored' : 'iconify-api',
					}
				}),
			}
		},
	),

	sources: base.command(
		{
			visibility: 'fold',
			description:
				'List supported icon sources; any other Iconify set works through the API fallback',
		},
		async ({ ctx }) => sourceRows(ctx.vendorRoot),
	),

	search: manifestCmd.command(
		{
			description:
				"Search icons: declared libraries by default, one library by set ID, or '*' for global Iconify discovery",
			input: v.object({
				query: v.string(),
				set: v.optional(v.union([v.literal('*'), v.string()])),
				limit: v.optional(
					v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(999)),
					64,
				),
			}),
		},
		async ({ input, ctx }) => {
			const manifest = loadManifest(ctx.manifestPath)
			const used = manifest ? Object.keys(manifest) : []

			let results
			let scope: string[] | 'all' | null
			if (input.set && input.set !== '*') {
				// 显式单库:已 vendor 走本地(含 API 隐藏的 deprecated 图标),否则 API
				scope = [input.set]
				const local = sourceFor(input.set, ctx.vendorRoot)
				const source = local.vendored?.() ? local : iconifySource
				results = [
					await attempt(
						source.search(input.query, {
							set: input.set,
							limit: input.limit,
						}),
					),
				]
			} else if (input.set === '*' || used.length === 0) {
				// set: '*' 显式全局;冷项目(尚未 use 任何库)也退回全局发现
				scope = 'all'
				results = [
					await attempt(
						iconifySource.search(input.query, { limit: input.limit }),
					),
				]
			} else {
				// 默认作用域 = 已 use 的库:vendored 的并发本地搜,
				// 长尾(无专属 adapter)打包一次 iconify prefixes 查询
				scope = used
				const localSets = used.filter((s) =>
					sourceFor(s, ctx.vendorRoot).vendored?.(),
				)
				const apiSets = used.filter((s) => !localSets.includes(s))
				results = await attempt(
					Promise.all([
						...localSets.map((s) =>
							sourceFor(s, ctx.vendorRoot).search(input.query, {
								limit: input.limit,
							}),
						),
						...(apiSets.length
							? [
									iconifySource.search(input.query, {
										sets: apiSets,
										limit: input.limit,
									}),
								]
							: []),
					]),
				)
			}

			const hits = results.flatMap((r) => r.hits)
			const total = results.reduce((n, r) => n + r.total, 0)
			const sets = Object.assign(
				{},
				...results.map((r) => r.sets),
			) as (typeof results)[number]['sets']

			return {
				icons: hits.map(formatRef),
				shown: hits.length,
				total,
				scope,
				sets,
			}
		},
	),

	add: manifestCmd.command(
		{
			description:
				'Add icon refs to the manifest, vendoring each set locally and validating the icon exists',
			input: v.object({
				refs: v.pipe(v.array(v.string()), v.minLength(1)),
				as: v.optional(v.string()),
			}),
		},
		async ({ input, ctx }) => {
			let refs
			try {
				refs = input.refs.map(parseRef)
			} catch (e) {
				fail('invalid_ref', (e as Error).message)
			}
			if (input.as && refs.length !== 1) {
				fail('alias_requires_single_ref', 'as requires exactly one ref')
			}

			const manifest = loadManifest(ctx.manifestPath) ?? defaultManifest()
			const fresh = refs.filter(
				(ref) =>
					!manifest[ref.set]?.icons.some((x) => entryName(x) === ref.name),
			)
			const skipped = refs.length - fresh.length
			// add 是便利路径:未 use 的库自动声明(use 是正路),提示走 stderr
			const autoUsed = [...new Set(fresh.map((r) => r.set))].filter(
				(set) => !manifest[set],
			)

			if (fresh.length > 0) {
				// 像 pnpm add:先 vendor(sparse clone 进全局 cache)
				// 再按 effective 名(含 set.variant)校验存在性,manifest 里不留死引用
				const checkRefs = fresh.map((ref) =>
					effectiveRef(
						manifest,
						{ set: ref.set, name: ref.name },
						ctx.vendorRoot,
					),
				)
				const { missing } = await attempt(
					resolveRefs(checkRefs, ctx.vendorRoot),
				)
				if (missing.length > 0) {
					fail(
						'icon_not_found',
						`not found: ${missing.map(formatRef).join(', ')}\n` +
							`  try \`sigil search "{ query: '<query>' }"\` to find the right name`,
					)
				}
				for (const ref of fresh) {
					const config = (manifest[ref.set] ??= { icons: [] })
					config.icons.push(
						input.as ? { name: ref.name, as: input.as } : ref.name,
					)
				}
			}

			try {
				assertNoCollisions(flatten(manifest))
			} catch (e) {
				fail('component_collision', (e as Error).message)
			}
			if (fresh.length > 0) saveManifest(ctx.manifestPath, manifest)

			return {
				added: fresh.map((ref) => {
					const entry: FlatEntry = input.as
						? { set: ref.set, name: ref.name, as: input.as }
						: { set: ref.set, name: ref.name }
					return {
						ref: formatRef(ref),
						component: componentName(entry),
					}
				}),
				skipped,
				autoUsed,
			}
		},
	),

	preset: manifestCmd.command(
		{
			visibility: 'fold',
			description:
				'Fill a preset of semantic icon slots (Icon<Slot>) from one library; re-running with another set swaps them in place. Empty input lists presets',
			examples: [
				"sigil preset \"{ name: 'ff', set: 'tabler', slots: ['search', 'chevron-right'] }\"",
			],
			input: v.object({
				name: v.optional(v.picklist(['ff'])),
				set: v.optional(v.string()),
				slots: v.optional(v.array(v.string())),
			}),
		},
		async ({ input, ctx }) => {
			const presets = {
				ff: {
					title: 'Fluid Functionalism icon slots',
					source:
						'https://github.com/mickadesign/fluid-functionalism/blob/5ca7142/registry/default/lib/icon-context.tsx',
					sets: FF_SETS,
					slots: [...FF_SLOTS],
				},
			}
			if (!input.name) {
				if (input.set || input.slots) {
					fail('preset_invalid', 'set and slots require a preset name')
				}
				return { presets }
			}
			const set = input.set ?? fail('preset_invalid', 'set is required')
			if (!FF_SETS.includes(set)) {
				fail(
					'preset_invalid',
					`preset "ff" covers ${FF_SETS.join(', ')} — not "${set}"`,
				)
			}
			const unknown = (input.slots ?? []).filter(
				(slot) => !(FF_SLOTS as readonly string[]).includes(slot),
			)
			if (unknown.length > 0) {
				fail('preset_invalid', `unknown ff slots: ${unknown.join(', ')}`)
			}
			const slots = (input.slots ?? FF_SLOTS) as readonly FfSlot[]

			const manifest = loadManifest(ctx.manifestPath) ?? defaultManifest()
			const planned = slots.map((slot) => {
				const ref = parseRef(ffRef(set, slot))
				const as = pascalCase(slot)
				const entry: FlatEntry =
					pascalCase(ref.name) === as
						? { set: ref.set, name: ref.name }
						: { set: ref.set, name: ref.name, as }
				return { slot, ref, entry }
			})

			// 先校验再写:effective 名含 set.variant(ph 的 light 等)
			const { missing } = await attempt(
				resolveRefs(
					planned.map((p) => effectiveRef(manifest, p.entry, ctx.vendorRoot)),
					ctx.vendorRoot,
				),
			)
			if (missing.length > 0) {
				fail(
					'icon_not_found',
					`not found: ${[...new Set(missing.map(formatRef))].join(', ')}`,
				)
			}

			// 槽位即组件名:同名的旧条目(无论哪个库)被替换,这就是换库
			const targets = new Set(planned.map((p) => componentName(p.entry)))
			const replaced: string[] = []
			for (const [owner, config] of Object.entries(manifest)) {
				config.icons = config.icons.filter((icon) => {
					const flat: FlatEntry =
						typeof icon === 'string'
							? { set: owner, name: icon }
							: { set: owner, name: icon.name, as: icon.as }
					if (!targets.has(componentName(flat))) return true
					replaced.push(`${owner}/${flat.name}`)
					return false
				})
			}
			for (const { entry } of planned) {
				const config = (manifest[entry.set] ??= { icons: [] })
				config.icons.push(
					entry.as ? { name: entry.name, as: entry.as } : entry.name,
				)
			}
			try {
				assertNoCollisions(flatten(manifest))
			} catch (e) {
				fail('component_collision', (e as Error).message)
			}
			saveManifest(ctx.manifestPath, manifest)

			return {
				preset: input.name,
				set,
				applied: planned.map((p) => ({
					slot: p.slot,
					ref: formatRef(p.ref),
					component: componentName(p.entry),
				})),
				replaced: replaced.length,
			}
		},
	),

	// 使用者是 agent:不设 rm/ls 这类人类向 alias,全名即一个 token
	remove: manifestCmd.command(
		{
			description:
				'Remove icons from the manifest. A bare set name removes the whole library',
			input: v.object({
				refs: v.pipe(v.array(v.string()), v.minLength(1)),
			}),
		},
		async ({ input, ctx }) => {
			const manifest =
				loadManifest(ctx.manifestPath) ??
				fail('manifest_missing', 'no manifest found')
			// 裸 set 名(无 /)= 删除整个库声明;带 / 的是单个图标
			const bareSets = input.refs.filter((t) => !/\//.test(t))
			let refs
			try {
				refs = input.refs.filter((t) => /\//.test(t)).map(parseRef)
			} catch (e) {
				fail('invalid_ref', (e as Error).message)
			}
			let removed = 0
			const notFound: string[] = []
			const removedLibraries: string[] = []
			for (const set of bareSets) {
				if (manifest[set]) {
					removed += manifest[set].icons.length
					delete manifest[set]
					removedLibraries.push(set)
				} else {
					notFound.push(set)
				}
			}
			for (const ref of refs) {
				const config = manifest[ref.set]
				const before = config?.icons.length ?? 0
				if (config) {
					config.icons = config.icons.filter((x) => entryName(x) !== ref.name)
				}
				const after = config?.icons.length ?? 0
				if (before === after) notFound.push(formatRef(ref))
				removed += before - after
			}
			saveManifest(ctx.manifestPath, manifest)
			return { removed, libraries: removedLibraries, notFound }
		},
	),

	list: manifestCmd.command(
		{
			description: 'List manifest icons and their component names',
		},
		async ({ ctx }) => {
			const manifest = loadManifest(ctx.manifestPath)
			const used = manifest ? Object.keys(manifest) : []
			if (!manifest || used.length === 0) {
				return { libraries: [], icons: [] }
			}
			const libraries = used.map((set) => {
				const cssMode = cssModeFor(manifest, set, ctx.vendorRoot)
				return {
					set,
					...(manifest[set]?.variant ? { variant: manifest[set].variant } : {}),
					...(cssMode ? { cssMode } : {}),
				}
			})
			const entries = flatten(manifest)
			const rows = entries.map((entry) => {
				const eff = effectiveRef(manifest, entry, ctx.vendorRoot)
				return {
					id: `${entry.set}/${entry.name}`,
					resolved: formatRef(eff),
					...(entry.as ? { as: entry.as } : {}),
					component: componentName(entry),
				}
			})
			return { libraries, icons: rows }
		},
	),

	etch: manifestCmd.command(
		{
			description:
				'Generate icon files from the manifest: one .svg per icon, a CSS stylesheet, Flutter or SwiftUI library (format), or component modules (jsx). Renderer semantics: sigil @skill references/outputs.md',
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
				fail('manifest_empty', 'manifest is empty — add icons first')
			}
			const componentTarget =
				(input.jsx && input.jsx !== 'pencil') ||
				input.format === 'dart' ||
				input.format === 'swift'
			if (input.atlas && !componentTarget) {
				fail(
					'atlas_requires_component_renderer',
					"atlas requires jsx react, solid, octane or tsrx, or format 'dart' or 'swift'",
				)
			}
			if (input.format && input.jsx) {
				fail('conflicting_renderers', 'format and jsx cannot be combined')
			}
			const named = await resolveManifest(manifest, ctx.vendorRoot)
			const renderer = renderers[input.format ?? input.jsx ?? 'svg']!

			if (input.modules) {
				if (!renderer.renderModules) {
					fail(
						'modules_unsupported',
						"modules requires jsx react or solid, or format 'dart' or 'swift'",
					)
				}
				if (input.atlas) {
					fail('modules_atlas', 'modules and atlas cannot be combined')
				}
				if (/\.(tsrx|[cm]?[tj]sx?|dart|swift)$/.test(input.output)) {
					fail(
						'modules_output_is_directory',
						'with modules, output is a directory (it receives _shell and one file per icon)',
					)
				}
				let files
				try {
					files = renderer.renderModules(named)
				} catch (e) {
					fail('render_failed', (e as Error).message)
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
					fail('render_failed', (e as Error).message)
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
	),
})
