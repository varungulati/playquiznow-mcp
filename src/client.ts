/**
 * HTTP client for the PlayQuizNow API.
 */

import { randomUUID } from "node:crypto"

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
export type JsonObject = { [k: string]: JsonValue | undefined }

export interface ParsedResponse {
  status?: boolean
  errors?: unknown
  data?: unknown
  results?: unknown
  [k: string]: unknown
}

// Per-request timeout. Server-side quiz create with 100 questions and
// many round-trips can take ~30s on a slow link; 90s gives generous headroom
// while still failing fast if the server is wedged.
const DEFAULT_TIMEOUT_MS = 90_000

export class PlayQuizNowClient {
  private baseUrl: string
  private apiKey: string

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "")
    this.apiKey = apiKey
  }

  private async parseResponse(resp: Response): Promise<ParsedResponse> {
    if (!resp.ok) {
      try {
        const body = (await resp.json()) as ParsedResponse
        const errorMsg =
          (body as any).errors ??
          (body as any).error ??
          (body as any).detail ??
          body
        // Keep the rest of the refusal (code, upgrade_url, needed, available...) for the tool to explain.
        return { ...(body as Record<string, unknown>), status: false, errors: errorMsg } as ParsedResponse
      } catch {
        return { status: false, errors: `HTTP ${resp.status}: ${resp.statusText}` }
      }
    }
    try {
      return (await resp.json()) as ParsedResponse
    } catch {
      return { status: false, errors: `Unexpected non-JSON response (HTTP ${resp.status})` }
    }
  }

  private async request(
    path: string,
    init: RequestInit & { timeoutMs?: number } = {},
  ): Promise<ParsedResponse> {
    const { timeoutMs = DEFAULT_TIMEOUT_MS, ...rest } = init
    try {
      const resp = await fetch(`${this.baseUrl}${path}`, {
        ...rest,
        signal: AbortSignal.timeout(timeoutMs),
      })
      return this.parseResponse(resp)
    } catch (e: any) {
      if (e?.name === "TimeoutError" || e?.name === "AbortError") {
        return {
          status: false,
          errors: `Request timed out after ${timeoutMs}ms. The server may still be processing — retry with the same Idempotency-Key to avoid duplicates.`,
        }
      }
      return { status: false, errors: `Network error: ${e?.message ?? String(e)}` }
    }
  }

  async createQuiz(data: Record<string, any>): Promise<ParsedResponse> {
    const form = new FormData()
    form.append("title", String(data.title))
    form.append("description", String(data.description ?? ""))
    form.append("quiz_mode", String(data.quiz_mode ?? "single_player"))
    form.append("access_type", String(data.access_type ?? "public"))
    form.append("questionset", JSON.stringify(data.questionset))
    form.append("negative_marking", data.negative_marking ? "true" : "false")
    form.append("auto_start_quiz", data.auto_start_quiz ? "true" : "false")
    form.append("ads_enabled", "false")

    for (const field of ["marketing_text", "marketing_link", "start_datetime", "end_datetime"]) {
      const value = data[field]
      if (value) form.append(field, String(value))
    }

    // Catalog fields (v0.6.3 fix: the schema advertised these since 0.5.0
    // but they were never appended — AI-created quizzes arrived uncategorized)
    if (data.category != null) form.append("category", String(data.category))
    if (data.kid_safe != null) form.append("kid_safe", data.kid_safe ? "true" : "false")
    if (data.age_group) form.append("age_group", String(data.age_group))
    if (data.language) form.append("language", String(data.language))
    if (data.theme) form.append("theme", String(data.theme))
    if (data.leaderboard_mode) form.append("leaderboard_mode", String(data.leaderboard_mode))
    if (data.video_url) form.append("video_url", String(data.video_url))
    if (Array.isArray(data.embed_domains)) {
      form.append("embed_domains", JSON.stringify(data.embed_domains))
    }
    if (Array.isArray(data.tags) && data.tags.length > 0) {
      form.append("tags", JSON.stringify(data.tags))
    }
    // staff-only on the server; silently ignored for non-staff accounts
    if (data.price != null) form.append("price", String(data.price))
    if (data.is_listed != null) form.append("is_listed", data.is_listed ? "true" : "false")
    if (data.max_plays_per_participant != null) {
      form.append("max_plays_per_participant", String(data.max_plays_per_participant))
    }

    // Idempotency-Key: the server caches the response for this key for 24h,
    // so a network-level retry of the SAME logical call won't create a duplicate quiz.
    return this.request("/api/quiz/create/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Idempotency-Key": randomUUID(),
      },
      body: form,
    })
  }

  async listMyQuizzes(params?: Record<string, string | number>): Promise<ParsedResponse | unknown[]> {
    let path = "/api/quiz/my-quizzes/"
    if (params && Object.keys(params).length > 0) {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
      path += `?${qs.toString()}`
    }
    return this.request(path, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  async getQuiz(joinCode: string): Promise<ParsedResponse> {
    return this.request(`/api/quiz/${encodeURIComponent(joinCode)}/`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  async deleteQuiz(quizId: number): Promise<ParsedResponse> {
    return this.request(`/api/quiz/delete/${quizId}/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  async updateQuiz(quizId: number, fields: Record<string, any>): Promise<ParsedResponse> {
    return this.request(`/api/quiz/update-metadata/${quizId}/`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(fields),
    })
  }

  async shuffleQuizAnswers(quizId: number): Promise<ParsedResponse> {
    return this.request(`/api/quiz/${quizId}/shuffle-answers/`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  async getVideoQuestions(url: string, count?: number): Promise<ParsedResponse> {
    return this.request("/api/quiz/video-questions/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url, count }),
    })
  }

  async searchQuestionLibrary(params: Record<string, string | number>): Promise<ParsedResponse> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v))
    return this.request(`/api/quiz/question-library/?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  async getLibraryQuestions(ids: number[]): Promise<ParsedResponse> {
    return this.request("/api/quiz/question-library/copy/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ids }),
    })
  }

  async setQuizImage(quizId: number, imageUrl: string | null): Promise<ParsedResponse> {
    return this.request(`/api/quiz/${quizId}/set-image/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ image_url: imageUrl }),
    })
  }

  async setQuestionTiming(
    quizId: number,
    body: { time_for_question?: number; time_for_answer?: number; question_ids?: number[] },
  ): Promise<ParsedResponse> {
    return this.request(`/api/quiz/${quizId}/set-question-timing/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    })
  }

  async setQuestionImages(
    quizId: number,
    body: { image_url: string | null; only_if_empty?: boolean; question_ids?: number[] },
  ): Promise<ParsedResponse> {
    return this.request(`/api/quiz/${quizId}/set-question-images/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    })
  }

  /** Translation of several quizzes (quiz/translation.py `bulk`). `confirm` false only prices it. */
  async translateQuizzes(body: { quiz_ids: number[]; languages: string[]; mode?: string }, confirm: boolean): Promise<ParsedResponse> {
    return this.request(confirm ? "/api/quiz/translations/bulk/" : "/api/quiz/translations/bulk/estimate/", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  }

  async translationStatus(quizIds: number[]): Promise<ParsedResponse> {
    return this.request(`/api/quiz/translations/bulk/status/?quiz_ids=${quizIds.join(",")}`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }

  /** The caller's live plan and today's assistant use; read fresh on every call, never cached here. */
  async connectorStatus(): Promise<ParsedResponse> {
    return this.request("/api/quiz/connector/status/", {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    })
  }
}
