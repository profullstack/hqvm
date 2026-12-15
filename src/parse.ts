// Argument parsers shared by the CLI and tests.
/** "2G", "512M", "2048" (MB) -> MB */
export function parseMb(s: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*([gGmM])?[bB]?$/.exec(String(s).trim());
  if (!m) throw new Error(`bad memory size "${s}" (try 2G or 512M)`);
  return Math.round(Number(m[1]) * (m[2] && m[2].toLowerCase() === 'g' ? 1024 : 1));
}
export const parseGb = (s: string) => { const n = Number(String(s).replace(/[gG][bB]?$/, '')); if (!(n >= 1)) throw new Error(`bad disk size "${s}" (GB)`); return Math.floor(n); };
export function parseForward(s: string) {
  const m = /^(?:(\d+):)?(\d+)(?:\/(tcp|udp))?$/.exec(s);
  if (!m) throw new Error(`bad forward "${s}" (use host:guest, e.g. 8080:80, or just 80 for a free host port)`);
  return { host: m[1] ? Number(m[1]) : 0, guest: Number(m[2]), proto: (m[3] || 'tcp') as 'tcp' | 'udp' };
}
