import type { HTMLAttributes, ReactElement } from "react"
import { Plug } from "lucide-react"
import { PROVIDER_LOGO_GEOMETRY, PROVIDER_MARK_GEOMETRY, providerMarkFor, type ProviderMarkKey } from "./providerMark.ts"
import type { UsageProviderKey } from "../lib/usageKept.ts"

type ProviderMarkProps = Pick<HTMLAttributes<HTMLSpanElement>, "className"> & {
  backend: string | null | undefined
  /** The thread's model; for an ACP thread that is `acp:<agent>`, which picks the agent's own mark. */
  model?: string | null
}

// A tiny, monochrome provider identity mark. It carries its own accessible provider label because
// thread titles do not otherwise identify the backing CLI. The SVGs inherit currentColor so their
// contrast follows each title surface in both themes; no provider brand colors are applied.
export function ProviderMark({ backend, model, className }: ProviderMarkProps) {
  const provider = providerMarkFor(backend, model)
  if (!provider) return null

  return (
    <span
      role="img"
      aria-label={provider.label}
      className={`inline-flex shrink-0 text-muted-65 ${PROVIDER_MARK_GEOMETRY[provider.key]} ${className ?? ""}`}
    >
      {MARKS[provider.key]()}
    </span>
  )
}

/** A provider's logo at the size that stands beside its name, in the name's own ink. It carries the
 *  provider's label, as ProviderMark does. */
export function ProviderLogo({ provider, className }: { provider: UsageProviderKey; className?: string }) {
  return (
    <span role="img" aria-label={providerMarkFor(provider)?.label} className={`inline-flex shrink-0 text-fg ${PROVIDER_LOGO_GEOMETRY[provider]} ${className ?? ""}`}>
      {provider === "opencode" ? <OpenCodeLogo /> : MARKS[provider]()}
    </span>
  )
}

const MARKS: Record<ProviderMarkKey, () => ReactElement> = {
  claude: ClaudeMark,
  codex: OpenAIMark,
  acp: AcpMark,
  // Antigravity is Google's agent and Simple Icons has no glyph of its own for it, so it wears Gemini's,
  // the mark Google's other CLI wears here. The label says which of the two a thread is.
  antigravity: GeminiMark,
  "acp:opencode": OpenCodeMark,
  "acp:cursor": CursorMark,
  "acp:gemini": GeminiMark,
  "acp:copilot": CopilotMark,
  "acp:qwen": QwenMark,
  "acp:kimi": KimiMark,
}

// ACP has no brand mark of its own, and an agent without a CC0 glyph gets this generic cue — a plug:
// "something is connected here over the protocol". Stroke 2.5 (lucide's default is 2) so the stroked
// glyph reads at the same weight as the two filled marks beside it at 11px.
function AcpMark() {
  // viewBox cropped to the plug's ink: its paths span x 6–18 and y 2–22 in lucide's 24-unit box, plus
  // half the 2.5 stroke on each side. The span in providerMark.ts is sized to this aspect, so the
  // rendered box is the ink box and the mark spaces like a filled glyph would.
  return <Plug aria-hidden="true" focusable="false" className="size-full" strokeWidth={2.5} viewBox="4.75 0.75 14.5 22.5" />
}

function OpenAIMark() {
  return (
    // Path source: Simple Icons' OpenAI icon (CC0-1.0), copied into this code-native SVG so no
    // runtime image is fetched: https://github.com/simple-icons/simple-icons/blob/develop/icons/openai.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M22.282 9.821a6 6 0 0 0-.516-4.91a6.05 6.05 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a6 6 0 0 0-3.998 2.9a6.05 6.05 0 0 0 .743 7.097a5.98 5.98 0 0 0 .51 4.911a6.05 6.05 0 0 0 6.515 2.9A6 6 0 0 0 13.26 24a6.06 6.06 0 0 0 5.772-4.206a6 6 0 0 0 3.997-2.9a6.06 6.06 0 0 0-.747-7.073M13.26 22.43a4.48 4.48 0 0 1-2.876-1.04l.141-.081l4.779-2.758a.8.8 0 0 0 .392-.681v-6.737l2.02 1.168a.07.07 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494M3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085l4.783 2.759a.77.77 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646M2.34 7.896a4.5 4.5 0 0 1 2.366-1.973V11.6a.77.77 0 0 0 .388.677l5.815 3.354l-2.02 1.168a.08.08 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.08.08 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667m2.01-3.023l-.141-.085l-4.774-2.782a.78.78 0 0 0-.785 0L9.409 9.23V6.897a.07.07 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.8.8 0 0 0-.393.681zm1.097-2.365l2.602-1.5l2.607 1.5v2.999l-2.597 1.5l-2.607-1.5Z" />
    </svg>
  )
}

