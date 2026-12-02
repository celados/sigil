import type { Element, Node } from '../svg-attrs.ts'
import type { Affine, Command } from './geometry.ts'
import type { NamedIcon } from './types.ts'

import { parse, SHAPES } from '../svg-attrs.ts'
import {
	attr,
	GEOMETRY,
	IDENTITY,
	isIdentity,
	multiply,
	parsePath,
	parseTransform,
	pathBounds,
	shapePath,
} from './geometry.ts'

/**
 * Shared SVG → paint tree IR used by native Canvas renderers (dart, swift).
 * Converts SVG elements, gradients, clips, masks, transforms and opacity into
 * a deterministic paint tree in viewBox units.
 */

export type Color = { argb: number } | { alpha: number }
export type Stop = { offset: number; color: Color }
export type Spread = 'pad' | 'reflect' | 'repeat'
export type Paint =
	| { kind: 'color'; color: Color }
	| {
			kind: 'linear'
			x1: number
			y1: number
			x2: number
			y2: number
			stops: Stop[]
			transform?: Affine
			spread: Spread
	  }
	| {
			kind: 'radial'
			cx: number
			cy: number
			r: number
			fx: number
			fy: number
			fr: number
			stops: Stop[]
			transform?: Affine
			spread: Spread
	  }

export type Shape = {
	type: 'shape'
	cmds: Command[]
	evenodd: boolean
	fill?: Paint
	stroke?: Paint
	/** Absent: the icon's own stroke width, which the widget can replace. */
	strokeWidth?: number
	cap: string
	join: string
	miter: number
	/** Gaussian blur sigma, user space. */
	blur?: number
	/** paint-order puts the stroke under the fill. */
	strokeFirst?: true
}
export type ClipPart = { cmds: Command[]; evenodd: boolean; transform?: Affine }
export type Group = {
	type: 'group'
	children: IrNode[]
	transform?: Affine
	opacity?: number
	clip?: ClipPart[]
	mask?: { nodes: IrNode[]; alpha: boolean }
}
export type IrNode = Shape | Group

// ---------------------------------------------------------------------------
// SVG → paint tree

const INHERITED = new Set([
	'fill',
	'stroke',
	'stroke-width',
	'stroke-linecap',
	'stroke-linejoin',
	'stroke-miterlimit',
	'fill-rule',
	'fill-opacity',
	'stroke-opacity',
	'clip-rule',
	'color',
	'visibility',
	'paint-order',
])
const LOCAL = new Set([
	'opacity',
	'transform',
	'clip-path',
	'mask',
	'filter',
	'display',
])
/** Attributes that never change how a shape paints. */
const INERT = new Set([
	'id',
	'class',
	'xml:space',
	'version',
	'enable-background',
	'overflow',
	'flex',
	'max-height',
	'max-width',
	'shape-rendering',
	'image-rendering',
	'text-rendering',
	'color-interpolation',
	'color-interpolation-filters',
	'color-rendering',
	'stroke-dashoffset',
	'font-family',
	'font-size',
	'font-weight',
	'font-style',
	'letter-spacing',
	'word-spacing',
	'mask-type',
	'isolation',
])
/** Unsupported features that are harmless when switched off. */
const OFF_WHEN_NONE = new Set(['stroke-dasharray', 'mix-blend-mode'])
const COLOR_PROPERTIES = new Set(['fill', 'stroke', 'color', 'stop-color'])
/** Elements that are only ever referenced, never painted in place. */
const REFERENCED = new Set([
	'defs',
	'linearGradient',
	'radialGradient',
	'clipPath',
	'mask',
	'filter',
	'symbol',
	'pattern',
	'marker',
])
const SKIPPED = new Set(['title', 'desc', 'metadata'])

const NAMED: Record<string, number> = {
	black: 0x000000,
	white: 0xffffff,
	red: 0xff0000,
	green: 0x008000,
	blue: 0x0000ff,
	yellow: 0xffff00,
	cyan: 0x00ffff,
	aqua: 0x00ffff,
	magenta: 0xff00ff,
	fuchsia: 0xff00ff,
	gray: 0x808080,
	grey: 0x808080,
	silver: 0xc0c0c0,
	maroon: 0x800000,
	olive: 0x808000,
	lime: 0x00ff00,
	teal: 0x008080,
	navy: 0x000080,
	purple: 0x800080,
	orange: 0xffa500,
}

