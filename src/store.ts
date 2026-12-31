// The picture store: files in R2, the index in D1.
//
// Every query names the owner, so one account on the list can never see,
// change or guess at another's pictures: a picture that belongs to someone
// else reads as one that does not exist.

import { PictureError } from "./errors.ts";
import type { MediaType } from "./image.ts";
import type { FailedReply, ReplyForm } from "./reply-record.ts";
import { BUILT_IN_PRESETS, readSettings, type Settings } from "./settings.ts";

export interface Picture {
  readonly id: string;
  readonly owner: string;
  readonly kind: "made" | "photo";
  readonly status: "awaiting" | "working" | "done" | "failed";
  readonly title: string;
  readonly model: string | null;
  readonly size: string | null;
  readonly ratio: string | null;
  readonly parent_id: string | null;
  readonly media_type: MediaType | null;
  readonly bytes: number | null;
  readonly has_small: number;
  readonly cost_usd: number | null;
  readonly error: string | null;
  readonly created_at: number;
  readonly ended_at: number | null;
  /** Versions of one picture that were asked for together share a group and are numbered from 1. */
  readonly group_id: string | null;
  readonly version: number | null;
  readonly chosen: number;
}

/** Where a picture stands among versions that were asked for together. */
export interface Place {
  readonly group: string;
  readonly version: number;
}

/** A picture that is about to be made. */
export interface Start {
  readonly id: string;
  readonly title: string;
  readonly spec: JobSpec;
  readonly estimate: number | null;
  readonly place?: Place | undefined;
}

/** What a job needs to know. Kept in the picture's own folder, and deleted with it. */
export interface JobSpec {
  readonly prompt: string;
  readonly model: string;
  readonly size: string | null;
  readonly ratio: string | null;
  readonly transparent: boolean;
  readonly edit_of: string | null;
  readonly references: readonly Reference[];
  /** Send every reference reduced, the picture being edited too: several jobs hold a copy at once. */
  readonly small_references?: boolean | undefined;
}

export const ROLES = ["object", "person", "style"] as const;
export interface Reference {
  readonly picture_id: string;
  readonly role: (typeof ROLES)[number];
  readonly note?: string | undefined;
}

export interface Failure {
  readonly picture_id: string;
  readonly model: string;
  readonly size: string | null;
  readonly error: string;
  readonly reply: ReplyForm | null;
  readonly created_at: number;
}

/** A job that has not ended by now never will: the platform gives one 15 minutes. */
export const LOST_AFTER_MS = 16 * 60_000;
/** An upload nobody used, and a picture that failed: its prompt is removed too, since no list shows it. */
const ABANDONED_AFTER_MS = 24 * 3_600_000;
export const MAX_SETS = 50;
/** Uploads one account may have open and unused. */
export const MAX_OPEN_UPLOADS = 100;
/** Unfinished pictures that one tidy-up removes, shared evenly among the accounts. */
const TIDY_LIMIT = 50;

const FILES = ["full", "small", "spec", "reply"] as const;
type File = (typeof FILES)[number];

/** A job that has run out of time never says so itself. */
function asItIs(row: Picture): Picture {
  return row.status === "working" && row.created_at < Date.now() - LOST_AFTER_MS
    ? { ...row, status: "failed", error: "lost" }
    : row;
}

export class Store {
  readonly #db: D1Database;
  readonly #files: R2Bucket;
  readonly owner: string;

  constructor(env: Pick<Env, "DB" | "PICTURES">, owner: string) {
    this.#db = env.DB;
    this.#files = env.PICTURES;
    this.owner = owner;
  }

