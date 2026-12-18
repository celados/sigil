import { installBrowserProbe } from '@celados/harness/browser'
import { runBrowserSuite } from '@celados/harness/browser/suite'
import solid from '@solidjs/vite-plugin'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite-plus'

import { reactRenderer } from '../src/render/react.ts'
import { solidRenderer } from '../src/render/solid.ts'

const icon = {
	ref: { set: 'lucide', name: 'house' },
	body: '<path d="M3 3"/>',
	viewBox: '0 0 24 24',
	componentName: 'IconHouse',
	attrs: {},
	fileName: 'house',
}
async function compile(renderer) {
	const root = await mkdtemp(resolve('.atlas-'))
	try {
		for (const file of renderer.render([icon], { atlas: true })) {
			await Bun.write(resolve(root, file.path), file.content)
		}
		const mount =
			renderer === solidRenderer
				? "import { render } from '@solidjs/web'; window.unmount = render(() => <IconAtlas/>, document.body)"
				: "import { createRoot } from 'react-dom/client'; const root = createRoot(document.body); root.render(<IconAtlas/>); window.unmount = () => root.unmount()"
		const entry = resolve(root, 'entry.tsx')
		await Bun.write(entry, "import { IconAtlas } from './icons.atlas';" + mount)
		const output = await build({
			root,
			configFile: false,
			logLevel: 'error',
			plugins: renderer === solidRenderer ? [solid()] : [],
			build: {
				write: false,
				minify: false,
				rolldownOptions: {
					input: entry,
					output: {
						entryFileNames: 'atlas.js',
						codeSplitting: {
							groups: [{ name: 'vendor', test: /node_modules/ }],
						},
					},
				},
			},
		})
		return new Map(
			output.output
				.filter((x) => x.type === 'chunk')
				.map((x) => ['/' + x.fileName, x.code]),
		)
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

const browser = await chromium.launch({ channel: 'chromium' })
try {
	await runBrowserSuite(
		{ scope: 'Generated React and Solid icon atlases' },
		async (check) => {
			for (const renderer of [solidRenderer, reactRenderer]) {
				const modules = await compile(renderer)
				const page = await browser.newPage()
				const errors = []
				page.on('pageerror', (error) => errors.push(error.message))
				page.setDefaultTimeout(5000)
				await page.route('**/*', (route) => {
					const path = new URL(route.request().url()).pathname
					if (path === '/')
						return route.fulfill({
							contentType: 'text/html',
							body: '<!doctype html><body><script type="module" src="/atlas.js"></script></body>',
						})
					const body = modules.get(path)
					if (body)
						return route.fulfill({ contentType: 'text/javascript', body })
					return route.abort()
				})
				await page.addInitScript(installBrowserProbe, {
					include: '^/atlas\\.js$',
				})
				// Never write to the operator's clipboard.
				await page.addInitScript(() =>
					Object.defineProperty(navigator, 'clipboard', {
						value: { writeText: async () => {} },
					}),
				)
				await page.goto('https://sigil.test/')
				const tile = page.getByRole('button', { name: 'Copy lucide/house' })
				await tile.click()
				await page.getByText('Copied', { exact: true }).waitFor()
				await check(page, async () => {
					await page.evaluate(() => window.unmount())
					await tile.waitFor({ state: 'detached' })
				})
				assert.deepEqual(errors, [])
				await page.close()
			}
		},
	)
} finally {
	await browser.close()
}