type Context = {
	style: Map<string, string>
	/** stroke-width was set below the root, so the widget's value does not apply. */
	ownStrokeWidth: boolean
}

type Doc = {
	ids: Map<string, Element>
	viewBox: [number, number, number, number]
	mask: boolean
	root: Context
}

/** Presentation attributes with `style` declarations layered on top. */
function propertiesOf(el: Element): [string, string][] {
	const props = new Map<string, string>()
	for (const [k, v] of el.attrs) if (k !== 'style') props.set(k, v.trim())
	const style = attr(el, 'style')
	if (style) {
		for (const decl of style.split(';')) {
			const at = decl.indexOf(':')
			if (at < 0) continue
			props.set(decl.slice(0, at).trim(), decl.slice(at + 1).trim())
		}
	}
	for (const [k, v] of props) {
		const m = /^var\(\s*--[\w-]+\s*,\s*(.+)\)$/.exec(v)
		if (m) props.set(k, m[1]!.trim())
		// A malformed hex color is ignored, so the inherited value applies.
		if (
			COLOR_PROPERTIES.has(k) &&
			/^#[0-9a-fA-F]*$/.test(v) &&
			![4, 5, 7, 9].includes(v.length)
		)
			props.delete(k)
	}
	return [...props]
}

/** display-p3 → sRGB (clamped), since the paint tree is sRGB. */
function p3ToSrgb(r: number, g: number, b: number): [number, number, number] {
	const lin = (c: number) =>
		c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	const gam = (c: number) =>
		c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055
	const [lr, lg, lb] = [lin(r), lin(g), lin(b)]
	return [
		1.2249401 * lr - 0.2249404 * lg,
		-0.0420569 * lr + 1.0420571 * lg,
		-0.0196376 * lr - 0.0786361 * lg + 1.0982735 * lb,
	].map((c) => gam(Math.max(0, Math.min(1, c)))) as [number, number, number]
}

function parseColor(value: string, what: string): Color | null {
	const v = value.trim()
	if (v === 'none' || v === 'transparent') return null
	if (v === 'currentColor' || v === 'currentcolor') return { alpha: 1 }
	let m = /^#([0-9a-fA-F]{3,8})$/.exec(v)
	if (m && [3, 4, 6, 8].includes(m[1]!.length)) {
		let hex = m[1]!
		if (hex.length <= 4) hex = [...hex].map((c) => c + c).join('')
		const rgb = parseInt(hex.slice(0, 6), 16)
		const a = hex.length === 8 ? parseInt(hex.slice(6), 16) : 255
		return { argb: ((a << 24) | rgb) >>> 0 }
	}
	m = /^rgba?\(([^)]*)\)$/i.exec(v)
	if (m) {
		const parts = m[1]!.split(/[\s,/]+/).filter(Boolean)
		const channel = (p: string) =>
			p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p)
		const [r, g, b] = parts.slice(0, 3).map(channel) as [number, number, number]
		const a = parts[3]
			? parts[3].endsWith('%')
				? parseFloat(parts[3]) / 100
				: parseFloat(parts[3])
			: 1
		const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
		return {
			argb:
				((byte(a * 255) << 24) | (byte(r) << 16) | (byte(g) << 8) | byte(b)) >>>
				0,
		}
	}
	m = /^color\(\s*(display-p3|srgb)\s+([^)]*)\)$/i.exec(v)
	if (m) {
		const [values, alphaPart] = m[2]!.split('/')
		const c = values!
			.trim()
			.split(/\s+/)
			.map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p))) as [
			number,
			number,
			number,
		]
		const [r, g, b] = m[1]!.toLowerCase() === 'srgb' ? c : p3ToSrgb(...c)
		const a = alphaPart ? opacity(alphaPart.trim()) : 1
		const byte = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255)))
		return {
			argb:
				((byte(a) << 24) | (byte(r) << 16) | (byte(g) << 8) | byte(b)) >>> 0,
		}
	}
	const named = NAMED[v.toLowerCase()]
	if (named !== undefined) return { argb: (0xff000000 | named) >>> 0 }
	throw new Error(`${what} "${value}" is not a supported color`)
}

