// THE RING A QUESTION CARD WEARS WHEN SOMETHING JUMPS TO IT: the open-questions bar over the prompt box
// (OpenQuestionsCount, through ChatView). One helper and one rule (styles.css `[data-question-flash]`), set
// on the CARD (`data-question-card`) whatever the caller holds: a registered question's
// `[data-question-id]` article wraps its card, and an answered card is the card.
export function flashQuestionCard(el: HTMLElement): void {
  const card = el.closest<HTMLElement>("[data-question-card]") ?? el.querySelector<HTMLElement>("[data-question-card]") ?? el
  card.removeAttribute("data-question-flash")
  void card.offsetWidth
  card.setAttribute("data-question-flash", "")
  const onEnd = (event: AnimationEvent) => {
    if (event.animationName !== "frizz-question-flash") return
    card.removeAttribute("data-question-flash")
    card.removeEventListener("animationend", onEnd)
  }
  card.addEventListener("animationend", onEnd)
}
