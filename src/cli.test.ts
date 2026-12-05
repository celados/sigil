import { createClient, verify } from '@celados/argc'
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { router } from './router.ts'

const tempDirs: string[] = []

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true })
	}
})

function run(args: string[]) {
	const cwd = mkdtempSync(join(tmpdir(), 'sigil-cli-'))
	tempDirs.push(cwd)
	return {
		cwd,
		result: Bun.spawnSync({
			cmd: [process.execPath, join(import.meta.dir, 'index.ts'), ...args],
			cwd,
			stdout: 'pipe',
			stderr: 'pipe',
			env: {
				...process.env,
				XDG_CACHE_HOME: join(cwd, 'cache'),
			},
		}),
	}
}

describe('argc command surface', () => {
	test('router schema, positionals, and examples pass verify()', async () => {
		const result = await verify(router, { name: 'sigil' })

		expect(result.commands).toBe(8)
	})

	test('schema exposes structured add input with shared manifest field', () => {
		const { result } = run(['@schema', 'add'])
		const stdout = result.stdout.toString()

		expect(result.exitCode).toBe(0)
		expect(stdout).toContain('manifest?: string = "icons.json"')
		expect(stdout).toContain('refs: string[]')
		expect(stdout).toContain('as?: string')
	})

	test('bare @schema folds low-frequency commands while keeping them expandable', () => {
		const { result: bare } = run(['@schema'])
		const bareOut = bare.stdout.toString()

		expect(bare.exitCode).toBe(0)
		expect(bareOut).toContain('### + 2 — folded commands')
		expect(bareOut).toContain('sources —')
		expect(bareOut).toContain('preset —')

		const { result: sources } = run(['@schema', 'sources'])
		expect(sources.exitCode).toBe(0)
		expect(sources.stdout.toString()).toContain('### sources')
		expect(sources.stdout.toString()).not.toContain('manifest?:')
	})

	test('shared manifest input resolves custom manifest path via provide()', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'sigil-client-'))
		tempDirs.push(dir)
		const manifestPath = join(dir, 'custom-icons.json')
		writeFileSync(
			manifestPath,
			JSON.stringify({ lucide: { icons: ['house'] } }),
		)

		const client = createClient(router)
		const listed = await client.list({ manifest: manifestPath })

		expect(listed.libraries).toEqual([{ set: 'lucide', cssMode: 'mask' }])
		expect(listed.icons).toEqual([
			{
				id: 'lucide/house',
				resolved: 'lucide/house',
				component: 'IconHouse',
			},
		])
	})

	test('sources returns structured YAML on stdout', () => {
		const { result } = run(['sources', '{}'])
		const stdout = result.stdout.toString()

		expect(result.exitCode).toBe(0)
		expect(stdout).toContain('bundled:')
		expect(stdout).toContain('mode: bundled')
		expect(result.stderr.toString()).toBe('')
	})

	test('search scope is one set field without an all toggle', () => {
		const { result } = run(['@schema', 'search'])
		const stdout = result.stdout.toString()

		expect(result.exitCode).toBe(0)
		expect(stdout).toContain('set?: "*" | string')
		expect(stdout).not.toContain('all?:')
	})

	test('search rejects the removed all toggle', () => {
		const { result } = run(['search', "{ query: 'house', all: true }"])

		expect(result.exitCode).toBe(1)
		expect(result.stderr.toString()).toContain('at: all')
		expect(result.stderr.toString()).toContain('unknown key')
	})

	test('etch offers the Flutter and SwiftUI targets as formats', () => {
		const { result } = run(['@schema', 'etch'])

		expect(result.exitCode).toBe(0)
		expect(result.stdout.toString()).toContain(
			'format?: "css" | "dart" | "swift"',
		)
	})

	test('add rejects separator DSL as an invalid ref', () => {
		const { cwd, result } = run(['add', "{ refs: ['lucide/house+menu'] }"])

		expect(result.exitCode).toBe(1)
		expect(result.stderr.toString()).toContain('code: invalid_ref')
		expect(result.stdout.toString()).toBe('')
		expect(existsSync(join(cwd, 'icons.json'))).toBe(false)
	})
})
