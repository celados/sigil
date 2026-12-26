import { defineBase, domainError } from '@celados/argc'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import * as v from 'valibot'

import type { FlatEntry, Manifest } from '../manifest.ts'
import type { IconRef } from '../ref.ts'

import { effectiveName, ManifestError } from '../manifest.ts'
import { bundledSourceSets, sourceFor } from '../source/registry.ts'

type DomainCode =
	| 'ALIAS_REQUIRES_SINGLE_REF'
	| 'ATLAS_REQUIRES_COMPONENT_RENDERER'
	| 'MODULES_UNSUPPORTED'
	| 'MODULES_ATLAS'
	| 'MODULES_OUTPUT_IS_DIRECTORY'
	| 'COMPONENT_COLLISION'
	| 'CONFLICTING_RENDERERS'
	| 'ICON_NOT_FOUND'
	| 'INVALID_ALIAS'
	| 'INVALID_MANIFEST'
	| 'INVALID_REF'
	| 'INVALID_SET'
	| 'MANIFEST_EMPTY'
	| 'MANIFEST_MISSING'
	| 'PRESET_INVALID'
	| 'MISSING_UPSTREAM'
	| 'RENDER_FAILED'
	| 'SET_OPTIONS_REQUIRE_SINGLE_SET'
	| 'UPSTREAM_ERROR'

export function fail(code: DomainCode, message: string): never {
	throw domainError(code, message)
}

/** 网络/API 错误统一收口为 CLI 错误消息,不漏 stack trace */
export async function attempt<T>(promise: Promise<T>): Promise<T> {
	try {
		return await promise
	} catch (e) {
		fail('UPSTREAM_ERROR', (e as Error).message)
	}
}

export function cssModeFor(
	manifest: Manifest,
	set: string,
	vendorRoot: string,
) {
	return manifest[set]?.cssMode ?? sourceFor(set, vendorRoot).cssMode?.(set)
}

/** Base 名 + set.variant → 上游实际 ref */
export function effectiveRef(
	manifest: Manifest,
	entry: FlatEntry,
	vendorRoot: string,
): IconRef {
	const name = effectiveName(
		entry.name,
		manifest[entry.set]?.variant,
		sourceFor(entry.set, vendorRoot).defaultVariant,
	)
	return { set: entry.set, name }
}

export function sourceRows(vendorRoot: string) {
	const bundled = bundledSourceSets.map((set) => {
		const source = sourceFor(set, vendorRoot)
		const cssMode = source.cssMode?.(set)
		return {
			set,
			...(cssMode ? { cssMode } : {}),
			...(source.defaultVariant
				? { defaultVariant: source.defaultVariant }
				: {}),
			mode: 'bundled' as const,
		}
	})
	return {
		bundled,
		fallback: {
			set: '<iconify-set>',
			cssMode: 'manifest-required',
			mode: 'iconify-api' as const,
		},
	}
}

export const base = defineBase({
	jsonSchema: toStandardJsonSchema,
	mapError: (err) =>
		err instanceof ManifestError
			? domainError('INVALID_MANIFEST', err.message)
			: undefined,
}).provide(() => ({
	// The vendor cache is user-level by design: projects share one copy and
	// never receive a transient node_modules-like directory.
	vendorRoot: join(
		process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'),
		'sigil',
		'icons',
	),
}))

export const manifestCmd = base
	.input({
		manifest: v.pipe(
			v.optional(v.string(), 'icons.json'),
			v.description('Path to the icon manifest file'),
		),
	})
	.provide(({ input }) => ({
		manifestPath: resolve(input.manifest),
	}))

// Refs stay domain identifiers (`set/name`); command syntax is always an object.
