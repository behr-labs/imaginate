// The MCP endpoint: one stateless server per request and no session.
//
// A tool failure is returned as a result with a code and fixed text. It never
// carries a prompt, a title or an upstream error's text. list_failures is the
// one tool that gives a provider's own words, and only to their owner.
//
// The panel (panel.html) is an MCP App. Clients keep a panel by its address,
// so the address carries a digest of the panel's contents: a release with a
// changed panel gets a new one. An old chat still asks for the address it was
// made with, so every address of that form is answered, with today's panel.

import { createMcpHandler, McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NAME, VERSION } from "./config/meta.ts";
import { PictureError } from "./errors.ts";
import { SERVER_INSTRUCTIONS } from "./instructions.ts";
import { SIZES } from "./models.ts";
import PANEL from "./panel.html";
import { MAX_SHARE_HOURS, settingsPatch } from "./settings.ts";
import { ROLES } from "./store.ts";
import {
  changeSettings,
  deleteSet,
  failures,
  guide,
  list,
  look,
  MAX_PHOTO_BYTES,
  MAX_VERSIONS,
  make,
  makeVersions,
  panelChoose,
  panelOpenUpload,
  panelPhoto,
  panelSmall,
  panelStatus,
  panelVersions,
  remove,
  saveSet,
  share,
  stopSharing,
  type ToolContext,
  VERSION_SIZES,
} from "./tools.ts";

const PANEL_TYPE = "text/html;profile=mcp-app";
let panelAddress: Promise<string> | undefined;

export function panelUri(): Promise<string> {
  panelAddress ??= crypto.subtle
    .digest("SHA-256", new TextEncoder().encode(PANEL))
    .then((digest) => `ui://imaginate/panel-${new Uint8Array(digest).toHex().slice(0, 12)}.html`);
  return panelAddress;
}

const pictureId = z.uuid().describe("A picture's id.");
const title = z.string().trim().min(1).max(80);
const setName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9 -]{0,39}$/, "letters, digits, spaces and hyphens");
const reference = z.strictObject({
  picture_id: pictureId,
  role: z
    .enum(ROLES)
    .describe("object: reproduce this exact thing. person: keep this likeness. style: borrow the look only."),
  note: z.string().trim().min(1).max(120).optional().describe("What it shows, in a few words."),
});

const prompt = z
  .string()
  .trim()
  .min(1)
  .max(8000)
  .describe(
    "The scene in plain sentences, with exact wording in double quotes. For an edit, only the change.",
  );
