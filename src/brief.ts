// The words sent to the model: the caller's own, with one line for each
// reference picture saying what it is for. Without that line a model tends to
// copy the whole of a reference when only its style was wanted.

import type { JobSpec, Reference } from "./store.ts";

const JOBS: Readonly<Record<Reference["role"], string>> = {
  object:
    "shows an exact object. Reproduce its shape, colours and markings faithfully; ignore its background",
  person: "shows a person. Keep the same face, build and hair; ignore the clothes and setting unless asked",
  style: "is for style only. Take its colours, light and technique; copy none of its subjects or words",
};

export function composePrompt(spec: Pick<JobSpec, "prompt" | "edit_of" | "references">): string {
  const lines: string[] = [];
  let n = 0;
  if (spec.edit_of !== null) {
    n += 1;
    lines.push(
      `Image ${n} is the picture to change. Make only the change described; keep everything else exactly as it is.`,
    );
  }
  for (const reference of spec.references) {
    n += 1;
    const note = reference.note === undefined ? "" : ` (${reference.note})`;
    lines.push(`Image ${n}${note} ${JOBS[reference.role]}.`);
  }
  return [...lines, spec.prompt].join("\n");
}
