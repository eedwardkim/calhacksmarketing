import type { EdgeBatchItem } from '@waggle/contracts/ingest';
import type { EdgeBindings } from './bindings';
import { notFound } from './pages';
import { pushClicks } from './push';
import { createRedirectHandler, type RedirectDeps } from './redirect';

/** The redirect worker and the push consumer of `waggle-clicks`: one deployment, two handlers (V3 §7.3). */
export function createEdgeWorker(deps: RedirectDeps) {
  const redirect = createRedirectHandler(deps);
  return {
    fetch(request, env, ctx) {
      // `wrangler dev` without a config file has no bindings, so no host is known there.
      return env?.LINKS ? redirect(request, env, ctx) : notFound(request);
    },
    async queue(batch, env) {
      await pushClicks(batch.messages, env);
    },
  } satisfies ExportedHandler<EdgeBindings, EdgeBatchItem>;
}