function withAlpha(color: Color, factor: number): Color {
	if (factor >= 1) return color
	if ('alpha' in color) return { alpha: color.alpha * factor }
	const a = Math.round((color.argb >>> 24) * factor)
	return { argb: ((a << 24) | (color.argb & 0xffffff)) >>> 0 }
}

function unit(value: string | undefined, fallback: number): number {
	if (value === undefined || value === '') return fallback
	const n = parseFloat(value)
	if (Number.isNaN(n)) throw new Error(`malformed number "${value}"`)
	return n
}

function opacity(value: string | undefined): number {
	if (value === undefined) return 1
	const n = value.endsWith('%') ? parseFloat(value) / 100 : parseFloat(value)
	return Math.max(0, Math.min(1, Number.isNaN(n) ? 1 : n))
}

function urlId(value: string): string | undefined {
	return /^url\(\s*['"]?#([^'")]+)['"]?\s*\)/.exec(value)?.[1]
}

function href(el: Element): string | undefined {
	const v = attr(el, 'xlink:href') ?? attr(el, 'href')
	return v?.startsWith('#') ? v.slice(1) : undefined
}

function gradientPaint(
	el: Element,
	doc: Doc,
	cmds: Command[],
	alpha: number,
): Paint | undefined {
	// Attributes and stops inherit along the href chain.
	const chain: Element[] = []
	for (let at: Element | undefined = el; at && !chain.includes(at);) {
		chain.push(at)
		const next = href(at)
		at = next ? doc.ids.get(next) : undefined
	}
	const get = (name: string) => {
		for (const g of chain) {
			const v = attr(g, name)
			if (v !== undefined) return v
		}
		return undefined
	}
	const stopsOwner = chain.find((g) =>
		g.children.some((c) => typeof c !== 'string' && c.tag === 'stop'),
	)
	const stops: Stop[] = []
	let last = 0
	for (const stop of stopsOwner?.children ?? []) {
		if (typeof stop === 'string' || stop.tag !== 'stop') continue
		const props = new Map(propertiesOf(stop))
		const raw = props.get('offset') ?? '0'
		const offset = Math.max(
			last,
			Math.min(
				1,
				Math.max(
					0,
					raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw) || 0,
				),
			),
		)
		last = offset
		const color = parseColor(
			props.get('stop-color') ?? '#000',
			'stop-color',
		) ?? {
			argb: 0,
		}
		stops.push({
			offset,
			color: withAlpha(color, opacity(props.get('stop-opacity')) * alpha),
		})
	}
	if (stops.length === 0) return undefined
	if (stops.length === 1) return { kind: 'color', color: stops[0]!.color }

	const bbox =
		(get('gradientUnits') ?? 'objectBoundingBox') === 'objectBoundingBox'
	const [, , vw, vh] = doc.viewBox
	const coord = (name: string, fallback: string, axis: 'x' | 'y' | 'r') => {
		const v = get(name) ?? fallback
		if (!v.endsWith('%')) return unit(v, 0)
		const f = parseFloat(v) / 100
		if (bbox) return f
		return (
			f *
			(axis === 'x' ? vw : axis === 'y' ? vh : Math.hypot(vw, vh) / Math.SQRT2)
		)
	}
	let transform = get('gradientTransform')
		? parseTransform(get('gradientTransform')!)
		: IDENTITY
	if (bbox) {
		const [bx, by, bw, bh] = pathBounds(cmds)
		// No area means no box to resolve against: SVG paints nothing.
		if (!bw || !bh) return undefined
		transform = multiply([bw, 0, 0, bh, bx, by], transform)
	}
	const spread = (get('spreadMethod') ?? 'pad') as Spread
	const common = {
		stops,
		spread,
		...(isIdentity(transform) ? {} : { transform }),
	}
	if (el.tag === 'linearGradient') {
		return {
			kind: 'linear',
			x1: coord('x1', '0%', 'x'),
			y1: coord('y1', '0%', 'y'),
			x2: coord('x2', '100%', 'x'),
			y2: coord('y2', '0%', 'y'),
			...common,
		}
	}
	const cx = coord('cx', '50%', 'x')
	const cy = coord('cy', '50%', 'y')
	return {
		kind: 'radial',
		cx,
		cy,
		r: coord('r', '50%', 'r'),
		fx: get('fx') === undefined ? cx : coord('fx', '50%', 'x'),
		fy: get('fy') === undefined ? cy : coord('fy', '50%', 'y'),
		fr: coord('fr', '0%', 'r'),
		...common,
	}
}

