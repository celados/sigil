import type { Command } from './geometry.ts'
import type { IrNode, Paint, Spread } from './paint-tree.ts'
import type { NamedIcon, RenderedFile, Renderer } from './types.ts'

import { formatRef } from '../ref.ts'
import { iconTree } from './paint-tree.ts'
import { GENERATED_MARK, licenseTag, SHELL_FILE } from './types.ts'

export { iconTree }

/**
 * Flutter target. Each icon becomes a const paint tree whose shapes are
 * `Path` builders emitted at etch time (moveTo/lineTo/cubicTo/arcToPoint), so
 * the app never parses SVG and depends on nothing but
 * `package:flutter/widgets.dart`. Paint semantics follow the web output:
 * currentColor binds to the widget's color (the ambient text color by
 * default), strokes that inherit the root stroke-width follow the widget's
 * strokeWidth, and the set's cssMode decides whether authored colors survive
 * (`image`) or every paint becomes currentColor at its own alpha (`mask`), as
 * the CSS target renders them.
 */

// ---------------------------------------------------------------------------
// Paint tree → Dart

const n = (v: number) => {
	const r = Math.round(v * 1e4) / 1e4
	return Object.is(r, -0) ? '0' : String(r)
}
const list = (vs: number[]) => `[${vs.map(n).join(', ')}]`
const dartString = (s: string) =>
	`'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\$/g, '\\$')}'`

function pathBody(cmds: Command[], evenodd: boolean): string {
	const lines = evenodd ? ['..fillType = PathFillType.evenOdd'] : []
	let x = 0
	let y = 0
	let sx = 0
	let sy = 0
	for (const c of cmds) {
		switch (c.k) {
			case 'M':
				lines.push(`..moveTo(${n(c.x)}, ${n(c.y)})`)
				sx = c.x
				sy = c.y
				break
			case 'L':
				lines.push(`..lineTo(${n(c.x)}, ${n(c.y)})`)
				break
			case 'C':
				lines.push(
					`..cubicTo(${[c.x1, c.y1, c.x2, c.y2, c.x, c.y].map(n).join(', ')})`,
				)
				break
			case 'Q':
				lines.push(
					`..quadraticBezierTo(${[c.x1, c.y1, c.x, c.y].map(n).join(', ')})`,
				)
				break
			case 'A': {
				// SVG draws a zero-radius arc as a line and skips one that ends where it starts.
				if (!c.rx || !c.ry) {
					lines.push(`..lineTo(${n(c.x)}, ${n(c.y)})`)
					break
				}
				if (c.x === x && c.y === y) break
				const radius =
					c.rx === c.ry
						? `const Radius.circular(${n(c.rx)})`
						: `const Radius.elliptical(${n(c.rx)}, ${n(c.ry)})`
				const args = [
					`const Offset(${n(c.x)}, ${n(c.y)})`,
					`radius: ${radius}`,
					...(c.rotation ? [`rotation: ${n(c.rotation)}`] : []),
					...(c.large ? ['largeArc: true'] : []),
					// SVG's positive-angle sweep is clockwise on a y-down canvas.
					...(c.sweep ? [] : ['clockwise: false']),
				]
				lines.push(`..arcToPoint(${args.join(', ')})`)
				break
			}
			case 'Z':
				lines.push('..close()')
				x = sx
				y = sy
				continue
		}
		x = c.x
		y = c.y
	}
	return `Path()\n  ${lines.join('\n  ')}`
}

function colorLiteral(argb: number): string {
	return `Color(0x${argb.toString(16).toUpperCase().padStart(8, '0')})`
}

const TILE: Record<Spread, string> = {
	pad: '',
	reflect: 'tileMode: TileMode.mirror',
	repeat: 'tileMode: TileMode.repeated',
}

