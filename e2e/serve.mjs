// Serves the built static sites for the browser checks: FirstKnock :4401, Payday :4402, Crew :4403, Miles :4404, Referrals :4405, Booked :4406, Closer :4407.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const sites = { 4401: "../web/out", 4402: "../payday/out", 4403: "../crew/out", 4404: "../miles/out", 4405: "../referrals/out", 4406: "../booked/out", 4407: "../closer/out" };
const types = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".txt": "text/plain" };

for (const [port, dir] of Object.entries(sites)) {
  const root = path.resolve(here, dir);
  http.createServer((req, res) => {
    let file = path.join(root, decodeURIComponent((req.url || "/").split("?")[0]));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  }).listen(Number(port), () => console.log(`serving ${dir} on ${port}`));
}
