/**
 * Playing quizzes inside the chat (Claude, ChatGPT and other MCP Apps clients).
 *
 * These tools need no sign-in, at /mcp (next to the account tools) and at /play
 * (on their own). The quiz card is an MCP Apps resource (play-widget.html).
 * Questions travel in `_meta`, which goes to the card and not to the model, so
 * the assistant cannot give the answers away.
 */

import { readFileSync } from "node:fs"
import type { Server } from "@modelcontextprotocol/sdk/server/index.js"
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js"

const MEDIA_ORIGIN = "https://quiznow.s3.ap-south-1.amazonaws.com"
/** Claude lends the card its own font from here. */
const CLAUDE_FONTS = "https://assets.claude.ai"
/** Hosts cache the card by this address: raise the number when the HTML changes. */
export const WIDGET_URI = "ui://playquiznow/quiz-v2.html"
/** Old chats still ask for the version they were made with; they get today's card. */
const ANY_WIDGET_URI = /^ui:\/\/playquiznow\/quiz-v\d+\.html$/
const WIDGET_MIME = "text/html;profile=mcp-app"
const CODE = /^[A-Z0-9]{4,6}$/

const readOnly = { readOnlyHint: true, destructiveHint: false }
const withCard = { ui: { resourceUri: WIDGET_URI }, "openai/outputTemplate": WIDGET_URI }
const noLogin = { securitySchemes: [{ type: "noauth" }] }

export const PLAY_TOOLS: Tool[] = [
  {
    name: "find_quizzes",
    description:
      "Find a ready-made quiz or trivia game for the user to play, by topic, in the public PlayQuizNow library. Returns titles and the quiz codes that play_quiz opens. " +
      "For requests such as 'give me a space quiz', 'let's play trivia' or 'a quiz for my kids'. No sign-in needed.",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", maxLength: 60, description: "Topic in one or two words, e.g. 'space'. Leave out for the most popular quizzes." },
        language: { type: "string", maxLength: 5, description: "Two-letter language code of the quiz, e.g. 'en', 'fr', 'hi'." },
        for_kids: { type: "boolean", description: "Only quizzes marked as safe for children." },
      },
    },
    annotations: { title: "Find quizzes", ...readOnly, openWorldHint: false },
    _meta: noLogin,
  },
  {
    name: "play_quiz",
    description:
      "Play a PlayQuizNow quiz in the chat, by its quiz code. Opens an interactive card where the user taps answers against a timer and sees their score. No sign-in needed.",
    inputSchema: {
      type: "object",
      properties: { code: { type: "string", description: "Quiz code, e.g. 'GYFQXE', from find_quizzes or from the user." } },
      required: ["code"],
    },
    annotations: { title: "Play a quiz", ...readOnly, openWorldHint: false },
    _meta: { ...withCard, ...noLogin },
  },
  {
    name: "play_new_quiz",
    description:
      "Quiz the user in the chat on any topic, level or source text, with newly written questions. Opens an interactive card where they tap answers against a timer and see their score. " +
      "For requests such as 'quiz me on capitals' or 'test my knowledge of the French Revolution'. " +
      "For playing, not for questions wanted as text, such as a worksheet. " +
      "The quiz is not saved. No sign-in needed.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 120 },
        seconds_per_question: { type: "integer", minimum: 10, maximum: 120, default: 30 },
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              question: { type: "string", minLength: 1, maxLength: 500 },
              options: { type: "array", minItems: 2, maxItems: 6, items: { type: "string", minLength: 1, maxLength: 200 } },
              correct_option: { type: "integer", minimum: 0, maximum: 5, description: "Position of the correct option, counting from 0." },
              explanation: { type: "string", maxLength: 600, description: "One or two sentences shown after the answer." },
            },
            required: ["question", "options", "correct_option"],
          },
        },
      },
      required: ["title", "questions"],
    },
    annotations: { title: "Play a new quiz", ...readOnly, openWorldHint: false },
    _meta: { ...withCard, ...noLogin },
  },
  {
    name: "load_quiz",
    description: "Loads a quiz's questions for the quiz card. Called by the card itself.",
    inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] },
    annotations: { title: "Load quiz for the card", ...readOnly, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] }, "openai/widgetAccessible": true, "openai/visibility": "private", ...noLogin },
  },
]

