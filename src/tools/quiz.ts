/**
 * Quiz management tools for the PlayQuizNow MCP server.
 */

import type { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js"
import { PlayQuizNowClient } from "../client.js"

export const MAX_QUESTION_SETS = 10
export const MAX_QUESTIONS_PER_SET = 50
export const MAX_TOTAL_QUESTIONS = 100
export const MAX_ANSWERS_PER_QUESTION = 8

const CREATE_QUIZ_SCHEMA = {
  type: "object",
  properties: {
    title: {
      type: "string",
      description: "Quiz title (max 200 chars)",
      maxLength: 200,
    },
    question_sets: {
      type: "array",
      description: `Array of question sets (max ${MAX_QUESTION_SETS}). Each set groups related questions.`,
      maxItems: MAX_QUESTION_SETS,
      items: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: "Question set title (e.g. 'General Knowledge')",
          },
          description: {
            type: "string",
            description: "Optional description for the question set",
            default: "",
          },
          passage: {
            type: "string",
            description: "Optional reading passage for comprehension questions. Plain text or HTML.",
            default: "",
          },
          questions: {
            type: "array",
            description: `Questions in this set (max ${MAX_QUESTIONS_PER_SET}). Total across all sets must not exceed ${MAX_TOTAL_QUESTIONS}.`,
            maxItems: MAX_QUESTIONS_PER_SET,
            items: {
              type: "object",
              properties: {
                text: {
                  type: "string",
                  description: "Question text. Use plain text (not HTML). Example: 'What is the capital of France?'",
                },
                question_type: {
                  type: "string",
                  enum: ["mcq_text", "poll", "text_answer"],
                  description:
                    "mcq_text = multiple choice (must have at least 1 correct answer), poll = poll (no correct answer needed), text_answer = free text response",
                  default: "mcq_text",
                },
                answers: {
                  type: "array",
                  description:
                    "Answer options (2-8 per question). For mcq_text, at least one must have is_correct=true. For poll, none need is_correct. For text_answer, provide one answer with the expected text.",
                  minItems: 1,
                  maxItems: MAX_ANSWERS_PER_QUESTION,
                  items: {
                    type: "object",
                    properties: {
                      text: { type: "string", description: "Answer text" },
                      is_correct: {
                        type: "boolean",
                        description: "Whether this is a correct answer. Required for mcq_text questions.",
                        default: false,
                      },
                    },
                    required: ["text"],
                  },
                },
                positive_points: {
                  type: "number",
                  description: "Points awarded for correct answer",
                  default: 1,
                },
                negative_points: {
                  type: "number",
                  description: "Points deducted for wrong answer (only if quiz has negative_marking=true)",
                  default: 0,
                },
                time_for_question: {
                  type: "integer",
                  description: "Seconds to answer the question",
                  default: 30,
                  minimum: 5,
                  maximum: 300,
                },
                time_for_answer: {
                  type: "integer",
                  description: "Seconds to display the answer/explanation after answering",
                  default: 10,
                  minimum: 3,
                  maximum: 60,
                },
                correct_answer_explanation: {
                  type: "string",
                  description: "Explanation shown after answering. Plain text.",
                  default: "",
                },
                video_start: {
                  type: "integer",
                  description:
                    "Only for quizzes with a video_url: second of the video where this question's clip starts. " +
                    "Players watch the clip (video_start to video_end) before the question is shown. Set both or neither.",
                  minimum: 0,
                },
                video_end: {
                  type: "integer",
                  description: "Second of the video where this question's clip ends (5 to 180 seconds after video_start).",
                  minimum: 1,
                },
              },
              required: ["text", "answers"],
            },
          },
        },
        required: ["title", "questions"],
      },
    },
    description: {
      type: "string",
      description: "Quiz description shown to players before starting. Plain text.",
      default: "",
    },
    quiz_mode: {
      type: "string",
      enum: ["single_player", "multi_player"],
      description: "single_player = players take quiz individually, multi_player = live multiplayer session",
      default: "single_player",
    },
    access_type: {
      type: "string",
      enum: ["public", "private", "unlisted"],
      description:
        "public = anyone can find and play, private = only via direct link, unlisted = not listed but accessible via link",
      default: "public",
    },
    negative_marking: {
      type: "boolean",
      description: "Deduct points for wrong answers (uses each question's negative_points value)",
      default: false,
    },
    auto_start_quiz: {
      type: "boolean",
      description: "Automatically start the quiz for participants (no waiting room)",
      default: false,
    },
    start_datetime: {
      type: "string",
      description:
        "ISO 8601 datetime when quiz becomes available (e.g. '2026-04-20T10:00:00Z'). Defaults to now.",
    },
    end_datetime: {
      type: "string",
      description: "ISO 8601 datetime when quiz closes. No default (quiz stays open indefinitely).",
    },
    max_plays_per_participant: {
      type: "integer",
      description:
        "Maximum number of times each player can take this quiz. Subject to the user's subscription plan limit.",
      minimum: 1,
    },
    marketing_text: {
      type: "string",
      description: "Custom text shown on the quiz results page (e.g. a call-to-action).",
    },
    marketing_link: {
      type: "string",
      description: "URL linked from the marketing text on the results page.",
    },
    category: {
      type: "string",
      description:
        "Quiz category slug. One of: kids-family, language-learning, holidays-occasions, geography, " +
        "science, movies-tv, music, sports, history, business, technology, general-knowledge.",
    },
    age_group: {
      type: "string",
      enum: ["all_ages", "preschool", "kids_6_8", "kids_9_12", "teens", "adults"],
      description:
        "Target age group: preschool (3-5), kids_6_8, kids_9_12, teens (13-17), adults (18+), or all_ages.",
    },
    leaderboard_mode: {
      type: "string",
      enum: ["live", "top5", "hidden"],
      description:
        "What players see during a live game: live shows all scores, top5 shows the top 5 and their own score, " +
        "hidden shows no scores until the final results. Final results are never affected.",
    },
    video_url: {
      type: "string",
      description:
        "YouTube link the quiz is about. Players watch it before starting, or in the lobby in a live game. " +
        "It must be public and allow embedding. Prefer reputable sources and check the channel. Pass an empty string to remove it.",
    },
    theme: {
      type: "string",
      enum: ["default", "arcade", "ocean", "jungle", "space", "candy", "chalkboard", "festive", "boardroom"],
      description:
        "Visual theme; default is the standard look. Players see it in the lobby and during the game. " +
        "Suggestions: candy or jungle for young kids, chalkboard for classrooms, festive for holidays, " +
        "boardroom for workplace quizzes, arcade or space for games and parties.",
    },
    embed_domains: {
      type: "array",
      items: { type: "string", maxLength: 255 },
      maxItems: 20,
      description:
        "Sites allowed to embed this quiz, such as example.com or *.example.com. A private quiz only plays on sites listed here; a public quiz is unrestricted until a site is listed. Links from learning platforms and Google Classroom work without being listed.",
    },
    kid_safe: {
      type: "boolean",
      description:
        "Whether the quiz content is suitable for kids. Defaults to FALSE — quizzes are not " +
        "considered kid-safe unless explicitly set. Always set true for content made for children.",
      default: false,
    },
    language: {
      type: "string",
      enum: ["en", "hi", "sl", "ms", "fil", "fr", "ml", "ta", "bn", "nl", "id", "zh", "km", "pl", "vi", "bs", "ja", "es", "it", "ar", "de"],
      description:
        "Language the quiz text is written in (locale code). Explore shows visitors quizzes in their own " +
        "language first. Detected from the text when omitted; set it when you write a quiz in a language other than English.",
    },
    tags: {
      type: "array",
      items: { type: "string", maxLength: 30 },
      maxItems: 10,
      description:
        "Up to 10 free-form tags, normalized server-side to lowercase slugs. " +
        "Use for occasions and themes, e.g. christmas, new-year, halloween, spanish-a1.",
    },
    price: {
      type: "number",
      enum: [0, 5, 10, 20, 50, 100],
      description:
        "Purchase price in USD (fixed tiers). STAFF ACCOUNTS ONLY — silently ignored for " +
        "non-staff API keys. 50/100 are reserved for premium/series content.",
    },
    is_listed: {
      type: "boolean",
      description:
        "Whether the quiz appears on the public marketplace. STAFF ACCOUNTS ONLY — silently " +
        "ignored for non-staff API keys.",
    },
  },
  required: ["title", "question_sets"],
} as const