function resolvePaint(
	value: string | undefined,
	what: string,
	ctx: Context,
	doc: Doc,
	cmds: Command[],
	alpha: number,
): Paint | undefined {
	if (value === undefined) return undefined
	const id = urlId(value)
	if (id) {
		const target = doc.ids.get(id)
		if (!target) {
			// An unresolved reference falls back to the color after it, or nothing.
			const fallback = value.replace(/^url\([^)]*\)\s*/, '')
			return fallback
				? resolvePaint(fallback, what, ctx, doc, cmds, alpha)
				: undefined
		}
		if (target.tag !== 'linearGradient' && target.tag !== 'radialGradient') {
			throw new Error(`${what} <${target.tag}> is not supported`)
		}
		return gradientPaint(target, doc, cmds, alpha)
	}
	let color = parseColor(value, what)
	if (color && 'alpha' in color) {
		// currentColor is the nearest `color` property when the icon sets one.
		const own = ctx.style.get('color')
		if (own && !/^currentcolor$/i.test(own)) color = parseColor(own, 'color')
	}
	return color ? { kind: 'color', color: withAlpha(color, alpha) } : undefined
}

function readProperties(
	el: Element,
	ctx: Context,
): { ctx: Context; local: Map<string, string> } {
	const style = new Map(ctx.style)
	let ownStrokeWidth = ctx.ownStrokeWidth
	const local = new Map<string, string>()
	const geometry = GEOMETRY[el.tag] ?? []
	for (const [k, v] of propertiesOf(el)) {
		if (geometry.includes(k)) continue
		if (INHERITED.has(k)) {
			if (v === 'inherit') continue
			style.set(k, v)
			if (k === 'stroke-width') ownStrokeWidth = true
		} else if (LOCAL.has(k)) {
			local.set(k, v)
		} else if (
			INERT.has(k) ||
			k.startsWith('data-') ||
			k.startsWith('xmlns') ||
			k.startsWith('aria-') ||
			k.startsWith('-') ||
			(k.includes(':') && !k.startsWith('xlink:')) ||
			k.startsWith('margin') ||
			k === 'line-height' ||
			(el.tag === 'use' &&
				['x', 'y', 'width', 'height', 'href', 'xlink:href'].includes(k))
		) {
			// no effect on pixels
		} else if (OFF_WHEN_NONE.has(k) && v === 'none') {
			// switched off
		} else {
			throw new Error(`<${el.tag} ${k}> is not supported`)
		}
	}
	return { ctx: { style, ownStrokeWidth }, local }
}

function clipParts(id: string, doc: Doc, seen: Set<string>): ClipPart[] {
	const el = doc.ids.get(id)
	if (!el) return []
	if (el.tag !== 'clipPath')
		throw new Error(`clip-path #${id} is not a <clipPath>`)
	if (seen.has(id)) throw new Error(`clip-path #${id} references itself`)
	if ((attr(el, 'clipPathUnits') ?? 'userSpaceOnUse') !== 'userSpaceOnUse') {
		throw new Error('clipPathUnits="objectBoundingBox" is not supported')
	}
	if (attr(el, 'clip-path'))
		throw new Error('nested clip-path is not supported')
	const base = attr(el, 'transform')
		? parseTransform(attr(el, 'transform')!)
		: IDENTITY
	const parts: ClipPart[] = []
	const walk = (nodes: Node[], m: Affine, rule: string) => {
		for (const node of nodes) {
			if (typeof node === 'string' || SKIPPED.has(node.tag)) continue
			const props = new Map(propertiesOf(node))
			if (props.get('display') === 'none') continue
			const own = props.get('transform')
			const t = own ? multiply(m, parseTransform(own)) : m
			const r = props.get('clip-rule') ?? rule
			if (SHAPES.has(node.tag)) {
				const cmds = parsePath(shapePath(node))
				if (cmds.length)
					parts.push({
						cmds,
						evenodd: r === 'evenodd',
						...(isIdentity(t) ? {} : { transform: t }),
					})
			} else if (node.tag === 'use') {
				const target = href(node) && doc.ids.get(href(node)!)
				if (!target) continue
				const shift: Affine = [
					1,
					0,
					0,
					1,
					unit(attr(node, 'x'), 0),
					unit(attr(node, 'y'), 0),
				]
				walk([target], multiply(t, shift), r)
			} else if (node.tag === 'g') {
				walk(node.children, t, r)
			} else {
				throw new Error(`<clipPath> child <${node.tag}> is not supported`)
			}
		}
	}
	walk(el.children, base, attr(el, 'clip-rule') ?? 'nonzero')
	return parts
}

