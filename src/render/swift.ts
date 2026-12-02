import type { Command } from './geometry.ts'
import type { Color, IrNode, Paint } from './paint-tree.ts'
import type { NamedIcon, RenderedFile, Renderer } from './types.ts'

import { formatRef } from '../ref.ts'
import { arcToCubics } from './geometry.ts'
import { iconTree } from './paint-tree.ts'
import { GENERATED_MARK, licenseTag, SHELL_FILE } from './types.ts'

/**
 * SwiftUI target. Each icon becomes a static `SigilIconData` constant on
 * `SigilIconData` (`IconHome` → `.home`) whose shapes are SwiftUI `Path`
 * values built once on first access, so the app never parses SVG, needs no
 * Asset Catalog / Bundle wiring, and depends only on `SwiftUI`. Paint
 * semantics follow the web and Flutter outputs: `currentColor` binds to the
 * view's `color` (or `.foregroundStyle` when omitted), strokes that inherit
 * the root `stroke-width` follow `SigilIcon`'s `strokeWidth`, and `cssMode`
 * decides whether authored colors survive (`image`) or become `currentColor`
 * at their own alpha (`mask`).
 */

// ---------------------------------------------------------------------------
// Paint tree → Swift

const SWIFT_KEYWORDS = new Set([
	'associatedtype',
	'class',
	'deinit',
	'enum',
	'extension',
	'fileprivate',
	'func',
	'import',
	'init',
	'inout',
	'internal',
	'let',
	'open',
	'operator',
	'private',
	'precedencegroup',
	'protocol',
	'public',
	'rethrows',
	'static',
	'struct',
	'subscript',
	'typealias',
	'var',
	'break',
	'case',
	'catch',
	'continue',
	'default',
	'defer',
	'do',
	'else',
	'fallthrough',
	'for',
	'guard',
	'if',
	'in',
	'repeat',
	'return',
	'throw',
	'switch',
	'where',
	'while',
	'as',
	'any',
	'false',
	'is',
	'nil',
	'self',
	'Self',
	'super',
	'throws',
	'true',
	'try',
])

const n = (v: number) => {
	const r = Math.round(v * 1e4) / 1e4
	return Object.is(r, -0) ? '0' : String(r)
}

const swiftString = (s: string) =>
	`"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/**
 * `IconHome` → `home`, `Icon1password` → `icon1password`, `IconRepeat` → `` `repeat` ``.
 * Used as a static member on `SigilIconData`, so call sites write `SigilIcon(.home)`.
 */
export function swiftMemberName(componentName: string): string {
	const bare = componentName.startsWith('Icon')
		? componentName.slice(4)
		: componentName
	if (!bare || /^[0-9]/.test(bare)) {
		const fallback = componentName[0]!.toLowerCase() + componentName.slice(1)
		return SWIFT_KEYWORDS.has(fallback) ? `\`${fallback}\`` : fallback
	}
	const camel = bare[0]!.toLowerCase() + bare.slice(1)
	return SWIFT_KEYWORDS.has(camel) ? `\`${camel}\`` : camel
}

function pathBuilderBody(cmds: Command[], indent: string): string {
	const lines: string[] = []
	let x = 0
	let y = 0
	let sx = 0
	let sy = 0
	for (const c of cmds) {
		switch (c.k) {
			case 'M':
				lines.push(`p.move(to: CGPoint(x: ${n(c.x)}, y: ${n(c.y)}))`)
				sx = c.x
				sy = c.y
				break
			case 'L':
				lines.push(`p.addLine(to: CGPoint(x: ${n(c.x)}, y: ${n(c.y)}))`)
				break
			case 'C':
				lines.push(
					`p.addCurve(to: CGPoint(x: ${n(c.x)}, y: ${n(c.y)}), control1: CGPoint(x: ${n(c.x1)}, y: ${n(c.y1)}), control2: CGPoint(x: ${n(c.x2)}, y: ${n(c.y2)}))`,
				)
				break
			case 'Q':
				lines.push(
					`p.addQuadCurve(to: CGPoint(x: ${n(c.x)}, y: ${n(c.y)}), control: CGPoint(x: ${n(c.x1)}, y: ${n(c.y1)}))`,
				)
				break
			case 'A': {
				if (!c.rx || !c.ry) {
					lines.push(`p.addLine(to: CGPoint(x: ${n(c.x)}, y: ${n(c.y)}))`)
					break
				}
				if (c.x === x && c.y === y) break
				for (const seg of arcToCubics(x, y, c)) {
					lines.push(
						`p.addCurve(to: CGPoint(x: ${n(seg.x)}, y: ${n(seg.y)}), control1: CGPoint(x: ${n(seg.x1)}, y: ${n(seg.y1)}), control2: CGPoint(x: ${n(seg.x2)}, y: ${n(seg.y2)}))`,
					)
				}
				break
			}
			case 'Z':
				lines.push('p.closeSubpath()')
				x = sx
				y = sy
				continue
		}
		x = c.x
		y = c.y
	}
	if (lines.length === 0) return 'Path()'
	return `Path { p in\n${lines.map((l) => `${indent}  ${l}`).join('\n')}\n${indent}}`
}

