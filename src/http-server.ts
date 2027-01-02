#!/usr/bin/env node
/**
 * PlayQuizNow hosted MCP server (Streamable HTTP).
 *
 * Serves the SAME tools as the stdio npm package, but as a remote endpoint
 * that claude.ai, ChatGPT (developer-mode connectors), Cursor, etc. can call
 * directly — no local install needed.
 *
 *   https://mcp.playquiznow.com/mcp          everything. Finding and playing quizzes needs no
 *                                             sign-in; an account tool without a valid
 *                                             Authorization: Bearer pqn_… gets a 401, and that is
 *                                             when the client asks the user to sign in
 *   https://mcp.playquiznow.com/play         only the tools without sign-in (src/play.ts)
 *   https://mcp.playquiznow.com/k/<key>/mcp  (key-in-URL, for clients that
 *                                             can't send custom headers)
 *
 * Stateless mode: every request builds a fresh Server + transport bound to
 * the caller's API key, so one process serves all users with zero shared
 * state. Observability: one JSON line per HTTP request and per tool call
 * (key prefix only — never the full key) to stdout for `docker logs`.
 *
 * Env:
 *   PORT                  — listen port (default 8300)
 *   PLAYQUIZNOW_BASE_URL  — backend API (default https://api.playquiznow.com)
 */

import { fileURLToPath } from "node:url"
import { readFileSync } from "node:fs"
import express from "express"
import type { Request, Response } from "express"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { PlayQuizNowClient } from "./client.js"
import { TOOLS, callQuizTool } from "./tools/quiz.js"
import { PLAY_INSTRUCTIONS, callsAccountTool, registerPlay } from "./play.js"

const PORT = Number(process.env.PORT || 8300)
const BASE_URL = (process.env.PLAYQUIZNOW_BASE_URL ?? "https://api.playquiznow.com").replace(/\/+$/, "")
const MCP_ORIGIN = process.env.MCP_ORIGIN ?? "https://mcp.playquiznow.com"
const FRONTEND_URL = process.env.FRONTEND_URL ?? "https://playquiznow.com"
const SERVER_VERSION = "0.10.2"
const startedAt = Date.now()

// OAuth discovery documents. The authorization server lives on the Django
// API; these mirrors exist because MCP clients probe the MCP origin first.
const PROTECTED_RESOURCE_METADATA = {
  resource: `${MCP_ORIGIN}/mcp`,
  authorization_servers: [BASE_URL],
  scopes_supported: ["quizzes"],
  bearer_methods_supported: ["header"],
  resource_documentation: `${FRONTEND_URL}/api-keys`,
}

const AUTHORIZATION_SERVER_METADATA = {
  issuer: BASE_URL,
  authorization_endpoint: `${FRONTEND_URL}/oauth/consent`,
  token_endpoint: `${BASE_URL}/api/oauth/token/`,
  registration_endpoint: `${BASE_URL}/api/oauth/register/`,
  revocation_endpoint: `${BASE_URL}/api/oauth/revoke/`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  scopes_supported: ["quizzes"],
}

const WWW_AUTHENTICATE =
  `Bearer error="invalid_token", error_description="Sign in to PlayQuizNow to use this tool", ` +
  `resource_metadata="${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="quizzes"`

const SERVER_INFO = {
  title: "PlayQuizNow",
  version: SERVER_VERSION,
  websiteUrl: FRONTEND_URL,
  // Claude reads only an inline picture, under 10 KB.
  icons: [{ src: `data:image/png;base64,${readFileSync(new URL("./icon.png", import.meta.url)).toString("base64")}`, mimeType: "image/png", sizes: ["96x96"] }],
}

// ---------------------------------------------------------------------------
// Observability: structured JSON lines on stdout + in-memory counters
// ---------------------------------------------------------------------------

const stats = {
  requests: 0,
  tool_calls: 0,
  tool_errors: 0,
  unauthorized: 0,
  accept_fixed: 0,
}

function log(event: Record<string, unknown>): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...event }))
}

/** First 12 chars (pqn_ + 8) — enough to correlate with the admin dashboard
 * API-key list without ever logging the secret itself. */
function keyTag(apiKey: string): string {
  return apiKey.slice(0, 12)
}

/** Strip key-in-URL segments so logs never contain the full key. */
function redactPath(path: string): string {
  return path.replace(/\/k\/[^/]+/, "/k/<redacted>")
}

// ---------------------------------------------------------------------------
// MCP handling
// ---------------------------------------------------------------------------

