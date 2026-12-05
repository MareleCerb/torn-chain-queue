// Chain Queue - Step 0 connection test worker (Cloudflare Workers)
// Deploy: paste into a new Worker in the Cloudflare dashboard, then "Deploy".
// It only echoes. No storage, no Torn API, no secrets.

const CORS = {
  "Access-Control-Allow-Origin": "https://www.torn.com",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }

    // Test 1 and 3: plain HTTP
    if (url.pathname === "/ping") {
      return json({ ok: true, via: "http", serverTime: Date.now() });
    }

    if (url.pathname === "/echo" && request.method === "POST") {
      const body = await request.text();
      return json({ ok: true, via: "http-post", echo: body, serverTime: Date.now() });
    }

    // Test 2: WebSocket
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected a WebSocket upgrade", { status: 426 });
      }
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      server.send(JSON.stringify({ ok: true, via: "websocket", hello: true, serverTime: Date.now() }));
      server.addEventListener("message", (event) => {
        server.send(JSON.stringify({ ok: true, via: "websocket", echo: event.data, serverTime: Date.now() }));
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Chain Queue step 0 test worker", { headers: CORS });
  },
};

function json(data) {
  return new Response(JSON.stringify(data), {
    headers: { "Content-Type": "application/json", ...CORS },
  });
}
