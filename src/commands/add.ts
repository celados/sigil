import * as v from 'valibot'

import type { FlatEntry } from '../manifest.ts'

import {
	assertNoCollisions,
	componentName,
	defaultManifest,
	entryName,
	flatten,
	loadManifest,
	saveManifest,
} from '../manifest.ts'
import { formatRef, parseRef } from '../ref.ts'
import { resolveRefs } from '../resolve.ts'
import { attempt, effectiveRef, fail, manifestCmd } from './shared.ts'

export default manifestCmd.command(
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
			fail('INVALID_REF', (e as Error).message)
		}
		if (input.as && refs.length !== 1) {
			fail('ALIAS_REQUIRES_SINGLE_REF', 'as requires exactly one ref')
		}
		if (input.as !== undefined) {
			if (!/^[A-Za-z0-9_$]+$/.test(input.as)) {
				fail(
					'INVALID_ALIAS',
					`invalid alias "${input.as}" — expected a valid identifier suffix (letters, digits, "_" or "$")`,
				)
			}
		}

		const manifest = loadManifest(ctx.manifestPath) ?? defaultManifest()
		const fresh = refs.filter(
			(ref) => !manifest[ref.set]?.icons.some((x) => entryName(x) === ref.name),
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
			const { missing } = await attempt(resolveRefs(checkRefs, ctx.vendorRoot))
			if (missing.length > 0) {
				fail(
					'ICON_NOT_FOUND',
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
			fail('COMPONENT_COLLISION', (e as Error).message)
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
)