const LIST_QUIZZES_SCHEMA = {
  type: "object",
  properties: {
    q: {
      type: "string",
      description: "Search by quiz title or exact join code.",
    },
    category: {
      type: "string",
      description: "Filter by category slug (see create_quiz category list).",
    },
    page: {
      type: "integer",
      minimum: 1,
      description: "Page number. Providing any filter/page switches to paginated responses.",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 100,
      description: "Page size (default 20, max 100).",
    },
  },
} as const

const GET_QUIZ_SCHEMA = {
  type: "object",
  properties: {
    join_code: {
      type: "string",
      description: "The 6-character quiz join code",
    },
  },
  required: ["join_code"],
} as const

const DELETE_QUIZ_SCHEMA = {
  type: "object",
  properties: {
    quiz_id: {
      type: "integer",
      description: "The quiz ID to delete",
    },
  },
  required: ["quiz_id"],
} as const

const UPDATE_QUIZ_SCHEMA = {
  type: "object",
  properties: {
    quiz_id: {
      type: "integer",
      description: "The ID of the quiz to update",
    },
    title: {
      type: "string",
      description: "New quiz title (1-200 chars). Whitespace-only titles are rejected.",
      minLength: 1,
      maxLength: 200,
    },
    description: {
      type: "string",
      description: "New quiz description shown to players before starting. Plain text.",
    },
    access_type: {
      type: "string",
      enum: ["public", "private", "unlisted"],
      description:
        "public = anyone can find and play, private = only via direct link, unlisted = not listed but accessible via link",
    },
    quiz_mode: {
      type: "string",
      enum: ["single_player", "multi_player"],
      description: "single_player = players take quiz individually, multi_player = live multiplayer session",
    },
    auto_start_quiz: {
      type: "boolean",
      description: "Automatically start the quiz for participants (no waiting room)",
    },
    negative_marking: {
      type: "boolean",
      description: "Deduct points for wrong answers (uses each question's negative_points value)",
    },
    start_datetime: {
      type: ["string", "null"],
      description:
        "ISO 8601 datetime when quiz becomes available. Pass null to clear. If both start and end are set, end must be strictly after start.",
    },
    end_datetime: {
      type: ["string", "null"],
      description: "ISO 8601 datetime when quiz closes. Pass null to clear (no close time).",
    },
    max_plays_per_participant: {
      type: ["integer", "null"],
      description:
        "Maximum number of times each player can take this quiz (>= 1). Pass null to clear. Subject to subscription plan limits.",
      minimum: 1,
    },
    marketing_text: {
      type: ["string", "null"],
      description: "Custom text shown on the quiz results page. Pass null to clear.",
    },
    marketing_link: {
      type: ["string", "null"],
      description: "URL linked from the marketing text on the results page. Must be a valid URL. Pass null to clear.",
    },
    category: {
      type: ["string", "null"],
      description:
        "Category slug (kids-family, language-learning, holidays-occasions, geography, science, " +
        "movies-tv, music, sports, history, business, technology, general-knowledge). Pass null to clear.",
    },
    age_group: {
      type: "string",
      enum: ["", "all_ages", "preschool", "kids_6_8", "kids_9_12", "teens", "adults"],
      description: "Target age group. Pass empty string to clear.",
    },
    leaderboard_mode: {
      type: "string",
      enum: ["live", "top5", "hidden"],
      description:
        "What players see during a live game: live shows all scores, top5 shows the top 5 and their own score, " +
        "hidden shows no scores until the final results. Final results are never affected.",
    },
    video_url: {
      type: "string",
      description:
        "YouTube link the quiz is about. Players watch it before starting, or in the lobby in a live game. " +
        "It must be public and allow embedding. Prefer reputable sources and check the channel. Pass an empty string to remove it.",
    },
    theme: {
      type: "string",
      enum: ["default", "arcade", "ocean", "jungle", "space", "candy", "chalkboard", "festive", "boardroom"],
      description:
        "Visual theme. Players see it in the lobby and during the game. " +
        "Suggestions: candy or jungle for young kids, chalkboard for classrooms, festive for holidays, " +
        "boardroom for workplace quizzes, arcade or space for games and parties.",
    },
    embed_domains: {
      type: "array",
      items: { type: "string", maxLength: 255 },
      maxItems: 20,
      description:
        "Replaces the list of sites allowed to embed this quiz, such as example.com or *.example.com. A private quiz only plays on sites listed here. Pass [] to clear.",
    },
    kid_safe: {
      type: "boolean",
      description: "Whether the quiz content is suitable for kids (defaults to false on creation).",
    },
    language: {
      type: "string",
      enum: ["en", "hi", "sl", "ms", "fil", "fr", "ml", "ta", "bn", "nl", "id", "zh", "km", "pl", "vi", "bs", "ja", "es", "it", "ar", "de"],
      description: "Language the quiz text is written in (locale code). Unknown codes are rejected.",
    },
    tags: {
      type: "array",
      items: { type: "string", maxLength: 30 },
      maxItems: 10,
      description: "Replaces the quiz's full tag set (≤10, normalized to lowercase slugs). Pass [] to clear.",
    },
    price: {
      type: "number",
      enum: [0, 5, 10, 20, 50, 100],
      description: "Purchase price tier in USD. STAFF ONLY — non-staff requests are rejected with an error.",
    },
    is_listed: {
      type: "boolean",
      description: "Marketplace listing flag. STAFF ONLY — non-staff requests are rejected with an error.",
    },
  },
  required: ["quiz_id"],
} as const

const UPDATE_QUIZ_DESCRIPTION =
  "Update metadata fields of an existing quiz on PlayQuizNow. Only the quiz owner can update. " +
  "Pass quiz_id plus any subset of editable fields — omitted fields are left unchanged. " +
  "Editable fields: title, description, access_type, quiz_mode, auto_start_quiz, " +
  "negative_marking, start_datetime, end_datetime, max_plays_per_participant, " +
  "marketing_text, marketing_link, category, age_group, kid_safe, language, theme, embed_domains, tags, price (staff), is_listed (staff). " +
  "The join_code is immutable. Question sets, questions, and answers cannot be edited " +
  "through this tool — they require deleting and recreating the quiz. " +
  "Returns the updated quiz with a list of which fields actually changed."