/** Wraps nodes in a group for the element's transform, clip and opacity; none of them → the nodes as they are. */
function wrap(
	nodes: IrNode[],
	local: Map<string, string>,
	doc: Doc,
	opacityValue: number,
	extra: Affine = IDENTITY,
): IrNode[] {
	if (nodes.length === 0) return nodes
	const own = local.get('transform')
	const transform = own ? multiply(parseTransform(own), extra) : extra
	const clipRef = local.get('clip-path')
	const clipId = clipRef && clipRef !== 'none' ? urlId(clipRef) : undefined
	if (clipRef && clipRef !== 'none' && !clipId) {
		throw new Error(`clip-path "${clipRef}" is not supported`)
	}
	// A reference to nothing does not clip, as in browsers; an empty clipPath hides everything.
	const clipEl = clipId ? doc.ids.get(clipId) : undefined
	const clip = clipEl ? clipParts(clipId!, doc, new Set()) : undefined
	if (clip && clip.length === 0) return []
	const maskRef = local.get('mask')
	const maskId = maskRef && maskRef !== 'none' ? urlId(maskRef) : undefined
	if (maskRef && maskRef !== 'none' && !maskId) {
		throw new Error(`mask "${maskRef}" is not supported`)
	}
	const maskEl = maskId ? doc.ids.get(maskId) : undefined
	let mask: Group['mask']
	if (maskEl) {
		if (maskEl.tag !== 'mask')
			throw new Error(`mask #${maskId} is not a <mask>`)
		if (
			(attr(maskEl, 'maskContentUnits') ?? 'userSpaceOnUse') !==
			'userSpaceOnUse'
		) {
			throw new Error('maskContentUnits="objectBoundingBox" is not supported')
		}
		const props = new Map(propertiesOf(maskEl))
		const content = collect(maskEl.children, doc.root, doc)
		// An empty mask hides everything.
		if (content.length === 0) return []
		mask = { nodes: content, alpha: props.get('mask-type') === 'alpha' }
	}
	if (isIdentity(transform) && !clip && !mask && opacityValue >= 1) return nodes
	return [
		{
			type: 'group',
			children: nodes,
			...(isIdentity(transform) ? {} : { transform }),
			...(opacityValue < 1 ? { opacity: opacityValue } : {}),
			...(clip ? { clip } : {}),
			...(mask ? { mask } : {}),
		},
	]
}

function shapeOf(el: Element, ctx: Context, doc: Doc): Shape | undefined {
	const cmds = parsePath(shapePath(el))
	if (cmds.length === 0) return undefined
	const s = ctx.style
	// SVG's initial values: black fill, no stroke.
	const fill = resolvePaint(
		s.get('fill') ?? '#000000',
		'fill',
		ctx,
		doc,
		cmds,
		opacity(s.get('fill-opacity')),
	)
	let stroke = resolvePaint(
		s.get('stroke'),
		'stroke',
		ctx,
		doc,
		cmds,
		opacity(s.get('stroke-opacity')),
	)
	const width = s.has('stroke-width') ? unit(s.get('stroke-width'), 1) : 1
	if (stroke && width <= 0) stroke = undefined
	if (!fill && !stroke) return undefined
	return {
		type: 'shape',
		cmds,
		evenodd: s.get('fill-rule') === 'evenodd',
		...(fill && { fill }),
		...(stroke && {
			stroke,
			...(ctx.ownStrokeWidth && { strokeWidth: width }),
		}),
		cap: s.get('stroke-linecap') ?? 'butt',
		join: s.get('stroke-linejoin') ?? 'miter',
		miter: unit(s.get('stroke-miterlimit'), 4),
		...(fill &&
			stroke &&
			strokeBeforeFill(s.get('paint-order')) && { strokeFirst: true as const }),
	}
}

