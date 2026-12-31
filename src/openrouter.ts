// The only code path that calls OpenRouter.
//
// Every request names one model and one provider, turns provider fallbacks
// off, denies data collection and, unless the deployer made an exception for
// the model or turned the rule off, asks for zero data retention. OpenRouter's
// image replies do not say which provider answered, so the pin in the request
// is the control; there is nothing in the reply to check it against.
//
// Nothing here logs, and an upstream error becomes a code: its text can echo
// the prompt. The reply travels beside the code to the owner's own store.
//
// A 4K picture arrives as about 30 MB of base64 inside JSON. The reply is
// unpacked as it streams in, so the text and the picture are never both held
// whole, and no JSON parser walks over the picture.

import { type ErrorCode, PictureError } from "./errors.ts";
import { type MediaType, sniff } from "./image.ts";
import type { Model, Size } from "./models.ts";
import { leftOut, MAX_REPLY_TEXT, type ReplyProblem, recordReply } from "./reply-record.ts";

const IMAGES_URL = "https://openrouter.ai/api/v1/images";
/** The largest picture accepted. The Worker has 128 MB of memory in all. */
export const MAX_PICTURE_BYTES = 45_000_000;
/** The reply, once its picture and its long texts are out of it, is small. */
const MAX_REST_CHARS = 200_000;
/** Of any one text in the reply, this much is kept. A provider may add megabytes of its own data to a picture. */
const MAX_TEXT_CHARS = 4000;

export interface PictureRequest {
  readonly model: Model;
  readonly prompt: string;
  readonly size: Size | null;
  readonly ratio: string | null;
  readonly transparent: boolean;
  readonly references: readonly { readonly type: MediaType; readonly bytes: Uint8Array }[];
}

export function buildRequest(request: PictureRequest, zeroRetention: boolean): Record<string, unknown> {
  const { model, prompt, size, ratio, transparent, references } = request;
  return {
    model: model.id,
    prompt,
    n: 1,
    ...(size === null ? {} : { resolution: size }),
    ...(model.quality === undefined ? {} : { quality: model.quality }),
    ...(ratio === null ? {} : { aspect_ratio: ratio }),
    ...(transparent ? { background: "transparent" } : {}),
    ...(references.length === 0
      ? {}
      : {
          input_references: references.map(({ type, bytes }) => ({
            type: "image_url",
            image_url: { url: `data:${type};base64,${bytes.toBase64()}` },
          })),
        }),
    provider: {
      only: [model.provider],
      order: [model.provider],
      allow_fallbacks: false,
      data_collection: "deny",
      ...(zeroRetention ? { zdr: true } : {}),
    },
  };
}

const PICTURE_NEXT = /"b64_json"\s*:\s*"$/;

/** How many backslashes stand directly before a place in a text. */
function slashesBefore(text: string, end: number): number {
  let at = end;
  while (at > 0 && text[at - 1] === "\\") {
    at -= 1;
  }
  return end - at;
}

/** A text without the escape that a cut near its end may have broken: \uXXXX, the longest, has five characters after its backslash. */
function withoutLastEscape(text: string): string {
  const at = text.lastIndexOf("\\");
  return at === -1 || text.length - at > 6 ? text : text.slice(0, at + 1 - slashesBefore(text, at + 1));
}

/** Where a piece of JSON text ends, or -1. A quote after an odd number of backslashes belongs to the text. */
function closingQuote(text: string): number {
  for (let at = text.indexOf('"'); at !== -1; at = text.indexOf('"', at + 1)) {
    if (slashesBefore(text, at) % 2 === 0) {
      return at;
    }
  }
  return -1;
}

/** A reply that could not be unpacked, with what is needed to say why. */
export class UnpackError extends Error {
  override readonly name = "UnpackError";
  readonly problem: ReplyProblem;
  readonly text: string;
  readonly pictureChars: number;
  constructor(problem: ReplyProblem, text: string, pictureChars: number) {
    super(problem);
    this.problem = problem;
    this.text = text;
    this.pictureChars = pictureChars;
  }
}

