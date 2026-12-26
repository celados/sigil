import {
	convertParsedSVG,
	iconToSVG,
	parseSVGContent,
	replaceIDs,
} from '@iconify/utils'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { IconSource, ResolvedIcon } from './types.ts'

import { isFresh, sparseClone } from './vendor.ts'

const REPO = 'https://github.com/lucide-icons/lucide.git'

const LICENSE = {
	title: 'ISC',
	spdx: 'ISC',
	url: 'https://github.com/lucide-icons/lucide/blob/main/LICENSE',
}

/**
 * 上游 SVG → 归一化 ResolvedIcon body/viewBox。 parseSVGContent/convertParsedSVG
 * 会把根上的 fill/stroke 语义收进 <g> 包裹, 描边型图标(lucide 全部是)的语义因此保留。导出供测试。
 */
export function normalizeSvg(
	svg: string,
): { body: string; viewBox: string } | null {
	const parsed = parseSVGContent(svg)
	if (!parsed) return null
	const icon = convertParsedSVG(parsed)
	if (!icon) return null
	const built = iconToSVG(icon)
	return { body: replaceIDs(built.body), viewBox: built.attributes.viewBox }
}

/** Lucide 元数据文件:icons/<name>.json,tags/categories/aliases 用于本地搜索与旧名回退 */
type LucideAlias = string | { name?: string }
type LucideMeta = {
	tags?: string[]
	categories?: string[]
	aliases?: LucideAlias[]
}

function aliasNames(meta: LucideMeta): string[] {
	const out: string[] = []
	for (const entry of meta.aliases ?? []) {
		const name = typeof entry === 'string' ? entry : entry.name
		if (typeof name === 'string' && name.length > 0) out.push(name)
	}
	return out
}

export function createLucideSource(dir: string): IconSource {
	const iconsDir = join(dir, 'icons')

	async function loadAliasMap(): Promise<Map<string, string>> {
		const map = new Map<string, string>()
		const files = (await readdir(iconsDir)).filter((f) => f.endsWith('.json'))
		await Promise.all(
			files.map(async (f) => {
				const canonical = f.slice(0, -5)
				try {
					const meta = JSON.parse(
						await readFile(join(iconsDir, f), 'utf-8'),
					) as LucideMeta
					for (const alias of aliasNames(meta)) {
						if (!map.has(alias)) map.set(alias, canonical)
					}
				} catch {
					// Ignore malformed metadata files.
				}
			}),
		)
		return map
	}

	return {
		id: 'lucide',
		cssMode: () => 'mask',
		vendored: () => existsSync(iconsDir),

		async vendor() {
			if (isFresh(dir)) return
			await sparseClone(REPO, dir, ['icons'])
		},

		async search(query, opts) {
			const names = (await readdir(iconsDir))
				.filter((f) => f.endsWith('.svg'))
				.map((f) => f.slice(0, -4))
			const q = query.toLowerCase()
			const byName = names.filter((n) => n.includes(q))
			// 名字没命中的再查 aliases/tags/categories(命中旧名时返回规范名)
			const rest = names.filter((n) => !n.includes(q))
			const byMeta = (
				await Promise.all(
					rest.map(async (n) => {
						try {
							const meta = JSON.parse(
								await readFile(join(iconsDir, `${n}.json`), 'utf-8'),
							) as LucideMeta
							const terms = [
								...aliasNames(meta),
								...(meta.tags ?? []),
								...(meta.categories ?? []),
							]
							return terms.some((t) => t.toLowerCase().includes(q)) ? n : null
						} catch {
							return null
						}
					}),
				)
			).filter((n): n is string => n !== null)

			const all = [...byName, ...byMeta]
			const limit = opts?.limit ?? 64
			return {
				hits: all.slice(0, limit).map((name) => ({ set: 'lucide', name })),
				total: all.length,
				sets: { lucide: { title: 'Lucide', license: LICENSE.spdx } },
			}
		},

		async resolve(refs) {
			const direct = await Promise.all(
				refs.map(async (ref) => {
					try {
						const svg = await readFile(
							join(iconsDir, `${ref.name}.svg`),
							'utf-8',
						)
						const normalized = normalizeSvg(svg)
						if (normalized) {
							return { ref, ...normalized, license: LICENSE } as ResolvedIcon
						}
					} catch {
						// Fall through to alias lookup.
					}
					return null
				}),
			)
			const needAlias = direct.some((item) => item === null)
			const aliases = needAlias ? await loadAliasMap() : null
			const resolved = await Promise.all(
				refs.map(async (ref, i) => {
					const hit = direct[i]
					if (hit) return hit
					const canonical = aliases?.get(ref.name)
					if (!canonical) return null
					try {
						const svg = await readFile(
							join(iconsDir, `${canonical}.svg`),
							'utf-8',
						)
						const normalized = normalizeSvg(svg)
						if (normalized) {
							return { ref, ...normalized, license: LICENSE } as ResolvedIcon
						}
					} catch {
						// Missing canonical SVG.
					}
					return null
				}),
			)
			const icons: ResolvedIcon[] = []
			const missing: typeof refs = []
			for (let i = 0; i < refs.length; i++) {
				const icon = resolved[i]
				if (icon) icons.push(icon)
				else missing.push(refs[i]!)
			}
			return { icons, missing }
		},
	}
}
