const routes = new Map([
  ["/health", ["GET", "HEAD"]],
  ["/mcp", ["POST", "OPTIONS"]],
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const methods = routes.get(url.pathname);
    const allowedOrigin = env.PUBLIC_ORIGIN ?? "https://jobs-mcp.novu.works";
    if (url.origin !== allowedOrigin || !methods) {
      return new Response(null, { status: 404 });
    }
    if (!methods.includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: methods.join(", ") } });
    }
    if (!env.NOVUJOBS_SERVICE) {
      return new Response(null, { status: 503 });
    }
    const target = new URL("http://novujobs-mcp:8090");
    target.pathname = url.pathname;
    target.search = url.search;
    const headers = new Headers(request.headers);
    headers.delete("Forwarded");
    headers.delete("Host");
    headers.delete("X-Forwarded-For");
    headers.set("X-Forwarded-Host", url.host);
    headers.set("X-Forwarded-Proto", "https");
    const upstream = new Request(target, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
    const result = await env.NOVUJOBS_SERVICE.fetch(upstream);
    const response = new Response(result.body, result);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Content-Type-Options", "nosniff");
    return response;
  },
};
