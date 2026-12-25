// The only code path that calls OpenRouter.
//
// Every request names one model and one provider, turns provider fallbacks
// off, denies data collection and, unless the deployer made an exception for
// the model or turned the rule off, asks for zero data retention. OpenRouter's
// image replies do not say which provider answered, so the pin in the request
// is the control; there is nothing in the reply to check it against.
//
// Nothing here logs, and an upstream error becomes a code: its text can echo
// the prompt.
//
// A 4K picture arrives as about 30 MB of base64 inside JSON. The reply is
// unpacked as it streams in, so the text and the picture are never both held
// whole, and no JSON parser walks over the picture.

import { PictureError } from "./errors.ts";
import { type MediaType, sniff } from "./image.ts";
import type { Model, Size } from "./models.ts";

const IMAGES_URL = "https://openrouter.ai/api/v1/images";
/** The largest picture accepted. The Worker has 128 MB of memory in all. */
export const MAX_PICTURE_BYTES = 45_000_000;
/** The reply without its picture is small. */
const MAX_REST_CHARS = 200_000;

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

const MARK = /"b64_json"\s*:\s*"/;

/** Splits a streamed reply into the first picture's bytes and the rest of the JSON. */
export async function unpackReply(
  body: ReadableStream<Uint8Array>,
  maxBytes: number = MAX_PICTURE_BYTES,
): Promise<{ picture: Blob; cost: number | null }> {
  const reader = body
    .pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  let rest = "";
  let pending = "";
  let inPicture = false;
  let pictures = 0;

  const decode = (text: string): void => {
    if (pictures > 1 || text === "") {
      return;
    }
    const part = Uint8Array.fromBase64(text);
    bytes += part.length;
    if (bytes > maxBytes) {
      throw new PictureError("too_large");
    }
    parts.push(part);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      pending += value ?? "";
      for (;;) {
        if (inPicture) {
          const end = pending.indexOf('"');
          // JSON may write "/" as "\/". Base64 needs no other escape.
          const text = (end === -1 ? pending : pending.slice(0, end)).replaceAll("\\", "");
          if (end !== -1) {
            decode(text);
            pending = pending.slice(end);
            inPicture = false;
            continue;
          }
          const whole = text.length - (text.length % 4);
          decode(text.slice(0, whole));
          pending = text.slice(whole);
          break;
        }
        const mark = MARK.exec(pending);
        if (mark !== null) {
          const start = mark.index + mark[0].length;
          rest += pending.slice(0, start);
          pending = pending.slice(start);
          inPicture = true;
          pictures += 1;
          continue;
        }
        // Keep a tail that could be the start of the mark.
        const safe = done ? pending.length : Math.max(0, pending.length - 40);
        rest += pending.slice(0, safe);
        pending = pending.slice(safe);
        break;
      }
      if (rest.length > MAX_REST_CHARS) {
        throw new PictureError("bad_reply");
      }
      if (done) {
        break;
      }
    }
    const parsed = JSON.parse(rest) as { usage?: { cost?: unknown } };
    const cost = parsed.usage?.cost;
    if (inPicture || parts.length === 0) {
      throw new PictureError("bad_reply");
    }
    return { picture: new Blob(parts), cost: typeof cost === "number" && cost >= 0 ? cost : null };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof PictureError || (error instanceof Error && isAbort(error))) {
      throw error;
    }
    throw new PictureError("bad_reply");
  }
}

function isAbort(error: Error): boolean {
  return error.name === "TimeoutError" || error.name === "AbortError";
}

function codeFor(status: number): PictureError {
  switch (status) {
    case 401:
    case 402:
      return new PictureError("no_credit");
    case 404:
      return new PictureError("no_endpoint");
    case 429:
    case 503:
      return new PictureError("busy");
    case 400:
    case 403:
    case 422:
      return new PictureError("refused");
    default:
      return new PictureError("upstream");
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
      await response.body?.cancel();
      throw codeFor(response.status);
    }
    const { picture, cost } = await unpackReply(response.body);
    const type = sniff(new Uint8Array(await picture.slice(0, 16).arrayBuffer()));
    if (type === null) {
      throw new PictureError("bad_reply");
    }
    return { picture, type, cost };
  } catch (error) {
    if (error instanceof PictureError) {
      throw error;
    }
    throw new PictureError(error instanceof Error && isAbort(error) ? "timeout" : "upstream");
  }
}
