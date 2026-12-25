/** Clockwise quarter turns used by the image viewer and video surfaces. */
export type QuarterTurn = 0 | 90 | 180 | 270

export function normalizeRotation(value: number): QuarterTurn {
  const normalized = ((Math.round(value / 90) * 90) % 360 + 360) % 360
  return normalized as QuarterTurn
}

export function rotateClockwise(value: number): QuarterTurn {
  return normalizeRotation(value + 90)
}

export function rotateCounterClockwise(value: number): QuarterTurn {
  return normalizeRotation(value - 90)
}

export function isSidewaysRotation(value: number): boolean {
  const rotation = normalizeRotation(value)
  return rotation === 90 || rotation === 270
}

export function rotationTransform(value: number): string {
  return `rotate(${normalizeRotation(value)}deg)`
}

/**
 * A rotated video box can overflow its stage: rotate around the stage center and
 * swap the box dimensions for 90/270 degree turns. Falling back to a 100% box
 * keeps the CSS useful until the first measurement arrives (and in headless tests).
 */
export function fittedVideoStyle(rotation: number, stageWidth: number, stageHeight: number): Record<string, string> {
  const normalized = normalizeRotation(rotation)
  const transform = rotationTransform(normalized)
  if (!isSidewaysRotation(normalized)) {
    return { width: '100%', height: '100%', transform }
  }
  if (stageWidth > 0 && stageHeight > 0) {
    return {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: `${stageHeight}px`,
      height: `${stageWidth}px`,
      maxWidth: 'none',
      maxHeight: 'none',
      transform: `translate(-50%, -50%) ${transform}`,
    }
  }
  return { width: '100%', height: '100%', transform }
}

/**
 * For 90/270 degree image turns the pre-rotation box has to fit the swapped
 * viewport constraints. A plain CSS rotate would otherwise clip the corners.
 */
export function fittedImageViewerStyle(
  rotation: number,
  viewportWidth: number,
  viewportHeight: number,
): Record<string, string> {
  const normalized = normalizeRotation(rotation)
  const transform = rotationTransform(normalized)
  if (!isSidewaysRotation(normalized) || viewportWidth <= 0 || viewportHeight <= 0) {
    return { transform }
  }
  return {
    transform,
    maxWidth: `${viewportHeight}px`,
    maxHeight: `${viewportWidth}px`,
    width: 'auto',
    height: 'auto',
  }
}
