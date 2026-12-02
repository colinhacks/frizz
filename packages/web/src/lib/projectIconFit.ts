// WHETHER A PROJECT ICON FILLS ITS ROUNDED TILE, or is contained inside it with a little padding.
//
// Filling (object-cover, no padding) is right for a picture that is its own plate: a screenshot, an
// app icon on its own square. The tile's 30% rounding trims its corners, and that trim is what makes
// it read as a tile. It is WRONG for a free-standing mark on a transparent canvas: open-knowledge's
// `favicon.svg` is a 78x80 speech bubble whose white outline reaches the canvas's top and left, and
// filled into a 16px tile that outline was cut flat along both (reported 2026-11-25 on the Console's
// thread rows). Squareness alone cannot tell the two apart, and neither can transparent edges: a white
// app-icon plate with a thin transparent margin (512x512, clear at the top and bottom edge) filled
// well and looked like a hard white stamp once padded.
//
// What separates them is the CORNERS the tile cuts off anyway. A plate or a picture has ink right where
// the tile's rounding ends; a free-standing mark or circle does not. The 30% rounding trims 8.8% in along
// each diagonal, and an inset rounded app icon (Frizz's own `icon-512.png`: 480×480 with rx=116 on a 512
// canvas) reaches 9.8%. At 3px in on a 32px copy (10.9%), bilinear resampling of a <32px rendition
// (s=27 in AllProjectsFolder, s=28 in the 14px chip) straddled that edge and dropped Frizz's corners to
// 183–196 (< PLATE_ALPHA), slapping `object-contain p-[6%]` onto a plate and resampling it soft. 4px in
// (pixel centre 14.1%) clears every rounded-square plate across all rendition sizes (255 on Frizz from
// s=27 to 512, 255 on 28% and 35% plates) while staying outside an inscribed circle (edge at 14.6%, reads
// ~36) and free-standing marks (0).

/** A near-square picture: a 372x368 screenshot (1.1% off) is; a 300x331 logo (9.4% off) is not. */
const SQUARE_TOLERANCE = 0.05
/** Alpha (0–255) every corner sample must reach for the picture to count as its own plate. */
const PLATE_ALPHA = 200
/** The side of the canvas the picture is sampled on. Small: four pixels are read. */
const SAMPLE_PX = 32
/** How far in from each corner the sample sits, on that canvas: past a rounded plate's corner, short of a circle. */
const CORNER_INSET = 4

/**
 * The decision itself. `cornerAlphas` is the alpha just inside each corner, or undefined when the
 * pixels could not be read — then squareness alone decides, which is how every icon was fitted before.
 */
export function iconFillsTile(width: number, height: number, cornerAlphas: readonly number[] | undefined): boolean {
  if (!(width > 0 && height > 0)) return false
  if (Math.abs(width / height - 1) > SQUARE_TOLERANCE) return false
  return cornerAlphas === undefined || cornerAlphas.every((alpha) => alpha >= PLATE_ALPHA)
}

/** The alpha just inside each corner of a loaded image, if the browser lets it be read. */
export function iconCornerAlphas(img: HTMLImageElement): number[] | undefined {
  try {
    const canvas = document.createElement("canvas")
    canvas.width = SAMPLE_PX
    canvas.height = SAMPLE_PX
    const context = canvas.getContext("2d", { willReadFrequently: true })
    if (!context) return undefined
    context.drawImage(img, 0, 0, SAMPLE_PX, SAMPLE_PX)
    const { data } = context.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX)
    const near = CORNER_INSET
    const far = SAMPLE_PX - 1 - CORNER_INSET
    const alphaAt = (x: number, y: number) => data[(y * SAMPLE_PX + x) * 4 + 3]!
    return [alphaAt(near, near), alphaAt(far, near), alphaAt(near, far), alphaAt(far, far)]
  } catch {
    // A canvas the browser will not read back (a cross-origin picture taints it): squareness decides.
    return undefined
  }
}
