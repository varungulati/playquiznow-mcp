// The hosted server against a pretend backend: what works without sign-in, and what asks for it.
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createServer } from "node:http"

const question = (id, extra = {}) => ({ id, text: "<p>2 &amp; 2?</p>", question_type: "mcq_text", time_for_question: 20, positive_points: 10, answer: [{ id: 1, text: "SECRET-RIGHT", is_correct: true }, { id: 2, text: "Five", is_correct: false }], ...extra })
const seen = []
const backend = createServer((req, res) => {
  let body = ""
  req.on("data", (d) => (body += d)).on("end", () => {
    seen.push({ url: req.url, auth: req.headers.authorization })
    const send = (status, json) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json))
    if (req.url.startsWith("/api/auth/key-check/")) return send(req.headers.authorization === "Bearer pqn_good" ? 200 : 401, {})
    if (req.url.startsWith("/api/v1/widget/session/")) {
      const { quiz_code } = JSON.parse(body)
      if (quiz_code === "GOODQZ") return send(200, { status: true, data: { claim: "c", quiz: { title: "T", description: "", image: "images/a.jpg" }, questions: [question(1), question(2, { answer: [] })] } })
      return send(404, { status: false, error: "Quiz not found" })
    }
    if (req.url.startsWith("/api/quiz/market-place/")) {
      const q = new URL(req.url, "http://x").searchParams.get("q") ?? ""
      if (q === "world capitals" || q === "harry potter" || q === "potter") return send(200, { data: [] })
      if (q === "capital") return send(200, { data: [{ title: "Hard Capitals", join_code: "HARDQZ", total_questions: 5 }, { title: "Capitals of the World", join_code: "WORLDQ", total_questions: 5 }] })
      if (q === "world" || q === "harry") return send(200, { data: [{ title: "World Cup", join_code: "CUPQZZ", total_questions: 5 }, { title: "Capitals of the World", join_code: "WORLDQ", total_questions: 5 }] })
      return send(200, { data: [{ title: "Space", join_code: "GOODQZ", total_questions: 5 }, { title: "Space (Copy)", join_code: "COPYQZ", total_questions: 5 }] })
    }
    send(200, { status: true, data: [] })
  })
})

let server, origin
before(async () => {
  await new Promise((ok) => backend.listen(0, ok))
  const port = 20000 + Math.floor(Math.random() * 20000)
  origin = `http://127.0.0.1:${port}`
  server = spawn(process.execPath, ["dist/http-server.js"], { env: { ...process.env, PORT: String(port), PLAYQUIZNOW_BASE_URL: `http://127.0.0.1:${backend.address().port}` } })
  await new Promise((ok, no) => { server.stdout.once("data", ok); server.once("exit", no) })
})
after(() => { server.kill(); backend.close() })

const post = (path, body, key) => fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(key && { Authorization: `Bearer ${key}` }) }, body: JSON.stringify(body) })
const message = (method, params = {}) => ({ jsonrpc: "2.0", id: 1, method, params })
const call = (name, args = {}) => message("tools/call", { name, arguments: args })
const read = async (resp) => JSON.parse((await resp.text()).split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "null")
const hello = message("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })

test("a visitor can connect, and sees play tools and account tools", async () => {
  const init = await read(await post("/mcp", hello))
  assert.ok(init.result.capabilities.resources)
  assert.ok(JSON.stringify(init.result.serverInfo).length < 16000, "Claude drops a server description over 16,000 characters")
  const { tools } = (await read(await post("/mcp", message("tools/list")))).result
  const scheme = Object.fromEntries(tools.map((t) => [t.name, t._meta.securitySchemes[0].type]))
  assert.equal(scheme.play_quiz, "noauth")
  assert.equal(scheme.create_quiz, "oauth2")
  for (const t of tools) assert.ok(t.annotations.title && (t.annotations.readOnlyHint || t.annotations.destructiveHint !== undefined), t.name)
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length)
})

test("a visitor can find and play, and the answers stay out of the model's text", async () => {
  const found = (await read(await post("/mcp", call("find_quizzes", { topic: "space" })))).result
  assert.deepEqual(found.structuredContent.quizzes.map((q) => q.code), ["GOODQZ"])
  const { result } = await read(await post("/mcp", call("play_quiz", { code: "goodqz" })))
  assert.equal(result._meta.quiz.questions.length, 1, "a question without answers is left out")
  assert.equal(result._meta.quiz.questions[0].text, "2 & 2?")
  assert.ok(!JSON.stringify([result.content, result.structuredContent]).includes("SECRET-RIGHT"))
})