const UPDATE_QUIZ_EDITABLE_FIELDS = [
  "title",
  "description",
  "access_type",
  "quiz_mode",
  "auto_start_quiz",
  "negative_marking",
  "start_datetime",
  "end_datetime",
  "max_plays_per_participant",
  "marketing_text",
  "marketing_link",
  "category",
  "age_group",
  "kid_safe",
  "language",
  "theme",
  "leaderboard_mode",
  "video_url",
  "embed_domains",
  "tags",
  "price",
  "is_listed",
] as const

// Quiz content translation (Dec 27 2026). The site's languages, minus English handled per quiz by the server.
const TRANSLATION_LANGUAGES = [
  "en", "ar", "bn", "bs", "de", "es", "fil", "fr", "hi", "id", "it", "ja", "km", "ml", "ms", "nl", "pl", "sl", "ta", "vi", "zh",
] as const

const TRANSLATE_QUIZZES_SCHEMA = {
  type: "object",
  properties: {
    quiz_ids: {
      type: "array",
      items: { type: "integer" },
      minItems: 1,
      maxItems: 25,
      description: "Quiz IDs to translate (up to 25). Use list_my_quizzes to find them.",
    },
    languages: {
      type: "array",
      items: { type: "string", enum: TRANSLATION_LANGUAGES },
      minItems: 1,
      description:
        "Target language codes: en English, ar Arabic, bn Bangla, bs Bosnian, de German, es Spanish, fil Filipino, fr French, " +
        "hi Hindi, id Indonesian, it Italian, ja Japanese, km Khmer, ml Malayalam, ms Malay, nl Dutch, pl Polish, sl Slovenian, " +
        "ta Tamil, vi Vietnamese, zh Chinese. A quiz's own language is skipped for that quiz.",
    },
    confirm: {
      type: "boolean",
      description:
        "false (default): only price it, nothing starts and no credits are used. true: start translating. " +
        "Always call with false first, show the user the credit cost, and set true only after they agree.",
    },
    mode: {
      type: "string",
      enum: ["update", "missing", "retranslate"],
      description:
        "update (default): translate what is missing or out of date. missing: only what was never translated. " +
        "retranslate: redo everything, replacing the host's own edits.",
    },
  },
  required: ["quiz_ids", "languages"],
} as const

const TRANSLATION_STATUS_SCHEMA = {
  type: "object",
  properties: {
    quiz_ids: { type: "array", items: { type: "integer" }, minItems: 1, maxItems: 25, description: "Quiz IDs to check." },
  },
  required: ["quiz_ids"],
} as const

const GET_MY_PLAN_SCHEMA = { type: "object", properties: {} } as const

const SHUFFLE_QUIZ_ANSWERS_SCHEMA = {
  type: "object",
  properties: {
    quiz_id: {
      type: "integer",
      description: "The quiz ID whose answers should be shuffled.",
    },
  },
  required: ["quiz_id"],
} as const

const SET_QUIZ_IMAGE_SCHEMA = {
  type: "object",
  properties: {
    quiz_id: {
      type: "integer",
      description: "The quiz ID to update.",
    },
    image_url: {
      type: ["string", "null"],
      description:
        "Public http(s) URL of the image to set as the quiz banner. Server downloads the image, validates content-type and size, uploads to S3, and stores the resulting path. Pass null to clear the existing image. Allowed types: png, jpeg, gif, webp. Max 10MB.",
    },
  },
  required: ["quiz_id", "image_url"],
} as const

const SET_QUESTION_TIMING_SCHEMA = {
  type: "object",
  properties: {
    quiz_id: {
      type: "integer",
      description: "The quiz ID whose questions to update.",
    },
    time_for_question: {
      type: ["integer", "null"],
      description:
        "New seconds-to-answer for each targeted question (5-300). Pass null or omit to leave this field unchanged. " +
        "At least one of time_for_question / time_for_answer must be provided.",
      minimum: 5,
      maximum: 300,
    },
    time_for_answer: {
      type: ["integer", "null"],
      description:
        "New seconds-to-display the answer/explanation after answering (3-60). Pass null or omit to leave this field unchanged.",
      minimum: 3,
      maximum: 60,
    },
    question_ids: {
      type: "array",
      description:
        "Optional. Restrict the update to these specific question IDs (must belong to the quiz). " +
        "If omitted, applies to ALL questions in the quiz.",
      items: { type: "integer" },
    },
  },
  required: ["quiz_id"],
} as const

const SET_QUESTION_IMAGES_SCHEMA = {
  type: "object",
  properties: {
    quiz_id: {
      type: "integer",
      description: "The quiz ID whose questions should be updated.",
    },
    image_url: {
      type: ["string", "null"],
      description:
        "Public http(s) URL of the image to attach to questions, or null to clear existing question images. " +
        "When a URL is given, the server downloads it ONCE and assigns the same S3 path to every matching question. " +
        "Allowed types: png, jpeg, gif, webp. Max 10MB. " +
        "When null, only_if_empty is ignored — the operation clears attachments on every targeted question that currently has one.",
    },
    only_if_empty: {
      type: "boolean",
      description:
        "If true (default), only update questions that don't already have an attachment. If false, overwrite existing attachments too. " +
        "Ignored when image_url is null (clear mode).",
      default: true,
    },
    question_ids: {
      type: "array",
      description:
        "Optional. Restrict the update to these specific question IDs (must belong to the quiz). If omitted, applies to all matching questions in the quiz.",
      items: { type: "integer" },
    },
  },
  required: ["quiz_id", "image_url"],
} as const

const LIBRARY_CATEGORIES =
  "kids-family, language-learning, holidays-occasions, geography, science, movies-tv, music, sports, history, business, technology, general-knowledge"