function ClaudeMark() {
  return (
    // Path source: Simple Icons' Claude icon (CC0-1.0), copied into this code-native SVG so no
    // runtime image is fetched: https://github.com/simple-icons/simple-icons/blob/develop/icons/claude.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" />
    </svg>
  )
}

function OpenCodeMark() {
  return (
    // Path source: Simple Icons' opencode icon (CC0-1.0):
    // https://github.com/simple-icons/simple-icons/blob/develop/icons/opencode.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M22 24H2V0h20zM17 4.8H7v14.4h10z" />
    </svg>
  )
}

function OpenCodeLogo() {
  return (
    // OpenCode's own two-tone logo, from https://opencode.ai/brand/files/opencode-logo-transparent-dark.svg and its
    // light twin, in the inks those files carry (theme.css --brand-opencode). The mark above is the one-ink
    // silhouette for sizes too small for the inner shade.
    <svg aria-hidden="true" focusable="false" viewBox="0 0 240 300" className="size-full">
      <path d="M180 240H60V120H180V240Z" className="fill-(--brand-opencode-shade)" />
      <path d="M180 60H60V240H180V60ZM240 300H0V0H240V300Z" className="fill-(--brand-opencode)" />
    </svg>
  )
}

function CursorMark() {
  return (
    // Path source: Simple Icons' cursor icon (CC0-1.0):
    // https://github.com/simple-icons/simple-icons/blob/develop/icons/cursor.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23" />
    </svg>
  )
}

function GeminiMark() {
  return (
    // Path source: Simple Icons' googlegemini icon (CC0-1.0):
    // https://github.com/simple-icons/simple-icons/blob/develop/icons/googlegemini.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" />
    </svg>
  )
}

function CopilotMark() {
  return (
    // Path source: Simple Icons' githubcopilot icon (CC0-1.0):
    // https://github.com/simple-icons/simple-icons/blob/develop/icons/githubcopilot.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M23.922 16.997C23.061 18.492 18.063 22.02 12 22.02 5.937 22.02.939 18.492.078 16.997A.641.641 0 0 1 0 16.741v-2.869a.883.883 0 0 1 .053-.22c.372-.935 1.347-2.292 2.605-2.656.167-.429.414-1.055.644-1.517a10.098 10.098 0 0 1-.052-1.086c0-1.331.282-2.499 1.132-3.368.397-.406.89-.717 1.474-.952C7.255 2.937 9.248 1.98 11.978 1.98c2.731 0 4.767.957 6.166 2.093.584.235 1.077.546 1.474.952.85.869 1.132 2.037 1.132 3.368 0 .368-.014.733-.052 1.086.23.462.477 1.088.644 1.517 1.258.364 2.233 1.721 2.605 2.656a.841.841 0 0 1 .053.22v2.869a.641.641 0 0 1-.078.256Zm-11.75-5.992h-.344a4.359 4.359 0 0 1-.355.508c-.77.947-1.918 1.492-3.508 1.492-1.725 0-2.989-.359-3.782-1.259a2.137 2.137 0 0 1-.085-.104L4 11.746v6.585c1.435.779 4.514 2.179 8 2.179 3.486 0 6.565-1.4 8-2.179v-6.585l-.098-.104s-.033.045-.085.104c-.793.9-2.057 1.259-3.782 1.259-1.59 0-2.738-.545-3.508-1.492a4.359 4.359 0 0 1-.355-.508Zm2.328 3.25c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm-5 0c.549 0 1 .451 1 1v2c0 .549-.451 1-1 1-.549 0-1-.451-1-1v-2c0-.549.451-1 1-1Zm3.313-6.185c.136 1.057.403 1.913.878 2.497.442.544 1.134.938 2.344.938 1.573 0 2.292-.337 2.657-.751.384-.435.558-1.15.558-2.361 0-1.14-.243-1.847-.705-2.319-.477-.488-1.319-.862-2.824-1.025-1.487-.161-2.192.138-2.533.529-.269.307-.437.808-.438 1.578v.021c0 .265.021.562.063.893Zm-1.626 0c.042-.331.063-.628.063-.894v-.02c-.001-.77-.169-1.271-.438-1.578-.341-.391-1.046-.69-2.533-.529-1.505.163-2.347.537-2.824 1.025-.462.472-.705 1.179-.705 2.319 0 1.211.175 1.926.558 2.361.365.414 1.084.751 2.657.751 1.21 0 1.902-.394 2.344-.938.475-.584.742-1.44.878-2.497Z" />
    </svg>
  )
}

