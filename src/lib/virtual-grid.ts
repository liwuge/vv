export interface VirtualGridOptions {
  minColumnWidth: number
  gap: number
}

export interface VirtualGridLayout {
  columns: number
  columnWidth: number
  cardHeight: number
  rowStride: number
  rowCount: number
  totalHeight: number
}

export interface VirtualGridRange {
  startRow: number
  endRow: number
  startIndex: number
  endIndex: number
}

export const VIRTUAL_GRID_DEFAULTS: VirtualGridOptions = {
  minColumnWidth: 260,
  gap: 14,
}

/**
 * Mirrors the CSS auto-fill grid:
 *   grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
 *   gap: 14px;
 * MediaCard is an article with a 1px border around a 16:9 aspect-video button.
 * Returns absolute row metrics so off-screen rows can be skipped entirely while
 * the scroll height still reflects the full catalog.
 */
export function computeVirtualGridLayout(
  itemCount: number,
  containerWidth: number,
  options: VirtualGridOptions = VIRTUAL_GRID_DEFAULTS,
): VirtualGridLayout {
  const count = Math.max(0, Math.floor(itemCount))
  const width = Math.max(0, containerWidth)
  const minWidth = Math.max(1, options.minColumnWidth)
  const gap = Math.max(0, options.gap)
  const columns =
    width < minWidth ? 1 : Math.max(1, Math.floor((width + gap) / (minWidth + gap)))
  const columnWidth = columns === 1 ? width : (width - (columns - 1) * gap) / columns
  const innerWidth = Math.max(0, columnWidth - 2)
  const cardHeight = (innerWidth * 9) / 16 + 2
  const rowStride = cardHeight + gap
  const rowCount = count === 0 ? 0 : Math.ceil(count / columns)
  const totalHeight = rowCount === 0 ? 0 : rowCount * rowStride - gap
  return { columns, columnWidth, cardHeight, rowStride, rowCount, totalHeight }
}

/**
 * Rows intersecting [viewportTop, viewportTop + viewportHeight) relative to
 * the grid's own top edge. Overscan is intentionally 0 by default: rows that
 * are not on screen are not rendered at all.
 */
export function computeVirtualGridRange(
  layout: VirtualGridLayout,
  viewportTop: number,
  viewportHeight: number,
  overscan = 0,
): VirtualGridRange {
  const empty = { startRow: 0, endRow: -1, startIndex: 0, endIndex: -1 }
  if (layout.rowCount === 0 || viewportHeight <= 0) return empty
  const height = viewportHeight
  const stride = Math.max(1, layout.rowStride)
  const top = viewportTop
  const bottom = top + height
  // The viewport may start above the grid or be scrolled past its last row;
  // only rows whose actual card (not the following gap) intersects it count.
  if (bottom <= 0 || top >= layout.totalHeight) return empty
  const firstRow = Math.max(0, Math.floor((top - layout.cardHeight) / stride) + 1)
  const lastRow = Math.min(layout.rowCount - 1, Math.ceil(bottom / stride) - 1)
  if (lastRow < firstRow) return empty
  const pad = Math.max(0, Math.floor(overscan))
  const startRow = Math.max(0, firstRow - pad)
  const endRow = Math.min(layout.rowCount - 1, lastRow + pad)
  return {
    startRow,
    endRow,
    startIndex: startRow * layout.columns,
    endIndex: Math.min(layout.rowCount * layout.columns - 1, (endRow + 1) * layout.columns - 1),
  }
}
