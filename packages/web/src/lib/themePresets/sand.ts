// SAND: warm neutrals (OKLCH hue 60-90), a warm charcoal in dark and a paper-like light mode. It keeps
// the default's accents on purpose: the gold is already warm and sits on this canvas as it was fitted
// to, and blue ink on paper is the familiar pairing. Only the room changes. OKLCH targets, rounded to hex.
import { definePreset } from "./define.ts"

export default definePreset("sand", {
  dark: {
    bg: "#120f0d", // L 0.172 C 0.006 H 70
    panel: "#191613", // L 0.203 C 0.008 H 70
    panel2: "#1f1c18", // L 0.229 C 0.009 H 70
    elevated: "#24201c", // L 0.247 C 0.01 H 70
    inset: "#0e0c09", // L 0.155 C 0.006 H 70
    border: "#2e2a25", // L 0.287 C 0.01 H 70
    borderStrong: "#3d3732", // L 0.342 C 0.012 H 70
    fg: "#ebe7df", // L 0.93 C 0.012 H 85
    muted: "#9b948b", // L 0.67 C 0.016 H 75
    faint: "#6f685f", // L 0.52 C 0.016 H 70
    accent: "#e8b923", // the default's gold
    onAccent: "#120f0d",
    userBubble: "#dcd7cd", // L 0.88 C 0.014 H 85
    userBubbleFg: "#120f0d",
    controlBorder: "#2e2a25",
    controlStrong: "#3d3732",
    scrollbar: "#35312c", // L 0.315 C 0.01 H 70
    scrollbarHover: "#443f39", // L 0.37 C 0.012 H 70
  },
  light: {
    bg: "#f6f2ea", // L 0.962 C 0.012 H 85
    panel: "#fdfcf7", // L 0.99 C 0.006 H 90
    panel2: "#faf8f1", // L 0.978 C 0.009 H 88
    elevated: "#fdfcf7",
    inset: "#f2ede4", // L 0.948 C 0.013 H 85
    border: "#dfd8ce", // L 0.885 C 0.016 H 80
    borderStrong: "#d0c8bc", // L 0.835 C 0.019 H 78
    fg: "#2f2924", // L 0.285 C 0.012 H 60
    muted: "#645c54", // L 0.48 C 0.016 H 65
    faint: "#686059", // L 0.495 C 0.015 H 65
    accent: "#416896", // the default's blue
    onAccent: "#ffffff",
    userBubble: "#f1ece3", // L 0.945 C 0.014 H 85
    userBubbleFg: "#2f2924",
    controlBorder: "#8c857d", // L 0.62 C 0.014 H 70
    controlStrong: "#847c73", // L 0.59 C 0.016 H 70
    scrollbar: "#9b948c", // L 0.67 C 0.014 H 70
    scrollbarHover: "#7b736b", // L 0.56 C 0.016 H 70
  },
})
