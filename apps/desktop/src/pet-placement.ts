/** Places the companion's transient controls around its avatar center. */
import type { Point, Rectangle } from 'electron'
import type { DesktopPetLayout, DesktopPetPlacement } from './ipc.ts'

const INSET = 24
/** Radius of the 56 DIP avatar in the companion document. */
export const PET_AVATAR_RADIUS = 28
const SHADOW = 8
const IDLE_WIDTH = 190
const PANEL_WIDTH = 292
const DOCK_DEPTH = 62
const PANEL_GAP = 9
const REPLY_DEPTH = 70
const DETAILS_DEPTH = 238

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * Fit the avatar and its controls to the work area. When there is room, the
 * controls remain below the avatar and the panel opens above it.
 * @param workArea - Usable display rectangle in device-independent pixels.
 * @param mode - Visible controls in the pet document.
 * @param replyVisible - Whether the reply preview needs a panel.
 * @param preferred - User's preferred avatar center in screen coordinates.
 * @returns The visible avatar center, native bounds, and relative coordinates for the document.
 */
export function placeDesktopPet(workArea: Rectangle, mode: DesktopPetLayout, replyVisible: boolean,
  preferred?: Point): { anchor: Point; bounds: Rectangle; content: DesktopPetPlacement } {
  const radius = PET_AVATAR_RADIUS
  const compactSize = 2 * (radius + SHADOW)
  const collapsed = mode === 'collapsed'
  const panelWidth = Math.min(workArea.width, PANEL_WIDTH)
  const width = collapsed ? Math.min(workArea.width, compactSize)
    : mode === 'idle' && !replyVisible ? Math.min(workArea.width, IDLE_WIDTH) : panelWidth
  const right = workArea.x + workArea.width
  const bottom = workArea.y + workArea.height
  const marginX = Math.min(compactSize / 2, Math.floor(workArea.width / 2))
  const marginY = Math.min(compactSize / 2, Math.floor(workArea.height / 2))
  const anchor = {
    x: clamp(preferred?.x ?? Math.max(workArea.x, right - panelWidth - INSET) + Math.floor(panelWidth / 2),
      workArea.x + marginX, right - marginX),
    y: clamp(preferred?.y ?? bottom - INSET - radius - DOCK_DEPTH, workArea.y + marginY, bottom - marginY),
  }
  const above = Math.max(0, anchor.y - radius - workArea.y)
  const below = Math.max(0, bottom - anchor.y - radius)
  const dockAbove = below < DOCK_DEPTH && above > below
  const dockDepth = collapsed ? 0 : Math.min(DOCK_DEPTH, dockAbove ? above : below)
  const openAbove = above - (dockAbove ? dockDepth : 0)
  const openBelow = below - (dockAbove ? 0 : dockDepth)
  const panelDepth = mode === 'details' ? DETAILS_DEPTH : !collapsed && replyVisible ? REPLY_DEPTH : 0
  const panelBelow = panelDepth > openAbove && openBelow > openAbove
  const panelRoom = Math.min(panelDepth, panelBelow ? openBelow : openAbove)
  const panelGap = PANEL_GAP + (panelBelow !== dockAbove ? dockDepth : 0)
  const topDepth = Math.min(above, Math.max(SHADOW, (dockAbove ? dockDepth : 0) + (panelBelow ? 0 : panelRoom)))
  const bottomDepth = Math.min(below, Math.max(SHADOW, (dockAbove ? 0 : dockDepth) + (panelBelow ? panelRoom : 0)))
  const x = clamp(anchor.x - Math.floor(width / 2), workArea.x, right - width)
  const y = Math.max(workArea.y, anchor.y - radius - topDepth)
  const height = Math.min(bottom - y, anchor.y + radius + bottomDepth - y)
  return {
    anchor,
    bounds: { x, y, width, height },
    content: {
      avatarX: anchor.x - x,
      avatarY: anchor.y - y,
      dockAbove,
      panelBelow,
      panelGap,
      panelHeight: Math.max(0, panelRoom - PANEL_GAP - SHADOW),
    },
  }
}