function colorLiteral(color: Color): string {
	if ('alpha' in color) {
		return color.alpha >= 1 ? '.current(1)' : `.current(${n(color.alpha)})`
	}
	const a = ((color.argb >>> 24) & 0xff) / 255
	const r = ((color.argb >>> 16) & 0xff) / 255
	const g = ((color.argb >>> 8) & 0xff) / 255
	const b = (color.argb & 0xff) / 255
	return `.rgba(${n(r)}, ${n(g)}, ${n(b)}, ${n(a)})`
}

function transformLiteral(
	t: [number, number, number, number, number, number],
): string {
	return `CGAffineTransform(a: ${n(t[0])}, b: ${n(t[1])}, c: ${n(t[2])}, d: ${n(t[3])}, tx: ${n(t[4])}, ty: ${n(t[5])})`
}

function paintLiteral(p: Paint): string {
	if (p.kind === 'color') {
		return `.color(${colorLiteral(p.color)})`
	}
	const stops = p.stops
		.map(
			(s) =>
				`SigilStop(offset: ${n(s.offset)}, color: ${colorLiteral(s.color)})`,
		)
		.join(', ')
	const transform = p.transform
		? `, transform: ${transformLiteral(p.transform)}`
		: ''
	if (p.kind === 'linear') {
		return `.linear(start: CGPoint(x: ${n(p.x1)}, y: ${n(p.y1)}), end: CGPoint(x: ${n(p.x2)}, y: ${n(p.y2)}), stops: [${stops}]${transform})`
	}
	const startRadius = p.fr ? `, startRadius: ${n(p.fr)}` : ''
	return `.radial(center: CGPoint(x: ${n(p.cx)}, y: ${n(p.cy)})${startRadius}, endRadius: ${n(p.r)}, stops: [${stops}]${transform})`
}

const CAP: Record<string, string> = {
	round: '.round',
	square: '.square',
}
const JOIN: Record<string, string> = {
	round: '.round',
	bevel: '.bevel',
}

