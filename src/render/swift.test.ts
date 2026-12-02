import { describe, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CssMode } from '../source/types.ts'
import type { NamedIcon } from './types.ts'

import { hoistPresentation } from '../svg-attrs.ts'
import { arcToCubics } from './geometry.ts'
import { swiftMemberName, swiftRenderer } from './swift.ts'

const root = join(import.meta.dir, '../..')

function named(
	ref: string,
	componentName: string,
	viewBox: string,
	svg: string,
	cssMode: CssMode,
): NamedIcon {
	const [set, name] = ref.split('/') as [string, string]
	const { body, attrs } = hoistPresentation(svg)
	return {
		ref: { set, name },
		body,
		attrs,
		viewBox,
		componentName,
		fileName: componentName
			.slice(4)
			.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
			.toLowerCase(),
		cssMode,
		license: { spdx: 'ISC' },
	}
}

const LUCIDE =
	'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"'
const lucide = (name: string, component: string, inner: string) =>
	named(
		`lucide/${name}`,
		component,
		'0 0 24 24',
		`<g ${LUCIDE}>${inner}</g>`,
		'mask',
	)

const house = lucide(
	'house',
	'IconHome',
	'<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
)
const circleCheck = lucide(
	'circle-check',
	'IconCircleCheck',
	'<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
)
const repeatIcon = lucide(
	'repeat',
	'IconRepeat',
	'<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/>',
)
const duotone = named(
	'ph/square',
	'IconSquare',
	'0 0 256 256',
	'<g fill="currentColor"><rect x="32" y="32" width="192" height="192" rx="8" opacity="0.2"/><path d="M40 40h176v176H40z" fill="none" stroke="currentColor" stroke-width="16"/></g>',
	'mask',
)
const logo = named(
	'svgl/demo',
	'IconLogo',
	'0 0 64 64',
	`<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f97316"/><stop offset="1" stop-color="#7c3aed"/></linearGradient>
<radialGradient id="r" cx="32" cy="32" r="20" gradientUnits="userSpaceOnUse" gradientTransform="translate(4 0)"><stop offset="0" stop-color="#fde047"/><stop offset="100%" style="stop-color:#16a34a;stop-opacity:.6"/></radialGradient>
<clipPath id="c"><circle cx="32" cy="32" r="28"/></clipPath>
<mask id="m"><rect width="64" height="64" fill="#fff"/><circle cx="46" cy="18" r="8" fill="#000"/></mask>
<filter id="b"><feGaussianBlur stdDeviation="2"/></filter>
</defs>
<g clip-path="url(#c)"><rect width="64" height="64" fill="url(#g)"/></g>
<g mask="url(#m)" transform="rotate(15 32 32)"><rect x="16" y="16" width="32" height="32" rx="6" fill="url(#r)"/></g>
<path d="M8 56h48" stroke="#0ea5e9" stroke-width="4" stroke-linecap="round" filter="url(#b)"/>
<circle cx="12" cy="12" r="5" fill="#111" stroke="currentColor" stroke-width="2" opacity=".8"/>`,
	'image',
)

const icons = [house, circleCheck, repeatIcon, duotone, logo]

describe('swiftMemberName', () => {
	test('strips Icon prefix and lowercases the first character', () => {
		expect(swiftMemberName('IconHome')).toBe('home')
		expect(swiftMemberName('IconCircleCheck')).toBe('circleCheck')
	})

	test('escapes Swift keywords with backticks', () => {
		expect(swiftMemberName('IconRepeat')).toBe('`repeat`')
		expect(swiftMemberName('IconSwitch')).toBe('`switch`')
		expect(swiftMemberName('IconDefault')).toBe('`default`')
	})

	test('keeps icon prefix when stripped name starts with a digit', () => {
		expect(swiftMemberName('Icon1password')).toBe('icon1password')
		expect(swiftMemberName('Icon2fa')).toBe('icon2fa')
	})
})

describe('arcToCubics', () => {
	test('converts a semicircle into two 90-degree cubic segments ending at target', () => {
		const segs = arcToCubics(2, 12, {
			k: 'A',
			rx: 10,
			ry: 10,
			rotation: 0,
			large: true,
			sweep: false,
			x: 22,
			y: 12,
		})
		expect(segs).toHaveLength(2)
		expect(segs[0]!.x).toBeCloseTo(12, 4)
		expect(segs[0]!.y).toBeCloseTo(22, 4)
		expect(segs[1]!.x).toBe(22)
		expect(segs[1]!.y).toBe(12)
	})
})

