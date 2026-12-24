/** The sealed state has no text to measure, copy or announce. */
export interface MutualPair {
  names: string[];
  answers: string[] | null;
}

export function paintPair(root: HTMLElement, pair: MutualPair, animate = false): void {
  const doc = root.ownerDocument;
  const list = doc.createElement("dl");
  list.className = "wx-mutual-pair";
  for (let i = 0; i < 2; i++) {
    const column = doc.createElement("div");
    const name = doc.createElement("dt");
    name.textContent = pair.names[i] ?? "Second answer";
    const value = doc.createElement("dd");
    if (!pair.names[i]) {
      value.textContent = "…";
      value.setAttribute("aria-label", "Waiting");
    } else if (pair.answers === null) {
      value.className = "wx-mutual-sealed";
      value.setAttribute("aria-label", "Sealed");
    } else {
      value.textContent = pair.answers[i] ?? "";
      if (animate) {
        value.className = "wx-mutual-scrub";
        value.addEventListener("animationend", () => value.classList.remove("wx-mutual-scrub"), { once: true });
      }
    }
    column.append(name, value);
    list.appendChild(column);
  }
  root.appendChild(list);
}

export function makeSlip(doc: Document, complete = false): HTMLElement {
  const root = doc.createElement("section");
  root.className = "wx-mutual";
  const header = doc.createElement("header");
  const title = doc.createElement("span");
  title.textContent = complete ? "Revealed together" : "Mutual reveal";
  header.appendChild(title);
  root.appendChild(header);
  return root;
}
