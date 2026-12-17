import * as v from 'valibot'

import { loadManifest, defaultManifest, saveManifest } from '../manifest.ts'
import { sourceFor } from '../source/registry.ts'
import { attempt, fail, manifestCmd, sourceRows } from './shared.ts'

export default manifestCmd.command(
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
					'SET_OPTIONS_REQUIRE_SINGLE_SET',
					'variant and cssMode require exactly one set',
				)
			}
			return sourceRows(ctx.vendorRoot)
		}
		if ((input.variant || input.cssMode) && input.sets.length !== 1) {
			fail(
				'SET_OPTIONS_REQUIRE_SINGLE_SET',
				'variant and cssMode require exactly one set',
			)
		}
		const manifest = loadManifest(ctx.manifestPath) ?? defaultManifest()
		for (const set of input.sets) {
			if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(set)) {
				fail('INVALID_SET', `invalid set name "${set}"`)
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
)
