import type { Renderer } from './types.ts'

import { cssRenderer } from './css.ts'
import { dartRenderer } from './dart.ts'
import { octaneRenderer } from './octane.ts'
import { pencilRenderer } from './pencil.ts'
import { reactRenderer } from './react.ts'
import { solidRenderer } from './solid.ts'
import { svgRenderer } from './svg.ts'
import { swiftRenderer } from './swift.ts'
import { tsrxRenderer } from './tsrx.ts'

export const renderers: Record<string, Renderer> = {
	css: cssRenderer,
	dart: dartRenderer,
	octane: octaneRenderer,
	pencil: pencilRenderer,
	react: reactRenderer,
	solid: solidRenderer,
	swift: swiftRenderer,
	tsrx: tsrxRenderer,
	svg: svgRenderer,
}