function paintLiteral(p: Paint): string {
	if (p.kind === 'color') {
		const c = p.color
		if ('alpha' in c) {
			return c.alpha >= 1
				? 'SigilPaint.current'
				: `SigilCurrentColor(${n(c.alpha)})`
		}
		return `SigilSolidColor(${colorLiteral(c.argb)})`
	}
	const stops = p.stops
		.map((s) =>
			'alpha' in s.color
				? `SigilStop.current(${n(s.offset)}${s.color.alpha < 1 ? `, ${n(s.color.alpha)}` : ''})`
				: `SigilStop(${n(s.offset)}, ${colorLiteral(s.color.argb)})`,
		)
		.join(', ')
	const named = [
		...(p.transform ? [`transform: ${list(p.transform)}`] : []),
		...(TILE[p.spread] ? [TILE[p.spread]] : []),
	]
	if (p.kind === 'linear') {
		return `SigilLinearGradient(Offset(${n(p.x1)}, ${n(p.y1)}), Offset(${n(p.x2)}, ${n(p.y2)}), [${stops}]${named.map((a) => `, ${a}`).join('')})`
	}
	const focal =
		p.fx !== p.cx || p.fy !== p.cy
			? [`focal: Offset(${n(p.fx)}, ${n(p.fy)})`]
			: []
	const focalRadius = p.fr ? [`focalRadius: ${n(p.fr)}`] : []
	return `SigilRadialGradient(Offset(${n(p.cx)}, ${n(p.cy)}), ${n(p.r)}, [${stops}]${[...focal, ...focalRadius, ...named].map((a) => `, ${a}`).join('')})`
}

const CAP: Record<string, string> = {
	round: 'StrokeCap.round',
	square: 'StrokeCap.square',
}
const JOIN: Record<string, string> = {
	round: 'StrokeJoin.round',
	bevel: 'StrokeJoin.bevel',
}

type Emit = { builders: string[]; prefix: string }

