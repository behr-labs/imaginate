// Everything that can go wrong, as a code and fixed text.
//
// No message carries a prompt, a title, a picture or an upstream error's text,
// which can echo the input.

import type { FailedReply } from "./reply-record.ts";

export const MESSAGES = {
  not_found: "There is no such picture. It may have been deleted. Use list_pictures to see what there is.",
  not_ready: "That picture is not finished, or it failed. Use look_at_picture to see its state.",
  unknown_model:
    "That model is not on this server's list. Use picture_guide to see the list. Only whoever runs the server can add a model.",
  bad_size: "That model does not offer that size. Use picture_guide to see what it offers.",
  bad_ratio: "That model does not offer that shape. Use picture_guide to see what it offers.",
  no_transparency: "That model cannot make a transparent background. Use picture_guide to find one that can.",
  too_many_references:
    "That is more reference pictures than this model accepts. Use fewer, or another model.",
  references_too_large: "The reference pictures are too large together. Use fewer or smaller ones.",
  unknown_set: "There is no reference set with that name. Use picture_guide to see the sets.",
  in_a_set:
    "A picture in a reference set is kept. Delete the set, or save it again without this picture (replace: true), then delete the picture.",
  too_many_presets: "There are already 30 presets of your own. Remove one first.",
  too_many_sets: "There are already 50 reference sets. Delete one first.",
  set_exists:
    "There is already a reference set with that name, so nothing was saved. Tell the user what is in it. Call again with replace: true only after they say yes, or use another name.",
  too_many_uploads:
    "Too many uploads were opened and not used, so no new one was opened. Unused ones stop counting after a day.",
  too_many_running:
    "Too many pictures are being made at the moment. Wait for one to finish, then ask again. One that was deleted while it was being made counts until its model has answered.",
  too_many_versions:
    "This server is set to make fewer pictures at a time than that, so nothing was made. Ask for fewer versions. picture_guide says how many.",
  needs_confirmation:
    "Nothing was made. This costs more than the user's limit, or the user wants to be asked each time. Tell the user the model, the reason and the likely cost. Call again with confirmed: true only after they say yes.",
  refused: "The model refused this request or could not make a picture from it.",
  no_endpoint:
    "No provider met this server's privacy rule for that model, so nothing was sent to a model. Try another model.",
  no_credit: "OpenRouter refused the key or it has run out of credit. Whoever runs the server must fix it.",
  busy: "The model's provider is busy. Nothing was made. Try again in a minute.",
  upstream: "The model's provider failed. Nothing was made.",
  bad_reply:
    "The provider's reply held no usable picture. It may still have been charged. list_failures says what came back.",
  too_large: "The picture was larger than this server accepts.",
  timeout: "The model did not finish in time. It may still have been charged.",
  lost: "The job was stopped by the platform. It was not tried again, so that it is never paid for twice.",
  storage: "The picture could not be stored.",
  bad_photo:
    "That file is not a JPEG, PNG or WebP picture this server can clean of hidden details, so it was not stored.",
  upload_closed: "This upload has ended or was already used. Ask Claude to add photos again.",
  no_small_copy: "The picture is finished, but there is no small copy of it to look at yet.",
  start_failed: "The job could not be started. Nothing was made. Try again.",
} as const;

export type ErrorCode = keyof typeof MESSAGES;

export class PictureError extends Error {
  override readonly name = "PictureError";
  readonly code: ErrorCode;
  /** What the provider sent, for the store. It never goes into a message. */
  readonly reply: FailedReply | null;
  constructor(code: ErrorCode, reply: FailedReply | null = null) {
    super(MESSAGES[code]);
    this.code = code;
    this.reply = reply;
  }
}

export function messageFor(code: string | null): string {
  return code !== null && Object.hasOwn(MESSAGES, code) ? MESSAGES[code as ErrorCode] : MESSAGES.upstream;
}
