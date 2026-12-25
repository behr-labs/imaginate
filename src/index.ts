// Worker entry point. The routing lives in app.ts.

import { handleRequest } from "./app.ts";
import { tidy } from "./store.ts";

// The Durable Object that makes pictures. The runtime finds it by this export.
export { PictureJob } from "./job.ts";

export default {
  fetch(request, env, ctx): Promise<Response> {
    return handleRequest(request, env, ctx);
  },
  scheduled(_event, env): Promise<void> {
    return tidy(env);
  },
} satisfies ExportedHandler<Env>;