function nodeLiteral(node: IrNode, indent: string): string {
	if (node.type === 'group') {
		const children = node.children
			.map((c) => `${indent}    ${nodeLiteral(c, `${indent}    `)}`)
			.join(',\n')
		const args = [
			`children: [\n${children}\n${indent}  ]`,
			...(node.transform
				? [`transform: ${transformLiteral(node.transform)}`]
				: []),
			...(node.opacity !== undefined ? [`opacity: ${n(node.opacity)}`] : []),
			...(node.clip
				? [
						`clip: [${node.clip
							.map((part) => {
								const partArgs = [
									`path: ${pathBuilderBody(part.cmds, `${indent}    `)}`,
									...(part.evenodd ? ['evenOdd: true'] : []),
									...(part.transform
										? [`transform: ${transformLiteral(part.transform)}`]
										: []),
								]
								return `SigilClipPart(${partArgs.join(', ')})`
							})
							.join(', ')}]`,
					]
				: []),
		]
		if (node.mask) {
			const maskChildren = node.mask.nodes
				.map((c) => `${indent}      ${nodeLiteral(c, `${indent}      `)}`)
				.join(',\n')
			args.push(
				`mask: SigilMask(nodes: [\n${maskChildren}\n${indent}    ]${node.mask.alpha ? ', alpha: true' : ''})`,
			)
		}
		return `.group(SigilGroup(\n${indent}  ${args.join(`,\n${indent}  `)}\n${indent}))`
	}

	const args = [
		`path: ${pathBuilderBody(node.cmds, `${indent}  `)}`,
		...(node.evenodd ? ['evenOdd: true'] : []),
		...(node.fill ? [`fill: ${paintLiteral(node.fill)}`] : []),
		...(node.stroke
			? [
					`stroke: ${paintLiteral(node.stroke)}`,
					...(node.strokeWidth !== undefined
						? [`strokeWidth: ${n(node.strokeWidth)}`]
						: []),
					...(CAP[node.cap] ? [`strokeCap: ${CAP[node.cap]}`] : []),
					...(JOIN[node.join] ? [`strokeJoin: ${JOIN[node.join]}`] : []),
					...(node.miter !== 4 ? [`strokeMiterLimit: ${n(node.miter)}`] : []),
				]
			: []),
		...(node.blur ? [`blur: ${n(node.blur)}`] : []),
		...(node.strokeFirst ? ['strokeFirst: true'] : []),
	]
	return `.shape(SigilShape(\n${indent}  ${args.join(`,\n${indent}  `)}\n${indent}))`
}

function iconMemberSource(icon: NamedIcon): string {
	let tree
	try {
		tree = iconTree(icon)
	} catch (e) {
		throw new Error(`${formatRef(icon.ref)}: ${(e as Error).message}`)
	}
	const name = swiftMemberName(icon.componentName)
	const [x, y, w, h] = icon.viewBox.split(/[\s,]+/).map(Number) as [
		number,
		number,
		number,
		number,
	]
	const nodes = tree.nodes
		.map((node) => `      ${nodeLiteral(node, '      ')}`)
		.join(',\n')
	return (
		`  /// ${formatRef(icon.ref)}${licenseTag(icon)}\n` +
		`  public static let ${name} = SigilIconData(\n` +
		`    ref: ${swiftString(formatRef(icon.ref))},\n` +
		`    viewBox: CGRect(x: ${n(x)}, y: ${n(y)}, width: ${n(w)}, height: ${n(h)}),\n` +
		(tree.strokeWidth !== 1
			? `    strokeWidth: ${n(tree.strokeWidth)},\n`
			: '') +
		`    nodes: [${nodes ? `\n${nodes}\n    ` : ''}]\n` +
		`  )`
	)
}

// ---------------------------------------------------------------------------
// Runtime

const GENERATED = `${GENERATED_MARK} — do not edit. Run \`sigil etch\` to regenerate.\n// swiftlint:disable all\n`

const IMPORT = `import SwiftUI\n`

