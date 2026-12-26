const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

export function parseHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return null;
  const raw = hostHeader.trim().toLowerCase();
  if (raw.startsWith("[")) {
    return null;
  }
  const host = raw.split(":")[0];
  return host || null;
}

export function isLoopbackHost(hostHeader) {
  const host = parseHostHeader(hostHeader);
  return host != null && LOOPBACK_HOSTS.has(host);
}

export function classifyOrigin(req, serverPort) {
  const origin = req.headers.origin;
  if (!origin) return "none";
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(h)) return "foreign";
    if (u.protocol !== "http:" && u.protocol !== "https:") return "foreign";
    const originPort = u.port
      ? Number(u.port)
      : (u.protocol === "https:" ? 443 : 80);
    if (Number(originPort) !== Number(serverPort)) return "foreign";
    return "own";
  } catch {
    return "foreign";
  }
}

export function isBrowserCrossSite(req) {
  const site = (req.headers["sec-fetch-site"] || "").toLowerCase();
  return site === "cross-site";
}

export function rejectIfBadHost(req, res) {
  if (!isLoopbackHost(req.headers.host)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "host_not_allowed", message: "仅接受 Host 为 127.0.0.1 或 localhost 的请求" }));
    return true;
  }
  return false;
}

export function applySecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");

  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
    + "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
}

export function guardWrite(req, res, serverPort) {
  if (isBrowserCrossSite(req)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "cross_site_write_denied", message: "跨站请求不能触发写入" }));
    return false;
  }
  const originClass = classifyOrigin(req, serverPort);
  if (originClass === "foreign") {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      ok: false,
      error: "origin_not_allowed",
      message: "写入仅接受看板自身源（同主机同端口）或无 Origin 的本机 CLI/curl；其他 localhost 端口页面不可写入",
    }));
    return false;
  }
  return true;
}

export function guardOriginalRead(req, res, serverPort) {
  if (isBrowserCrossSite(req)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "cross_site_read_denied", message: "其他网页不能读取原文" }));
    return false;
  }
  const originClass = classifyOrigin(req, serverPort);
  if (originClass === "foreign") {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      ok: false,
      error: "original_read_denied",
      message: "原文读取仅接受看板自身源或无 Origin 的本机调用方；其他 localhost 端口页面不可读原文",
    }));
    return false;
  }
  return true;
}
