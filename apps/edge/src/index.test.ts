import { describe, expect, it } from 'vitest';
import worker from './index';

describe('edge worker without host mappings', () => {
  it.each(['/', '/7K3QXMT', '/7K3QXMT?via=7K3QXMT'])('serves the branded 404 for %s and mints nothing', async (path) => {
    const response = worker.fetch(new Request(`https://go.example.invalid${path}`));
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Location')).toBeNull();
    expect(response.headers.get('Set-Cookie')).toBeNull();
    expect(await response.text()).toContain('This link is not available');
  });

  it('answers HEAD without a body', async () => {
    const response = worker.fetch(new Request('https://go.example.invalid/7K3QXMT', { method: 'HEAD' }));
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });
});
