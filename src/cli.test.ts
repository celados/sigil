import { createClient, verify } from '@celados/argc'
import {
	afterEach,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from 'bun:test'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import add from './commands/add.ts'
import etch from './commands/etch.ts'
import list from './commands/list.ts'
import preset from './commands/preset.ts'
import remove from './commands/remove.ts'
import search from './commands/search.ts'
import sources from './commands/sources.ts'
import use from './commands/use.ts'

const router = { use, sources, search, add, preset, remove, list, etch }

// The release artifact: `vp build` compiles src/docs and commands.md into one
// executable file, so the documentation surface exists only there.
const ROOT = join(import.meta.dir, '..')
const BIN = join(ROOT, 'dist', 'sigil')

// Each case spawns the bundle; a loaded machine can exceed the 5 s default.
setDefaultTimeout(30_000)

beforeAll(() => {
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: ROOT })
	if (build.exitCode !== 0) {
		throw new Error(`bun run build failed:\n${build.stderr.toString()}`)
	}
}, 120_000)

const tempDirs: string[] = []

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true })
	}
})

function run(args: string[]) {
	const cwd = mkdtempSync(join(tmpdir(), 'sigil-cli-'))
	tempDirs.push(cwd)
	const result = Bun.spawnSync({
		cmd: [process.execPath, BIN, ...args],
		cwd,
		stdout: 'pipe',
		stderr: 'pipe',
		env: { ...process.env, XDG_CACHE_HOME: join(cwd, 'cache') },
	})
	return {
		cwd,
		exitCode: result.exitCode,
		stdout: result.stdout.toString(),
		stderr: result.stderr.toString(),
	}
}

function errorOf(text: string) {
	const doc = Bun.YAML.parse(text) as {
		$sigil?: { error?: { code: string; message: string; retryable: boolean } }
	}
	return doc.$sigil?.error
}

