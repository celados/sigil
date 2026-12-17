import { componentName, flatten, loadManifest } from '../manifest.ts'
import { formatRef } from '../ref.ts'
import { cssModeFor, effectiveRef, manifestCmd } from './shared.ts'

export default manifestCmd.command(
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
)