function strokeBeforeFill(order: string | undefined): boolean {
	if (!order || order === 'normal') return false
	const words = order.split(/\s+/)
	const at = (w: string) =>
		words.includes(w) ? words.indexOf(w) : words.length + (w === 'fill' ? 0 : 1)
	return at('stroke') < at('fill')
}

/**
 * The one filter Flutter's widgets layer can draw: a lone feGaussianBlur,
 * which becomes a blur mask filter on each shape's paint. On a group that
 * blurs each shape on its own rather than the composited group, which differs
 * only where blurred shapes overlap.
 */
function blurOf(value: string | undefined, doc: Doc): number | undefined {
	if (value === undefined || value === 'none') return undefined
	const id = urlId(value)
	const el = id ? doc.ids.get(id) : undefined
	if (!el) return undefined // a reference to nothing does not filter
	const primitives = el.children.filter(
		(c): c is Element => typeof c !== 'string' && !SKIPPED.has(c.tag),
	)
	const [only] = primitives
	const input = only && attr(only, 'in')
	const sigma =
		only && (attr(only, 'stdDeviation') ?? '0').trim().split(/[\s,]+/)
	if (
		el.tag !== 'filter' ||
		primitives.length !== 1 ||
		only!.tag !== 'feGaussianBlur' ||
		(input !== undefined && input !== 'SourceGraphic') ||
		(attr(el, 'primitiveUnits') ?? 'userSpaceOnUse') !== 'userSpaceOnUse' ||
		(sigma!.length === 2 && sigma![0] !== sigma![1])
	) {
		const tags = primitives.map((p) => `<${p.tag}>`).join(' ')
		throw new Error(
			`filter ${tags || 'with no primitives'} is not supported (only one uniform <feGaussianBlur>)`,
		)
	}
	const value_ = Number(sigma![0])
	return value_ > 0 ? value_ : undefined
}

function applyBlur(nodes: IrNode[], sigma: number): void {
	for (const node of nodes) {
		if (node.type === 'group') applyBlur(node.children, sigma)
		else node.blur = sigma
	}
}

function foldOpacity(shape: Shape, alpha: number): void {
	const fold = (p: Paint): Paint =>
		p.kind === 'color'
			? { kind: 'color', color: withAlpha(p.color, alpha) }
			: {
					...p,
					stops: p.stops.map((st) => ({
						...st,
						color: withAlpha(st.color, alpha),
					})),
				}
	if (shape.fill) shape.fill = fold(shape.fill)
	if (shape.stroke) shape.stroke = fold(shape.stroke)
}

