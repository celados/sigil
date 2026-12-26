import * as v from 'valibot'

import { loadManifest } from '../manifest.ts'
import { formatRef } from '../ref.ts'
import { iconifySource } from '../source/iconify.ts'
import { sourceFor } from '../source/registry.ts'
import { attempt, manifestCmd } from './shared.ts'

export default manifestCmd.command(
	{
		description:
			"Search icons: declared libraries by default, one library by set ID, or '*' for global Iconify discovery",
		positional: ['query'],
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
)
