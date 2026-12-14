// THE TWO ALARM TONES OF A LEVEL READING: a quota window, a disk, a battery, a processor. Amber
// (`attention`) once the level is worth watching, red (`danger`) once it is nearly gone, and the reading's
// own ink otherwise.
//
// Never the accent. The accent is the palette's brand color (gold in the default dark, blue in light,
// pink in Sunset), so a warning drawn in it read as amber in one appearance and as the link blue in the
// other, and every comment beside these readings already called it amber (2026-12-14). `attention` and
// `danger` are the status set: the same meaning in every appearance and every preset.
export type LevelTone = "danger" | "attention"

export const LEVEL_TEXT = { danger: "text-danger", attention: "text-attention" } as const satisfies Record<LevelTone, string>
export const LEVEL_FILL = { danger: "bg-danger", attention: "bg-attention" } as const satisfies Record<LevelTone, string>