/** Splits a streamed reply into the first picture's bytes and the rest of the JSON. */
export async function unpackReply(
  body: ReadableStream<Uint8Array>,
  maxBytes: number = MAX_PICTURE_BYTES,
): Promise<{ picture: Blob; cost: number | null; text: string; pictureChars: number }> {
  const reader = body
    .pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  let pictureChars = 0;
  let rest = "";
  // The end of `rest`, kept apart: looking at the end of a long text that is still growing copies it each time.
  let tail = "";
  let pending = "";
  let inside: "picture" | "text" | null = null;
  let pictures = 0;
  // Of the piece of text being read: what was kept, and how much was not.
  let kept = "";
  let skipped = 0;

  const fail = (problem: ReplyProblem) => new UnpackError(problem, rest + kept, pictureChars);
  const add = (text: string): void => {
    rest += text;
    if (rest.length > MAX_REST_CHARS) {
      throw fail("too_long");
    }
    tail = (tail + text).slice(-60);
  };
  const decode = (text: string): void => {
    if (pictures > 1 || text === "") {
      return;
    }
    pictureChars += text.length;
    let part: Uint8Array;
    try {
      part = Uint8Array.fromBase64(text);
    } catch {
      throw fail("not_base64");
    }
    bytes += part.length;
    if (bytes > maxBytes) {
      throw new PictureError("too_large");
    }
    parts.push(part);
  };
  const keep = (text: string): void => {
    const taken = text.slice(0, MAX_TEXT_CHARS - kept.length);
    kept += taken;
    skipped += text.length - taken.length;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += value ?? "";
      for (;;) {
        if (inside === null) {
          const quote = pending.indexOf('"');
          add(quote === -1 ? pending : pending.slice(0, quote + 1));
          pending = quote === -1 ? "" : pending.slice(quote + 1);
          if (quote === -1) {
            break;
          }
          inside = PICTURE_NEXT.test(tail) ? "picture" : "text";
          pictures += inside === "picture" ? 1 : 0;
        } else if (inside === "picture") {
          const end = pending.indexOf('"');
          // JSON may write "/" as "\/". Base64 needs no other escape.
          const text = (end === -1 ? pending : pending.slice(0, end)).replaceAll("\\", "");
          if (end === -1) {
            const whole = text.length - (text.length % 4);
            decode(text.slice(0, whole));
            pending = text.slice(whole);
            break;
          }
          decode(text);
          add('"');
          pending = pending.slice(end + 1);
          inside = null;
        } else {
          const end = closingQuote(pending);
          if (end === -1) {
            // An escape may be cut in two, so a backslash without its other half waits for the next piece.
            const whole = pending.length - (slashesBefore(pending, pending.length) % 2);
            keep(pending.slice(0, whole));
            pending = pending.slice(whole);
            break;
          }
          keep(pending.slice(0, end));
          // A cut may fall inside an escape, so the last one goes too.
          const text = skipped === 0 ? kept : `${withoutLastEscape(kept)}${leftOut(skipped)}`;
          kept = "";
          skipped = 0;
          add(text);
          add('"');
          pending = pending.slice(end + 1);
          inside = null;
        }
      }
      if (done) {
        break;
      }
    }
    if (inside !== null) {
      throw fail("broken_off");
    }
    let parsed: { usage?: { cost?: unknown } } | null;
    try {
      parsed = JSON.parse(rest);
    } catch {
      throw fail("not_json");
    }
    if (parts.length === 0) {
      throw fail("no_picture");
    }
    const cost = parsed?.usage?.cost;
    return {
      picture: new Blob(parts),
      cost: typeof cost === "number" && cost >= 0 ? cost : null,
      text: rest,
      pictureChars,
    };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

/** The start of an error reply. Enough to say why, however long it is. */
async function startOf(body: ReadableStream<Uint8Array> | null): Promise<string> {
  const reader = body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (reader !== undefined && text.length < MAX_REPLY_TEXT) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // What has arrived is what there is.
  }
  await reader?.cancel().catch(() => undefined);
  return text;
}

function isAbort(error: Error): boolean {
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function codeFor(status: number): ErrorCode {
  switch (status) {
    case 401:
    case 402:
      return "no_credit";
    case 404:
      return "no_endpoint";
    case 429:
    case 503:
      return "busy";
    case 400:
    case 403:
    case 422:
      return "refused";
    default:
      return "upstream";
  }
}

/** Makes one call. It is never repeated: a call that failed late may have been charged. */
export async function makePicture(
  request: PictureRequest,
  options: { apiKey: string; zeroRetention: boolean; timeoutMs: number; fetch: typeof fetch },
): Promise<{ picture: Blob; type: MediaType; cost: number | null }> {
  try {
    const response = await options.fetch(IMAGES_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(buildRequest(request, options.zeroRetention)),
      // A redirect is an answer that is not ok, so the key never follows one. The runtime refuses "error" here.
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok || response.body === null) {
      const text = await startOf(response.body);
      throw new PictureError(
        codeFor(response.status),
        recordReply("http_error", response, { text }, options.apiKey),
      );
    }
    const { picture, cost, text, pictureChars } = await unpackReply(response.body).catch((error: unknown) => {
      throw error instanceof UnpackError
        ? new PictureError("bad_reply", recordReply(error.problem, response, error, options.apiKey))
        : error;
    });
    const start = new Uint8Array(await picture.slice(0, 16).arrayBuffer());
    const type = sniff(start);
    if (type === null) {
      const reply = recordReply("unknown_format", response, { text, pictureChars, start }, options.apiKey);
      throw new PictureError("bad_reply", reply);
    }
    return { picture, type, cost };
  } catch (error) {
    if (error instanceof PictureError) {
      throw error;
    }
    throw new PictureError(error instanceof Error && isAbort(error) ? "timeout" : "upstream");
  }
}