describe('command surface', () => {
	test('router schema, positionals, and examples pass verify()', async () => {
		const result = await verify(router, { name: 'sigil' })

		expect(result.commands).toBe(8)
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

	test('domain failures carry an UPPER_SNAKE code and a retryable flag', async () => {
		const client = createClient(router)
		const error = await client
			.add({ refs: ['lucide/house+menu'] })
			.catch(
				(e: unknown) => e as { body: { code: string; retryable: boolean } },
			)

		expect(error).toMatchObject({
			body: { code: 'INVALID_REF', retryable: false },
		})
	})
})

describe('built bundle', () => {
	test('--help lists commands and folds the low-frequency ones', () => {
		const { exitCode, stdout } = run(['--help'])

		expect(exitCode).toBe(0)
		expect(stdout).toContain('sigil')
		expect(stdout).toContain('add')
		expect(stdout).toContain('etch')
	})

	test('@doc.list names the guides with their descriptions', () => {
		const { exitCode, stdout } = run(['@doc.list'])

		expect(exitCode).toBe(0)
		expect(stdout).toContain('guide.md')
		expect(stdout).toContain('outputs.md')
		expect(stdout).toContain('commands.md')
	})

	test('commands.md exposes structured add input with shared manifest field', () => {
		const { exitCode, stdout } = run(['@doc.peek', 'commands.md::add'])

		expect(exitCode).toBe(0)
		expect(stdout).toContain('manifest?: string = "icons.json"')
		expect(stdout).toContain('refs: string[]')
		expect(stdout).toContain('as?: string')
	})

	test('folded commands stay peekable', () => {
		const toc = run(['@doc.toc', 'commands.md'])
		expect(toc.exitCode).toBe(0)
		expect(toc.stdout).toContain('sources')
		expect(toc.stdout).toContain('preset')

		const peek = run(['@doc.peek', 'commands.md::sources'])
		expect(peek.exitCode).toBe(0)
		expect(peek.stdout).toContain('sources')
		expect(peek.stdout).not.toContain('manifest?:')
	})

	test('search scope is one set field without an all toggle', () => {
		const { exitCode, stdout } = run(['@doc.peek', 'commands.md::search'])

		expect(exitCode).toBe(0)
		expect(stdout).toContain('set?: "*" | string')
		expect(stdout).not.toContain('all?:')
	})

	test('etch offers the Flutter and SwiftUI targets as formats', () => {
		const { exitCode, stdout } = run(['@doc.peek', 'commands.md::etch'])

		expect(exitCode).toBe(0)
		expect(stdout).toContain('format?: "css" | "dart" | "swift"')
	})

	test('sources returns structured YAML on stdout', () => {
		const { exitCode, stdout, stderr } = run(['sources', '{}'])

		expect(exitCode).toBe(0)
		expect(stdout).toContain('bundled:')
		expect(stdout).toContain('mode: bundled')
		expect(stderr).toBe('')
	})

	test('search rejects the removed all toggle as a usage error', () => {
		const { exitCode, stdout, stderr } = run([
			'search',
			"{ query: 'house', all: true }",
		])

		expect(exitCode).toBe(64)
		expect(stderr).toBe('')
		expect(errorOf(stdout)).toMatchObject({
			code: 'INVALID_INPUT',
			retryable: false,
		})
		expect(stdout).toContain('at: all')
		expect(stdout).toContain('unknown key')
	})

	test('unknown command is a usage error with a did-you-mean', () => {
		const { exitCode, stdout, stderr } = run(['ad'])

		expect(exitCode).toBe(64)
		expect(stderr).toBe('')
		expect(errorOf(stdout)?.code).toBe('UNKNOWN_COMMAND')
	})

	test('add rejects separator DSL as a domain failure on stderr', () => {
		const { cwd, exitCode, stdout, stderr } = run([
			'add',
			"{ refs: ['lucide/house+menu'] }",
		])

		expect(exitCode).toBe(1)
		expect(stdout).toBe('')
		expect(errorOf(stderr)?.code).toBe('INVALID_REF')
		expect(existsSync(join(cwd, 'icons.json'))).toBe(false)
	})

	test('add rejects invalid as identifier with INVALID_ALIAS instead of COMPONENT_COLLISION', async () => {
		const client = createClient(router)
		const dir = mkdtempSync(join(tmpdir(), 'sigil-alias-'))
		tempDirs.push(dir)
		const manifestPath = join(dir, 'icons.json')
		const error = await client
			.add({ refs: ['lucide/house'], as: 'foo-bar', manifest: manifestPath })
			.catch(
				(e: unknown) =>
					e as { body: { code: string; message: string; retryable: boolean } },
			)

		expect(error).toMatchObject({
			body: { code: 'INVALID_ALIAS', retryable: false },
		})
	})

	test('malformed or legacy manifest fails with INVALID_MANIFEST instead of RUNTIME_ERROR', () => {
		const dir = mkdtempSync(join(tmpdir(), 'sigil-bad-manifest-'))
		tempDirs.push(dir)
		const badJson = join(dir, 'bad.json')
		writeFileSync(badJson, 'not-json')
		const r1 = run(['list', `{ manifest: '${badJson}' }`])
		expect(r1.exitCode).toBe(1)
		expect(errorOf(r1.stderr)?.code).toBe('INVALID_MANIFEST')

		const legacy = join(dir, 'legacy.json')
		writeFileSync(
			legacy,
			JSON.stringify({ lucide: { prefix: 'Lu', icons: ['house'] } }),
		)
		const r2 = run(['list', `{ manifest: '${legacy}' }`])
		expect(r2.exitCode).toBe(1)
		expect(errorOf(r2.stderr)?.code).toBe('INVALID_MANIFEST')
	})

	test('search accepts positional query argument', () => {
		const peek = run(['@doc.peek', 'commands.md::search'])
		expect(peek.exitCode).toBe(0)
		expect(peek.stdout).toContain('sigil search <query>')

		const dir = mkdtempSync(join(tmpdir(), 'sigil-search-pos-'))
		tempDirs.push(dir)
		const iconsDir = join(dir, 'cache', 'sigil', 'icons', 'lucide', 'icons')
		mkdirSync(iconsDir, { recursive: true })
		writeFileSync(
			join(iconsDir, 'triangle-exclamation-point.svg'),
			'<svg viewBox="0 0 24 24"><path d="M12 2L2 22h20z"/></svg>',
		)
		writeFileSync(
			join(iconsDir, 'triangle-exclamation-point.json'),
			JSON.stringify({ aliases: [{ name: 'triangle-alert' }] }),
		)
		writeFileSync(
			join(dir, 'icons.json'),
			JSON.stringify({ lucide: { icons: [] } }),
		)
		const res = Bun.spawnSync({
			cmd: [process.execPath, BIN, 'search', 'triangle-alert'],
			cwd: dir,
			stdout: 'pipe',
			stderr: 'pipe',
			env: { ...process.env, XDG_CACHE_HOME: join(dir, 'cache') },
		})
		expect(res.exitCode, res.stderr.toString()).toBe(0)
		expect(res.stdout.toString()).toContain('lucide/triangle-exclamation-point')
	})

	test('guide.md documents swift alongside dart', () => {
		const peek = run(['@doc.peek', 'guide.md'])
		expect(peek.exitCode).toBe(0)
		expect(peek.stdout).toContain("format: 'swift'")
	})
})