function extractBearer(req: Request): string | null {
  const auth = req.headers.authorization
  if (auth && auth.startsWith("Bearer ")) return auth.slice(7).trim()
  return null
}

// 60s validity cache so the preflight adds ~zero steady-state latency.
const tokenCache = new Map<string, { valid: boolean; until: number }>()
const TOKEN_CACHE_TTL_MS = 60_000
const TOKEN_CACHE_MAX = 2000

async function isTokenValid(apiKey: string): Promise<boolean> {
  const now = Date.now()
  const cached = tokenCache.get(apiKey)
  if (cached && cached.until > now) return cached.valid
  let valid = false
  try {
    const resp = await fetch(`${BASE_URL}/api/auth/key-check/`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    })
    if (resp.status === 401 || resp.status === 403) valid = false
    else if (resp.ok) valid = true
    else return true // backend hiccup — don't block the call on it
  } catch {
    return true // network error — fail open, the real call will surface it
  }
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.clear()
  tokenCache.set(apiKey, { valid, until: now + TOKEN_CACHE_TTL_MS })
  return valid
}

const BOTH_FORMATS = "application/json, text/event-stream"

/**
 * The MCP spec says a client MUST list both application/json and
 * text/event-stream in Accept, and the SDK answers 406 otherwise. Clients that
 * call us from a browser send the browser default ("any type"), and home-made
 * clients often send only one type, so they could not connect at all
 * (Dec 25 2026: a university LMS calling from the browser got 406 four times).
 * Instead of refusing, answer in a form the client can read: one JSON reply,
 * unless it asked for the stream only.
 *
 * The SDK reads headers through @hono/node-server, which looks at both
 * req.headers and req.rawHeaders, so both are rewritten.
 */
function normalizeAccept(req: Request): { original: string; jsonReplies: boolean } | null {
  const original = req.headers.accept ?? ""
  const lower = original.toLowerCase()
  const json = lower.includes("application/json")
  const sse = lower.includes("text/event-stream")
  if (json && sse) return null

  req.headers.accept = BOTH_FORMATS
  const raw = req.rawHeaders
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (raw[i].toLowerCase() === "accept") raw.splice(i, 2)
  }
  raw.push("Accept", BOTH_FORMATS)
  return { original, jsonReplies: !sse }
}

function refuse(res: Response, message: string): void {
  stats.unauthorized += 1
  res.setHeader("WWW-Authenticate", WWW_AUTHENTICATE)
  res.status(401).json({ jsonrpc: "2.0", error: { code: -32001, message }, id: null })
}

const isKey = (value: string | null): value is string => Boolean(value?.startsWith("pqn_"))

/** /mcp: every tool. The check has to be here and not in the tool, because clients start
 * the sign-in only when the HTTP request itself fails with 401. */
async function handleMcpRequest(req: Request, res: Response, apiKey: string | null): Promise<void> {
  if (callsAccountTool(req.body)) {
    if (!isKey(apiKey)) {
      log({ evt: "unauthorized", path: redactPath(req.path), ip: req.ip })
      refuse(
        res,
        "This tool needs a PlayQuizNow account. Sign in, or send 'Authorization: Bearer pqn_…' " +
          "with a key from https://playquiznow.com/api-keys",
      )
      return
    }
    // An expired or revoked token has to fail here as well, so that the client
    // refreshes it or signs in again. Cached 60s per token.
    if (!(await isTokenValid(apiKey))) {
      log({ evt: "token_invalid", key: keyTag(apiKey) })
      refuse(res, "Token expired or revoked — re-authenticate.")
      return
    }
  }

  const server = new Server(
    { name: "playquiznow", ...SERVER_INFO },
    {
      capabilities: { tools: {}, resources: {} },
      instructions:
        PLAY_INSTRUCTIONS + " The other tools create and manage quizzes in the user's own PlayQuizNow account and ask for sign-in.",
    },
  )
  const client = new PlayQuizNowClient(BASE_URL, apiKey ?? "")
  const key = isKey(apiKey) ? keyTag(apiKey) : undefined
  registerPlay(server, {
    base: BASE_URL,
    site: FRONTEND_URL,
    onToolCall: countCall("play_call", key),
    account: { tools: TOOLS, call: (name, args) => callQuizTool(client, name, args, countCall("tool_call", key)) },
  })
  await serve(server, req, res, key)
}

/** /play: the tools without sign-in, and nothing else. */
async function handlePlayRequest(req: Request, res: Response): Promise<void> {
  const server = new Server({ name: "playquiznow-play", ...SERVER_INFO }, { capabilities: { tools: {}, resources: {} } })
  registerPlay(server, { base: BASE_URL, site: FRONTEND_URL, onToolCall: countCall("play_call") })
  await serve(server, req, res)
}

