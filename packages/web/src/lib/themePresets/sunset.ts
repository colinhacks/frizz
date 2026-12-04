// SUNSET: a neon sunset, built from three hues: a night purple (#350054, OKLCH H 307), a hot
// pink (#ff4cb9, H 347) and a sunset orange (#e6953e, H 64). Dark is the night: purple neutrals at chroma
// 0.05-0.08, four to ten times the default's, so the room reads as purple and not as a tinted gray,
// with that hot pink as the accent and a pink user bubble. Light is the dusk: peach canvases, plum
// ink, a magenta accent and an orange-tinted user bubble. OKLCH targets, rounded to hex.
import { definePreset } from "./define.ts"

export default definePreset("sunset", {
  dark: {
    bg: "#160921", // L 0.175 C 0.05 H 307
    panel: "#1e0f2b", // L 0.205 C 0.056 H 307
    panel2: "#251433", // L 0.232 C 0.06 H 308
    elevated: "#2b1839", // L 0.252 C 0.064 H 308
    inset: "#11061b", // L 0.155 C 0.045 H 307
    border: "#3a2449", // L 0.305 C 0.07 H 310
    borderStrong: "#4d335d", // L 0.37 C 0.078 H 312
    fg: "#f7edf3", // L 0.955 C 0.014 H 340
    muted: "#c7a9c4", // L 0.77 C 0.05 H 330
    faint: "#94729c", // L 0.6 C 0.075 H 320
    accent: "#ff4cb9", // L 0.7 C 0.237 H 347
    onAccent: "#160921",
    userBubble: "#f9cadf", // L 0.885 C 0.06 H 350
    userBubbleFg: "#160921",
    controlBorder: "#3a2449",
    controlStrong: "#4d335d",
    scrollbar: "#422b52", // L 0.335 C 0.072 H 310
    scrollbarHover: "#573b68", // L 0.405 C 0.08 H 312
  },
  light: {
    bg: "#fdede3", // L 0.955 C 0.022 H 55
    panel: "#fef9f5", // L 0.985 C 0.007 H 60
    panel2: "#fdf4ed", // L 0.972 C 0.013 H 58
    elevated: "#fef9f5",
    inset: "#fee9dd", // L 0.948 C 0.028 H 55
    border: "#efd2c6", // L 0.885 C 0.036 H 45
    borderStrong: "#e3c0b4", // L 0.835 C 0.044 H 40
    fg: "#380e4c", // L 0.27 C 0.11 H 312
    muted: "#6f4176", // L 0.45 C 0.1 H 322
    faint: "#744a7a", // L 0.475 C 0.09 H 322
    accent: "#aa167d", // L 0.5 C 0.2 H 345
    onAccent: "#ffffff",
    userBubble: "#fee0c9", // L 0.925 C 0.045 H 60
    userBubbleFg: "#380e4c",
    controlBorder: "#9b7998", // L 0.62 C 0.06 H 330
    controlStrong: "#946f90", // L 0.59 C 0.065 H 330
    scrollbar: "#a989a6", // L 0.67 C 0.055 H 330
    scrollbarHover: "#8c6688", // L 0.56 C 0.07 H 330
  },
})