const RUNTIME = `/// An icon etched by sigil: its viewBox and a paint tree in viewBox units.
///
/// Draw it with \`SigilIcon(.home)\`, or with \`paintSigilIcon(in:size:icon:)\`
/// inside your own \`Canvas\`.
public struct SigilIconData: Sendable, Identifiable {
  /// The manifest ref, \`set/name\`.
  public let ref: String

  /// The SVG viewBox the nodes are drawn in.
  public let viewBox: CGRect

  /// The icon's own stroke width (the root \`stroke-width\`). Strokes that
  /// inherit it follow \`SigilIcon.strokeWidth\` instead when that is set.
  public let strokeWidth: CGFloat

  /// Painted in order, as SVG paints its elements.
  public let nodes: [SigilNode]

  public var id: String { ref }

  public init(
    ref: String,
    viewBox: CGRect,
    strokeWidth: CGFloat = 1,
    nodes: [SigilNode]
  ) {
    self.ref = ref
    self.viewBox = viewBox
    self.strokeWidth = strokeWidth
    self.nodes = nodes
  }
}

/// A node of an icon's paint tree.
public indirect enum SigilNode: Sendable {
  case shape(SigilShape)
  case group(SigilGroup)
}

/// A shape: one path, filled and then stroked.
public struct SigilShape: Sendable {
  public let path: Path
  public let evenOdd: Bool
  public let fill: SigilPaint?
  public let stroke: SigilPaint?
  public let strokeWidth: CGFloat?
  public let strokeCap: CGLineCap
  public let strokeJoin: CGLineJoin
  public let strokeMiterLimit: CGFloat
  public let blur: CGFloat
  public let strokeFirst: Bool

  public init(
    path: Path,
    evenOdd: Bool = false,
    fill: SigilPaint? = nil,
    stroke: SigilPaint? = nil,
    strokeWidth: CGFloat? = nil,
    strokeCap: CGLineCap = .butt,
    strokeJoin: CGLineJoin = .miter,
    strokeMiterLimit: CGFloat = 4,
    blur: CGFloat = 0,
    strokeFirst: Bool = false
  ) {
    self.path = path
    self.evenOdd = evenOdd
    self.fill = fill
    self.stroke = stroke
    self.strokeWidth = strokeWidth
    self.strokeCap = strokeCap
    self.strokeJoin = strokeJoin
    self.strokeMiterLimit = strokeMiterLimit
    self.blur = blur
    self.strokeFirst = strokeFirst
  }
}

/// A group: children drawn under a transform, a clip, a mask and group opacity.
public struct SigilGroup: Sendable {
  public let children: [SigilNode]
  public let transform: CGAffineTransform?
  public let opacity: Double
  public let clip: [SigilClipPart]?
  public let mask: SigilMask?

  public init(
    children: [SigilNode],
    transform: CGAffineTransform? = nil,
    opacity: Double = 1,
    clip: [SigilClipPart]? = nil,
    mask: SigilMask? = nil
  ) {
    self.children = children
    self.transform = transform
    self.opacity = opacity
    self.clip = clip
    self.mask = mask
  }
}

/// One shape inside a \`<clipPath>\`.
public struct SigilClipPart: Sendable {
  public let path: Path
  public let evenOdd: Bool
  public let transform: CGAffineTransform?

  public init(
    path: Path,
    evenOdd: Bool = false,
    transform: CGAffineTransform? = nil
  ) {
    self.path = path
    self.evenOdd = evenOdd
    self.transform = transform
  }
}

/// SVG's \`<mask>\`: its nodes' luminance (or alpha) masks the group.
public struct SigilMask: Sendable {
  public let nodes: [SigilNode]
  public let alpha: Bool

  public init(nodes: [SigilNode], alpha: Bool = false) {
    self.nodes = nodes
    self.alpha = alpha
  }
}

/// A paint color: either a literal sRGB color or \`currentColor\` at an alpha.
public enum SigilColor: Sendable {
  case rgba(Double, Double, Double, Double)
  case current(Double)

  fileprivate func resolve(current: Color?) -> Color {
    switch self {
    case let .rgba(r, g, b, a):
      Color(.sRGB, red: r, green: g, blue: b, opacity: a)
    case let .current(alpha):
      (current ?? .primary).opacity(alpha)
    }
  }
}

/// A gradient color stop.
public struct SigilStop: Sendable {
  public let offset: CGFloat
  public let color: SigilColor

  public init(offset: CGFloat, color: SigilColor) {
    self.offset = offset
    self.color = color
  }
}

/// Fill or stroke paint: solid color, linear gradient, or radial gradient.
public enum SigilPaint: Sendable {
  case color(SigilColor)
  case linear(
    start: CGPoint,
    end: CGPoint,
    stops: [SigilStop],
    transform: CGAffineTransform? = nil
  )
  case radial(
    center: CGPoint,
    startRadius: CGFloat = 0,
    endRadius: CGFloat,
    stops: [SigilStop],
    transform: CGAffineTransform? = nil
  )
}

/// Paints [icon] fitted inside [size], in [context].
///
/// When [color] is \`nil\`, \`currentColor\` paints with \`.foreground\` so the
/// icon follows SwiftUI's ambient \`.foregroundStyle\`. [strokeWidth] (viewBox
/// units) replaces the icon's own width for strokes that inherit it.
public func paintSigilIcon(
  in context: inout GraphicsContext,
  size: CGSize,
  icon: SigilIconData,
  color: Color? = nil,
  strokeWidth: CGFloat? = nil
) {
  let vb = icon.viewBox
  guard vb.width > 0, vb.height > 0, size.width > 0, size.height > 0 else { return }
  let scale = min(size.width / vb.width, size.height / vb.height)
  let dx = (size.width - vb.width * scale) / 2 - vb.minX * scale
  let dy = (size.height - vb.height * scale) / 2 - vb.minY * scale
  let effectiveStrokeWidth = strokeWidth ?? icon.strokeWidth
  context.drawLayer { layer in
    layer.translateBy(x: dx, y: dy)
    layer.scaleBy(x: scale, y: scale)
    _paintSigilNodes(icon.nodes, in: &layer, color: color, strokeWidth: effectiveStrokeWidth)
  }
}

private func _paintSigilNodes(
  _ nodes: [SigilNode],
  in context: inout GraphicsContext,
  color: Color?,
  strokeWidth: CGFloat
) {
  for node in nodes {
    switch node {
    case let .shape(shape):
      _paintSigilShape(shape, in: &context, color: color, strokeWidth: strokeWidth)
    case let .group(group):
      _paintSigilGroup(group, in: &context, color: color, strokeWidth: strokeWidth)
    }
  }
}

private func _paintSigilGroup(
  _ group: SigilGroup,
  in context: inout GraphicsContext,
  color: Color?,
  strokeWidth: CGFloat
) {
  context.drawLayer { layer in
    if group.opacity < 1 {
      layer.opacity *= group.opacity
    }
    if let transform = group.transform {
      layer.concatenate(transform)
    }
    if let clipParts = group.clip, !clipParts.isEmpty {
      if clipParts.count == 1, let part = clipParts.first {
        let path = part.transform.map { part.path.applying($0) } ?? part.path
        layer.clip(to: path, style: FillStyle(eoFill: part.evenOdd))
      } else {
        var combined = Path()
        for part in clipParts {
          let path = part.transform.map { part.path.applying($0) } ?? part.path
          combined.addPath(path)
        }
        layer.clip(to: combined, style: FillStyle(eoFill: clipParts[0].evenOdd))
      }
    }
    if let mask = group.mask {
      layer.drawLayer { masked in
        _paintSigilNodes(group.children, in: &masked, color: color, strokeWidth: strokeWidth)
        masked.blendMode = .destinationIn
        masked.drawLayer { maskLayer in
          if !mask.alpha {
            maskLayer.addFilter(.luminanceToAlpha)
          }
          _paintSigilNodes(mask.nodes, in: &maskLayer, color: color, strokeWidth: strokeWidth)
        }
      }
    } else {
      _paintSigilNodes(group.children, in: &layer, color: color, strokeWidth: strokeWidth)
    }
  }
}

private func _paintSigilShape(
  _ shape: SigilShape,
  in context: inout GraphicsContext,
  color: Color?,
  strokeWidth: CGFloat
) {
  let draw: (inout GraphicsContext) -> Void = { ctx in
    let fillStyle = FillStyle(eoFill: shape.evenOdd)
    let strokeStyle = StrokeStyle(
      lineWidth: shape.strokeWidth ?? strokeWidth,
      lineCap: shape.strokeCap,
      lineJoin: shape.strokeJoin,
      miterLimit: shape.strokeMiterLimit
    )
    if shape.strokeFirst {
      if let stroke = shape.stroke {
        _strokePath(shape.path, paint: stroke, style: strokeStyle, in: &ctx, color: color)
      }
      if let fill = shape.fill {
        _fillPath(shape.path, paint: fill, style: fillStyle, in: &ctx, color: color)
      }
    } else {
      if let fill = shape.fill {
        _fillPath(shape.path, paint: fill, style: fillStyle, in: &ctx, color: color)
      }
      if let stroke = shape.stroke {
        _strokePath(shape.path, paint: stroke, style: strokeStyle, in: &ctx, color: color)
      }
    }
  }
  if shape.blur > 0 {
    context.drawLayer { layer in
      layer.addFilter(.blur(radius: shape.blur))
      draw(&layer)
    }
  } else {
    draw(&context)
  }
}

private func _fillPath(
  _ path: Path,
  paint: SigilPaint,
  style: FillStyle,
  in context: inout GraphicsContext,
  color: Color?
) {
  switch paint {
  case let .color(c):
    if case let .current(alpha) = c, color == nil {
      if alpha >= 1 {
        context.fill(path, with: .foreground, style: style)
      } else {
        context.drawLayer { layer in
          layer.opacity *= alpha
          layer.fill(path, with: .foreground, style: style)
        }
      }
    } else {
      context.fill(path, with: .color(c.resolve(current: color)), style: style)
    }
  case let .linear(start, end, stops, transform):
    let shading = GraphicsContext.Shading.linearGradient(
      Gradient(stops: stops.map { Gradient.Stop(color: $0.color.resolve(current: color), location: $0.offset) }),
      startPoint: start,
      endPoint: end
    )
    _fillShading(path, shading: shading, style: style, transform: transform, in: &context)
  case let .radial(center, startRadius, endRadius, stops, transform):
    let shading = GraphicsContext.Shading.radialGradient(
      Gradient(stops: stops.map { Gradient.Stop(color: $0.color.resolve(current: color), location: $0.offset) }),
      center: center,
      startRadius: startRadius,
      endRadius: endRadius
    )
    _fillShading(path, shading: shading, style: style, transform: transform, in: &context)
  }
}

private func _strokePath(
  _ path: Path,
  paint: SigilPaint,
  style: StrokeStyle,
  in context: inout GraphicsContext,
  color: Color?
) {
  switch paint {
  case let .color(c):
    if case let .current(alpha) = c, color == nil {
      if alpha >= 1 {
        context.stroke(path, with: .foreground, style: style)
      } else {
        context.drawLayer { layer in
          layer.opacity *= alpha
          layer.stroke(path, with: .foreground, style: style)
        }
      }
    } else {
      context.stroke(path, with: .color(c.resolve(current: color)), style: style)
    }
  case .linear, .radial:
    _fillPath(path.strokedPath(style), paint: paint, style: FillStyle(), in: &context, color: color)
  }
}

private func _fillShading(
  _ path: Path,
  shading: GraphicsContext.Shading,
  style: FillStyle,
  transform: CGAffineTransform?,
  in context: inout GraphicsContext
) {
  guard let transform else {
    context.fill(path, with: shading, style: style)
    return
  }
  let det = transform.a * transform.d - transform.b * transform.c
  guard abs(det) > 1e-12 else { return }
  context.drawLayer { layer in
    layer.concatenate(transform)
    layer.fill(path.applying(transform.inverted()), with: shading, style: style)
  }
}

/// Displays a \`SigilIconData\` in SwiftUI.
///
/// \`color\` replaces \`currentColor\`; when omitted, the icon follows the ambient
/// \`.foregroundStyle\`. \`strokeWidth\` (in viewBox units) overrides the icon's
/// default stroke width for strokes that inherit it. Pass \`size: nil\` to let
/// an outer \`.frame(...)\` size the icon.
public struct SigilIcon: View {
  public let icon: SigilIconData
  public let size: CGFloat?
  public let color: Color?
  public let strokeWidth: CGFloat?
  public let accessibilityLabel: String?

  public init(
    _ icon: SigilIconData,
    size: CGFloat? = 16,
    color: Color? = nil,
    strokeWidth: CGFloat? = nil,
    accessibilityLabel: String? = nil
  ) {
    self.icon = icon
    self.size = size
    self.color = color
    self.strokeWidth = strokeWidth
    self.accessibilityLabel = accessibilityLabel
  }

  public var body: some View {
    let canvas = Canvas { context, canvasSize in
      var ctx = context
      paintSigilIcon(
        in: &ctx,
        size: canvasSize,
        icon: icon,
        color: color,
        strokeWidth: strokeWidth
      )
    }
    Group {
      if let size {
        canvas.frame(width: size, height: size)
      } else {
        canvas
      }
    }
    .accessibilityHidden(accessibilityLabel == nil)
    .accessibilityLabel(Text(accessibilityLabel ?? ""))
  }
}
`