/** What the assistant reads about playing before it chooses a tool. */
export const PLAY_INSTRUCTIONS =
  "PlayQuizNow lets the user play quizzes and trivia in the chat, in an interactive card with a timer, instant feedback and a score. " +
  "It fits requests to play a quiz or trivia, to be quizzed, or to test one's knowledge, such as 'quiz me on capitals' or 'let's play trivia'. " +
  "find_quizzes finds ready-made quizzes and play_quiz opens one; play_new_quiz opens a quiz with newly written questions. Playing needs no sign-in. " +
  "It does not fit questions wanted as text, for a document or a worksheet."

type Json = Record<string, any>
export type PlayQuestion = {
  id: number
  text: string
  kind: string
  picture: string
  seconds: number
  points: number
  penalty: number
  explanation: string
  correctText: string
  answers: { id: number; text: string; picture: string; isCorrect: boolean }[]
}
export type PlayQuiz = { code: string; claim: string; title: string; description: string; image: string; questions: PlayQuestion[] }

/** A problem the user can do something about; its message is shown as it is. */
class PlayError extends Error {}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" }
export function plainText(html: unknown): string {
  const char = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "")
  return String(html ?? "")
    .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, "\n")
    .replace(/<[a-z/!][^>]*>/gi, "")
    .replace(/&#(\d+);/g, (_, n) => char(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => char(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (all, name) => ENTITIES[name.toLowerCase()] ?? all)
    .replace(/\n{2,}/g, "\n")
    .trim()
}

