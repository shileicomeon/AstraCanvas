export const localEndpoints = [
  { origin: 'http://127.0.0.1:7863', path: '/__local-model/7863' },
  { origin: 'http://127.0.0.1:11434', path: '/__local-model/11434' }
];

export function localEndpoint(baseUrl: string) {
  try {
    const url = new URL(baseUrl.trim());
    if (url.username || url.password || url.search || url.hash || !/^\/v1\/?$/.test(url.pathname)) return;
    const origin = url.origin.replace('://localhost:', '://127.0.0.1:');
    return localEndpoints.find((endpoint) => endpoint.origin === origin);
  } catch {
    return undefined;
  }
}
