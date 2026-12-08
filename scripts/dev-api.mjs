// Local API server: serves api/*.js the way Vercel does, on port 3000, for
// the webpack dev server's /api proxy (webpack.config.js) — e.g. the Spam
// protection pages in development (src/API/host.js).
//
//   npm run dev:api            (Node 20+; restarts when a file in api/ changes)
//
// Replaces `vercel dev` for this, which fails here with "spawn EBADF" /
// NO_RESPONSE_FROM_FUNCTION. Env comes from .env, then .env.local for
// anything .env doesn't set. Rewrites and crons from vercel.json aren't
// applied: call /api/<name> directly.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const [major] = process.versions.node.split(".").map(Number);
if (major < 20) {
    console.error(`dev-api needs Node 20 or newer (this is ${process.version}). Run: nvm use 20`);
    process.exit(1);
}

// Re-run under --watch so edits in api/ restart the server (ESM modules
// can't be reloaded in place).
if (!process.env.DEV_API_CHILD) {
    const child = spawn(process.execPath, ["--watch-path=" + path.join(root, "api"), "--watch-preserve-output", fileURLToPath(import.meta.url)], {
        stdio: "inherit",
        env: { ...process.env, DEV_API_CHILD: "1" },
    });
    child.on("exit", (code) => process.exit(code ?? 0));
} else {
    for (const file of [".env", ".env.local"]) loadEnv(path.join(root, file));
    start();
}

function loadEnv(file) {
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (!m || m[1] in process.env) continue;
        let value = m[2].trim();
        if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1).replace(/\\n/g, "\n");
        process.env[m[1]] = value;
    }
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
    });
}

// Vercel's body parsing: JSON and form bodies become objects, text stays a string.
function parseBody(raw, type) {
    if (!raw.length) return undefined;
    const text = raw.toString("utf8");
    if (type.includes("application/json")) return JSON.parse(text);
    if (type.includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
    if (type.startsWith("text/")) return text;
    return raw;
}

// The helpers Vercel adds to the Node response.
function decorate(res) {
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (obj) => {
        if (!res.getHeader("Content-Type")) res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(obj));
        return res;
    };
    res.send = (body) => {
        if (body == null) return res.end();
        if (Buffer.isBuffer(body) || typeof body === "string") return res.end(body);
        return res.json(body);
    };
    return res;
}

function start() {
    const port = Number(process.env.DEV_API_PORT || 3000);
    http.createServer(async (req, res) => {
        decorate(res);
        const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
        const name = url.pathname.match(/^\/api\/([a-z0-9][a-z0-9-]*)\/?$/)?.[1];
        const file = name && path.join(root, "api", `${name}.js`);
        if (!file || !fs.existsSync(file)) return res.status(404).json({ error: `No API route ${url.pathname}` });

        const started = Date.now();
        try {
            req.query = Object.fromEntries(url.searchParams);
            const raw = await readBody(req);
            try {
                req.body = parseBody(raw, String(req.headers["content-type"] || ""));
            } catch {
                return res.status(400).json({ error: "Invalid JSON body" });
            }
            const mod = await import(pathToFileURL(file).href);
            await mod.default(req, res);
        } catch (err) {
            console.error(`[dev-api] ${req.method} ${url.pathname}:`, err);
            if (!res.headersSent) res.status(500).json({ error: err.message });
        } finally {
            console.log(`${req.method} ${url.pathname}${url.search} → ${res.statusCode} (${Date.now() - started} ms)`);
        }
    }).listen(port, () => console.log(`dev-api: http://localhost:${port}/api/<name>  (api/*.js, env from .env + .env.local)`));
}