test("a topic of several words finds quizzes that match all of them, in any order", async () => {
  const codes = async (topic) => (await read(await post("/mcp", call("find_quizzes", { topic })))).result.structuredContent.quizzes.map((q) => q.code)
  assert.deepEqual(await codes("world capitals"), ["WORLDQ"])
  assert.deepEqual(await codes("harry potter"), [], "one matching word is not enough")
})

test("an account tool without a valid key gets a real 401 that says where to sign in", async () => {
  for (const key of [undefined, "nonsense", "pqn_expired"]) {
    for (const body of [call("create_quiz", { title: "x" }), call("no_such_tool"), [call("play_quiz", { code: "GOODQZ" }), call("list_my_quizzes")]]) {
      const resp = await post("/mcp", body, key)
      assert.equal(resp.status, 401)
      assert.match(resp.headers.get("www-authenticate"), /^Bearer .*resource_metadata="https:\/\/.*\/\.well-known\/oauth-protected-resource\/mcp", scope="quizzes"$/)
    }
  }
  assert.ok(!seen.some((r) => r.url.startsWith("/api/quiz/my") || r.url.includes("/create")), "nothing reached the account API")
})

test("a signed-in user can use both, and an expired key does not stop a game", async () => {
  assert.ok((await read(await post("/mcp", call("list_my_quizzes"), "pqn_good"))).result.content)
  assert.ok(seen.some((r) => r.auth === "Bearer pqn_good" && !r.url.includes("key-check")))
  for (const key of ["pqn_good", "pqn_expired"]) assert.ok((await read(await post("/mcp", call("play_quiz", { code: "GOODQZ" }), key))).result._meta.quiz)
})

test("a key in the address must be a key, and /play offers only the play tools", async () => {
  assert.equal((await post("/k/typo/mcp", hello)).status, 401)
  assert.equal((await post("/k/pqn_good/mcp", call("list_my_quizzes"))).status, 200)
  assert.equal((await read(await post("/play", message("tools/list")))).result.tools.length, 4)
  assert.ok((await read(await post("/play", call("create_quiz")))).result.isError)
})

test("sign-in details are served where clients look first", async () => {
  for (const path of ["", "/mcp"]) assert.match((await (await fetch(`${origin}/.well-known/oauth-protected-resource${path}`)).json()).resource, /\/mcp$/)
  assert.equal((await fetch(`${origin}/.well-known/oauth-protected-resource/play`)).status, 404)
})

test("the card has every language complete, and old chats still get a card", async () => {
  const { result } = await read(await post("/mcp", message("resources/read", { uri: "ui://playquiznow/quiz-v1.html" })))
  const html = result.contents[0].text
  assert.ok(!/__[A-Z]+__/.test(html))
  const words = JSON.parse(html.match(/id="words">(.*?)<\/script>/s)[1])
  assert.equal(Object.keys(words).length, 21)
  for (const [lang, w] of Object.entries(words)) assert.deepEqual(Object.keys(w).filter((k) => w[k]).sort(), Object.keys(words.en).sort(), lang)
  assert.ok((await read(await post("/mcp", message("resources/read", { uri: "ui://playquiznow/other.html" })))).error)
})

test("a quiz that cannot be opened says why", async () => {
  const text = async (args, tool = "play_quiz") => { const r = (await read(await post("/mcp", call(tool, args)))).result; assert.ok(r.isError); return r.content[0].text }
  assert.match(await text({ code: "NOSUCH" }), /no PlayQuizNow quiz with the code NOSUCH/)
  assert.match(await text({ code: "!" }), /not a quiz code/)
  assert.match(await text({ title: "x", questions: [{ question: "a", options: ["b", "c"], correct_option: 5 }] }, "play_new_quiz"), /Question 1/)
})

// The directory asks that a description says what a tool does, and gives no orders about other tools.
test("tool descriptions give no orders about other tools", async () => {
  const { tools } = (await read(await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }))).result
  const names = tools.map((t) => t.name).join("|")
  const order = new RegExp(`\\b(call|use|open|pass|then)\\b[^.;]{0,60}\\b(${names})\\b|write the questions yourself|tell the user`, "i")
  for (const tool of tools) assert.doesNotMatch(tool.description, order, tool.name)
})

test("the directory pictures are served, and nothing else from that folder's neighbours", async () => {
  for (const name of ["1-start", "2-question", "3-answer", "4-score"]) {
    const picture = await fetch(`${origin}/listing/${name}.png`)
    assert.equal(picture.status, 200)
    assert.equal(picture.headers.get("content-type"), "image/png")
  }
  assert.equal((await fetch(`${origin}/listing/..%2fpackage.json`)).status >= 400, true)
})
