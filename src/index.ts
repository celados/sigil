#!/usr/bin/env bun

import { createCli } from '@celados/argc'

import packageJson from '../package.json' with { type: 'json' }
import { router } from './router.ts'
import { embedSkill } from './skill.embed.ts' with { type: 'macro' }

const app = createCli(router, {
	name: 'sigil',
	version: packageJson.version,
	description: 'Agent-friendly icon package manager: search → add → etch',
	skill: embedSkill(),
})

process.exit(await app.run())