const modelKey = z.string().max(40);
/** What make_picture and make_versions have in common. */
const picture = {
  ratio: z
    .string()
    .regex(/^[1-9][0-9]?:[1-9][0-9]?$/)
    .optional()
    .describe("The shape, such as 16:9. Left out: 1:1, or for an edit the shape it has."),
  transparent: z.boolean().optional().describe("A transparent background."),
  edit_picture_id: pictureId.optional().describe("The picture to change. It is kept as it is."),
  references: z.array(reference).max(14).optional(),
  reference_set: setName.optional().describe("A saved set to use as well."),
  confirmed: z.boolean().optional().describe("True only after the user agreed to the cost."),
};

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const CHANGE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DESTROY = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
interface Result {
  [key: string]: unknown;
  content: Content[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function answer(value: Record<string, unknown>): Result {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

async function guarded(work: () => Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    const body =
      error instanceof PictureError
        ? { error: error.code, message: error.message }
        : { error: "internal", message: "The server failed. Nothing more is known." };
    return { content: [{ type: "text", text: JSON.stringify(body) }], isError: true };
  }
}

function buildServer(context: ToolContext, uri: string): McpServer {
  const server = new McpServer({ name: NAME, version: VERSION }, { instructions: SERVER_INSTRUCTIONS });
  const panel = { ui: { resourceUri: uri } };
  const panelOnly = { ui: { visibility: ["app"] } };

  server.registerResource(
    "panel",
    new ResourceTemplate("ui://imaginate/{page}", {
      list: () => ({ resources: [{ uri, name: "panel", mimeType: PANEL_TYPE }] }),
    }),
    { title: "Picture panel", mimeType: PANEL_TYPE },
    (asked) => ({
      contents: [
        {
          uri: asked.href,
          mimeType: PANEL_TYPE,
          text: PANEL,
          _meta: {
            ui: {
              prefersBorder: false,
              csp: { resourceDomains: [context.origin], connectDomains: [context.origin] },
            },
          },
        },
      ],
    }),
  );

  server.registerTool(
    "picture_guide",
    {
      title: "Picture guide",
      description:
        "The models with their strengths, weak points, sizes and prices, the user's settings and notes, the style presets and the reference sets. Call it before the first picture, and to answer which model suits a job.",
      inputSchema: z.strictObject({}),
      annotations: READ,
    },
    () => guarded(async () => answer(await guide(context))),
  );

  server.registerTool(
    "make_picture",
    {
      title: "Make a picture",
      description:
        "Makes a new picture, or a changed copy of one, and shows it in a panel. It costs money and returns before the picture is finished. First tell the user in one line the model, the reason and the likely cost. Then call look_at_picture with the picture_id it returns.",
      inputSchema: z.strictObject({
        prompt,
        title: title.describe("A short name to find it by later."),
        model: modelKey.optional().describe("A key from picture_guide. Left out: the user's default."),
        size: z.enum(SIZES).optional().describe("Left out: the user's default."),
        ...picture,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      _meta: panel,
    },
    (input) => guarded(async () => answer(await make(context, input))),
  );

  server.registerTool(
    "make_versions",
    {
      title: "Make several versions",
      description:
        "Makes two to four versions of one picture at the same time and shows them side by side, so that the user can choose one to go on with. Only when the user asks for versions, options or variants: each one costs as much as a picture. First tell the user in one line the models, the reason and the likely cost of all of them together. Then call look_at_picture for each picture_id it returns.",
      inputSchema: z.strictObject({
        prompt,
        title: title.describe("A short name for all of them. Each gets its number added."),
        versions: z.number().int().min(2).max(MAX_VERSIONS).default(MAX_VERSIONS),
        models: z
          .array(modelKey)
          .min(1)
          .max(MAX_VERSIONS)
          .refine((keys) => new Set(keys).size === keys.length, "name each model once")
          .optional()
          .describe(
            "Keys from picture_guide. One: different takes by the same model, when the look is settled. Several: shared out among them in turn, to find a look. Left out: the user's default.",
          ),
        size: z
          .enum(VERSION_SIZES)
          .optional()
          .describe(
            "Left out: 2K, large enough to use as it is. 1K only when the user asks for it. For 4K, edit the chosen one afterwards.",
          ),
        ...picture,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      _meta: panel,
    },
    (input) => guarded(async () => answer(await makeVersions(context, input))),
  );

  server.registerTool(
    "look_at_picture",
    {
      title: "Look at a picture",
      description:
        "Waits for a picture and returns a small copy so that you can see it and check it. The user already sees the full picture in the panel. If it is still being made, call again.",
      inputSchema: z.strictObject({ picture_id: pictureId }),
      annotations: READ,
    },
    (input) =>
      guarded(async () => {
        const { image, ...rest } = await look(context, input.picture_id);
        const text: Content = { type: "text", text: JSON.stringify(rest) };
        return { content: image === null ? [text] : [{ type: "image", ...image }, text] };
      }),
  );

  server.registerTool(
    "show_picture",
    {
      title: "Show a picture",
      description: "Shows a stored picture to the user in a panel.",
      inputSchema: z.strictObject({ picture_id: pictureId }),
      annotations: READ,
      _meta: panel,
    },
    (input) =>
      guarded(async () => {
        await context.store.get(input.picture_id);
        return answer({ picture_id: input.picture_id });
      }),
  );

  server.registerTool(
    "list_pictures",
    {
      title: "List pictures",
      description: "The stored pictures, newest first. It shows nothing to the user.",
      inputSchema: z.strictObject({
        kind: z.enum(["made", "photo"]).optional().describe("photo: only what the user uploaded."),
        words: z.string().trim().min(1).max(80).optional().describe("Words in the title."),
        before: z.iso.datetime().optional(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: READ,
    },
    (input) => guarded(async () => answer(await list(context, input))),
  );

  server.registerTool(
    "list_failures",
    {
      title: "List failures",
      description:
        "Why pictures failed, newest first: the error and the form of the provider's reply. With a picture_id, also the reply's own text, which is kept for a day or two. Use it when a picture failed and the message does not say why, or to see what goes wrong often.",
      inputSchema: z.strictObject({
        picture_id: pictureId.optional(),
        limit: z.number().int().min(1).max(50).default(10),
      }),
      annotations: READ,
    },
    (input) => guarded(async () => answer(await failures(context, input))),
  );

  server.registerTool(
    "delete_picture",
    {
      title: "Delete a picture",
      description:
        "Deletes one picture for good, with its prompt and share links. Only when the user asks for it.",
      inputSchema: z.strictObject({ picture_id: pictureId }),
      annotations: DESTROY,
    },
    (input) => guarded(async () => answer(await remove(context, input.picture_id))),
  );

  server.registerTool(
    "share_picture",
    {
      title: "Share a picture",
      description:
        "Makes a link that lets anyone who has it see this one picture, for the user's usual time unless they ask for another. Only when the user asks for a link.",
      inputSchema: z.strictObject({
        picture_id: pictureId,
        hours: z.number().int().min(1).max(MAX_SHARE_HOURS).optional(),
      }),
      annotations: { ...CHANGE, openWorldHint: true },
    },
    (input) => guarded(async () => answer(await share(context, input.picture_id, input.hours))),
  );

  server.registerTool(
    "stop_sharing",
    {
      title: "Stop sharing a picture",
      description: "Switches off every share link of one picture at once.",
      inputSchema: z.strictObject({ picture_id: pictureId }),
      annotations: CHANGE,
    },
    (input) => guarded(async () => answer(await stopSharing(context, input.picture_id))),
  );

  server.registerTool(
    "change_settings",
    {
      title: "Change settings",
      description:
        "Changes the user's everyday settings, style presets and notes about models. Pass only what changes, and only when the user asks.",
      inputSchema: settingsPatch,
      annotations: DESTROY,
    },
    (input) => guarded(async () => answer(await changeSettings(context, input))),
  );

  server.registerTool(
    "save_reference_set",
    {
      title: "Save a reference set",
      description:
        "Saves a named group of stored pictures to use as references again and again. Only when the user asks for it or agrees to it.",
      inputSchema: z.strictObject({
        name: setName,
        pictures: z.array(reference).min(1).max(14),
        replace: z
          .boolean()
          .default(false)
          .describe("True only after the user agreed to replace the set that already has this name."),
      }),
      annotations: DESTROY,
    },
    (input) => guarded(async () => answer(await saveSet(context, input.name, input.pictures, input.replace))),
  );

  server.registerTool(
    "delete_reference_set",
    {
      title: "Delete a reference set",
      description: "Deletes a set by name. The pictures in it are kept.",
      inputSchema: z.strictObject({ name: setName }),
      annotations: DESTROY,
    },
    (input) => guarded(async () => answer(await deleteSet(context, input.name))),
  );

  server.registerTool(
    "add_photos",
    {
      title: "Add photos",
      description:
        "Opens a panel where the user can add their own photos to the store, to edit or use as references. When they say they are done, call list_pictures with kind photo.",
      inputSchema: z.strictObject({}),
      annotations: READ,
      _meta: panel,
    },
    () => guarded(async () => answer({ add_photos: true })),
  );

  // ---- For the panel. A client that supports panels does not offer these to the model. ----

  server.registerTool(
    "panel_status",
    {
      description: "For the panel only.",
      inputSchema: z.strictObject({ picture_id: pictureId }),
      annotations: READ,
      _meta: panelOnly,
    },
    (input) => guarded(async () => answer(await panelStatus(context, input.picture_id))),
  );
  server.registerTool(
    "panel_versions",
    {
      description: "For the panel only.",
      inputSchema: z.strictObject({ group_id: z.uuid() }),
      annotations: READ,
      _meta: panelOnly,
    },
    (input) => guarded(async () => answer(await panelVersions(context, input.group_id))),
  );
  server.registerTool(
    "panel_choose",
    {
      description: "For the panel only.",
      inputSchema: z.strictObject({ picture_id: pictureId }),
      annotations: CHANGE,
      _meta: panelOnly,
    },
    (input) => guarded(async () => answer(await panelChoose(context, input.picture_id))),
  );
  server.registerTool(
    "panel_open_upload",
    {
      description: "For the panel only.",
      inputSchema: z.strictObject({ title }),
      annotations: CHANGE,
      _meta: panelOnly,
    },
    (input) => guarded(async () => answer(await panelOpenUpload(context, input.title))),
  );
  const file = z.strictObject({
    picture_id: pictureId,
    data: z.base64().max(Math.ceil(MAX_PHOTO_BYTES / 3) * 4),
  });
  server.registerTool(
    "panel_photo",
    { description: "For the panel only.", inputSchema: file, annotations: CHANGE, _meta: panelOnly },
    (input) => guarded(async () => answer(await panelPhoto(context, input.picture_id, input.data))),
  );
  server.registerTool(
    "panel_small",
    { description: "For the panel only.", inputSchema: file, annotations: CHANGE, _meta: panelOnly },
    (input) => guarded(async () => answer(await panelSmall(context, input.picture_id, input.data))),
  );
  return server;
}

/** Answers one MCP request. The caller has already authenticated it. */
export async function handleMcp(request: Request, context: ToolContext): Promise<Response> {
  const uri = await panelUri();
  const handler = createMcpHandler(() => buildServer(context, uri), {
    // Always stream, so keep-alive frames flow while look_at_picture waits.
    responseMode: "sse",
    // Room for a photo sent through the client as base64.
    maxRequestBodySize: Math.ceil(MAX_PHOTO_BYTES / 3) * 4 + 4096,
  });
  return handler.fetch(request);
}
