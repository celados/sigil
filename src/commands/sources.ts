import { base, sourceRows } from './shared.ts'

export default base.command(
	{
		visibility: 'fold',
		description:
			'List supported icon sources; any other Iconify set works through the API fallback',
	},
	async ({ ctx }) => sourceRows(ctx.vendorRoot),
)
