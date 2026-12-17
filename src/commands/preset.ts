import * as v from 'valibot'

import type { FlatEntry } from '../manifest.ts'

import {
	assertNoCollisions,
	componentName,
	defaultManifest,
	flatten,
	loadManifest,
	saveManifest,
} from '../manifest.ts'
import { FF_SETS, FF_SLOTS, ffRef, type FfSlot } from '../preset/ff.ts'
import { formatRef, parseRef, pascalCase } from '../ref.ts'
import { resolveRefs } from '../resolve.ts'
import { attempt, effectiveRef, fail, manifestCmd } from './shared.ts'

export default manifestCmd.command(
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
				fail('PRESET_INVALID', 'set and slots require a preset name')
			}
			return { presets }
		}
		const set = input.set ?? fail('PRESET_INVALID', 'set is required')
		if (!FF_SETS.includes(set)) {
			fail(
				'PRESET_INVALID',
				`preset "ff" covers ${FF_SETS.join(', ')} — not "${set}"`,
			)
		}
		const unknown = (input.slots ?? []).filter(
			(slot) => !(FF_SLOTS as readonly string[]).includes(slot),
		)
		if (unknown.length > 0) {
			fail('PRESET_INVALID', `unknown ff slots: ${unknown.join(', ')}`)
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
				'ICON_NOT_FOUND',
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
			fail('COMPONENT_COLLISION', (e as Error).message)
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
)
