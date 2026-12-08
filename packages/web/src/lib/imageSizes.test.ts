import { test } from "node:test"
import assert from "node:assert/strict"
import { framedImageProps, knownImageSize, learnImageSizes, learnLoadedImageSize } from "./imageSizes.ts"
import { localImageUrl } from "./markdownTargets.ts"

// Every picture that learns its size on load goes through learnLoadedImageSize: a gallery tile, a composer
// chip, a framed picture, the viewer. The ones drawn from a shrunken copy must never teach the copy's size.

test("a picture decoded from the file itself is its size", () => {
  const path = "/shots/original.png"
  assert.equal(learnLoadedImageSize(path, 2880, 1800, localImageUrl(path)), true)
  assert.deepEqual(knownImageSize(path), [2880, 1800])
  assert.equal(learnLoadedImageSize(path, 2880, 1800, localImageUrl(path)), false, "the same size again changes nothing")
})

test("a shrunken copy teaches no size, and keeps the one the server read when the shape agrees", () => {
  const unknown = "/shots/unknown.png"
  assert.equal(learnLoadedImageSize(unknown, 480, 300, localImageUrl(unknown, { width: 480 })), false)
  assert.equal(knownImageSize(unknown), undefined)

  const sized = "/shots/sized.png"
  learnImageSizes({ [sized]: [2880, 1801] })
  // 480×300 is 1.600 and the file 1.599: the copy's height is rounded to a whole pixel.
  assert.equal(learnLoadedImageSize(sized, 480, 300, localImageUrl(sized, { width: 480 })), false)
  assert.deepEqual(knownImageSize(sized), [2880, 1801])

  // A banner's copy is a few pixels tall, so its rounding moves the shape by more than 1%: 2880×200 at 240
  // wide is 16.7px, drawn 17, 2% off.
  const banner = "/shots/banner.png"
  learnImageSizes({ [banner]: [2880, 200] })
  assert.equal(learnLoadedImageSize(banner, 240, 17, localImageUrl(banner, { width: 240 })), false)
  assert.deepEqual(knownImageSize(banner), [2880, 200])

  // Under a `srcset`, the size is corrected for density with the fraction dropped: a 240×57 copy of a
  // 3440×824 file, drawn 223px wide, reports 223×52 (Chromium, measured by Pullfrog on #222), 2.7% off.
  const wide = "/shots/wide.png"
  learnImageSizes({ [wide]: [3440, 824] })
  assert.equal(learnLoadedImageSize(wide, 223, 52, localImageUrl(wide, { width: 240 })), false)
  assert.deepEqual(knownImageSize(wide), [3440, 824])
})

test("a shrunken copy whose shape disagrees corrects the shape at the file's known width", () => {
  const path = "/shots/misread.png"
  learnImageSizes({ [path]: [2880, 1800] })
  assert.equal(learnLoadedImageSize(path, 480, 480, localImageUrl(path, { width: 480 })), true)
  assert.deepEqual(knownImageSize(path), [2880, 2880])
})

// Markdown pictures, BlockImage and a tool's output picture all take their box and `loading` from here, so
// a picture can wait until it is scrolled to only while its box is held: one that grows its row on arrival
// would move the text under a reader scrolling up.
test("a framed picture is lazy exactly when its box is reserved", () => {
  assert.deepEqual(framedImageProps("/tmp/framed-unknown.png"), { loading: "eager" })
  assert.deepEqual(framedImageProps(undefined), { loading: "eager" })
  learnImageSizes({ "/tmp/framed-portrait.png": [600, 1800] })
  assert.deepEqual(framedImageProps("/tmp/framed-portrait.png"), {
    loading: "lazy",
    // Capped at the frame's 420px height by its width, so the box before it loads is the box after.
    style: { width: "140.00px", aspectRatio: "600 / 1800" },
  })
  // A landscape picture narrower than the cap keeps its own width.
  learnImageSizes({ "/tmp/framed-landscape.png": [300, 200] })
  assert.deepEqual(framedImageProps("/tmp/framed-landscape.png").style, { width: "300px", aspectRatio: "300 / 200" })
})
