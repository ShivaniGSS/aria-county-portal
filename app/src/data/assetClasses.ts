import type { Asset } from '../contract'

type Cls = Asset['class']
export const ASSET_CLASS: Record<Cls, { label: string; plural: string; color: string }> = {
  sign: { label: 'Sign', plural: 'Signs', color: '#0A66FF' },
  utility_pole: { label: 'Utility pole', plural: 'Utility poles', color: '#5C4B8A' },
  light_pole: { label: 'Light pole', plural: 'Light poles', color: '#8E6CD9' },
  mailbox: { label: 'Mailbox', plural: 'Mailboxes', color: '#0E8A7E' },
  driveway: { label: 'Driveway', plural: 'Driveways', color: '#9A6B16' },
  turnout: { label: 'Turnout', plural: 'Turnouts', color: '#C2410C' },
  culvert: { label: 'Culvert', plural: 'Culverts', color: '#2B7BB9' },
  guardrail: { label: 'Guardrail', plural: 'Guardrails', color: '#3D3D3A' },
  delineator: { label: 'Delineator', plural: 'Delineators', color: '#D4A017' },
  tree: { label: 'Tree', plural: 'Trees', color: '#3F7D3A' },
  fence: { label: 'Fence', plural: 'Fences', color: '#7A7A72' },
  other: { label: 'Other', plural: 'Other', color: '#737373' },
}

const DIM_LABEL: Record<string, string> = {
  height_ft: 'Height', diameter_in: 'Diameter', offset_from_edge_ft: 'From pavement edge', mount_height_ft: 'Mounting height',
  sign_size_in: 'Panel size', lean_deg: 'Lean', throat_width_ft: 'Width at the road', length_ft: 'Length', width_ft: 'Width',
}
export const dimLabel = (k: string) => DIM_LABEL[k] ?? k.replace(/_(ft|in)$/, '').replace(/_/g, ' ')
