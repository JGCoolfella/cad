// Serves a relinked engine to OpenCAD's browser version from this computer.
//
//   node serve.mjs [folder] [--port 8411]
//
// Serves `folder` (default `relinked`, where relink.mjs writes) on http://127.0.0.1:<port> with
// the headers a page on another origin needs to load it (CORS, `application/wasm`), and prints
// the address to open: OpenCAD's page with `?module=` naming your `oc-web.js`. The page loads
// an engine from this computer (localhost) only, and asks before it does.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";

const argv = process.argv.slice(2);
const p = argv.indexOf("--port");
const port = Number(p >= 0 ? argv[p + 1] : 8411);
const dir = resolve(argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--port") ?? "relinked");
if (!existsSync(join(dir, "oc-web.js"))) {
  console.error(`no oc-web.js in ${dir} (node relink.mjs --occt <install> --out ${dir})`);
  process.exit(1);
}
const TYPES = { ".js": "text/javascript", ".wasm": "application/wasm" };
createServer((req, res) => {
  const f = resolve(dir, "." + decodeURIComponent((req.url ?? "/").split("?")[0]));
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("cache-control", "no-cache");
  if (!f.startsWith(dir + sep) || !existsSync(f) || !statSync(f).isFile()) {
    res.statusCode = 404;
    res.end("not found");
    return;
  }
  res.setHeader("content-type", TYPES[extname(f)] ?? "application/octet-stream");
  res.setHeader("content-length", statSync(f).size);
  createReadStream(f).pipe(res);
}).listen(port, "127.0.0.1", () => {
  const module = `http://127.0.0.1:${port}/oc-web.js`;
  console.log(`serving ${dir} on http://127.0.0.1:${port}`);
  console.log(`open OpenCAD with your engine: https://cad.greendealer.co.nz/?module=${encodeURIComponent(module)}`);
});
