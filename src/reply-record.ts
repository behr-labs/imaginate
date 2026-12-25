// What is kept of a provider's reply that gave no picture.
//
// Its form goes in the call log and stays: numbers, field names and types,
// never a value. Its text can quote the prompt, so it goes in the picture's own
// folder in the bucket and is deleted with it. Neither is ever part of an error
// message or a console line.

export type ReplyProblem =
  | "http_error"
  | "broken_off"
  | "too_long"
  | "not_json"
  | "no_picture"
  | "not_base64"
  | "unknown_format";

export interface ReplyForm {
  readonly problem: ReplyProblem;
  readonly status: number;
  readonly content_type: string | null;
  /** Characters outside the picture. */
  readonly text_chars: number;
  /** Characters of picture data. */
  readonly picture_chars: number;
  /** The first bytes in hex, which say what kind of file it is, or "text" when they could be somebody's words. */
  readonly picture_start: string | null;
  /** Where each value sat and what kind it was, such as "data[].b64_json: string (0)". */
  readonly fields: readonly string[];
}

export interface FailedReply {
  readonly form: ReplyForm;
  readonly text: string;
}

export const MAX_REPLY_TEXT = 20_000;
const MAX_FIELDS = 40;
const MAX_DEPTH = 6;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const CONTENT_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,60}$/;

/** Stands at the end of a text that was cut, so that its true length is still known. */
export const leftOut = (chars: number): string => `[+${chars} characters]`;
const LEFT_OUT = /\[\+(\d+) characters\]$/;

function lengthOf(text: string): number {
  const cut = LEFT_OUT.exec(text);
  return cut === null ? text.length : text.length - cut[0].length + Number(cut[1]);
}

function fieldsOf(text: string): string[] {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return [];
  }
  const fields: string[] = [];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (fields.length >= MAX_FIELDS) {
      return;
    }
    if (typeof value === "string") {
      fields.push(`${path}: string (${lengthOf(value)})`);
    } else if (typeof value !== "object" || value === null) {
      fields.push(`${path}: ${value === null ? "null" : typeof value}`);
    } else if (depth >= MAX_DEPTH) {
      fields.push(`${path}: deeper`);
    } else if (Array.isArray(value)) {
      if (value.length === 0) {
        fields.push(`${path}: empty list`);
      } else {
        walk(value[0], `${path}[]`, depth + 1);
      }
    } else {
      for (const [name, inner] of Object.entries(value)) {
        // A name that is not a plain identifier could be somebody's words.
        const shown = FIELD_NAME.test(name) ? name : "?";
        walk(inner, path === "" ? shown : `${path}.${shown}`, depth + 1);
      }
    }
  };
  walk(root, "", 0);
  return fields;
}

function startOfFile(bytes: Uint8Array): string {
  try {
    // `stream` allows a letter that is cut off at the end.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: true });
    return /\p{Cc}/u.test(text.replace(/[\t\r\n]/g, "")) ? bytes.toHex() : "text";
  } catch {
    return bytes.toHex();
  }
}

export function recordReply(
  problem: ReplyProblem,
  response: Pick<Response, "status" | "headers">,
  reply: { text: string; pictureChars?: number; start?: Uint8Array | undefined },
  secret: string,
): FailedReply {
  const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  // The provider is never sent the key in a form it should repeat, but a stored text must not depend on that.
  const text = secret === "" ? reply.text : reply.text.replaceAll(secret, "[key]");
  return {
    form: {
      problem,
      status: response.status,
      content_type: CONTENT_TYPE.test(type) ? type : null,
      text_chars: text.length,
      picture_chars: reply.pictureChars ?? 0,
      picture_start: reply.start === undefined ? null : startOfFile(reply.start.slice(0, 12)),
      fields: fieldsOf(text),
    },
    text: text.slice(0, MAX_REPLY_TEXT),
  };
}
