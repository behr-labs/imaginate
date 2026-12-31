// One picture being made: a Durable Object that makes one model call in an
// alarm, so that no chat has to wait for it.
//
// A job makes at most one model call. The platform runs an alarm again when it
// was cut off, and by then the first call may have been charged, so the object
// writes down that it is about to call before it calls. A second run finds
// that note and records the picture as lost.
//
// The object itself keeps ids only. The words of the request are in the
// picture's folder in the bucket.

import { DurableObject } from "cloudflare:workers";
import { composePrompt } from "./brief.ts";
import { parseUserConfig } from "./config/schema.ts";
import { PictureError } from "./errors.ts";
import { type MediaType, sniff } from "./image.ts";
import { allowedModels, SIZES, zeroRetention } from "./models.ts";
import { makePicture } from "./openrouter.ts";
import { type JobSpec, Store } from "./store.ts";

interface Job {
  readonly owner: string;
  readonly id: string;
  readonly called: boolean;
}

/** Cloudflare Images takes no larger input. */
const IMAGES_INPUT_LIMIT = 20_000_000;
/** All reference pictures of one request together. They are held as text as well as bytes while it is sent. */
const REFERENCES_LIMIT = 12_000_000;
const SMALL_WIDTH = 1024;

/** The small copy that the assistant looks at, or null when it cannot be made here. The panel then makes it. */
export async function smallCopy(images: ImagesBinding, picture: Blob): Promise<ArrayBuffer | null> {
  if (picture.size > IMAGES_INPUT_LIMIT) {
    return null;
  }
  try {
    const result = await images
      .input(picture.stream())
      .transform({ width: SMALL_WIDTH, height: SMALL_WIDTH, fit: "scale-down" })
      .output({ format: "image/webp", quality: 82 });
    return await result.response().arrayBuffer();
  } catch {
    return null;
  }
}

/**
 * A stored picture, ready to send. The picture being edited goes at its full
 * size, re-encoded only when the file is large; another reference is there to
 * be recognised, so it is reduced as well.
 */
async function reference(
  store: Store,
  images: ImagesBinding,
  id: string,
  isEdit: boolean,
): Promise<{ type: MediaType; bytes: Uint8Array }> {
  const file = await store.full(id);
  if (file === null) {
    throw new PictureError("not_found");
  }
  if (file.size <= (isEdit ? 7_000_000 : 1_500_000)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type = sniff(bytes);
    if (type === null) {
      throw new PictureError("not_found");
    }
    return { type, bytes };
  }
  try {
    if (file.size > IMAGES_INPUT_LIMIT) {
      throw new PictureError("references_too_large");
    }
    const input = images.input(file.body);
    const sized = isEdit ? input : input.transform({ width: 2048, height: 2048, fit: "scale-down" });
    const result = await sized.output({ format: "image/webp", quality: 92 });
    return { type: "image/webp", bytes: new Uint8Array(await result.response().arrayBuffer()) };
  } catch {
    throw new PictureError("references_too_large");
  }
}

export interface JobDeps {
  readonly fetch: typeof fetch;
}

/** Makes one picture and stores it. Every failure becomes a code on the picture's row. */
export async function runJob(
  env: Env,
  owner: string,
  id: string,
  deps: JobDeps = { fetch: (input, init) => fetch(input, init) },
): Promise<void> {
  const store = new Store(env, owner);
  try {
    const config = parseUserConfig(env.USER_CONFIG);
    const spec: JobSpec | null = await store.spec(id);
    if (spec === null || (await store.find(id))?.status !== "working") {
      // Deleted before it began, or already dealt with: a start that was repeated late must not pay again.
      await store.notCalled(id);
      return;
    }
    // Checked again here: the settings file may have changed since the job was accepted.
    const model = allowedModels(config).get(spec.model);
    if (model === undefined) {
      throw new PictureError("unknown_model");
    }
    const references: { type: MediaType; bytes: Uint8Array }[] = [];
    let total = 0;
    const wanted = [
      ...(spec.edit_of === null ? [] : [{ id: spec.edit_of, edit: spec.small_references !== true }]),
      ...spec.references.map((item) => ({ id: item.picture_id, edit: false })),
    ];
    for (const item of wanted) {
      const loaded = await reference(store, env.IMAGES, item.id, item.edit);
      total += loaded.bytes.length;
      if (total > (spec.small_references === true ? REFERENCES_LIMIT / 2 : REFERENCES_LIMIT)) {
        throw new PictureError("references_too_large");
      }
      references.push(loaded);
    }
    const made = await makePicture(
      {
        model,
        prompt: composePrompt(spec),
        size: SIZES.find((size) => size === spec.size) ?? null,
        ratio: spec.ratio,
        transparent: spec.transparent,
        references,
      },
      {
        apiKey: env.OPENROUTER_API_KEY,
        zeroRetention: zeroRetention(config, spec.model),
        timeoutMs: config.timeout_s * 1000,
        fetch: deps.fetch,
      },
    );
    try {
      await store.putFull(id, made.picture, made.type);
      const small = await smallCopy(env.IMAGES, made.picture);
      if (small !== null) {
        await store.putSmall(id, small, "image/webp");
      }
      const listed = await store.finish(id, {
        type: made.type,
        bytes: made.picture.size,
        small: small !== null,
        cost: made.cost,
      });
      if (!listed) {
        // Deleted while it was being made: leave no file behind.
        await store.remove([id]);
      }
    } catch {
      throw new PictureError("storage");
    }
  } catch (error) {
    const known = error instanceof PictureError ? error : new PictureError("upstream");
    await store.failed(id, known.code, known.reply);
  }
}

export class PictureJob extends DurableObject<Env> {
  /** Accepts the job. Safe to repeat. */
  async start(owner: string, id: string): Promise<void> {
    if ((await this.ctx.storage.get("job")) === undefined) {
      await this.ctx.storage.put<Job>("job", { owner, id, called: false });
      await this.ctx.storage.setAlarm(Date.now());
    }
  }

  override async alarm(): Promise<void> {
    const job = await this.ctx.storage.get<Job>("job");
    if (job === undefined) {
      return;
    }
    if (job.called) {
      await new Store(this.env, job.owner).failed(job.id, "lost");
    } else {
      await this.ctx.storage.put<Job>("job", { ...job, called: true });
      await this.ctx.storage.sync();
      await runJob(this.env, job.owner, job.id);
    }
    await this.ctx.storage.deleteAll();
  }
}
