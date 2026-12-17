import * as v from 'valibot'

import { entryName, loadManifest, saveManifest } from '../manifest.ts'
import { formatRef, parseRef } from '../ref.ts'
import { fail, manifestCmd } from './shared.ts'

export default manifestCmd.command(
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
			fail('MANIFEST_MISSING', 'no manifest found')
		// 裸 set 名(无 /)= 删除整个库声明;带 / 的是单个图标
		const bareSets = input.refs.filter((t) => !/\//.test(t))
		let refs
		try {
			refs = input.refs.filter((t) => /\//.test(t)).map(parseRef)
		} catch (e) {
			fail('INVALID_REF', (e as Error).message)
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
)
