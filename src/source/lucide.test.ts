import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createLucideSource, normalizeSvg } from './lucide.ts'

// 真实 lucide 上游 SVG 形状:根属性带描边语义
const FIXTURE = `<svg
  xmlns="http://www.w3.org/2000/svg"
  width="24"
  height="24"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" />
</svg>`

describe('normalizeSvg', () => {
	test('keeps root stroke semantics by wrapping body in <g>', () => {
		const result = normalizeSvg(FIXTURE)!
		expect(result.viewBox).toBe('0 0 24 24')
		expect(result.body).toContain('<g fill="none" stroke="currentColor"')
		expect(result.body).toContain('stroke-width="2"')
		expect(result.body).toContain(
			'<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"',
		)
	})

	test('rejects non-svg input', () => {
		expect(normalizeSvg('not svg')).toBeNull()
	})
})

describe('lucide aliases', () => {
	const dirs: string[] = []
	afterEach(() => {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
	})

	test('resolves renamed aliases and returns canonical names from search', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'sigil-lucide-alias-'))
		dirs.push(dir)
		const iconsDir = join(dir, 'icons')
		mkdirSync(iconsDir, { recursive: true })
		writeFileSync(join(iconsDir, 'triangle-exclamation-point.svg'), FIXTURE)
		writeFileSync(
			join(iconsDir, 'triangle-exclamation-point.json'),
			JSON.stringify({
				tags: ['warning'],
				categories: ['notifications'],
				aliases: [
					{ name: 'alert-triangle', deprecated: true },
					{ name: 'triangle-alert' },
				],
			}),
		)
		writeFileSync(join(iconsDir, 'trash.svg'), FIXTURE)
		writeFileSync(
			join(iconsDir, 'trash.json'),
			JSON.stringify({
				tags: ['delete'],
				aliases: ['trash-2'],
			}),
		)

		const source = createLucideSource(dir)

		// Old alias names keep resolving cleanly (preserving requested ref for manifest matching)
		const resolved = await source.resolve([
			{ set: 'lucide', name: 'triangle-alert' },
			{ set: 'lucide', name: 'trash-2' },
			{ set: 'lucide', name: 'nonexistent-icon' },
		])
		expect(resolved.missing).toEqual([
			{ set: 'lucide', name: 'nonexistent-icon' },
		])
		expect(resolved.icons.map((i) => i.ref)).toEqual([
			{ set: 'lucide', name: 'triangle-alert' },
			{ set: 'lucide', name: 'trash-2' },
		])

		// Searching by old alias returns the canonical icon name
		const byAlias = await source.search('triangle-alert')
		expect(byAlias.hits).toEqual([
			{ set: 'lucide', name: 'triangle-exclamation-point' },
		])
		const byTrashAlias = await source.search('trash-2')
		expect(byTrashAlias.hits).toEqual([{ set: 'lucide', name: 'trash' }])
	})
})

// 真实 vendor(网络 + git):SIGIL_E2E=1 bun test 时跑
describe.skipIf(!process.env['SIGIL_E2E'])('lucide e2e', () => {
	const source = createLucideSource('.scratch/vendor-test/lucide')

	test('vendor + search + resolve', async () => {
		await source.vendor!()
		expect(source.vendored!()).toBe(true)

		const result = await source.search('house', { limit: 10 })
		expect(result.hits.length).toBeGreaterThan(0)
		expect(result.hits[0]!.set).toBe('lucide')

		const { icons, missing } = await source.resolve([
			{ set: 'lucide', name: 'house' },
			{ set: 'lucide', name: 'definitely-not-real-zzz' },
		])
		expect(icons).toHaveLength(1)
		expect(icons[0]!.viewBox).toBe('0 0 24 24')
		expect(icons[0]!.body).toContain('stroke="currentColor"')
		expect(missing).toEqual([
			{ set: 'lucide', name: 'definitely-not-real-zzz' },
		])
	}, 120_000)
})
