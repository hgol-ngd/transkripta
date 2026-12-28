// Test helper: local CORS proxy to huggingface.co (the test browser can't use the sandbox proxy).
import http from "node:http";
http.createServer(async (req, res) => {
  try {
    const r = await fetch("https://huggingface.co" + req.url, { headers: req.headers.range ? { range: req.headers.range } : {} });
    const h = { "access-control-allow-origin": "*", "access-control-expose-headers": "*", "content-type": r.headers.get("content-type") || "application/octet-stream" };
    const buf = Buffer.from(await r.arrayBuffer());
    h["content-length"] = buf.length;
    res.writeHead(r.status, h); res.end(buf);
  } catch (e) { res.writeHead(502); res.end(String(e)); }
}).listen(8787);
