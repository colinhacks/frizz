import assert from "node:assert/strict"
import test from "node:test"
import type { QuotaWindow } from "@frizz/shared"
import { CRITICAL_MAX, GAUGE, HEALTHY_MIN, gaugeAngle, gaugeArc, gaugeNeedle, gaugeWindow, modelFamily, quotaTone, remainingPercent, windowsMetering } from "./quotaGauge.ts"

const w = (key: string, usedPercent: number): QuotaWindow => ({ key, label: key, usedPercent })

test("a Claude alias names the family its weekly cap is keyed on; a Codex model has none", () => {
  assert.equal(modelFamily("claude", "opus"), "opus")
  assert.equal(modelFamily("claude", "sonnet"), "sonnet")
  assert.equal(modelFamily("claude", "opus[1m]"), "opus")
  // A thread's own box can carry the full id its row was launched with.
  assert.equal(modelFamily("claude", "claude-opus-5-5"), "opus")
  assert.equal(modelFamily("claude", "claude-fable-5-1[1m]"), "fable")
  assert.equal(modelFamily("codex", "gpt-5.5-codex"), undefined)
  assert.equal(modelFamily("claude", undefined), undefined)
})

test("a healthy week leaves the gauge on the 5h window, though the weekly has less left", () => {
  // The reported case: weekly 62% left, 5h 83% left. Most of a week's allowance is several 5h windows'
  // worth, so the 5h window is the wall the next turn meets.
  assert.equal(gaugeWindow([w("5h", 17), w("weekly", 38)], "opus")?.key, "5h")
  assert.equal(gaugeWindow([w("5h", 20), w("weekly", 30), w("weekly-sonnet", 50)], "sonnet")?.key, "5h")
  assert.equal(gaugeWindow([w("5h", 10), w("weekly", 74)], undefined)?.key, "5h", "26% left is still healthy")
})

test("a longer cap takes the gauge in the warn zone, the threshold the gauge turns amber at", () => {
  assert.equal(HEALTHY_MIN, 25)
  assert.equal(gaugeWindow([w("5h", 10), w("weekly", 75)], undefined)?.key, "weekly", "25% left is the warn zone")
  assert.equal(gaugeWindow([w("5h", 18), w("weekly", 93)], "opus")?.key, "weekly")
  // The tightest of several low caps.
  assert.equal(gaugeWindow([w("5h", 10), w("weekly", 80), w("weekly-opus", 94)], "opus")?.key, "weekly-opus")
})

test("a 5h window with less left than every cap reads the 5h window, however low the caps", () => {
  assert.equal(gaugeWindow([w("5h", 95), w("weekly", 85)], "opus")?.key, "5h")
  assert.equal(gaugeWindow([w("5h", 82), w("weekly", 64)], "opus")?.key, "5h")
})

test("only the caps binding the selected model can take the gauge", () => {
  const windows = [w("5h", 20), w("weekly", 30), w("weekly-opus", 94), w("weekly-sonnet", 50)]
  // Opus's own weekly cap is nearly spent: it binds Opus…
  assert.equal(gaugeWindow(windows, "opus")?.key, "weekly-opus")
  // …and is no concern of Sonnet's or Haiku's, whose binding caps are all healthy.
  assert.equal(gaugeWindow(windows, "sonnet")?.key, "5h")
  assert.equal(gaugeWindow(windows, "haiku")?.key, "5h")
  // The modern body slugs the model's display name, so a versioned key still belongs to its family.
  assert.equal(gaugeWindow([w("5h", 10), w("weekly-fable-5-1", 80)], "fable")?.key, "weekly-fable-5-1")
  assert.equal(gaugeWindow([w("5h", 10), w("weekly-fable-5-1", 80)], "opus")?.key, "5h")
})

test("an unfamiliar cap binds every model, and a tie keeps the earlier window", () => {
  assert.equal(gaugeWindow([w("5h", 10), w("monthly", 80)], undefined)?.key, "monthly")
  assert.equal(gaugeWindow([w("5h", 80), w("weekly", 80)], "opus")?.key, "5h")
})

test("with no 5h window the tightest binding cap is the reading, healthy or not", () => {
  assert.equal(gaugeWindow([w("weekly", 30), w("weekly-opus", 40)], "opus")?.key, "weekly-opus")
  // Only other models' caps reported: the gauge still reads something rather than nothing.
  assert.equal(gaugeWindow([w("weekly-opus", 30), w("weekly-sonnet", 60)], "haiku")?.key, "weekly-sonnet")
  assert.equal(gaugeWindow([], "opus"), undefined)
})

test("remaining is whole and clamped", () => {
  assert.equal(remainingPercent(w("5h", 17.4)), 83)
  assert.equal(remainingPercent(w("5h", 104)), 0)
  assert.equal(remainingPercent(w("5h", -3)), 100)
})