function shorten(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, "").replace(/[\s,;:.]+$/, "")}...`
}

function mediaUrl(path: unknown): string {
  const p = String(path ?? "")
  if (!p) return ""
  return p.startsWith("https://") ? p : p.includes(":") ? "" : `${MEDIA_ORIGIN}/media/${p.replace(/^\/+/, "")}`
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

async function api(base: string, path: string, init?: RequestInit): Promise<{ status: number; body: Json }> {
  let resp: globalThis.Response
  try {
    resp = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(15_000) })
  } catch {
    throw new PlayError("PlayQuizNow did not answer in time. Try again in a moment.")
  }
  const body = (await resp.json().catch(() => ({}))) as Json
  return { status: resp.status, body }
}

export async function loadQuiz(base: string, rawCode: unknown): Promise<PlayQuiz> {
  const code = String(rawCode ?? "").trim().toUpperCase()
  if (!CODE.test(code)) throw new PlayError("That is not a quiz code. A code has 6 letters, for example GYFQXE.")
  const { status, body } = await api(base, "/api/v1/widget/session/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quiz_code: code, player_name: "Player", defer: true }),
  })
  if (status === 404) throw new PlayError(`There is no PlayQuizNow quiz with the code ${code}.`)
  if (!body.status) throw new PlayError(typeof body.error === "string" ? body.error : "PlayQuizNow could not open this quiz right now.")
  const { quiz, questions, claim } = body.data
  const playable: PlayQuestion[] = (questions as Json[])
    .map((q) => ({
      id: q.id,
      text: [plainText(q.passage), plainText(q.text)].filter(Boolean).join("\n"),
      kind: q.question_type ?? "mcq_text",
      picture: mediaUrl(q.attachment),
      seconds: Math.max(5, Number(q.time_for_question) || 30),
      points: Number(q.positive_points) || 0,
      penalty: Number(q.negative_points) || 0,
      explanation: plainText(q.correct_answer_explanation),
      correctText: plainText(q.correct_answer_text),
      answers: ((q.answer ?? []) as Json[]).map((a) => ({
        id: a.id,
        text: plainText(a.text),
        picture: mediaUrl(a.attachment),
        isCorrect: Boolean(a.is_correct),
      })),
    }))
    .filter((q) => (q.kind === "text_answer" ? q.correctText : q.answers.length > 1))
  if (!playable.length) throw new PlayError("This quiz has no questions that can be played here.")
  return { code, claim, title: plainText(quiz.title), description: shorten(plainText(quiz.description), 220), image: mediaUrl(quiz.image), questions: playable }
}

export function newQuiz(args: Json): PlayQuiz {
  const title = String(args.title ?? "").trim().slice(0, 120)
  const list = Array.isArray(args.questions) ? (args.questions as Json[]) : []
  if (!title) throw new PlayError("The quiz needs a title.")
  if (!list.length || list.length > 20) throw new PlayError("A new quiz needs 1 to 20 questions.")
  const seconds = Math.min(120, Math.max(10, Number(args.seconds_per_question) || 30))
  const questions = list.map((q, i): PlayQuestion => {
    const options = Array.isArray(q?.options) ? q.options.map((o: unknown) => String(o).trim()) : []
    if (!String(q?.question ?? "").trim()) throw new PlayError(`Question ${i + 1} has no text.`)
    if (options.length < 2 || options.length > 6 || options.some((o: string) => !o)) throw new PlayError(`Question ${i + 1} needs 2 to 6 options, none of them empty.`)
    if (!Number.isInteger(q.correct_option) || q.correct_option < 0 || q.correct_option >= options.length)
      throw new PlayError(`Question ${i + 1}: correct_option must be a position from 0 to ${options.length - 1}.`)
    return {
      id: i + 1,
      text: String(q.question).trim().slice(0, 500),
      kind: "mcq_text",
      picture: "",
      seconds,
      points: 1,
      penalty: 0,
      explanation: String(q.explanation ?? "").trim().slice(0, 600),
      correctText: "",
      // Written quizzes tend to put the right option first.
      answers: shuffle(options.map((text: string, n: number) => ({ id: n, text: text.slice(0, 200), picture: "", isCorrect: n === q.correct_option }))),
    }
  })
  return { code: "", claim: "", title, description: "", image: "", questions }
}

const FILLER = new Set(["a", "an", "and", "the", "of", "for", "in", "on", "about", "with", "to", "my", "me", "quiz", "quizzes", "trivia", "test", "game", "play", "questions"])

/** The words of a topic worth searching one by one, in the singular: "World capitals quiz" gives world, capital. */
export function topicWords(topic: string): string[] {
  const words = topic.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !FILLER.has(w))
  const singular = words.map((w) => (/ies$/.test(w) && w.length > 5 ? w.slice(0, -3) : /[^s]s$/.test(w) && w.length > 4 ? w.slice(0, -1) : w))
  return [...new Set(singular)].slice(0, 4)
}

/** Quizzes that match every word. One word is not enough: "harry potter" must not offer a quiz about Prince Harry. */
export function bestMatches<T extends { join_code?: unknown }>(words: string[], lists: T[][]): T[] {
  const [first = [], ...rest] = lists
  return first.filter((quiz) => rest.every((list) => list.some((other) => other.join_code === quiz.join_code)))
}

async function findQuizzes(base: string, args: Json): Promise<CallToolResult> {
  const topic = String(args.topic ?? "").trim().slice(0, 60)
  const language = /^[a-z]{2,3}$/i.test(String(args.language ?? "")) ? String(args.language).toLowerCase() : ""
  const search = async (q: string): Promise<Json[]> => {
    const params = new URLSearchParams({ limit: "30", sort: "plays", price_tier: "free", lang: language || "en" })
    if (q) params.set("q", q)
    if (args.for_kids === true) params.set("kid_safe", "true")
    const { body } = await api(base, `/api/quiz/market-place/?${params}`)
    if (!Array.isArray(body.data)) throw new PlayError("The quiz library could not be searched right now.")
    return (body.data as Json[]).filter((q) => q.total_questions > 0 && !/\(copy\)\s*$/i.test(q.title))
  }
  let found = await search(topic)
  // The library looks for the exact phrase, so "world capitals" misses "Capitals of the World".
  const words = topicWords(topic)
  if (!found.length && words.length) found = bestMatches(words, await Promise.all(words.map(search)))
  const quizzes = found
    .slice(0, 8)
    .map((q) => ({ code: q.join_code, title: plainText(q.title), questions: q.total_questions, plays: q.play_count, language: q.language }))
  const text = quizzes.length
    ? `Quizzes${topic ? ` about "${topic}"` : ""}:\n` + quizzes.map((q) => `- ${q.title} (${q.questions} questions, code ${q.code})`).join("\n")
    : `The library has no quiz${topic ? ` about "${topic}"` : ""} in this language. play_new_quiz opens a quiz written on any topic.`
  return { content: [{ type: "text", text }], structuredContent: { quizzes } }
}

function card(quiz: PlayQuiz): CallToolResult {
  return {
    content: [{ type: "text", text: `The quiz "${quiz.title}" (${quiz.questions.length} questions) is open for the user to play in the card.` +
      (quiz.code ? ` In an app that does not show cards it can be played at https://playquiznow.com/quiz/${quiz.code}` : " An app that does not show cards shows nothing.") }],
    structuredContent: { code: quiz.code, title: quiz.title, question_count: quiz.questions.length, ...(quiz.code && { play_url: `https://playquiznow.com/quiz/${quiz.code}` }) },
    _meta: { quiz },
  }
}

