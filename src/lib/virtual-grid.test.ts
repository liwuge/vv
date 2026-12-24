import { describe, expect, it } from 'vitest'
import { computeVirtualGridLayout, computeVirtualGridRange } from './virtual-grid'

describe('computeVirtualGridLayout', () => {
  it('returns an empty layout for zero items without inventing rows or height', () => {
    const layout = computeVirtualGridLayout(0, 1024)
    expect(layout.columns).toBe(3)
    expect(layout.rowCount).toBe(0)
    expect(layout.totalHeight).toBe(0)
  })

  it('mirrors the auto-fill minmax(260px, 1fr) column formula', () => {
    expect(computeVirtualGridLayout(10, 1024).columns).toBe(3)
    expect(computeVirtualGridLayout(10, 800).columns).toBe(2)
    expect(computeVirtualGridLayout(10, 260).columns).toBe(1)
    expect(computeVirtualGridLayout(10, 533).columns).toBe(1)
    expect(computeVirtualGridLayout(10, 534).columns).toBe(2)
    expect(computeVirtualGridLayout(10, 200).columns).toBe(1)
  })

  it('derives card height from a 16:9 thumbnail plus its 1px top/bottom border', () => {
    const layout = computeVirtualGridLayout(10, 800)
    expect(layout.columns).toBe(2)
    expect(layout.columnWidth).toBeCloseTo(393)
    expect(layout.cardHeight).toBeCloseTo((391 * 9) / 16 + 2)
    expect(layout.rowStride).toBeCloseTo(layout.cardHeight + 14)
    expect(layout.rowCount).toBe(5)
    expect(layout.totalHeight).toBeCloseTo(5 * layout.rowStride - 14)
  })

  it('gives the single narrow column the full container width', () => {
    const layout = computeVirtualGridLayout(4, 200)
    expect(layout.columns).toBe(1)
    expect(layout.columnWidth).toBe(200)
    expect(layout.rowCount).toBe(4)
  })
})

describe('computeVirtualGridRange', () => {
  const layout = computeVirtualGridLayout(10, 800)

  it('renders only rows that actually intersect the viewport', () => {
    expect(computeVirtualGridRange(layout, 0, 236)).toMatchObject({
      startRow: 0,
      endRow: 1,
      startIndex: 0,
      endIndex: 3,
    })
    expect(computeVirtualGridRange(layout, 300, 100)).toMatchObject({
      startRow: 1,
      endRow: 1,
      startIndex: 2,
      endIndex: 3,
    })
    expect(computeVirtualGridRange(layout, 236, 236)).toMatchObject({
      startRow: 1,
      endRow: 2,
      startIndex: 2,
      endIndex: 5,
    })
  })

  it('does not render a row that has been fully scrolled above the viewport', () => {
    // The previous row's card ends at 221.9375 and the next begins at 235.9375;
    // a viewport sitting inside that gap should show neither of them.
    const gapRange = computeVirtualGridRange(layout, 225, 4)
    expect(gapRange.endIndex).toBeLessThan(gapRange.startIndex)
    expect(gapRange.endRow).toBe(-1)
    // Just inside the next row must render that row, not the one before it.
    const nextRow = computeVirtualGridRange(layout, 231, 30)
    expect(nextRow.startRow).toBe(1)
  })

  it('returns an empty range before the grid, past its end, or at zero height', () => {
    const empty = { startRow: 0, endRow: -1, startIndex: 0, endIndex: -1 }
    expect(computeVirtualGridRange(layout, -100, 100)).toEqual(empty)
    expect(computeVirtualGridRange(layout, layout.totalHeight, 100)).toEqual(empty)
    expect(computeVirtualGridRange(layout, 0, 0)).toEqual(empty)
    expect(computeVirtualGridRange(computeVirtualGridLayout(0, 800), 0, 600)).toEqual(empty)
  })

  it('includes rows above the grid when the viewport overlaps its first row', () => {
    expect(computeVirtualGridRange(layout, -100, 200)).toMatchObject({
      startRow: 0,
      endRow: 0,
      startIndex: 0,
      endIndex: 1,
    })
  })

  it('adds overscan rows on each side within the catalog bounds', () => {
    expect(computeVirtualGridRange(layout, 0, 236, 1)).toMatchObject({
      startRow: 0,
      endRow: 2,
      startIndex: 0,
      endIndex: 5,
    })
    const lastRowTop = 4 * layout.rowStride + 1
    expect(computeVirtualGridRange(layout, lastRowTop, 100, 1)).toMatchObject({
      startRow: 3,
      endRow: 4,
      startIndex: 6,
      endIndex: 9,
    })
  })

  it('returns the whole partial last row, letting slice clip it to the real item count', () => {
    const partial = computeVirtualGridLayout(8, 1024)
    expect(partial.columns).toBe(3)
    expect(partial.rowCount).toBe(3)
    const lastRowTop = 2 * partial.rowStride + 1
    const range = computeVirtualGridRange(partial, lastRowTop, partial.rowStride)
    expect(range).toMatchObject({ startRow: 2, endRow: 2, startIndex: 6, endIndex: 8 })
    const ids = Array.from({ length: 8 }, (_, index) => index)
    expect(ids.slice(range.startIndex, range.endIndex + 1)).toEqual([6, 7])
  })
})