  #key(id: string, file: File): string {
    return `${this.owner}/${id}/${file}`;
  }

  // ---- Pictures ----

  async find(id: string): Promise<Picture | null> {
    const row = await this.#db
      .prepare("SELECT * FROM pictures WHERE owner = ? AND id = ?")
      .bind(this.owner, id)
      .first<Picture>();
    return row === null ? null : asItIs(row);
  }

  /** The versions that were asked for together and still exist, in order. */
  async group(group: string): Promise<Picture[]> {
    const { results } = await this.#db
      .prepare("SELECT * FROM pictures WHERE owner = ? AND group_id = ? ORDER BY version")
      .bind(this.owner, group)
      .all<Picture>();
    if (results.length === 0) {
      throw new PictureError("not_found");
    }
    return results.map(asItIs);
  }

  /** Notes which version the user wants to go on with, in place of any chosen before. */
  async choose(id: string, group: string): Promise<void> {
    await this.#db
      .prepare("UPDATE pictures SET chosen = (id = ?) WHERE owner = ? AND group_id = ?")
      .bind(id, this.owner, group)
      .run();
  }

  async get(id: string): Promise<Picture> {
    const picture = await this.find(id);
    if (picture === null) {
      throw new PictureError("not_found");
    }
    return picture;
  }

  async finished(id: string): Promise<Picture> {
    const picture = await this.get(id);
    if (picture.status !== "done") {
      throw new PictureError("not_ready");
    }
    return picture;
  }

  async list(options: {
    kind?: "made" | "photo" | undefined;
    words?: string | undefined;
    limit: number;
    before?: number | undefined;
  }): Promise<Picture[]> {
    const pattern = `%${(options.words ?? "").replace(/[\\%_]/g, "\\$&")}%`;
    const { results } = await this.#db
      .prepare(
        "SELECT * FROM pictures WHERE owner = ?1 AND status = 'done' AND (?2 IS NULL OR kind = ?2) " +
          "AND title LIKE ?3 ESCAPE '\\' AND created_at < ?4 ORDER BY created_at DESC LIMIT ?5",
      )
      .bind(
        this.owner,
        options.kind ?? null,
        pattern,
        options.before ?? Number.MAX_SAFE_INTEGER,
        options.limit,
      )
      .all<Picture>();
    return results;
  }

  /**
   * Records pictures that are about to be made, all of them or none. False when they would bring the
   * account past `limit` in progress. The count and the rows are one transaction, so nothing comes between.
   *
   * It counts the call log, not the pictures: a call goes on, and is paid for, after its picture is deleted.
   */
  async begin(starts: readonly Start[], limit: number): Promise<boolean> {
    const [first] = starts;
    if (first === undefined) {
      return false;
    }
    const now = Date.now();
    const [taken] = await this.#db.batch(
      starts.flatMap(({ id, title, spec, estimate, place }) => {
        const call = [
          id,
          this.owner,
          spec.model,
          spec.size,
          spec.references.length + (spec.edit_of === null ? 0 : 1),
          estimate,
          now,
        ];
        const intoCalls =
          "INSERT INTO calls (picture_id, owner, model, size, reference_count, status, estimate_usd, created_at) " +
          "SELECT ?1, ?2, ?3, ?4, ?5, 'working', ?6, ?7 WHERE ";
        return [
          // The first row is written only when there is room for all, and the others only when it was.
          id === first.id
            ? this.#db
                .prepare(
                  `${intoCalls}(SELECT COUNT(*) FROM calls WHERE owner = ?2 AND status = 'working' AND created_at > ?8) + ?9 <= ?10`,
                )
                .bind(...call, now - LOST_AFTER_MS, starts.length, limit)
            : this.#db
                .prepare(`${intoCalls}EXISTS (SELECT 1 FROM calls WHERE picture_id = ?8)`)
                .bind(...call, first.id),
          this.#db
            .prepare(
              "INSERT INTO pictures (id, owner, kind, status, title, model, size, ratio, parent_id, created_at, group_id, version) " +
                "SELECT ?1, ?2, 'made', 'working', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 " +
                "WHERE EXISTS (SELECT 1 FROM calls WHERE picture_id = ?1)",
            )
            .bind(
              id,
              this.owner,
              title,
              spec.model,
              spec.size,
              spec.ratio,
              spec.edit_of,
              now,
              place?.group ?? null,
              place?.version ?? null,
            ),
        ];
      }),
    );
    return (taken?.meta.changes ?? 0) > 0;
  }

  /** The words of a request go to the bucket, not the index. */
  async putSpec(id: string, spec: JobSpec): Promise<void> {
    await this.#files.put(this.#key(id, "spec"), JSON.stringify(spec));
  }

  /** Closes the log of a job that ended without a model call. */
  async notCalled(id: string): Promise<void> {
    await this.#db
      .prepare(
        "UPDATE calls SET status = 'cancelled' WHERE owner = ? AND picture_id = ? AND status = 'working'",
      )
      .bind(this.owner, id)
      .run();
  }

  async spec(id: string): Promise<JobSpec | null> {
    const file = await this.#files.get(this.#key(id, "spec"));
    return file === null ? null : await file.json<JobSpec>();
  }

  /** Marks a picture finished. False when it was deleted while it was being made. */
  async finish(
    id: string,
    result: { type: MediaType; bytes: number; small: boolean; cost: number | null },
  ): Promise<boolean> {
    const now = Date.now();
    const [changed] = await this.#db.batch([
      this.#db
        .prepare(
          "UPDATE pictures SET status = 'done', media_type = ?, bytes = ?, has_small = ?, cost_usd = ?, ended_at = ? " +
            "WHERE owner = ? AND id = ? AND status = 'working'",
        )
        .bind(result.type, result.bytes, result.small ? 1 : 0, result.cost, now, this.owner, id),
      this.#db
        .prepare(
          "UPDATE calls SET status = 'done', cost_usd = ?, bytes = ?, latency_ms = ? - created_at WHERE owner = ? AND picture_id = ?",
        )
        .bind(result.cost, result.bytes, now, this.owner, id),
    ]);
    return (changed?.meta.changes ?? 0) > 0;
  }

  async failed(id: string, code: string, reply: FailedReply | null = null): Promise<void> {
    const now = Date.now();
    const [changed] = await this.#db.batch([
      this.#db
        .prepare(
          "UPDATE pictures SET status = 'failed', error = ?, ended_at = ? WHERE owner = ? AND id = ? AND status = 'working'",
        )
        .bind(code, now, this.owner, id),
      this.#db
        .prepare(
          "UPDATE calls SET status = 'failed', error = ?, reply = ?, latency_ms = ? - created_at WHERE owner = ? AND picture_id = ? AND status = 'working'",
        )
        .bind(code, reply === null ? null : JSON.stringify(reply.form), now, this.owner, id),
    ]);
    // Only beside a picture that is still listed, or nothing would ever delete it.
    if (reply !== null && (changed?.meta.changes ?? 0) > 0) {
      await this.#files.put(this.#key(id, "reply"), reply.text);
      if ((await this.find(id)) === null) {
        await this.remove([id]);
      }
    }
  }

  /** The calls that failed, newest first. They are listed after their pictures are gone. */
  async failures(limit: number, id: string | null = null): Promise<Failure[]> {
    const { results } = await this.#db
      .prepare(
        "SELECT picture_id, model, size, error, reply, created_at FROM calls " +
          "WHERE owner = ?1 AND status = 'failed' AND (?2 IS NULL OR picture_id = ?2) ORDER BY created_at DESC LIMIT ?3",
      )
      .bind(this.owner, id, limit)
      .all<Omit<Failure, "reply"> & { reply: string | null }>();
    return results.map((row) => ({
      ...row,
      reply: row.reply === null ? null : (JSON.parse(row.reply) as ReplyForm),
    }));
  }

  /** The words of a reply that failed, or null when there are none or they have been deleted. */
  async replyText(id: string): Promise<string | null> {
    const file = await this.#files.get(this.#key(id, "reply"));
    return file === null ? null : await file.text();
  }

  // ---- Files ----

  async putFull(id: string, data: Blob | Uint8Array, type: MediaType): Promise<void> {
    await this.#files.put(this.#key(id, "full"), data, { httpMetadata: { contentType: type } });
  }

  async putSmall(id: string, data: ArrayBuffer | Uint8Array, type: string): Promise<void> {
    await this.#files.put(this.#key(id, "small"), data, { httpMetadata: { contentType: type } });
  }

  async noteSmall(id: string): Promise<void> {
    await this.#db
      .prepare("UPDATE pictures SET has_small = 1 WHERE owner = ? AND id = ?")
      .bind(this.owner, id)
      .run();
  }

  full(id: string): Promise<R2ObjectBody | null> {
    return this.#files.get(this.#key(id, "full"));
  }

  small(id: string): Promise<R2ObjectBody | null> {
    return this.#files.get(this.#key(id, "small"));
  }

  /** Files first: if this stops halfway, the picture is still listed and can be deleted again. */
  async remove(ids: readonly string[]): Promise<void> {
    for (let at = 0; at < ids.length; at += 25) {
      const some = ids.slice(at, at + 25);
      await this.#files.delete(some.flatMap((id) => FILES.map((file) => this.#key(id, file))));
      await this.#db.batch(
        some.flatMap((id) => [
          this.#db.prepare("DELETE FROM shares WHERE owner = ? AND picture_id = ?").bind(this.owner, id),
          this.#db.prepare("DELETE FROM pictures WHERE owner = ? AND id = ?").bind(this.owner, id),
        ]),
      );
    }
  }

  // ---- Uploads ----

  async openUpload(title: string): Promise<string> {
    const id = crypto.randomUUID();
    const now = Date.now();
    const { meta } = await this.#db
      .prepare(
        "INSERT INTO pictures (id, owner, kind, status, title, created_at) SELECT ?1, ?2, 'photo', 'awaiting', ?3, ?4 " +
          "WHERE (SELECT COUNT(*) FROM pictures WHERE owner = ?2 AND status = 'awaiting' AND created_at > ?5) < ?6",
      )
      .bind(id, this.owner, title, now, now - ABANDONED_AFTER_MS, MAX_OPEN_UPLOADS)
      .run();
    if (meta.changes === 0) {
      throw new PictureError("too_many_uploads");
    }
    return id;
  }

  /** Takes an upload's one turn. False when it was used, or never opened. */
  async claimUpload(id: string): Promise<boolean> {
    const { meta } = await this.#db
      .prepare(
        "UPDATE pictures SET status = 'working' WHERE owner = ? AND id = ? AND kind = 'photo' AND status = 'awaiting'",
      )
      .bind(this.owner, id)
      .run();
    return meta.changes > 0;
  }

  // ---- Share links ----

  async share(id: string, hash: string, expires: number): Promise<void> {
    await this.#db
      .prepare(
        "INSERT INTO shares (token_hash, picture_id, owner, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(hash, id, this.owner, Date.now(), expires)
      .run();
  }

  async unshare(id: string): Promise<number> {
    const { meta } = await this.#db
      .prepare("DELETE FROM shares WHERE owner = ? AND picture_id = ?")
      .bind(this.owner, id)
      .run();
    return meta.changes;
  }

  async shares(ids: readonly string[]): Promise<Map<string, number>> {
    if (ids.length === 0) {
      return new Map();
    }
    const { results } = await this.#db
      .prepare(
        `SELECT picture_id, MAX(expires_at) AS until FROM shares WHERE owner = ? AND expires_at > ? AND picture_id IN (${ids.map(() => "?").join(", ")}) GROUP BY picture_id`,
      )
      .bind(this.owner, Date.now(), ...ids)
      .all<{ picture_id: string; until: number }>();
    return new Map(results.map((row) => [row.picture_id, row.until]));
  }

  // ---- Settings and reference sets ----

  async settings(): Promise<Settings> {
    const row = await this.#db
      .prepare("SELECT value FROM settings WHERE owner = ?")
      .bind(this.owner)
      .first<{ value: string }>();
    return readSettings(row?.value ?? null);
  }

  async saveSettings(settings: Settings): Promise<void> {
    await this.#db
      .prepare(
        "INSERT INTO settings (owner, value) VALUES (?, ?) ON CONFLICT (owner) DO UPDATE SET value = excluded.value",
      )
      .bind(this.owner, JSON.stringify(settings))
      .run();
  }

  async sets(): Promise<Map<string, Reference[]>> {
    const { results } = await this.#db
      .prepare("SELECT name, pictures FROM reference_sets WHERE owner = ? ORDER BY name")
      .bind(this.owner)
      .all<{ name: string; pictures: string }>();
    return new Map(results.map((row) => [row.name, JSON.parse(row.pictures) as Reference[]]));
  }

  async saveSet(name: string, references: readonly Reference[], replace: boolean): Promise<void> {
    const sets = await this.sets();
    if (!sets.has(name) && sets.size >= MAX_SETS) {
      throw new PictureError("too_many_sets");
    }
    const { meta } = await this.#db
      .prepare(
        `INSERT INTO reference_sets (owner, name, pictures) VALUES (?, ?, ?) ON CONFLICT (owner, name) DO ${
          replace ? "UPDATE SET pictures = excluded.pictures" : "NOTHING"
        }`,
      )
      .bind(this.owner, name, JSON.stringify(references))
      .run();
    if (meta.changes === 0) {
      throw new PictureError("set_exists");
    }
  }

  async deleteSet(name: string): Promise<boolean> {
    const { meta } = await this.#db
      .prepare("DELETE FROM reference_sets WHERE owner = ? AND name = ?")
      .bind(this.owner, name)
      .run();
    return meta.changes > 0;
  }

  /** What each model has really cost and taken here, by size. */
  async averages(): Promise<
    { model: string; size: string | null; usd: number | null; highest: number | null; seconds: number }[]
  > {
    const { results } = await this.#db
      .prepare(
        "SELECT model, size, AVG(cost_usd) AS usd, MAX(cost_usd) AS highest, AVG(latency_ms) / 1000.0 AS seconds FROM calls " +
          "WHERE owner = ? AND status = 'done' AND created_at > ? GROUP BY model, size",
      )
      .bind(this.owner, Date.now() - 90 * 86_400_000)
      .all<{
        model: string;
        size: string | null;
        usd: number | null;
        highest: number | null;
        seconds: number;
      }>();
    return results;
  }

  /** The pictures past this owner's own time limit. One in a reference set is never among them. */
  async pastLimit(limit: number): Promise<string[]> {
    const days = (await this.settings()).auto_delete_days;
    if (days === null) {
      return [];
    }
    const kept = new Set([...(await this.sets()).values()].flat().map((reference) => reference.picture_id));
    const { results } = await this.#db
      .prepare("SELECT id FROM pictures WHERE owner = ? AND created_at < ? ORDER BY created_at LIMIT ?")
      .bind(this.owner, Date.now() - days * 86_400_000, limit + kept.size)
      .all<{ id: string }>();
    return results
      .map((row) => row.id)
      .filter((id) => !kept.has(id))
      .slice(0, limit);
  }
}