export async function callPlayTool(base: string, name: string, args: Json): Promise<CallToolResult | null> {
  switch (name) {
    case "find_quizzes":
      return findQuizzes(base, args)
    case "play_quiz":
    case "load_quiz":
      return card(await loadQuiz(base, args.code))
    case "play_new_quiz":
      return card(newQuiz(args))
    default:
      return null
  }
}

let html: string | undefined
export function widgetHtml(base: string, site: string): string {
  // Functions, so that a "$" in the text is not read as a replacement pattern.
  html ??= readFileSync(new URL("./play-widget.html", import.meta.url), "utf8")
    .replace("__API__", () => base)
    .replace("__SITE__", () => site)
    .replace("__WORDS__", () => JSON.stringify(JSON.parse(readFileSync(new URL("./play-strings.json", import.meta.url), "utf8"))).replace(/</g, "\\u003c"))
  return html
}

const PLAY_NAMES = new Set(PLAY_TOOLS.map((tool) => tool.name))

/** True when a request body (one message or a batch) calls a tool that acts on someone's account. */
export function callsAccountTool(body: unknown): boolean {
  return (Array.isArray(body) ? body : [body]).some((m) => m?.method === "tools/call" && !PLAY_NAMES.has(m?.params?.name))
}

type Options = {
  base: string
  site: string
  onToolCall?: (info: { tool: string; ms: number; ok: boolean; error?: string }) => void
  /** The tools that need a PlayQuizNow account, when this address offers them too. */
  account?: { tools: Tool[]; call: (name: string, args: Json) => Promise<CallToolResult> }
}

export function registerPlay(server: Server, { base, site, onToolCall, account }: Options): void {
  const accountTools = (account?.tools ?? []).map((tool) => ({
    ...tool,
    description:
      tool.name === "create_quiz"
        ? `${tool.description} The quiz is saved in the user's PlayQuizNow account (sign-in needed), to edit, share or host live for a group. It is not needed for playing in the chat.`
        : tool.description,
    _meta: { ...tool._meta, securitySchemes: [{ type: "oauth2", scopes: ["quizzes"] }] },
  }))
  const ui = { csp: { connectDomains: [base], resourceDomains: [MEDIA_ORIGIN, CLAUDE_FONTS] }, prefersBorder: false }
  const _meta = { ui, "openai/widgetDescription": "A playable quiz with a timer, answers, explanations and a final score.", "openai/widgetPrefersBorder": false }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...PLAY_TOOLS, ...accountTools] }))
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [{ uri: WIDGET_URI, name: "PlayQuizNow quiz card", mimeType: WIDGET_MIME, _meta }],
  }))
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params
    if (!ANY_WIDGET_URI.test(uri)) throw new Error(`Unknown resource: ${uri}`)
    return { contents: [{ uri, mimeType: WIDGET_MIME, text: widgetHtml(base, site), _meta }] }
  })
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    if (account && !PLAY_NAMES.has(name)) return account.call(name, (args ?? {}) as Json)
    const t0 = Date.now()
    try {
      const result = await callPlayTool(base, name, (args ?? {}) as Json)
      if (!result) throw new PlayError(`Unknown tool: ${name}`)
      onToolCall?.({ tool: name, ms: Date.now() - t0, ok: true })
      return result
    } catch (e) {
      const known = e instanceof PlayError
      onToolCall?.({ tool: name, ms: Date.now() - t0, ok: false, error: e instanceof Error ? e.message : String(e) })
      return { isError: true, content: [{ type: "text", text: known ? e.message : "PlayQuizNow could not open this quiz because of an unexpected reply. Try another quiz." }] }
    }
  })
}