describe('swift output', () => {
	test('emits Sendable static members on SigilIconData with SwiftUI only', () => {
		const [file] = swiftRenderer.render(icons)
		expect(file!.path).toBe('SigilIcons.swift')
		expect(file!.content).toContain('import SwiftUI')
		expect(file!.content).toContain('public struct SigilIconData: Sendable')
		expect(file!.content).toContain('public static let home = SigilIconData(')
		expect(file!.content).toContain(
			'public static let circleCheck = SigilIconData(',
		)
		expect(file!.content).toContain(
			'public static let `repeat` = SigilIconData(',
		)
		expect(file!.content).toContain('public struct SigilIcon: View')
		expect(file!.content).not.toContain('import UIKit')
		expect(file!.content).not.toContain('import AppKit')
	})

	test('converts arcs into SwiftUI Path addCurve calls at etch time', () => {
		const [file] = swiftRenderer.render([circleCheck])
		expect(file!.content).toContain('p.move(to: CGPoint(')
		expect(file!.content).toContain('p.addCurve(to: CGPoint(')
		expect(file!.content).toContain('p.addLine(to: CGPoint(')
		expect(file!.content).toContain('p.closeSubpath()')
	})

	test('atlas sidecar emits SigilIconAtlas and sigilIconAtlasItems', () => {
		const files = swiftRenderer.render(icons, {
			atlas: true,
			atlasFileName: 'SigilIcons.atlas.swift',
		})
		expect(files.map((f) => f.path)).toEqual([
			'SigilIcons.swift',
			'SigilIcons.atlas.swift',
		])
		expect(files[1]!.content).toContain('public let sigilIconAtlasItems')
		expect(files[1]!.content).toContain('public struct SigilIconAtlas: View')
		expect(files[1]!.content).toContain('icon: .home')
		expect(files[1]!.content).toContain('icon: .`repeat`')
	})

	test('modules emits _shell.swift and one file per icon', () => {
		const files = swiftRenderer.renderModules!(icons)
		expect(files.map((f) => f.path)).toEqual([
			'_shell.swift',
			'IconHome.swift',
			'IconCircleCheck.swift',
			'IconRepeat.swift',
			'IconSquare.swift',
			'IconLogo.swift',
		])
		expect(files[0]!.content).toContain('public struct SigilIcon: View')
		expect(files[1]!.content).toContain('extension SigilIconData {')
		expect(files[1]!.content).toContain(
			'public static let home = SigilIconData(',
		)
	})
})

const swiftc = process.platform === 'darwin' ? Bun.which('swiftc') : null

test.skipIf(!swiftc)(
	'generated SwiftUI files typecheck cleanly under Swift 6 strict concurrency',
	() => {
		const dir = join(root, '.scratch/swift-typecheck')
		rmSync(dir, { recursive: true, force: true })
		mkdirSync(join(dir, 'single'), { recursive: true })
		mkdirSync(join(dir, 'modules'), { recursive: true })

		const usage = `import SwiftUI

struct UsageView: View {
  var body: some View {
    HStack {
      SigilIcon(.home)
      SigilIcon(.circleCheck, size: 20, strokeWidth: 1.5)
      SigilIcon(.repeat, size: 16, color: .accentColor, accessibilityLabel: "Repeat")
      SigilIcon(.square, size: nil)
        .frame(width: 24, height: 24)
        .foregroundStyle(.secondary)
      SigilIcon(.logo, size: 32)
    }
  }
}
`

		// 1. Single file + atlas + usage
		const singleFiles = swiftRenderer.render(icons, {
			atlas: true,
			atlasFileName: 'SigilIcons.atlas.swift',
		})
		const singlePaths: string[] = []
		for (const file of singleFiles) {
			const p = join(dir, 'single', file.path)
			writeFileSync(p, file.content)
			singlePaths.push(p)
		}
		const usagePath = join(dir, 'single', 'Usage.swift')
		writeFileSync(usagePath, usage)
		singlePaths.push(usagePath)

		const singleProc = Bun.spawnSync([
			swiftc!,
			'-typecheck',
			'-swift-version',
			'6',
			'-warnings-as-errors',
			'-parse-as-library',
			...singlePaths,
		])
		expect(
			singleProc.exitCode,
			singleProc.stdout.toString() + singleProc.stderr.toString(),
		).toBe(0)

		// 2. Modules layout + usage
		const moduleFiles = swiftRenderer.renderModules!(icons)
		const modulePaths: string[] = []
		for (const file of moduleFiles) {
			const p = join(dir, 'modules', file.path)
			writeFileSync(p, file.content)
			modulePaths.push(p)
		}
		const modUsagePath = join(dir, 'modules', 'Usage.swift')
		writeFileSync(modUsagePath, usage)
		modulePaths.push(modUsagePath)

		const modProc = Bun.spawnSync([
			swiftc!,
			'-typecheck',
			'-swift-version',
			'6',
			'-warnings-as-errors',
			'-parse-as-library',
			...modulePaths,
		])
		expect(
			modProc.exitCode,
			modProc.stdout.toString() + modProc.stderr.toString(),
		).toBe(0)
	},
	60_000,
)
