import type { HistoryChange } from "../domain/workspace";

function join(words: string[]) {
  return words.length < 2
    ? words.join("")
    : words.slice(0, -1).join(", ") + " and " + words.at(-1);
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** One plain sentence saying who made a saved change. */
export function historyChangeText(
  { action, fields, you, who, kinlet }: HistoryChange,
  kind: "jira" | "confluence",
) {
  const person = you ? "you" : who ?? "someone";
  const thing = kind === "jira" ? "task" : "page";
  if (action === "saved") return `Saved by ${person}`;
  if (kinlet) {
    const edit = fields.length ? "a new " + join(fields) : "an edit";
    return kinlet.fromAgent
      ? `${kinlet.agentName ?? "An agent"} suggested ${edit}, ${person} approved it`
      : `${capital(person)} approved ${edit} in Kinlet`;
  }
  if (action === "created") return `${capital(person)} created this ${thing}`;
  const known = fields.filter((field) => field !== "details");
  if (!known.length) return `${capital(person)} edited this ${thing}`;
  return `${capital(person)} changed the ${join(
    known.length < fields.length ? [...known, "other details"] : known,
  )}`;
}