/** Who a share link belongs to and what it shows, or null when it has run out or was switched off. */
export async function findShare(
  db: D1Database,
  hash: string,
): Promise<{ owner: string; picture_id: string } | null> {
  return db
    .prepare("SELECT owner, picture_id FROM shares WHERE token_hash = ? AND expires_at > ?")
    .bind(hash, Date.now())
    .first<{ owner: string; picture_id: string }>();
}

/** The daily tidy-up. A run does a limited amount; what is left waits for the next one. */
export async function tidy(env: Pick<Env, "DB" | "PICTURES">): Promise<void> {
  const now = Date.now();
  await env.DB.prepare("DELETE FROM shares WHERE expires_at <= ?").bind(now).run();
  // An upload nobody used and a photo that was refused have no files, so their rows are all there is.
  await env.DB.prepare(
    "DELETE FROM pictures WHERE created_at < ? AND (status = 'awaiting' OR (kind = 'photo' AND status = 'failed' AND error = 'bad_photo'))",
  )
    .bind(now - ABANDONED_AFTER_MS)
    .run();
  // The oldest of each account first, then the second oldest of each, so that no account waits for another.
  const { results: abandoned } = await env.DB.prepare(
    "SELECT owner, id FROM (SELECT owner, id, created_at, " +
      "ROW_NUMBER() OVER (PARTITION BY owner ORDER BY created_at, id) AS turn " +
      "FROM pictures WHERE status != 'done' AND created_at < ?) ORDER BY turn, created_at LIMIT ?",
  )
    .bind(now - ABANDONED_AFTER_MS, TIDY_LIMIT)
    .all<{ owner: string; id: string }>();
  // One account at a time: removing them one by one would pass the 50 queries a run may make on the free plan.
  for (const owner of new Set(abandoned.map((picture) => picture.owner))) {
    await new Store(env, owner).remove(abandoned.filter((one) => one.owner === owner).map(({ id }) => id));
  }
  const { results: owners } = await env.DB.prepare("SELECT owner FROM settings").all<{ owner: string }>();
  for (const { owner } of owners) {
    const store = new Store(env, owner);
    await store.remove(await store.pastLimit(100));
  }
}

export function allPresets(settings: Settings): Record<string, { look: string; model?: string | undefined }> {
  return { ...BUILT_IN_PRESETS, ...settings.presets };
}