function QwenMark() {
  return (
    // Path source: Simple Icons' qwen icon (CC0-1.0):
    // https://github.com/simple-icons/simple-icons/blob/develop/icons/qwen.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M23.919 14.545 20.817 9.17l1.47-2.544a.56.56 0 0 0 0-.566l-1.633-2.83a.57.57 0 0 0-.49-.283h-6.207L12.487.402a.57.57 0 0 0-.49-.284H8.732a.56.56 0 0 0-.49.284L5.139 5.775h-2.94a.56.56 0 0 0-.49.284L.077 8.887a.56.56 0 0 0 0 .567L3.18 14.83l-1.47 2.545a.56.56 0 0 0 0 .566l1.634 2.83a.57.57 0 0 0 .49.283h6.205l1.47 2.545a.57.57 0 0 0 .49.284h3.266a.57.57 0 0 0 .49-.284l3.104-5.375h2.94a.57.57 0 0 0 .49-.283l1.634-2.828a.55.55 0 0 0-.004-.568M8.733.686l1.634 2.828-1.634 2.828H21.8L20.164 9.17H7.425L5.63 6.06Zm1.306 19.801-6.205-.002 1.634-2.83h3.265L2.201 6.344h3.267q3.182 5.517 6.367 11.032zm10.124-5.66L18.53 12l-6.532 11.315-1.634-2.83c2.129-3.673 4.25-7.351 6.373-11.028h3.592l3.102 5.374z" />
    </svg>
  )
}

function KimiMark() {
  return (
    // Path source: Simple Icons' kimi icon (CC0-1.0):
    // https://github.com/simple-icons/simple-icons/blob/develop/icons/kimi.svg
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="size-full" fill="currentColor">
      <path d="M21.765.351C22.998.351 24 1.353 24 2.586S22.998 4.82 21.765 4.82h-1.974c-.15 0-.26-.12-.26-.26V2.586A2.237 2.237 0 0 1 21.765.35M9.41 13.388l8.447-8.377c.16-.16.07-.471-.14-.471h-4.55s-.1.02-.14.06l-9.099 9.029c-.14.14-.35.02-.35-.21V4.81c0-.15-.1-.27-.221-.27H.22c-.12 0-.22.12-.22.27v18.57c0 .15.1.27.22.27h3.137c.12 0 .22-.12.22-.27v-3.79c0-.08.03-.16.08-.21l2.826-2.796c.07-.07.16-.08.241-.03l7.546 5.551a8.9 8.9 0 0 0 4.018 1.493c.12.01.23-.11.23-.27V19.76c0-.14-.08-.25-.19-.26a5.8 5.8 0 0 1-2.355-.942l-6.533-4.73c-.14-.09-.15-.32-.03-.441" />
    </svg>
  )
}
