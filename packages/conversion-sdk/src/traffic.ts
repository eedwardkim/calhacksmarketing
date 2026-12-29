import type { TrafficClassifierPort } from '@waggle/contracts';

export function classifyRequest(classifier: TrafficClassifierPort, { method, headers }: Request): ReturnType<TrafficClassifierPort['classify']> {
  const record: Record<string, string> = {};
  headers.forEach((value, name) => {
    record[name] = value;
  });
  return classifier.classify({ method, userAgent: headers.get('User-Agent'), headers: record });
}