export const TOOLS: Tool[] = [
  {
    name: "translate_quizzes",
    description:
      "Translate one or more quizzes (title, description, questions, answer options, explanations) into other languages, " +
      "so players see them in their own language. Costs AI credits from the quiz owner: 1 credit per 100 words per language. " +
      "Needs the owner to be on the Pro or Business plan; the plan is checked live on every call, so if the result says to upgrade, " +
      "tell the user and give them the link. Call first with confirm=false to get the cost, then confirm=true once the user agrees. " +
      "Translation runs in the background: use get_translation_status to follow it.",
    inputSchema: TRANSLATE_QUIZZES_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Translate quizzes", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "get_translation_status",
    description: "Which languages each quiz is translated into, which are out of date or need review, and any translation still running.",
    inputSchema: TRANSLATION_STATUS_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Translation status", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_my_plan",
    description:
      "The user's current PlayQuizNow plan, read live (it changes when they upgrade or downgrade), what it allows through AI " +
      "assistants (the Free plan has a daily limit on changes; paid plans have none), how much of today's allowance is left, " +
      "and whether quiz translation is available. Use it when a request was refused for a plan or limit reason.",
    inputSchema: GET_MY_PLAN_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "My plan and limits", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_video_questions",
    description:
      "Write quiz questions from a public YouTube video. PlayQuizNow's AI watches the video and returns questions " +
      "ready to pass to create_quiz, with the video's title and channel. Then call create_quiz with those questions " +
      "and video_url set to the same link. Check that the channel is a reputable source before using it. " +
      "Limited to 20 calls a day per account. If this is not switched on, write the questions yourself and still pass video_url.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "YouTube video link" },
        count: { type: "integer", minimum: 1, maximum: 20, description: "Number of questions. Default 8." },
      },
      required: ["url"],
    } as unknown as Tool["inputSchema"],
    annotations: { title: "Write questions from a video", readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "search_question_library",
    description:
      "Search PlayQuizNow's library of ready-made questions from official free quizzes, by words and category. " +
      "Results list the options but never mark the right answer. Difficulty is easy, medium or hard once enough " +
      "people have answered, otherwise null. To use questions, pass their ids to get_library_questions.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Words to find in the question text" },
        category: { type: "string", description: `Category slug. One of: ${LIBRARY_CATEGORIES}` },
        page: { type: "integer", minimum: 1, description: "Page of results. Default 1." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Results per page. Default 20." },
      },
    } as unknown as Tool["inputSchema"],
    annotations: { title: "Search question library", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_library_questions",
    description:
      "Get complete library questions, including right answers, in the format create_quiz and update_quiz accept. " +
      "These are copies, so editing them never changes the original. If a question has image_url, create the quiz " +
      "first, then pass that link to set_question_images. Up to 50 ids a call, limited to 60 calls an hour.",
    inputSchema: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          items: { type: "integer" },
          minItems: 1,
          maxItems: 50,
          description: "Question ids from search_question_library",
        },
      },
      required: ["ids"],
    } as unknown as Tool["inputSchema"],
    annotations: { title: "Get library questions", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "create_quiz",
    description:
      "Create a new quiz on PlayQuizNow. Provide a title and one or more question sets, each containing questions with answer options. " +
      "For multiple-choice questions (mcq_text), mark at least one answer as correct. Use plain text for question/answer text (not HTML). " +
      "The correct answer's display position is randomized automatically — you don't need to shuffle the answers array yourself. " +
      `Returns the quiz join code and URL. Limits: max ${MAX_TOTAL_QUESTIONS} questions total, max ${MAX_QUESTION_SETS} question sets.`,
    inputSchema: CREATE_QUIZ_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Create quiz", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_my_quizzes",
    description: "List all quizzes created by the authenticated user on PlayQuizNow.",
    inputSchema: LIST_QUIZZES_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "List my quizzes", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_quiz",
    description: "Get full details of a quiz by its join code, including all questions and answers.",
    inputSchema: GET_QUIZ_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Get quiz details", readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "delete_quiz",
    description: "Delete a quiz by its ID. Only the quiz owner can delete it.",
    inputSchema: DELETE_QUIZ_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Delete quiz", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: "update_quiz",
    description: UPDATE_QUIZ_DESCRIPTION,
    inputSchema: UPDATE_QUIZ_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Update quiz", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "shuffle_quiz_answers",
    description:
      "Randomize the display position of answers for every multiple-choice question in a quiz, in-place. " +
      "Use this to fix legacy quizzes where the correct answer always appears first (e.g. position A). " +
      "Answer IDs are preserved, so existing play history (UserQuizResult rows) stays valid — only the rendered order changes. " +
      "Quiz-level join codes and metadata are untouched. Only the quiz owner can run this.",
    inputSchema: SHUFFLE_QUIZ_ANSWERS_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Shuffle answer order", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "set_quiz_image",
    description:
      "Set (or clear) the quiz banner image by URL. The server downloads the image from `image_url`, validates that it's a real image (png/jpeg/gif/webp, ≤10MB) from a public host, uploads it to S3, and saves the resulting path on the quiz. " +
      "Pass image_url=null to clear an existing image. Only the quiz owner can run this.",
    inputSchema: SET_QUIZ_IMAGE_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Set quiz cover image", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "set_question_timing",
    description:
      "Bulk-update the timing fields on a quiz's questions: time_for_question (seconds to answer, 5-300) and/or time_for_answer (seconds to display the explanation, 3-60). " +
      "At least one of the two timing fields must be provided; the other is left unchanged. " +
      "Use question_ids to restrict to specific questions, or omit to apply to ALL questions in the quiz. " +
      "Only the quiz owner can run this. Returns questions_updated and the list of fields that were changed.",
    inputSchema: SET_QUESTION_TIMING_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Set question timing", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "set_question_images",
    description:
      "Apply one image to many questions in a quiz at once, OR clear existing question images. " +
      "Pass image_url=<URL> to set: server downloads the image ONCE, uploads it to S3, then assigns that path to every matching question. " +
      "By default (only_if_empty=true), questions that already have an attachment are skipped. Pass only_if_empty=false to overwrite. " +
      "Pass image_url=null to clear: every targeted question with an existing attachment has its attachment cleared (only_if_empty is ignored in this mode). " +
      "Use question_ids to restrict the update to specific questions. Only the quiz owner can run this.",
    inputSchema: SET_QUESTION_IMAGES_SCHEMA as unknown as Tool["inputSchema"],
    annotations: { title: "Set question images", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
]

function validateQuizData(args: Record<string, any>): string | null {
  const questionSets: any[] = args.question_sets ?? []
  if (questionSets.length === 0) {
    return "At least one question set is required."
  }
  if (questionSets.length > MAX_QUESTION_SETS) {
    return `Maximum ${MAX_QUESTION_SETS} question sets allowed.`
  }

  let totalQuestions = 0
  for (let qsIdx = 0; qsIdx < questionSets.length; qsIdx++) {
    const qs = questionSets[qsIdx]
    const questions: any[] = qs.questions ?? []
    if (questions.length === 0) {
      return `Question set ${qsIdx + 1} ('${qs.title ?? ""}') has no questions.`
    }
    if (questions.length > MAX_QUESTIONS_PER_SET) {
      return `Question set ${qsIdx + 1} has ${questions.length} questions (max ${MAX_QUESTIONS_PER_SET}).`
    }
    totalQuestions += questions.length

    for (let qIdx = 0; qIdx < questions.length; qIdx++) {
      const q = questions[qIdx]
      const qType = q.question_type ?? "mcq_text"
      const answers: any[] = q.answers ?? []
      if (answers.length === 0) {
        return `Question ${qIdx + 1} in set ${qsIdx + 1} has no answers.`
      }
      if (answers.length > MAX_ANSWERS_PER_QUESTION) {
        return `Question ${qIdx + 1} in set ${qsIdx + 1} has ${answers.length} answers (max ${MAX_ANSWERS_PER_QUESTION}).`
      }
      if (qType === "mcq_text") {
        const hasCorrect = answers.some((a) => a.is_correct === true)
        if (!hasCorrect) {
          return `Question ${qIdx + 1} in set ${qsIdx + 1} is multiple-choice but has no correct answer. Mark at least one answer as is_correct=true.`
        }
      }
    }
  }

  if (totalQuestions > MAX_TOTAL_QUESTIONS) {
    return `Total questions (${totalQuestions}) exceeds maximum of ${MAX_TOTAL_QUESTIONS}.`
  }
  return null
}

// Fisher-Yates in-place shuffle. Used so the correct answer for an mcq_text
// question lands at a random position instead of always position 0 (which is
// the natural authoring bias when a tool/LLM lists the correct answer first).
// Position 0 gets serialized to the first/lowest answer ID server-side, which
// then becomes "option A" on the rendered quiz — making the quiz trivial.
function shuffleInPlace<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

function transformQuestionSets(questionSets: any[]): any[] {
  return questionSets.map((qs) => ({
    title: qs.title,
    description: qs.description ?? "",
    passage: qs.passage ?? "",
    questions: (qs.questions ?? []).map((q: any) => {
      const qType = q.question_type ?? "mcq_text"
      const rawAnswers = (q.answers ?? []).map((a: any) => ({
        text: a.text,
        is_correct: a.is_correct ?? false,
        attachment: null,
      }))
      // Only randomize for mcq_text. Polls have no "correct" answer to hide,
      // and text_answer questions use a single-row expected-answer convention
      // where reordering would be meaningless.
      const answers = qType === "mcq_text" && rawAnswers.length > 1
        ? shuffleInPlace([...rawAnswers])
        : rawAnswers
      return {
        text: q.text,
        question_type: qType,
        positive_points: q.positive_points ?? 1,
        negative_points: q.negative_points ?? 0,
        time_for_question: q.time_for_question ?? 30,
        time_for_answer: q.time_for_answer ?? 10,
        correct_answer_explanation: q.correct_answer_explanation ?? "",
        attachment: null,
        // A clip of the quiz video that plays before this question (both or neither).
        ...(typeof q.video_start === "number" && typeof q.video_end === "number" && q.video_end > q.video_start
          ? { video_start: q.video_start, video_end: q.video_end }
          : {}),
        answer: answers,
      }
    }),
  }))
}

type TextContent = { type: "text"; text: string }

async function handleCreateQuiz(client: PlayQuizNowClient, args: Record<string, any>): Promise<TextContent[]> {
  const error = validateQuizData(args)
  if (error) {
    return [{ type: "text", text: `Validation error: ${error}` }]
  }

  const questionSets = transformQuestionSets(args.question_sets)

  const data: Record<string, any> = {
    title: args.title,
    description: args.description ?? "",
    quiz_mode: args.quiz_mode ?? "single_player",
    access_type: args.access_type ?? "public",
    negative_marking: args.negative_marking ?? false,
    auto_start_quiz: args.auto_start_quiz ?? false,
    questionset: questionSets,
  }

  for (const field of ["start_datetime", "end_datetime", "marketing_text", "marketing_link", "max_plays_per_participant", "category", "age_group", "price"]) {
    if (args[field] != null) data[field] = args[field]
  }
  if (typeof args.kid_safe === "boolean") data.kid_safe = args.kid_safe
  if (typeof args.theme === "string") data.theme = args.theme
  if (typeof args.leaderboard_mode === "string") data.leaderboard_mode = args.leaderboard_mode
  if (typeof args.video_url === "string") data.video_url = args.video_url
  if (Array.isArray(args.embed_domains)) data.embed_domains = args.embed_domains
  if (typeof args.is_listed === "boolean") data.is_listed = args.is_listed
  if (Array.isArray(args.tags) && args.tags.length > 0) data.tags = args.tags

  const result = await client.createQuiz(data)

  if (result.status) {
    const quizData = (result.data ?? {}) as Record<string, any>
    const joinCode = quizData.join_code ?? "unknown"
    const title = quizData.title ?? args.title
    const totalQuestions = (args.question_sets as any[]).reduce(
      (sum, qs) => sum + (qs.questions?.length ?? 0),
      0,
    )

    const quizMode = args.quiz_mode ?? "single_player"
    const playPath = quizMode === "multi_player" ? "play-multiplayer" : "play-quiz"

    const lines = [
      "Quiz created successfully!\n",
      `- **Title:** ${title}`,
      `- **Join Code:** ${joinCode}`,
      `- **Questions:** ${totalQuestions}`,
      `- **Mode:** ${quizMode}`,
      `- **Access:** ${args.access_type ?? "public"}`,
    ]
    if (args.negative_marking) lines.push("- **Negative Marking:** enabled")
    lines.push(`\nPlayers can join at: https://playquiznow.com/${playPath}/${joinCode}`)

    return [{ type: "text", text: lines.join("\n") }]
  }

  let errors: unknown = result.errors ?? "Unknown error"
  if (errors && typeof errors === "object") {
    errors = JSON.stringify(errors, null, 2)
  }
  return [{ type: "text", text: `Failed to create quiz: ${errors}` }]
}

async function handleListMyQuizzes(client: PlayQuizNowClient, args: Record<string, any> = {}): Promise<TextContent[]> {
  const params: Record<string, string | number> = {}
  for (const field of ["q", "category", "page", "limit"]) {
    if (args[field] != null && args[field] !== "") params[field] = args[field]
  }
  const result = await client.listMyQuizzes(params)
  if (result && !Array.isArray(result) && (result as Record<string, any>).status === false) {
    return [{ type: "text", text: refusalText("Could not list quizzes", result as Record<string, any>) }]
  }

  let quizzes: any[] = []
  let meta: Record<string, any> | null = null
  if (Array.isArray(result)) {
    quizzes = result
  } else if (result && typeof result === "object") {
    const r = result as Record<string, any>
    quizzes = (r.results ?? r.data ?? []) as any[]
    if (r.meta && typeof r.meta === "object") meta = r.meta
  }

  if (quizzes.length === 0) {
    return [{ type: "text", text: "No quizzes found." }]
  }

  const header = meta
    ? `Showing ${quizzes.length} of ${meta.total} quiz(es) (page ${meta.page}):\n`
    : `Found ${quizzes.length} quiz(es):\n`
  const lines = [header]
  for (const q of quizzes) {
    const title = q.title ?? "Untitled"
    const joinCode = q.join_code ?? "—"
    const mode = q.quiz_mode ?? "—"
    const quizId = q.id ?? "—"
    const cat = q.category?.slug ? `, Category: ${q.category.slug}` : ""
    lines.push(`- **${title}** (ID: ${quizId}, Code: ${joinCode}, Mode: ${mode}${cat})`)
  }
  if (meta?.has_next) lines.push(`\nMore pages available — pass page: ${(meta.page ?? 1) + 1}.`)
  return [{ type: "text", text: lines.join("\n") }]
}

async function handleGetQuiz(client: PlayQuizNowClient, args: Record<string, any>): Promise<TextContent[]> {
  const joinCode = String(args.join_code)
  const result = await client.getQuiz(joinCode)
  if (result && !Array.isArray(result) && (result as Record<string, any>).status === false && (result as Record<string, any>).code) {
    return [{ type: "text", text: refusalText("Could not read the quiz", result as Record<string, any>) }]
  }

  let quiz: unknown
  if (Array.isArray(result) && result.length > 0) {
    quiz = result[0]
  } else if (result && typeof result === "object") {
    quiz = result
  } else {
    return [{ type: "text", text: `No quiz found with code '${joinCode}'.` }]
  }

  const text = JSON.stringify(quiz, null, 2)
  return [{ type: "text", text: `Quiz details for ${joinCode}:\n\n\`\`\`json\n${text}\n\`\`\`` }]
}

function formatDrfFieldErrors(errors: unknown): string {
  if (typeof errors === "string") return errors
  if (errors && typeof errors === "object") {
    const obj = errors as Record<string, unknown>
    const parts: string[] = []
    for (const [field, msg] of Object.entries(obj)) {
      if (Array.isArray(msg)) {
        parts.push(`${field}: ${msg.join(" ")}`)
      } else if (typeof msg === "string") {
        parts.push(`${field}: ${msg}`)
      } else {
        parts.push(`${field}: ${JSON.stringify(msg)}`)
      }
    }
    if (parts.length > 0) return parts.join("; ")
    return JSON.stringify(errors)
  }
  return String(errors ?? "Unknown error")
}

async function handleUpdateQuiz(client: PlayQuizNowClient, args: Record<string, any>): Promise<TextContent[]> {
  const { quiz_id: quizId, ...rest } = args
  if (typeof quizId !== "number" && typeof quizId !== "string") {
    return [{ type: "text", text: "Validation error: quiz_id is required." }]
  }

  // Build the payload: only include keys the caller actually supplied. For
  // nullable fields, explicit null is preserved (means "clear this field").
  // For non-nullable fields, undefined drops them; explicit null is forwarded
  // and rejected server-side with a clear message.
  const payload: Record<string, any> = {}
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue
    payload[key] = value
  }

  const editableSubmitted = Object.keys(payload).filter((k) =>
    (UPDATE_QUIZ_EDITABLE_FIELDS as readonly string[]).includes(k),
  )
  const otherSubmitted = Object.keys(payload).filter(
    (k) => !(UPDATE_QUIZ_EDITABLE_FIELDS as readonly string[]).includes(k),
  )

  // Reject question-set keys client-side too so the error is consistent
  // regardless of which transport reaches the server.
  for (const k of otherSubmitted) {
    if (["question_sets", "questionset", "questions", "answers", "answer"].includes(k)) {
      return [
        {
          type: "text",
          text:
            `Validation error: ${k}: Question sets cannot be edited through update_quiz. ` +
            `This tool only updates quiz metadata.`,
        },
      ]
    }
  }

  if (editableSubmitted.length === 0 && otherSubmitted.length === 0) {
    return [
      {
        type: "text",
        text: "Validation error: No editable fields supplied. Provide at least one field to update.",
      },
    ]
  }

  const result = await client.updateQuiz(Number(quizId), payload)

  if (result.status) {
    const r = result as Record<string, any>
    const updatedFields = Array.isArray(r.updated_fields) ? (r.updated_fields as string[]) : []
    const lines = [
      `Quiz ${r.quiz_id} updated successfully.\n`,
      `- **Title:** ${r.title}`,
      `- **Join Code:** ${r.join_code}`,
      `- **URL:** ${r.url}`,
      `- **Mode:** ${r.mode ?? "—"}`,
      `- **Access:** ${r.access ?? "—"}`,
      `- **Fields changed:** ${updatedFields.length === 0 ? "(none — values matched stored)" : updatedFields.join(", ")}`,
    ]
    return [{ type: "text", text: lines.join("\n") }]
  }

  return [{ type: "text", text: `Failed to update quiz: ${formatDrfFieldErrors(result.errors)}` }]
}

