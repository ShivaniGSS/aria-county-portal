// The layer chips of every tool, in the order they show.
import type { Overlay } from '../../engineer/EngineerView'
import { ASSETS } from './assets'
import { PAVEMENT } from './pavement'
import { PLAN } from './plan'
import { SECTION } from './section'
import { STRIP } from './strip'
import type { Layer } from './types'

export const TOOL_LAYERS: Partial<Record<Overlay, Layer[]>> = { plan: PLAN, section: SECTION, strip: STRIP, pavement: PAVEMENT, assets: ASSETS }
export type { Draw, Layer, LayerCtx } from './types'
