// HIGH CONTRAST: near-black and white canvases, text at the extremes, secondary text well past AA, and
// borders and controls a full step darker (or lighter) so every edge reads without color. The accents
// keep the default's hues and push their lightness away from the canvas: a brighter gold in dark, which
// also widens its distance from the attention ochre, and a deeper blue in light. OKLCH targets, as hex.
import { definePreset } from "./define.ts"

export default definePreset("contrast", {
  dark: {
    bg: "#050506", // L 0.115 C 0.003 H 264
    panel: "#0b0c0e", // L 0.155 C 0.005 H 264
    panel2: "#111315", // L 0.185 C 0.006 H 264
    elevated: "#16171a", // L 0.205 C 0.007 H 264
    inset: "#030303", // L 0.095
    border: "#4b4d52", // L 0.42 C 0.008 H 264
    borderStrong: "#66696f", // L 0.52 C 0.01 H 264
    fg: "#fcfcfc", // L 0.99
    muted: "#c1c4c9", // L 0.82 C 0.008 H 264
    faint: "#95989f", // L 0.68 C 0.01 H 264
    accent: "#f8cf33", // L 0.866 C 0.165 H 93
    onAccent: "#050506",
    primary: "#50535a", // L 0.44 C 0.012 H 267
    primaryFg: "#fcfcfc",
    userBubble: "#2c2e33", // L 0.3 C 0.008 H 264
    userBubbleFg: "#fcfcfc",
    controlBorder: "#4b4d52",
    controlStrong: "#66696f",
    scrollbar: "#53555a", // L 0.45 C 0.008 H 264
    scrollbarHover: "#6f7278", // L 0.55 C 0.01 H 264
  },
  light: {
    bg: "#ffffff",
    panel: "#ffffff",
    panel2: "#f7f7f7",
    elevated: "#ffffff",
    inset: "#f2f2f2",
    border: "#a4a4a4", // L 0.72
    borderStrong: "#808080", // L 0.6
    fg: "#000000",
    muted: "#3d3d3d", // L 0.36
    faint: "#4d4d4d", // L 0.42
    accent: "#204c96", // L 0.43 C 0.13 H 260
    onAccent: "#ffffff",
    primary: "#000000",
    primaryFg: "#ffffff",
    userBubble: "#ededed", // L 0.945
    userBubbleFg: "#000000",
    controlBorder: "#636363", // L 0.5
    controlStrong: "#555555", // L 0.45
    scrollbar: "#717171", // L 0.55
    scrollbarHover: "#4d4d4d", // L 0.42
  },
})