async function handleShuffleQuizAnswers(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  const quizId = Number(args.quiz_id)
  if (!Number.isFinite(quizId) || quizId <= 0) {
    return [{ type: "text", text: "Validation error: quiz_id must be a positive integer." }]
  }
  const result = await client.shuffleQuizAnswers(quizId)
  if (result.status) {
    const r = result as Record<string, any>
    const lines = [
      `Quiz ${r.quiz_id} (${r.join_code}) — answer positions shuffled.`,
      `- **Questions shuffled:** ${r.questions_shuffled ?? 0}`,
      `- **Answers repositioned:** ${r.answers_repositioned ?? 0}`,
    ]
    return [{ type: "text", text: lines.join("\n") }]
  }
  return [{ type: "text", text: `Failed to shuffle answers: ${formatDrfFieldErrors(result.errors)}` }]
}

async function handleGetVideoQuestions(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  if (typeof args.url !== "string" || !args.url.trim()) {
    return [{ type: "text", text: "Validation error: url must be a YouTube link." }]
  }
  const result = await client.getVideoQuestions(args.url.trim(), args.count)
  return [{ type: "text", text: JSON.stringify(result.data ?? result, null, 2) }]
}

async function handleSearchQuestionLibrary(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  const params: Record<string, string | number> = {}
  for (const key of ["q", "category", "page", "limit"]) {
    if (args[key] !== undefined && args[key] !== "") params[key] = args[key]
  }
  const result = await client.searchQuestionLibrary(params)
  if (!result.status) return [{ type: "text", text: JSON.stringify(result, null, 2) }]
  const { data, meta } = result as Record<string, any>
  return [{ type: "text", text: JSON.stringify({ total: meta?.total, page: meta?.page, has_next: meta?.has_next, questions: data }, null, 2) }]
}