function nodeLiteral(node: IrNode, emit: Emit, indent: string): string {
	if (node.type === 'group') {
		const children = node.children
			.map((c) => `${indent}  ${nodeLiteral(c, emit, `${indent}  `)},`)
			.join('\n')
		const named = [
			...(node.transform ? [`transform: ${list(node.transform)}`] : []),
			...(node.opacity !== undefined ? [`opacity: ${n(node.opacity)}`] : []),
			...(node.clip
				? [
						`clip: [${node.clip
							.map((part) => {
								const name = `_${emit.prefix}Clip${emit.builders.length}`
								emit.builders.push(
									`Path ${name}() => ${pathBody(part.cmds, part.evenodd)};`,
								)
								return `SigilClipPart(${name}${part.transform ? `, transform: ${list(part.transform)}` : ''})`
							})
							.join(', ')}]`,
					]
				: []),
		]
		if (node.mask) {
			const content = node.mask.nodes
				.map((c) => `${indent}    ${nodeLiteral(c, emit, `${indent}    `)},`)
				.join('\n')
			named.push(
				`mask: SigilMask([\n${content}\n${indent}  ]${node.mask.alpha ? ', alpha: true' : ''})`,
			)
		}
		return `SigilGroup([\n${children}\n${indent}]${named.map((a) => `, ${a}`).join('')})`
	}
	const name = `_${emit.prefix}${emit.builders.length}`
	emit.builders.push(`Path ${name}() => ${pathBody(node.cmds, node.evenodd)};`)
	const named = [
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
	return `SigilShape(${[name, ...named].join(', ')})`
}

/** `IconHome` → `iconHome`: the web component name, as a Dart constant. */
function dartName(icon: NamedIcon): string {
	return icon.componentName[0]!.toLowerCase() + icon.componentName.slice(1)
}

function iconSource(icon: NamedIcon): string {
	let tree
	try {
		tree = iconTree(icon)
	} catch (e) {
		throw new Error(`${formatRef(icon.ref)}: ${(e as Error).message}`)
	}
	const name = dartName(icon)
	const emit: Emit = { builders: [], prefix: name }
	const [x, y, w, h] = icon.viewBox.split(/[\s,]+/).map(Number) as [
		number,
		number,
		number,
		number,
	]
	const nodes = tree.nodes
		.map((node) => `    ${nodeLiteral(node, emit, '    ')},`)
		.join('\n')
	return (
		`/// ${formatRef(icon.ref)}${licenseTag(icon)}\n` +
		`const ${name} = SigilIconData(\n` +
		`  ${dartString(formatRef(icon.ref))},\n` +
		`  viewBox: Rect.fromLTWH(${[x, y, w, h].map(n).join(', ')}),\n` +
		(tree.strokeWidth !== 1 ? `  strokeWidth: ${n(tree.strokeWidth)},\n` : '') +
		`  nodes: [${nodes ? `\n${nodes}\n  ` : ''}],\n` +
		`);\n\n` +
		emit.builders.join('\n\n') +
		(emit.builders.length ? '\n' : '')
	)
}

// ---------------------------------------------------------------------------
// Runtime

// \`dart format off\` keeps a project's formatter from rewriting generated code.
const GENERATED = `${GENERATED_MARK} — do not edit. Run \`sigil etch\` to regenerate.\n// dart format off\n`

const IMPORT = `import 'package:flutter/widgets.dart';\n`

const RUNTIME = `/// An icon etched by sigil: its viewBox and a paint tree in viewBox units.
///
/// Draw it with [SigilIcon], or with [paintSigilIcon] inside your own painter.
@immutable
final class SigilIconData {
  /// An icon from [ref], drawn in [viewBox].
  const SigilIconData(
    this.ref, {
    required this.viewBox,
    this.strokeWidth = 1,
    required this.nodes,
  });

  /// The manifest ref, \`set/name\`.
  final String ref;

  /// The SVG viewBox the nodes are drawn in.
  final Rect viewBox;

  /// The icon's own stroke width (the root \`stroke-width\`). Strokes that
  /// inherit it follow [SigilIcon.strokeWidth] instead when that is set.
  final double strokeWidth;

  /// Painted in order, as SVG paints its elements.
  final List<SigilNode> nodes;
}

/// A node of an icon's paint tree.
sealed class SigilNode {
  /// Const base for generated nodes.
  const SigilNode();
}

/// A shape: one path, filled and then stroked.
final class SigilShape extends SigilNode {
  /// A shape whose path [build] makes.
  const SigilShape(
    this.build, {
    this.fill,
    this.stroke,
    this.strokeWidth,
    this.strokeCap = StrokeCap.butt,
    this.strokeJoin = StrokeJoin.miter,
    this.strokeMiterLimit = 4,
    this.blur = 0,
    this.strokeFirst = false,
  });

  /// Builds the path in viewBox units; called once, then cached.
  final Path Function() build;

  /// The fill, or \`null\` for none.
  final SigilPaint? fill;

  /// The stroke, or \`null\` for none.
  final SigilPaint? stroke;

  /// The shape's own stroke width; \`null\` inherits the icon's.
  final double? strokeWidth;

  /// SVG's \`stroke-linecap\`.
  final StrokeCap strokeCap;

  /// SVG's \`stroke-linejoin\`.
  final StrokeJoin strokeJoin;

  /// SVG's \`stroke-miterlimit\`.
  final double strokeMiterLimit;

  /// Gaussian blur sigma in viewBox units (SVG's \`feGaussianBlur\`).
  final double blur;

  /// SVG's \`paint-order: stroke\`: the stroke is drawn under the fill.
  final bool strokeFirst;

  static final _paths = Expando<Path>();

  /// The built path, shared by every paint of this icon.
  Path get path => _paths[this] ??= build();
}

/// A group: children drawn under a transform, a clip, a mask and a group
/// opacity.
final class SigilGroup extends SigilNode {
  /// A group of [children].
  const SigilGroup(
    this.children, {
    this.transform,
    this.opacity = 1,
    this.clip,
    this.mask,
  });

  /// Painted in order.
  final List<SigilNode> children;

  /// A 2D affine \`[a, b, c, d, e, f]\`, as SVG's \`matrix()\`.
  final List<double>? transform;

  /// Group opacity: the children are composited first, then faded.
  final double opacity;

  /// Clip shapes, unioned.
  final List<SigilClipPart>? clip;

  /// SVG's \`mask\`.
  final SigilMask? mask;

  static final _clips = Expando<Path>();

  /// The union of [clip], built once.
  Path? get clipPath {
    final parts = clip;
    if (parts == null) return null;
    return _clips[this] ??= parts
        .map((part) => part.path)
        .reduce((a, b) => Path.combine(PathOperation.union, a, b));
  }
}

/// SVG's \`<mask>\`: its nodes' luminance (or alpha) masks the group.
final class SigilMask {
  /// A mask painted by [nodes].
  const SigilMask(this.nodes, {this.alpha = false});

  /// The mask's content, in the group's user space.
  final List<SigilNode> nodes;

  /// \`mask-type: alpha\`.
  final bool alpha;
}

/// One shape of a group's clip.
final class SigilClipPart {
  /// A clip shape whose path [build] makes.
  const SigilClipPart(this.build, {this.transform});

  /// Builds the clip path in the group's user space.
  final Path Function() build;

  /// The clip shape's own transform, as [SigilGroup.transform].
  final List<double>? transform;

  /// The built path, transformed.
  Path get path {
    final m = transform;
    return m == null ? build() : build().transform(_matrix(m).storage);
  }
}

/// How a shape is filled or stroked.
sealed class SigilPaint {
  /// Const base for generated paints.
  const SigilPaint();

  /// The widget's color, which defaults to the ambient text color (the web's
  /// \`currentColor\`).
  static const current = SigilCurrentColor();
}

/// The widget's color at [alpha].
final class SigilCurrentColor extends SigilPaint {
  /// currentColor, faded to [alpha].
  const SigilCurrentColor([this.alpha = 1]);

  /// Multiplies the widget color's own alpha.
  final double alpha;
}

/// A color the icon was authored with.
final class SigilSolidColor extends SigilPaint {
  /// An authored [color].
  const SigilSolidColor(this.color);

  /// The authored color.
  final Color color;
}

/// A gradient stop: an authored color, or the widget's color at [alpha].
@immutable
final class SigilStop {
  /// A stop of an authored [color].
  const SigilStop(this.offset, Color this.color) : alpha = 1;

  /// A stop of the widget's color at [alpha].
  const SigilStop.current(this.offset, [this.alpha = 1]) : color = null;

  /// Position along the gradient, 0 to 1.
  final double offset;

  /// The authored color; \`null\` is the widget's color.
  final Color? color;

  /// Multiplies the widget color's alpha when [color] is \`null\`.
  final double alpha;
}

/// SVG's linearGradient, in the shape's user space.
final class SigilLinearGradient extends SigilPaint {
  /// A gradient from [from] to [to].
  const SigilLinearGradient(
    this.from,
    this.to,
    this.stops, {
    this.transform,
    this.tileMode = TileMode.clamp,
  });

  /// Where offset 0 lies.
  final Offset from;

  /// Where offset 1 lies.
  final Offset to;

  /// At least two, in offset order.
  final List<SigilStop> stops;

  /// \`gradientTransform\`, with any bounding-box units already applied.
  final List<double>? transform;

  /// SVG's \`spreadMethod\`.
  final TileMode tileMode;
}

/// SVG's radialGradient, in the shape's user space.
final class SigilRadialGradient extends SigilPaint {
  /// A gradient around [center] out to [radius].
  const SigilRadialGradient(
    this.center,
    this.radius,
    this.stops, {
    this.focal,
    this.focalRadius = 0,
    this.transform,
    this.tileMode = TileMode.clamp,
  });

  /// Center of the end circle.
  final Offset center;

  /// Radius of the end circle.
  final double radius;

  /// At least two, in offset order.
  final List<SigilStop> stops;

  /// Center of the start circle, when it is not [center].
  final Offset? focal;

  /// Radius of the start circle.
  final double focalRadius;

  /// \`gradientTransform\`, with any bounding-box units already applied.
  final List<double>? transform;

  /// SVG's \`spreadMethod\`.
  final TileMode tileMode;
}

/// Draws [icon] into a [size] box at [canvas]'s origin, centered and scaled to
/// fit like an \`<svg>\` with that width and height.
///
/// [color] replaces currentColor; [strokeWidth] (viewBox units) replaces the
/// icon's own stroke width.
void paintSigilIcon(
  Canvas canvas,
  Size size,
  SigilIconData icon, {
  required Color color,
  double? strokeWidth,
}) {
  final box = icon.viewBox;
  if (box.isEmpty || size.isEmpty) return;
  final sx = size.width / box.width;
  final sy = size.height / box.height;
  final scale = sx < sy ? sx : sy;
  canvas
    ..save()
    ..clipRect(Offset.zero & size)
    ..translate(
      (size.width - box.width * scale) / 2,
      (size.height - box.height * scale) / 2,
    )
    ..scale(scale)
    ..translate(-box.left, -box.top);
  _paintNodes(canvas, icon.nodes, color, strokeWidth ?? icon.strokeWidth);
  canvas.restore();
}

void _paintNodes(
  Canvas canvas,
  List<SigilNode> nodes,
  Color color,
  double strokeWidth,
) {
  for (final node in nodes) {
    switch (node) {
      case SigilShape():
        final path = node.path;
        final fill = node.fill;
        final blur = node.blur > 0
            ? MaskFilter.blur(BlurStyle.normal, node.blur)
            : null;
        final stroke = node.stroke;
        final width = node.strokeWidth ?? strokeWidth;
        final strokePaint = stroke == null || width <= 0
            ? null
            : (_paint(stroke, color)
                ..maskFilter = blur
                ..style = PaintingStyle.stroke
                ..strokeWidth = width
                ..strokeCap = node.strokeCap
                ..strokeJoin = node.strokeJoin
                ..strokeMiterLimit = node.strokeMiterLimit);
        if (strokePaint != null && node.strokeFirst) {
          canvas.drawPath(path, strokePaint);
        }
        if (fill != null) {
          canvas.drawPath(path, _paint(fill, color)..maskFilter = blur);
        }
        if (strokePaint != null && !node.strokeFirst) {
          canvas.drawPath(path, strokePaint);
        }
      case SigilGroup():
        canvas.save();
        final transform = node.transform;
        if (transform != null) canvas.transform(_matrix(transform).storage);
        final clip = node.clipPath;
        if (clip != null) canvas.clipPath(clip);
        final layered = node.opacity < 1;
        if (layered) {
          canvas.saveLayer(
            null,
            Paint()..color = Color.fromRGBO(0, 0, 0, node.opacity),
          );
        }
        final mask = node.mask;
        if (mask != null) canvas.saveLayer(null, Paint());
        _paintNodes(canvas, node.children, color, strokeWidth);
        if (mask != null) {
          canvas.saveLayer(
            null,
            Paint()
              ..blendMode = BlendMode.dstIn
              ..colorFilter = mask.alpha ? null : _luminanceToAlpha,
          );
          _paintNodes(canvas, mask.nodes, color, strokeWidth);
          canvas
            ..restore()
            ..restore();
        }
        if (layered) canvas.restore();
        canvas.restore();
    }
  }
}

const _luminanceToAlpha = ColorFilter.matrix([
  0, 0, 0, 0, 0, //
  0, 0, 0, 0, 0,
  0, 0, 0, 0, 0,
  0.2125, 0.7154, 0.0721, 0, 0,
]);

final _matrices = Expando<Matrix4>();

Matrix4 _matrix(List<double> m) => _matrices[m] ??= Matrix4(
  m[0], m[1], 0, 0, //
  m[2], m[3], 0, 0,
  0, 0, 1, 0,
  m[4], m[5], 0, 1,
);

// Gradients resolve against this rect, whose Alignment space is the user
// space itself: Alignment(x, y).withinRect(_unit) == Offset(x, y).
const _unit = Rect.fromLTRB(-1, -1, 1, 1);

class _Affine extends GradientTransform {
  const _Affine(this.m);

  final List<double>? m;

  @override
  Matrix4? transform(Rect bounds, {TextDirection? textDirection}) {
    final m = this.m;
    return m == null ? null : _matrix(m);
  }
}

Color _stopColor(SigilStop stop, Color current) =>
    stop.color ?? current.withValues(alpha: current.a * stop.alpha);

Paint _paint(SigilPaint paint, Color current) {
  final result = Paint()..isAntiAlias = true;
  switch (paint) {
    case SigilCurrentColor(:final alpha):
      result.color = current.withValues(alpha: current.a * alpha);
    case SigilSolidColor(:final color):
      result.color = color;
    case SigilLinearGradient():
      result.shader = LinearGradient(
        begin: Alignment(paint.from.dx, paint.from.dy),
        end: Alignment(paint.to.dx, paint.to.dy),
        colors: [for (final s in paint.stops) _stopColor(s, current)],
        stops: [for (final s in paint.stops) s.offset],
        tileMode: paint.tileMode,
        transform: _Affine(paint.transform),
      ).createShader(_unit);
    case SigilRadialGradient():
      final focal = paint.focal;
      // RadialGradient scales radii by the rect's shortest side, 2 here.
      result.shader = RadialGradient(
        center: Alignment(paint.center.dx, paint.center.dy),
        radius: paint.radius / 2,
        focal: focal == null ? null : Alignment(focal.dx, focal.dy),
        focalRadius: paint.focalRadius / 2,
        colors: [for (final s in paint.stops) _stopColor(s, current)],
        stops: [for (final s in paint.stops) s.offset],
        tileMode: paint.tileMode,
        transform: _Affine(paint.transform),
      ).createShader(_unit);
  }
  return result;
}

/// Paints a [SigilIconData]; pass [repaint] to redraw on a [Listenable]
/// without rebuilding.
class SigilIconPainter extends CustomPainter {
  /// Paints [icon] in [color].
  const SigilIconPainter(
    this.icon, {
    required this.color,
    this.strokeWidth,
    super.repaint,
  });

  /// The icon to paint.
  final SigilIconData icon;

  /// Replaces currentColor.
  final Color color;

  /// Replaces the icon's own stroke width, in viewBox units.
  final double? strokeWidth;

  @override
  void paint(Canvas canvas, Size size) =>
      paintSigilIcon(canvas, size, icon, color: color, strokeWidth: strokeWidth);

  @override
  bool shouldRepaint(SigilIconPainter oldDelegate) =>
      oldDelegate.icon != icon ||
      oldDelegate.color != color ||
      oldDelegate.strokeWidth != strokeWidth;
}

/// Draws an etched icon in a [size] × [size] box, like the web's
/// \`<IconHouse size={16} />\`.
///
/// - [size]: logical pixels; defaults to the ambient [IconTheme] size.
/// - [color]: replaces currentColor; defaults to the ambient text color
///   ([DefaultTextStyle]), then the [IconTheme] color.
/// - [strokeWidth]: viewBox units, like \`stroke-width\` on the web's
///   \`<svg>\`; defaults to the icon's own. Animate it for a hover cue.
class SigilIcon extends StatelessWidget {
  /// Draws [icon].
  const SigilIcon(
    this.icon, {
    super.key,
    this.size,
    this.color,
    this.strokeWidth,
    this.semanticLabel,
  });

  /// The icon to draw, such as \`iconHouse\`.
  final SigilIconData icon;

  /// The box's side in logical pixels.
  final double? size;

  /// Replaces currentColor.
  final Color? color;

  /// Replaces the icon's own stroke width, in viewBox units.
  final double? strokeWidth;

  /// Announced by screen readers; without it the icon is decorative.
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final theme = IconTheme.of(context);
    final dimension = size ?? theme.size ?? 24;
    final ink = color ??
        DefaultTextStyle.of(context).style.color ??
        theme.color ??
        const Color(0xFF000000);
    final painted = SizedBox.square(
      dimension: dimension,
      child: CustomPaint(
        painter: SigilIconPainter(icon, color: ink, strokeWidth: strokeWidth),
      ),
    );
    final label = semanticLabel;
    return label == null
        ? ExcludeSemantics(child: painted)
        : Semantics(label: label, image: true, child: painted);
  }
}
`

function renderAtlas(icons: NamedIcon[], importPath: string): string {
	const rows = icons
		.map(
			(icon) =>
				`  SigilIconAtlasItem(${dartString(icon.ref.name)}, ${dartString(dartName(icon))}, ${dartName(icon)}),`,
		)
		.join('\n')
	return `${GENERATED_MARK} — do not edit. Run \`sigil etch\` with \`atlas: true\` to regenerate.
// dart format off

${IMPORT}
import '${importPath}';

/// One icon in [SigilIconAtlas].
@immutable
final class SigilIconAtlasItem {
  /// The atlas entry for [icon].
  const SigilIconAtlasItem(this.name, this.identifier, this.icon);

  /// The icon's name in its set (\`house\`).
  final String name;

  /// Its Dart constant (\`iconHome\`).
  final String identifier;

  /// The icon itself.
  final SigilIconData icon;

  /// The manifest ref (\`lucide/house\`).
  String get ref => icon.ref;
}

/// Every etched icon, in manifest order.
const sigilIconAtlasItems = <SigilIconAtlasItem>[
${rows}
];

/// A searchable grid of every etched icon, for checking a set at a glance.
///
/// Type to filter by ref, name or constant; \`/\` or ⌘K / Ctrl+K focuses the
/// search. Tapping a tile marks it and calls [onSelect] (copy \`item.ref\` to
/// the clipboard there). Colors follow the ambient text style. Needs bounded
/// height, as any scroll view.
class SigilIconAtlas extends StatefulWidget {
  /// An atlas of [sigilIconAtlasItems].
  const SigilIconAtlas({
    super.key,
    this.title = 'Icon Atlas',
    this.iconSize = 28,
    this.onSelect,
  });

  /// The heading.
  final String title;

  /// Each tile's icon size in logical pixels.
  final double iconSize;

  /// Called with the tapped tile's item.
  final ValueChanged<SigilIconAtlasItem>? onSelect;

  @override
  State<SigilIconAtlas> createState() => _SigilIconAtlasState();
}

class _SigilIconAtlasState extends State<SigilIconAtlas> {
  final _query = TextEditingController();
  final _search = FocusNode(debugLabel: 'SigilIconAtlas search');
  String? _selected;

  @override
  void dispose() {
    _query.dispose();
    _search.dispose();
    super.dispose();
  }

  List<SigilIconAtlasItem> get _items {
    final query = _query.text.trim().toLowerCase();
    if (query.isEmpty) return sigilIconAtlasItems;
    return [
      for (final item in sigilIconAtlasItems)
        if ('\${item.ref} \${item.name} \${item.identifier} \${item.name.replaceAll('-', ' ')}'
            .toLowerCase()
            .contains(query))
          item,
    ];
  }

  void _select(SigilIconAtlasItem item) {
    setState(() => _selected = item.ref);
    widget.onSelect?.call(item);
  }

  @override
  Widget build(BuildContext context) {
    final text = DefaultTextStyle.of(context).style;
    final ink = text.color ?? const Color(0xFF111827);
    final muted = ink.withValues(alpha: 0.6);
    final line = ink.withValues(alpha: 0.14);
    final items = _items;
    final radius = BorderRadius.circular(8);

    final search = Container(
      height: 36,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(border: Border.all(color: line), borderRadius: radius),
      child: Row(
        children: [
          Expanded(
            child: Stack(
              alignment: AlignmentDirectional.centerStart,
              children: [
                if (_query.text.isEmpty)
                  IgnorePointer(
                    child: Text(
                      'Search \${sigilIconAtlasItems.length} icons...',
                      style: text.copyWith(fontSize: 14, color: muted),
                    ),
                  ),
                Semantics(
                  label: 'Search icons',
                  textField: true,
                  child: EditableText(
                    controller: _query,
                    focusNode: _search,
                    style: text.copyWith(fontSize: 14, color: ink),
                    cursorColor: ink,
                    backgroundCursorColor: line,
                    onChanged: (_) => setState(() {}),
                  ),
                ),
              ],
            ),
          ),
          if (_query.text.isNotEmpty)
            GestureDetector(
              onTap: () => setState(_query.clear),
              child: Padding(
                padding: const EdgeInsets.only(left: 8),
                child: Text('Clear', style: text.copyWith(fontSize: 12, color: muted)),
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(left: 8),
            child: Text('/', style: text.copyWith(fontSize: 12, color: muted)),
          ),
        ],
      ),
    );

    final header = Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            widget.title,
            style: text.copyWith(fontSize: 20, fontWeight: FontWeight.w600, color: ink),
          ),
          const SizedBox(height: 4),
          Text(
            '\${items.length} of \${sigilIconAtlasItems.length} icons',
            style: text.copyWith(fontSize: 12, color: muted),
          ),
          const SizedBox(height: 12),
          search,
        ],
      ),
    );

    Widget tile(SigilIconAtlasItem item) {
      final selected = _selected == item.ref;
      return Semantics(
        button: true,
        selected: selected,
        label: item.ref,
        child: GestureDetector(
          onTap: () => _select(item),
          child: Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(
              border: Border.all(color: selected ? ink : line),
              borderRadius: radius,
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                SigilIcon(item.icon, size: widget.iconSize, color: ink),
                const SizedBox(height: 8),
                Text(
                  item.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: text.copyWith(fontSize: 11, color: muted),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return CallbackShortcuts(
      bindings: {
        const CharacterActivator('k', meta: true): _search.requestFocus,
        const CharacterActivator('k', control: true): _search.requestFocus,
      },
      child: Focus(
        autofocus: true,
        // \`/\` focuses the search unless it is being typed into it.
        onKeyEvent: (node, event) {
          if (event.character != '/' || _search.hasFocus) return KeyEventResult.ignored;
          _search.requestFocus();
          return KeyEventResult.handled;
        },
        child: CustomScrollView(
          slivers: [
            SliverToBoxAdapter(child: header),
            if (items.isEmpty)
              SliverToBoxAdapter(
                child: Padding(
                  padding: const EdgeInsets.all(32),
                  child: Text(
                    'No icons match your search.',
                    textAlign: TextAlign.center,
                    style: text.copyWith(fontSize: 14, color: muted),
                  ),
                ),
              )
            else
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                sliver: SliverGrid.builder(
                  gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                    maxCrossAxisExtent: 112,
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                  ),
                  itemCount: items.length,
                  itemBuilder: (context, index) => tile(items[index]),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
`
}

/**
 * Dart file names are lower_case_with_underscores and start with a letter;
 * icon file names arrive kebab-case and may start with a digit (`1password`).
 */
const snake = (fileName: string) =>
	(/^[0-9]/.test(fileName) ? 'icon_' : '') + fileName.replace(/-/g, '_')

export const dartRenderer: Renderer = {
	id: 'dart',
	defaultFile: 'icons.dart',
	render(icons, options) {
		const files: RenderedFile[] = [
			{
				path: 'icons.dart',
				content: [GENERATED, IMPORT, RUNTIME, ...icons.map(iconSource)].join(
					'\n',
				),
			},
		]
		if (options?.atlas) {
			files.push({
				path: options.atlasFileName ?? 'icons.atlas.dart',
				content: renderAtlas(icons, options.atlasImportPath ?? 'icons.dart'),
			})
		}
		return files
	},
	renderModules(icons) {
		const shell = {
			path: `${SHELL_FILE}.dart`,
			content: [GENERATED, IMPORT, RUNTIME].join('\n'),
		}
		const modules = icons.map((icon) => ({
			path: `${snake(icon.fileName)}.dart`,
			content: [
				GENERATED,
				`${IMPORT}\nimport '${SHELL_FILE}.dart';\n`,
				iconSource(icon),
			].join('\n'),
		}))
		const barrel = {
			path: 'index.dart',
			content:
				`${GENERATED}\nexport '${SHELL_FILE}.dart';\n` +
				modules
					.map((m) => `export '${m.path}';`)
					.sort()
					.join('\n') +
				'\n',
		}
		return [shell, ...modules, barrel]
	},
}
