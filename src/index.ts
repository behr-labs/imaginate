// Worker entry point. ACCESS_CONFIG decides who runs the sign-in: with it,
// Cloudflare Access and nothing else (access-app.ts); without it, the older
// GitHub sign-in (app.ts), which the next version removes. A blank or broken
// ACCESS_CONFIG never falls back: it is an error, and nothing is served.

import { handleAccessRequest } from "./access-app.ts";
import { handleRequest } from "./app.ts";
import { tidy } from "./store.ts";

// The Durable Object that makes pictures. The runtime finds it by this export.
export { PictureJob } from "./job.ts";

export default {
  fetch(request, env, ctx): Promise<Response> {
    return env.ACCESS_CONFIG === undefined
      ? handleRequest(request, env, ctx)
      : handleAccessRequest(request, env, ctx);
  },
  scheduled(_event, env): Promise<void> {
    return tidy(env);
  },
} satisfies ExportedHandler<Env>;