async function handleGetLibraryQuestions(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  const ids = args.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || !ids.every((id) => Number.isInteger(id))) {
    return [{ type: "text", text: "Validation error: ids must be a list of 1 to 50 question ids." }]
  }
  const result = await client.getLibraryQuestions(ids)
  if (!result.status) return [{ type: "text", text: JSON.stringify(result, null, 2) }]
  const questions = ((result as Record<string, any>).data ?? []).map((question: Record<string, any>) => ({
    text: question.text,
    question_type: question.question_type,
    answers: (question.answer ?? []).map((answer: Record<string, any>) => ({
      text: answer.text,
      is_correct: answer.is_correct,
    })),
    positive_points: Number(question.positive_points),
    negative_points: Number(question.negative_points),
    time_for_question: question.time_for_question,
    time_for_answer: question.time_for_answer,
    correct_answer_explanation: question.correct_answer_explanation || undefined,
    image_url: question.attachment || undefined,
  }))
  return [{ type: "text", text: JSON.stringify(questions, null, 2) }]
}

async function handleSetQuizImage(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  const quizId = Number(args.quiz_id)
  if (!Number.isFinite(quizId) || quizId <= 0) {
    return [{ type: "text", text: "Validation error: quiz_id must be a positive integer." }]
  }
  const imageUrl = args.image_url
  if (imageUrl !== null && typeof imageUrl !== "string") {
    return [
      {
        type: "text",
        text: "Validation error: image_url must be a string URL or null (to clear).",
      },
    ]
  }
  const result = await client.setQuizImage(quizId, imageUrl)
  if (result.status) {
    const r = result as Record<string, any>
    const lines = [
      `Quiz ${r.quiz_id} — image ${imageUrl ? "updated" : "cleared"}.`,
      `- **Image:** ${r.image ?? "(none)"}`,
    ]
    return [{ type: "text", text: lines.join("\n") }]
  }
  return [{ type: "text", text: `Failed to set quiz image: ${formatDrfFieldErrors(result.errors)}` }]
}