// ---------------------------------------------------------------------------
// Atlas

function renderAtlas(icons: NamedIcon[]): string {
	const items = icons
		.map(
			(icon) =>
				`  SigilIconAtlasItem(name: ${swiftString(swiftMemberName(icon.componentName))}, ref: ${swiftString(formatRef(icon.ref))}, icon: .${swiftMemberName(icon.componentName)})`,
		)
		.join(',\n')

	return `${GENERATED}
${IMPORT}
/// An entry in \`sigilIconAtlasItems\`.
public struct SigilIconAtlasItem: Identifiable, Sendable {
  public let name: String
  public let ref: String
  public let icon: SigilIconData

  public var id: String { ref }

  public init(name: String, ref: String, icon: SigilIconData) {
    self.name = name
    self.ref = ref
    self.icon = icon
  }
}

/// Every icon in the manifest, for \`SigilIconAtlas\`.
public let sigilIconAtlasItems: [SigilIconAtlasItem] = [
${items}
]

/// Searchable grid of every icon in the manifest.
public struct SigilIconAtlas: View {
  public let items: [SigilIconAtlasItem]
  public let iconSize: CGFloat
  public let onSelect: (@MainActor (SigilIconAtlasItem) -> Void)?

  @State private var query = ""

  public init(
    items: [SigilIconAtlasItem] = sigilIconAtlasItems,
    iconSize: CGFloat = 22,
    onSelect: (@MainActor (SigilIconAtlasItem) -> Void)? = nil
  ) {
    self.items = items
    self.iconSize = iconSize
    self.onSelect = onSelect
  }

  private var filtered: [SigilIconAtlasItem] {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !q.isEmpty else { return items }
    return items.filter {
      $0.name.lowercased().contains(q) || $0.ref.lowercased().contains(q)
    }
  }

  public var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        TextField("Search \\(items.count) icons...", text: $query)
          .textFieldStyle(.roundedBorder)
        Text("\\(filtered.count)/\\(items.count)")
          .font(.caption.monospacedDigit())
          .foregroundStyle(.secondary)
      }
      .padding(12)

      Divider()

      if filtered.isEmpty {
        Text("No icons match your search.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .padding(32)
      } else {
        ScrollView {
          LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 96), spacing: 8)],
            spacing: 8
          ) {
            ForEach(filtered) { item in
              Button {
                onSelect?(item)
              } label: {
                VStack(spacing: 8) {
                  SigilIcon(item.icon, size: iconSize)
                  Text(item.name)
                    .font(.caption2.monospaced())
                    .lineLimit(1)
                    .truncationMode(.middle)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .padding(.horizontal, 6)
                .background(
                  RoundedRectangle(cornerRadius: 8)
                    .fill(.quaternary.opacity(0.5))
                )
              }
              .buttonStyle(.plain)
              .help(item.ref)
            }
          }
          .padding(12)
        }
      }
    }
  }
}

#if DEBUG
#Preview("Sigil Icon Atlas") {
  SigilIconAtlas()
}
#endif
`
}

export const swiftRenderer: Renderer = {
	id: 'swift',
	defaultFile: 'SigilIcons.swift',
	render(icons, options) {
		const extension = `extension SigilIconData {\n${icons.map(iconMemberSource).join('\n\n')}\n}\n`
		const files: RenderedFile[] = [
			{
				path: 'SigilIcons.swift',
				content: [GENERATED, IMPORT, RUNTIME, extension].join('\n'),
			},
		]
		if (options?.atlas) {
			files.push({
				path: options.atlasFileName ?? 'SigilIcons.atlas.swift',
				content: renderAtlas(icons),
			})
		}
		return files
	},
	renderModules(icons) {
		const shell: RenderedFile = {
			path: `${SHELL_FILE}.swift`,
			content: [GENERATED, IMPORT, RUNTIME].join('\n'),
		}
		const modules: RenderedFile[] = icons.map((icon) => ({
			path: `${icon.componentName}.swift`,
			content: [
				GENERATED,
				IMPORT,
				`extension SigilIconData {\n${iconMemberSource(icon)}\n}\n`,
			].join('\n'),
		}))
		return [shell, ...modules]
	},
}
