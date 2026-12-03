import type { ReactElement, ReactNode } from "react"
import { showToast } from "../../store.ts"
import { copyTextToClipboard } from "../../lib/clipboard.ts"
import { CODE_COPY_CLASS } from "../../lib/codeLanguage.ts"
import { flashCopied } from "../../lib/copy-code.ts"

/** A block with the code block's copy icon inset in its top right corner: the same button a Markdown fence
 *  carries (`.md-code-copy`, styles.css), quiet until the block is hovered, always shown on a touch screen,
 *  and a check for a moment once copied. For a drawer field whose value is not Markdown, such as a shell's
 *  command or a timer's prompt. Until 2026-12-03 those fields put a labeled Copy button on the label's
 *  line instead, which the maintainer rejected: "Everything else just has a clean copy icon that's inset
 *  in the upper right corner." */
export function InsetCopyBlock({ text, label, children }: { text: string | null; label: string; children: ReactNode }): ReactElement {
  return (
    <div className="inset-copy relative">
      {children}
      {text && (
        <button
          type="button"
          className={`${CODE_COPY_CLASS} text-[14px]`}
          title={label}
          aria-label={label}
          onClick={(event) => {
            // The delegated Markdown handler (lib/copy-code.ts) answers every `.md-code-copy` click and
            // skips one already handled, so it does not go looking for a fence this block does not have.
            event.preventDefault()
            const button = event.currentTarget
            copyTextToClipboard(text).then(
              () => flashCopied(button, label),
              (error: Error) => showToast(`Could not copy: ${error.message.slice(0, 100)}`, { duration: 7000 }),
            )
          }}
        />
      )}
    </div>
  )
}
