import { useSyncExternalStore } from "react"
import { subscribeMedia } from "./mediaQuery.ts"

// The screen's device pixels per CSS pixel, live: it changes when a window moves to another display
// and when the page is zoomed, and a `resolution` media query is the only thing that says so. Through
// lib/mediaQuery, which answers nothing where there is no `matchMedia` rather than throwing: a bare call
// here took the whole board down with the project rail that reads it.

export function subscribeDevicePixelRatio(onChange: () => void): () => void {
  let stop = () => {}
  // A query matches ONE ratio, so it fires once on leaving it; each change re-arms it at the new one.
  const listen = () => {
    stop()
    stop = subscribeMedia(`(resolution: ${window.devicePixelRatio}dppx)`, () => {
      listen()
      onChange()
    })
  }
  listen()
  return () => stop()
}

export function useDevicePixelRatio(): number {
  return useSyncExternalStore(subscribeDevicePixelRatio, () => window.devicePixelRatio || 1, () => 1)
}