test("the dial runs from E at the lower left, over the top, to F at the lower right", () => {
  assert.equal(gaugeAngle(0), GAUGE.start)
  assert.equal(gaugeAngle(50), 270, "half a tank points straight up")
  assert.equal(gaugeAngle(100), GAUGE.start + GAUGE.sweep)
  assert.equal(gaugeAngle(140), GAUGE.start + GAUGE.sweep, "clamped")

  const tip = (remaining: number) => gaugeNeedle(remaining).split("L")[1]!.split(" ").map(Number) as [number, number]
  const [ex, ey] = tip(0)
  const [hx, hy] = tip(50)
  const [fx, fy] = tip(100)
  assert.ok(ex < GAUGE.cx && ey > GAUGE.cy, "empty points lower left")
  assert.ok(Math.abs(hx - GAUGE.cx) < 0.01 && hy < GAUGE.cy, "half points up")
  assert.ok(fx > GAUGE.cx && fy > GAUGE.cy, "full points lower right")
})

test("a provider with a 5h window per family of models has the gauge read the selected model's 5h window", () => {
  // Antigravity on a paid plan: its windows are keyed by the limit's own id, and say their span.
  const session: QuotaWindow = { key: "gemini-5h", label: "5h", usedPercent: 10, models: ["gemini-4-neon"], group: "Gemini", span: "5h" }
  const weekly: QuotaWindow = { key: "gemini-weekly", label: "Weekly", usedPercent: 40, models: ["gemini-4-neon"], group: "Gemini", span: "weekly" }
  const argon: QuotaWindow = { key: "gemini-argon-wtu-weekly", label: "Weekly", usedPercent: 95, models: ["gemini-4-argon"], group: "Gemini 4 Argon", span: "weekly" }
  const all = [session, weekly, argon]
  // The weekly has less left, but not little: the 5h window is the wall the next turn meets.
  assert.equal(gaugeWindow(windowsMetering(all, "gemini-4-neon"), undefined), session)
  // In the warn zone the weekly takes the gauge, as Claude's does.
  const low = { ...weekly, usedPercent: 80 }
  assert.equal(gaugeWindow(windowsMetering([session, low, argon], "gemini-4-neon"), undefined), low)
  // Argon's nearly spent allowance is Argon's reading and nobody else's.
  assert.equal(gaugeWindow(windowsMetering(all, "gemini-4-argon"), undefined), argon)
})

test("the lit arc grows with the reading and is empty at zero", () => {
  assert.equal(gaugeArc(GAUGE.start, gaugeAngle(0)), "")
  // Under 180° of sweep is the short way round; a full tank's 270° needs the large-arc flag.
  assert.match(gaugeArc(GAUGE.start, gaugeAngle(50)), /A10 10 0 0 1 /)
  assert.match(gaugeArc(GAUGE.start, gaugeAngle(100)), /A10 10 0 1 1 /)
})

test("a window that lists its models meters those alone, and the gauge reads the selected model's", () => {
  // Antigravity: one weekly limit shared by its Gemini models, another by the Claude and GPT ones. ""
  // is the configured model, which the server lists beside the group it belongs to.
  const gemini: QuotaWindow = { key: "gemini-weekly", label: "Gemini", usedPercent: 90, models: ["gemini-3.8-flash", ""] }
  const others: QuotaWindow = { key: "3p-weekly", label: "Claude and GPT", usedPercent: 10, models: ["claude-sonnet-4-6"] }
  assert.deepEqual(windowsMetering([gemini, others], "gemini-3.8-flash"), [gemini])
  assert.deepEqual(windowsMetering([gemini, others], ""), [gemini])
  assert.deepEqual(windowsMetering([gemini, others], "claude-sonnet-4-6"), [others])
  // The nearly spent Gemini limit is not the Claude model's reading.
  assert.equal(gaugeWindow(windowsMetering([gemini, others], "claude-sonnet-4-6"), undefined), others)
  assert.equal(gaugeWindow(windowsMetering([gemini, others], ""), undefined), gemini)
  // A window with no list meters every model, and a model no list names is read against them all.
  const account = w("account", 50)
  assert.deepEqual(windowsMetering([gemini, others, account], "claude-sonnet-4-6"), [others, account])
  assert.deepEqual(windowsMetering([gemini, others], "gemini-4-neon"), [gemini, others])
  assert.equal(gaugeWindow(windowsMetering([gemini, others], "gemini-4-neon"), undefined), gemini)
})

test("a window warns amber from HEALTHY_MIN left and red from CRITICAL_MAX, never in the accent", () => {
  assert.equal(quotaTone(HEALTHY_MIN + 1), undefined)
  assert.equal(quotaTone(HEALTHY_MIN), "attention")
  assert.equal(quotaTone(CRITICAL_MAX + 1), "attention")
  assert.equal(quotaTone(CRITICAL_MAX), "danger")
  assert.equal(quotaTone(0), "danger")
})
