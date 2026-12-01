// SLATE: the default's ladder of lightness on blue-gray neutrals (OKLCH hue 250-255, chroma 0.016-0.024
// in dark against the default's 0.005-0.012). Dark keeps the gold accent, a step lighter and greener to
// sit on the cooler canvas; light spends an indigo ink, cooler than the default's blue and further from
// the shell blue (#0969da). Values are OKLCH targets rounded to sRGB hex.
import { definePreset } from "./define.ts"

export default definePreset("slate", {
  dark: {
    bg: "#0c1218", // L 0.178 C 0.016 H 255
    panel: "#121820", // L 0.207 C 0.019 H 255
    panel2: "#171e27", // L 0.233 C 0.021 H 255
    elevated: "#1b232d", // L 0.252 C 0.023 H 255
    inset: "#080d14", // L 0.158 C 0.016 H 255
    border: "#252d37", // L 0.293 C 0.022 H 255
    borderStrong: "#323b47", // L 0.348 C 0.024 H 255
    fg: "#e6eaef", // L 0.935 C 0.008 H 250
    muted: "#919daa", // L 0.69 C 0.024 H 252
    faint: "#616d7c", // L 0.53 C 0.028 H 255
    accent: "#eac93b", // L 0.84 C 0.155 H 95
    onAccent: "#0c1218",
    userBubble: "#d3dae1", // L 0.885 C 0.012 H 250
    userBubbleFg: "#0c1218",
    controlBorder: "#252d37",
    controlStrong: "#323b47",
    scrollbar: "#2b343e", // L 0.32 C 0.022 H 255
    scrollbarHover: "#39424e", // L 0.375 C 0.024 H 255
  },
  light: {
    bg: "#f1f5f9", // L 0.968 C 0.007 H 250
    panel: "#fdfeff", // L 0.996 C 0.002 H 250
    panel2: "#f8fafd", // L 0.985 C 0.004 H 250
    elevated: "#fdfeff",
    inset: "#ecf1f5", // L 0.955 C 0.008 H 250
    border: "#d7dde4", // L 0.895 C 0.012 H 250
    borderStrong: "#c5cdd6", // L 0.845 C 0.015 H 250
    fg: "#202730", // L 0.27 C 0.02 H 255
    muted: "#515c6a", // L 0.47 C 0.026 H 255
    faint: "#57616e", // L 0.49 C 0.024 H 255
    accent: "#435295", // L 0.46 C 0.11 H 272
    onAccent: "#ffffff",
    userBubble: "#ebf0f5", // L 0.952 C 0.009 H 250
    userBubbleFg: "#202730",
    controlBorder: "#7e8792", // L 0.62 C 0.02 H 255
    controlStrong: "#757e8b", // L 0.59 C 0.022 H 255
    scrollbar: "#8e96a0", // L 0.67 C 0.018 H 255
    scrollbarHover: "#6c7582", // L 0.56 C 0.022 H 255
  },
})