function countCall(evt: string, key?: string) {
  return (info: { tool: string; ms: number; ok: boolean; error?: string }): void => {
    stats.tool_calls += 1
    if (!info.ok) stats.tool_errors += 1
    log({ evt, key, ...info })
  }
}

async function serve(server: Server, req: Request, res: Response, key?: string): Promise<void> {
  const fixed = normalizeAccept(req)
  if (fixed) {
    stats.accept_fixed += 1
    log({ evt: "accept_fixed", key, accept: fixed.original.slice(0, 80), json: fixed.jsonReplies })
  }
  // Stateless: no session ids — each POST is self-contained.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: fixed?.jsonReplies ?? false,
  })
  res.on("close", () => {
    transport.close()
    server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, req.body)
}

/** An error before the answer started must not leave the client waiting. */
function failed(res: Response) {
  return (e: unknown): void => {
    log({ evt: "error", error: e instanceof Error ? e.message : String(e) })
    if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null })
  }
}

// ---------------------------------------------------------------------------
// Express app
// ---------------------------------------------------------------------------

const app = express()
app.set("trust proxy", true) // behind host nginx
app.use(express.json({ limit: "4mb" }))

// CORS: some MCP clients run in browsers. No credentials, headers only.
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
  )
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id")
  if (req.method === "OPTIONS") {
    res.sendStatus(204)
    return
  }
  next()
})

// Request log (status + latency) — skips /health noise.
app.use((req, res, next) => {
  if (req.path === "/health") {
    next()
    return
  }
  const t0 = Date.now()
  stats.requests += 1
  res.on("finish", () => {
    log({
      evt: "http",
      method: req.method,
      path: redactPath(req.path),
      status: res.statusCode,
      ms: Date.now() - t0,
    })
  })
  next()
})

// OAuth discovery (clients probe the MCP origin for these)
// The form with the path is the one clients try first (RFC 9728).
app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_req, res) => {
  res.json(PROTECTED_RESOURCE_METADATA)
})
app.get("/.well-known/oauth-authorization-server", (_req, res) => {
  res.json(AUTHORIZATION_SERVER_METADATA)
})

// Pictures of the quiz card for the connector's page in Claude's directory.
app.use("/listing", express.static(fileURLToPath(new URL("../listing", import.meta.url)), { index: false, maxAge: "1d" }))

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    version: SERVER_VERSION,
    uptime_s: Math.round((Date.now() - startedAt) / 1000),
    backend: BASE_URL,
    ...stats,
  })
})

// Main endpoint. The Authorization header carries the key, when there is one.
app.post("/mcp", (req, res) => {
  handleMcpRequest(req, res, extractBearer(req)).catch(failed(res))
})

// Players: no account, no key. Finding and playing public quizzes only.
app.post("/play", (req, res) => {
  handlePlayRequest(req, res).catch(failed(res))
})

// Key-in-URL variant for clients without custom-header support
// (claude.ai / ChatGPT custom connectors). The URL itself is the secret.
app.post("/k/:key/mcp", (req, res) => {
  const key = extractBearer(req) ?? req.params.key
  // A mistyped key must be said at once, not turn into a visitor without an account.
  if (!isKey(key)) return refuse(res, "Missing or invalid PlayQuizNow API key. Get a key at https://playquiznow.com/api-keys")
  handleMcpRequest(req, res, key).catch(failed(res))
})

// Stateless server: no SSE resumption, no sessions to delete.
app.get(["/mcp", "/play", "/k/:key/mcp"], (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed: stateless server, POST only." },
    id: null,
  })
})
app.delete(["/mcp", "/play", "/k/:key/mcp"], (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed: stateless server, POST only." },
    id: null,
  })
})

// Friendly root for humans who open the URL in a browser.
app.get("/", (_req, res) => {
  res
    .type("text/plain")
    .send(
      "PlayQuizNow MCP server\n\n" +
        "Connect from claude.ai / ChatGPT / Cursor:\n" +
        "  URL:  https://mcp.playquiznow.com/mcp   (play without an account; sign in when prompted)\n" +
        "  or:   https://mcp.playquiznow.com/k/<your-api-key>/mcp\n\n" +
        "Get an API key: https://playquiznow.com/api-keys\n" +
        "Docs: https://playquiznow.com/integrations/mcp\n",
    )
})

app.listen(PORT, () => {
  log({ evt: "start", port: PORT, backend: BASE_URL, version: SERVER_VERSION })
})