async function handleSetQuestionTiming(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  const quizId = Number(args.quiz_id)
  if (!Number.isFinite(quizId) || quizId <= 0) {
    return [{ type: "text", text: "Validation error: quiz_id must be a positive integer." }]
  }

  // Treat null and undefined as "not provided" — same semantics as omission.
  const tfqRaw = args.time_for_question
  const tfaRaw = args.time_for_answer
  const tfqProvided = tfqRaw !== undefined && tfqRaw !== null
  const tfaProvided = tfaRaw !== undefined && tfaRaw !== null

  if (!tfqProvided && !tfaProvided) {
    return [
      {
        type: "text",
        text:
          "Validation error: at least one of time_for_question or time_for_answer must be provided.",
      },
    ]
  }

  const body: { time_for_question?: number; time_for_answer?: number; question_ids?: number[] } = {}

  if (tfqProvided) {
    if (!Number.isInteger(tfqRaw) || tfqRaw < 5 || tfqRaw > 300) {
      return [
        {
          type: "text",
          text: "Validation error: time_for_question must be an integer between 5 and 300.",
        },
      ]
    }
    body.time_for_question = tfqRaw
  }
  if (tfaProvided) {
    if (!Number.isInteger(tfaRaw) || tfaRaw < 3 || tfaRaw > 60) {
      return [
        {
          type: "text",
          text: "Validation error: time_for_answer must be an integer between 3 and 60.",
        },
      ]
    }
    body.time_for_answer = tfaRaw
  }

  if (Array.isArray(args.question_ids)) {
    const ids: number[] = []
    for (const id of args.question_ids) {
      const n = Number(id)
      if (!Number.isInteger(n) || n <= 0) {
        return [{ type: "text", text: "Validation error: question_ids must be positive integers." }]
      }
      ids.push(n)
    }
    body.question_ids = ids
  }

  const result = await client.setQuestionTiming(quizId, body)
  if (result.status) {
    const r = result as Record<string, any>
    const fields = Array.isArray(r.fields_changed) ? (r.fields_changed as string[]) : []
    const lines = [
      `Quiz ${r.quiz_id} (${r.join_code ?? "—"}) — question timing updated.`,
      `- **Questions updated:** ${r.questions_updated ?? 0}`,
      `- **Fields changed:** ${fields.length === 0 ? "(none)" : fields.join(", ")}`,
    ]
    return [{ type: "text", text: lines.join("\n") }]
  }
  return [
    { type: "text", text: `Failed to set question timing: ${formatDrfFieldErrors(result.errors)}` },
  ]
}

async function handleSetQuestionImages(
  client: PlayQuizNowClient,
  args: Record<string, any>,
): Promise<TextContent[]> {
  const quizId = Number(args.quiz_id)
  if (!Number.isFinite(quizId) || quizId <= 0) {
    return [{ type: "text", text: "Validation error: quiz_id must be a positive integer." }]
  }
  if (!("image_url" in args)) {
    return [{ type: "text", text: "Validation error: image_url is required (use null to clear)." }]
  }
  const imageUrl = args.image_url
  if (imageUrl !== null && typeof imageUrl !== "string") {
    return [
      {
        type: "text",
        text: "Validation error: image_url must be a string URL or null (to clear).",
      },
    ]
  }
  const body: { image_url: string | null; only_if_empty?: boolean; question_ids?: number[] } = {
    image_url: imageUrl,
  }
  if (typeof args.only_if_empty === "boolean") body.only_if_empty = args.only_if_empty
  if (Array.isArray(args.question_ids)) {
    const ids: number[] = []
    for (const id of args.question_ids) {
      const n = Number(id)
      if (!Number.isInteger(n) || n <= 0) {
        return [{ type: "text", text: "Validation error: question_ids must be positive integers." }]
      }
      ids.push(n)
    }
    body.question_ids = ids
  }

  const result = await client.setQuestionImages(quizId, body)
  if (result.status) {
    const r = result as Record<string, any>
    const action = imageUrl === null ? "cleared" : "updated"
    const lines = [
      `Quiz ${r.quiz_id} (${r.join_code ?? "—"}) — question images ${action}.`,
      `- **Questions ${action}:** ${r.questions_updated ?? 0}`,
      `- **Image:** ${r.image ?? "(none)"}`,
    ]
    if (imageUrl !== null && r.skipped_existing) {
      lines.push(`- **Skipped questions with existing attachments:** yes`)
    }
    return [{ type: "text", text: lines.join("\n") }]
  }
  return [
    { type: "text", text: `Failed to set question images: ${formatDrfFieldErrors(result.errors)}` },
  ]
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", ar: "Arabic", bn: "Bangla", bs: "Bosnian", de: "German", es: "Spanish", fil: "Filipino", fr: "French",
  hi: "Hindi", id: "Indonesian", it: "Italian", ja: "Japanese", km: "Khmer", ml: "Malayalam", ms: "Malay", nl: "Dutch",
  pl: "Polish", sl: "Slovenian", ta: "Tamil", vi: "Vietnamese", zh: "Chinese",
}
const languageName = (code: string) => LANGUAGE_NAMES[code] ?? code

/** A refusal in words the assistant can pass on: the server's reason, plus the upgrade link when there is one. */
function refusalText(prefix: string, result: Record<string, any>): string {
  const lines = [`${prefix}: ${formatDrfFieldErrors(result.errors)}`]
  if (result.code === "no_credits" && result.needed != null) {
    lines.push(`Needed ${result.needed} credits, ${result.available ?? 0} available. More credits: https://playquiznow.com/pricing`)
  } else if (result.upgrade_url && !String(result.errors ?? "").includes(result.upgrade_url)) {
    lines.push(`Upgrade: ${result.upgrade_url}`)
  }
  return lines.join("\n")
}

function positiveIds(raw: unknown): number[] {
  return (Array.isArray(raw) ? raw : []).map(Number).filter((n) => Number.isInteger(n) && n > 0)
}