function collect(nodes: Node[], ctx: Context, doc: Doc, depth = 0): IrNode[] {
	if (depth > 32) throw new Error('<use> nesting is too deep')
	const out: IrNode[] = []
	for (const node of nodes) {
		if (typeof node === 'string') continue
		const tag = node.tag
		if (SKIPPED.has(tag) || REFERENCED.has(tag) || tag.includes(':')) continue
		if (!SHAPES.has(tag) && tag !== 'g' && tag !== 'use') {
			throw new Error(`<${tag}> is not supported`)
		}
		const { ctx: next, local } = readProperties(node, ctx)
		if (local.get('display') === 'none') continue
		const alpha = opacity(local.get('opacity'))
		if (alpha <= 0) continue
		if (SHAPES.has(tag)) {
			if (/^(hidden|collapse)$/.test(next.style.get('visibility') ?? ''))
				continue
			const shape = shapeOf(node, next, doc)
			if (!shape) continue
			// One paint drawn once: opacity is exact as paint alpha.
			const single = !(shape.fill && shape.stroke)
			if (single) foldOpacity(shape, alpha)
			const blur = blurOf(local.get('filter'), doc)
			if (blur) shape.blur = blur
			out.push(...wrap([shape], local, doc, single ? 1 : alpha))
		} else if (tag === 'g') {
			const children = collect(node.children, next, doc, depth)
			const blur = blurOf(local.get('filter'), doc)
			if (blur) applyBlur(children, blur)
			out.push(...wrap(children, local, doc, alpha))
		} else {
			const id = href(node)
			const target = id ? doc.ids.get(id) : undefined
			if (!target) continue
			if (target.tag === 'symbol')
				throw new Error('<use> of <symbol> is not supported')
			const shift: Affine = [
				1,
				0,
				0,
				1,
				unit(attr(node, 'x'), 0),
				unit(attr(node, 'y'), 0),
			]
			const children = collect([target], next, doc, depth + 1)
			const blur = blurOf(local.get('filter'), doc)
			if (blur) applyBlur(children, blur)
			out.push(...wrap(children, local, doc, alpha, shift))
		}
	}
	return merge(out)
}

const strokeKey = (s: Shape) =>
	JSON.stringify([s.stroke, s.strokeWidth, s.cap, s.join, s.miter, s.blur])

/**
 * Adjacent stroke-only shapes with one opaque color paint merge losslessly
 * into one Path. Fills never merge: nonzero winding would punch holes where
 * separate shapes overlap.
 */
function merge(nodes: IrNode[]): IrNode[] {
	const out: IrNode[] = []
	for (const node of nodes) {
		const last = out[out.length - 1]
		const mergeable = (n: IrNode | undefined): n is Shape =>
			n?.type === 'shape' &&
			!n.fill &&
			n.stroke?.kind === 'color' &&
			('alpha' in n.stroke.color
				? n.stroke.color.alpha === 1
				: n.stroke.color.argb >>> 24 === 0xff)
		if (
			mergeable(last) &&
			mergeable(node) &&
			strokeKey(last) === strokeKey(node)
		) {
			last.cmds = [...last.cmds, ...node.cmds]
		} else {
			out.push(node.type === 'shape' ? { ...node } : node)
		}
	}
	return out
}

/** CSS mask mode: every paint becomes currentColor at the alpha it was authored with. */
function maskColors(nodes: IrNode[]): void {
	const toCurrent = (c: Color): Color =>
		'alpha' in c ? c : { alpha: (c.argb >>> 24) / 255 }
	const paint = (p: Paint): Paint =>
		p.kind === 'color'
			? { kind: 'color', color: toCurrent(p.color) }
			: {
					...p,
					stops: p.stops.map((s) => ({ ...s, color: toCurrent(s.color) })),
				}
	for (const node of nodes) {
		if (node.type === 'group') {
			maskColors(node.children)
			continue
		}
		if (node.fill) node.fill = paint(node.fill)
		if (node.stroke) node.stroke = paint(node.stroke)
	}
}

function indexIds(nodes: Node[], ids: Map<string, Element>): void {
	for (const node of nodes) {
		if (typeof node === 'string') continue
		const id = attr(node, 'id')
		if (id && !ids.has(id)) ids.set(id, node)
		indexIds(node.children, ids)
	}
}

/** The icon's paint tree in viewBox units. */
export function iconTree(icon: NamedIcon): {
	nodes: IrNode[]
	strokeWidth: number
} {
	const body = parse(icon.body)
	if (body.some((n) => typeof n !== 'string' && n.tag === 'style')) {
		throw new Error('<style> is not supported')
	}
	const ids = new Map<string, Element>()
	indexIds(body, ids)
	const viewBox = icon.viewBox.split(/[\s,]+/).map(Number) as Doc['viewBox']
	const root: Context = {
		style: new Map(Object.entries(icon.attrs)),
		ownStrokeWidth: false,
	}
	const doc: Doc = { ids, viewBox, mask: icon.cssMode === 'mask', root }
	const nodes = collect(body, root, doc)
	if (doc.mask) maskColors(nodes)
	return { nodes, strokeWidth: unit(icon.attrs['stroke-width'], 1) }
}
