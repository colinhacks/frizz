// THE WIDTHS A PICTURE IS SERVED AT, besides its own (`/local-image?…&w=`, server/local-image-renditions.ts).
//
// A transcript draws a screenshot far smaller than the file: a gallery tile on a phone is ~160 CSS px
// wide (~480 device px at 3x), a lone picture ~330 (~1,000), and a desktop capture at 2x is 2,880 px of
// PNG. The page asks for the width it needs and the server answers with a shrunken copy it keeps on
// disk. The copies are cut at these steps rather than at any width a layout happens to produce, so one
// picture has a handful of copies however many places draw it, and a phone and a laptop asking for
// nearby sizes share one. The steps are ~1.33–1.5x apart, so the copy chosen is never more than that
// wider than the box it fills. Past the last step the original is served: at that size there is little
// left to save.
export const LOCAL_IMAGE_WIDTHS = [240, 320, 480, 640, 800, 1080, 1440, 1920] as const

/**
 * The step at or above `px` device pixels, or undefined when no step is that wide (serve the original).
 * Anything that is not a positive number is undefined too, so a hand-typed `w=abc` is the original.
 */
export function snapLocalImageWidth(px: number): number | undefined {
  if (!Number.isFinite(px) || px <= 0) return undefined
  return LOCAL_IMAGE_WIDTHS.find((width) => width >= px)
}