async function handleTranslateQuizzes(client: PlayQuizNowClient, args: Record<string, any>): Promise<TextContent[]> {
  const quizIds = positiveIds(args.quiz_ids)
  const languages = (Array.isArray(args.languages) ? args.languages : []).map(String)
  if (!quizIds.length || !languages.length) {
    return [{ type: "text", text: "Validation error: give quiz_ids and languages." }]
  }
  const confirm = args.confirm === true
  const mode = ["update", "missing", "retranslate"].includes(args.mode) ? args.mode : "update"
  const result = (await client.translateQuizzes({ quiz_ids: quizIds, languages, mode }, confirm)) as Record<string, any>
  if (!result.status && !Array.isArray(result.quizzes)) {
    return [{ type: "text", text: refusalText(confirm ? "Translation not started" : "Could not price the translation", result) }]
  }
  const lines: string[] = []
  for (const q of result.quizzes ?? []) {
    if (!q.ok) {
      lines.push(`- Quiz ${q.quiz_id}${q.title ? ` "${q.title}"` : ""}: skipped. ${q.error ?? q.code}`)
      continue
    }
    const langs = (q.languages ?? []).filter((l: any) => l.fields > 0)
    const detail = langs.length
      ? langs.map((l: any) => `${languageName(l.language)} ${l.credits}`).join(", ")
      : "already translated, nothing to do"
    const queued = confirm && q.queued ? ` Started: ${q.queued.map(languageName).join(", ") || "none"}.` : ""
    const busy = confirm && q.busy?.length ? ` Already running: ${q.busy.map(languageName).join(", ")}.` : ""
    lines.push(`- Quiz ${q.quiz_id} "${q.title}" (${q.join_code}, written in ${languageName(q.source_language)}): ${q.credits} credits [${detail}].${queued}${busy}`)
  }
  const total = `Total: ${result.total_credits} credits` + (result.available != null ? `, ${result.available} available.` : ".")
  if (!confirm) {
    const ask = result.enough
      ? "Nothing has started. Ask the user to confirm, then call again with confirm=true."
      : `Not enough credits for this batch (needs ${result.needed}, has ${result.available}). Fewer quizzes or languages, or more credits at https://playquiznow.com/pricing`
    return [{ type: "text", text: ["Translation cost (preview):", ...lines, total, ask].join("\n") }]
  }
  if (result.status === false) {
    return [{ type: "text", text: [refusalText("Translation not started", result), ...lines].join("\n") }]
  }
  return [{
    type: "text",
    text: ["Translation started in the background:", ...lines, total, "Check progress with get_translation_status in a minute or two."].join("\n"),
  }]
}

async function handleGetTranslationStatus(client: PlayQuizNowClient, args: Record<string, any>): Promise<TextContent[]> {
  const quizIds = positiveIds(args.quiz_ids)
  if (!quizIds.length) return [{ type: "text", text: "Validation error: give quiz_ids." }]
  const result = (await client.translationStatus(quizIds)) as Record<string, any>
  if (!result.status) return [{ type: "text", text: refusalText("Could not read translation status", result) }]
  const label: Record<string, string> = { ready: "translated", partial: "partly translated", out_of_date: "out of date", review: "needs review" }
  const lines = (result.quizzes ?? []).map((q: any) => {
    if (!q.ok) return `- Quiz ${q.quiz_id}: ${q.error ?? q.code}`
    const done = Object.entries(q.languages ?? {}).map(([code, s]) => `${languageName(code)} (${label[s as string] ?? s})`)
    const running = Object.entries(q.job ?? {}).filter(([, s]) => s === "queued" || s === "running").map(([code]) => languageName(code))
    const failed = Object.entries(q.job ?? {}).filter(([, s]) => s === "failed").map(([code]) => languageName(code))
    return `- Quiz ${q.quiz_id} "${q.title}": ${done.length ? done.join(", ") : "no translations yet"}` +
      (running.length ? `. Still running: ${running.join(", ")}` : "") +
      (failed.length ? `. Failed (nothing charged): ${failed.join(", ")}` : "")
  })
  return [{ type: "text", text: lines.join("\n") }]
}

async function handleGetMyPlan(client: PlayQuizNowClient): Promise<TextContent[]> {
  const r = (await client.connectorStatus()) as Record<string, any>
  if (!r.status) return [{ type: "text", text: refusalText("Could not read the plan", r) }]
  const lines = [`Plan: ${r.plan} (as of now; it follows upgrades and downgrades straight away).`]
  if (r.capped) {
    lines.push(`Free plan through AI assistants: ${r.actions_left_today} of ${r.actions_per_day} changes left today (resets ${r.resets_at}). Reading and listing are not limited this way.`)
    lines.push(`Any paid plan removes the limit: ${r.upgrade_url}`)
  } else {
    lines.push("No daily limit through AI assistants on this plan.")
  }
  lines.push(r.features?.translate ? "Quiz translation: available." : `Quiz translation: needs the Pro or Business plan (${r.upgrade_url}).`)
  return [{ type: "text", text: lines.join("\n") }]
}

async function handleDeleteQuiz(client: PlayQuizNowClient, args: Record<string, any>): Promise<TextContent[]> {
  const quizId = Number(args.quiz_id)
  const result = await client.deleteQuiz(quizId)

  if (result.status) {
    return [{ type: "text", text: `Quiz ${quizId} deleted successfully.` }]
  }
  const errors = result.errors ?? "Unknown error"
  return [{ type: "text", text: `Failed to delete quiz: ${typeof errors === "object" ? JSON.stringify(errors) : errors}` }]
}

/** Observability hook: called after every tool call (hosted server logs these). */
export interface ToolCallInfo {
  tool: string
  ms: number
  ok: boolean
  error?: string
}

/** Runs one account tool. A failure comes back as a text result, never as an exception. */
export async function callQuizTool(
  client: PlayQuizNowClient,
  name: string,
  args: Record<string, any>,
  onToolCall?: (info: ToolCallInfo) => void,
): Promise<{ content: any }> {
    const startedAt = Date.now()

    const run = async (): Promise<{ content: any }> => {
      switch (name) {
        case "get_video_questions":
          return { content: await handleGetVideoQuestions(client, args as Record<string, any>) }
        case "search_question_library":
          return { content: await handleSearchQuestionLibrary(client, args) }
        case "get_library_questions":
          return { content: await handleGetLibraryQuestions(client, args) }
        case "create_quiz":
          return { content: await handleCreateQuiz(client, args) }
        case "list_my_quizzes":
          return { content: await handleListMyQuizzes(client, args) }
        case "get_quiz":
          return { content: await handleGetQuiz(client, args) }
        case "delete_quiz":
          return { content: await handleDeleteQuiz(client, args) }
        case "update_quiz":
          return { content: await handleUpdateQuiz(client, args) }
        case "shuffle_quiz_answers":
          return { content: await handleShuffleQuizAnswers(client, args) }
        case "set_quiz_image":
          return { content: await handleSetQuizImage(client, args) }
        case "set_question_images":
          return { content: await handleSetQuestionImages(client, args) }
        case "set_question_timing":
          return { content: await handleSetQuestionTiming(client, args) }
        case "translate_quizzes":
          return { content: await handleTranslateQuizzes(client, args) }
        case "get_translation_status":
          return { content: await handleGetTranslationStatus(client, args) }
        case "get_my_plan":
          return { content: await handleGetMyPlan(client) }
        default:
          return { content: [{ type: "text", text: `Unknown tool: ${name}` }] }
      }
    }

    try {
      const result = await run()
      onToolCall?.({ tool: name, ms: Date.now() - startedAt, ok: true })
      return result
    } catch (e: any) {
      const errorType = e?.constructor?.name ?? "Error"
      const message = e?.message ?? String(e)
      onToolCall?.({ tool: name, ms: Date.now() - startedAt, ok: false, error: message })
      return { content: [{ type: "text", text: `Error (${errorType}): ${message}` }] }
    }
}

export function registerQuizTools(
  server: Server,
  client: PlayQuizNowClient,
  onToolCall?: (info: ToolCallInfo) => void,
): void {
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))

  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    callQuizTool(client, request.params.name, (request.params.arguments ?? {}) as Record<string, any>, onToolCall),
  )
}
