import { createUnimplementedPort, type EdgePublisherPort, type WebEnv } from '@waggle/contracts';

export interface EdgePublisherPortDeps {
  env: Pick<WebEnv, 'CLOUDFLARE_ACCOUNT_ID' | 'CLOUDFLARE_API_TOKEN' | 'CLOUDFLARE_KV_NAMESPACE_ID'>;
}

export function createEdgePublisherPort(_deps: EdgePublisherPortDeps): EdgePublisherPort {
  return createUnimplementedPort<EdgePublisherPort>('EdgePublisherPort', 'L2');
}
