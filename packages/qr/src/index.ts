import { createUnimplementedPort, type QrRendererPort } from '@waggle/contracts';

/** Pure JavaScript rendering and decoding (V3 §9.1), nothing to inject. */
export type QrRendererPortDeps = Readonly<Record<string, never>>;

export function createQrRendererPort(_deps: QrRendererPortDeps = {}): QrRendererPort {
  return createUnimplementedPort<QrRendererPort>('QrRendererPort', 'L2');
}
