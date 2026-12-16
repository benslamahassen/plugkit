export class UnsafeUrlError extends Error {
  constructor(message = "URL is not allowed") {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

const BLOCKED_HOSTS = new Set(["localhost", "localhost.localdomain", "metadata.google.internal"]);

export function assertPublicHttpUrl(input: string): URL {
  if (typeof input !== "string" || input.length === 0 || input.length > 2_048) {
    throw new UnsafeUrlError();
  }
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UnsafeUrlError();
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new UnsafeUrlError();
  if (url.username || url.password) throw new UnsafeUrlError();
  const defaultPort = url.protocol === "https:" ? "443" : "80";
  if (url.port !== "" && url.port !== defaultPort) throw new UnsafeUrlError();
  const hostname = url.hostname.replace(/\.$/, "").toLowerCase();
  if (!hostname || hostname.length > 253) throw new UnsafeUrlError();
  if (isBlockedHostname(hostname) || isBlockedAddress(hostname)) throw new UnsafeUrlError();
  return url;
}

export function isBlockedAddress(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) return !isPublicIPv6(host.slice(1, -1));
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return !isPublicIPv4(host);
  return false;
}

export function addressesArePublic(addresses: readonly string[]): boolean {
  if (addresses.length === 0) return false;
  return addresses.every((address) => {
    const host = address.toLowerCase();
    if (host.includes(":")) return isPublicIPv6(host);
    return isPublicIPv4(host);
  });
}

function isBlockedHostname(hostname: string): boolean {
  if (BLOCKED_HOSTS.has(hostname)) return true;
  return (
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".localdomain")
  );
}

function isPublicIPv4(host: string): boolean {
  const parts = host.split(".").map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
  if (a === 203 && b === 0) return false;
  if (a >= 224) return false;
  return true;
}

function isPublicIPv6(input: string): boolean {
  const groups = parseIPv6(input);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5] = groups;
  if (groups.every((group) => group === 0)) return false;
  if (
    g0 === 0 &&
    g1 === 0 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  ) {
    return false;
  }
  if (((g0 ?? 0) & 0xfe00) === 0xfc00) return false;
  if (((g0 ?? 0) & 0xffc0) === 0xfe80) return false;
  if (((g0 ?? 0) & 0xff00) === 0xff00) return false;
  if (g0 === 0x2001 && g1 === 0x0db8) return false;
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const hi = groups[6] ?? 0;
    const lo = groups[7] ?? 0;
    return isPublicIPv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    const hi = groups[6] ?? 0;
    const lo = groups[7] ?? 0;
    return isPublicIPv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }
  return true;
}

function parseIPv6(input: string): number[] | null {
  const lower = input.toLowerCase();
  let head = lower;
  let v4: number[] | null = null;
  const lastColon = lower.lastIndexOf(":");
  const tail = lastColon >= 0 ? lower.slice(lastColon + 1) : lower;
  if (tail.includes(".")) {
    const parts = tail.split(".").map((part) => Number(part));
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    )
      return null;
    v4 = parts;
    head = lower.slice(0, lastColon);
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const parseSide = (value: string) => {
    if (value === "") return [];
    return value
      .split(":")
      .map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  };
  const left = parseSide(halves[0] ?? "");
  const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
  if ([...left, ...right].some((group) => Number.isNaN(group))) return null;
  const v4groups = v4
    ? [((v4[0] ?? 0) << 8) | (v4[1] ?? 0), ((v4[2] ?? 0) << 8) | (v4[3] ?? 0)]
    : [];
  const missing = 8 - (left.length + right.length + v4groups.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right, ...v4groups];
}
