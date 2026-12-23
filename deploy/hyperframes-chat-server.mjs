import http from "node:http";
import { createWriteStream, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const port = Number(process.env.HYPERFRAMES_CHAT_PORT || 4174);
const allowedOrigin = process.env.HYPERFRAMES_CHAT_ORIGIN || "https://37.60.240.177";
const primaryKey = process.env.GROQ_API_KEY;
const fallbackKey = process.env.GROQ_FALLBACK_API_KEY;
const fallbackModel = process.env.GROQ_FALLBACK_MODEL || "openai/gpt-oss-120b";
const fallbackVisionModel = process.env.GROQ_FALLBACK_VISION_MODEL || "qwen/qwen3.8-27b";
const geminiKey = process.env.GEMINI_API_KEY;
const geminiModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const systemPromptPath =
  process.env.HYPERFRAMES_CHAT_SYSTEM_PROMPT ||
  new URL("../packages/studio/prompts/chat-system-prompt.md", import.meta.url);
const systemPrompt = readFileSync(systemPromptPath, "utf8").trim();
const MAX_BODY_BYTES = 3_200_000;
const MAX_IMAGE_BASE64_BYTES = 2_000_000;
const MAX_SOURCE_BYTES = 520 * 1024 * 1024;
const execFileAsync = promisify(execFile);
const MAX_ACTIVE_SOURCE_JOBS = Number(process.env.HYPERFRAMES_CHAT_MAX_SOURCE_JOBS || 1);
const SOURCE_UPLOAD_TIMEOUT_MS = Number(process.env.HYPERFRAMES_CHAT_SOURCE_TIMEOUT_MS || 180_000);
let activeSourceJobs = 0;

function send(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES)
      throw Object.assign(new Error("Request is too large."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid request."), { status: 400 });
  }
}

async function requestGroq(
  payload,
  apiKey,
  { retryRateLimit = false, maxRetrySeconds = 35, maxRetries = 2 } = {},
) {
  let waitedSeconds = 0;
  for (let attempt = 0; attempt <= (retryRateLimit ? maxRetries : 0); attempt += 1) {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
    });
    if (response.status !== 429 || attempt >= maxRetries || !retryRateLimit) return response;

    const data = await response
      .clone()
      .json()
      .catch(() => null);
    const message = data?.error?.message;
    const headerDelay = Number(response.headers.get("retry-after"));
    const bodyDelay =
      typeof message === "string" ? Number(message.match(/try again in ([\d.]+)s/i)?.[1]) : NaN;
    const retrySeconds = Number.isFinite(headerDelay) && headerDelay > 0 ? headerDelay : bodyDelay;
    if (
      !Number.isFinite(retrySeconds) ||
      retrySeconds <= 0 ||
      retrySeconds > maxRetrySeconds ||
      waitedSeconds + retrySeconds > maxRetrySeconds
    ) {
      return response;
    }
    waitedSeconds += retrySeconds;
    await new Promise((resolve) => setTimeout(resolve, Math.ceil(retrySeconds * 1000)));
  }
  throw new Error("Groq retry loop ended unexpectedly");
}

async function requestGemini(payload, apiKey, model = geminiModel) {
  const { reasoning_effort: _reasoningEffort, ...compatiblePayload } = payload;
  return fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ ...compatiblePayload, model }),
  });
}

function needsDeeperReasoning(message) {
  return (
    message.length > 240 ||
    /\b(why|explain|compare|analy[sz]e|diagnos(?:e|is)|debug|plan|strategy|optimi[sz]e|evaluate|reason|trade.?off|root cause|animation|animate|keyframes?|transition|timing|meme|gif|story|storyboard|beat|edit|footage|highlight|cut)\b/i.test(
      message,
    )
  );
}

function compactChatContext(messages, fallbackMessage) {
  const history = Array.isArray(messages) ? messages : [];
  const textOf = (item) =>
    typeof item?.content === "string" ? item.content : JSON.stringify(item?.content ?? "");
  const userMessages = history.filter((item) => item?.role === "user").map(textOf);
  const task = userMessages[0] || fallbackMessage.slice(0, 4_000);
  const latestUser = userMessages.at(-1);
  const latestLookMessage = [...history]
    .reverse()
    .find((item) => item?.role === "tool" && item.name === "studio_look");
  let projectState = "No recent project readback was included.";
  if (latestLookMessage) {
    try {
      const state = JSON.parse(textOf(latestLookMessage));
      projectState = JSON.stringify({
        ok: state.ok,
        projectId: state.projectId,
        compositionPath: state.compositionPath,
        duration: state.duration,
        playhead: state.playhead,
        history: state.history,
        clipCount: state.clipCount,
        clipsTruncated: state.clipsTruncated,
        clips: (state.clips ?? []).slice(0, 40).map((clip) => ({
          handle: clip.handle,
          id: clip.id,
          label: clip.label,
          kind: clip.kind,
          start: clip.start,
          duration: clip.duration,
          end: clip.end,
          trackIndex: clip.trackIndex,
          src: clip.src,
          sourceFile: clip.sourceFile,
          playbackRate: clip.playbackRate,
          audioGroup: clip.audioGroup,
          role: clip.role,
        })),
        elements: (state.elements ?? []).slice(0, 20).map((element) => ({
          handle: element.handle,
          label: element.label,
          tag: element.tag,
          sourceFile: element.sourceFile,
          timeline: element.timeline,
        })),
        selection: state.selection,
      });
    } catch {
      projectState = textOf(latestLookMessage).slice(0, 3_000);
    }
  }
  const recentResults = history
    .filter((item) => item?.role === "tool" && item.name !== "studio_look")
    .slice(-2)
    .map((item) => `${item.name}: ${textOf(item).slice(0, 700)}`);
  const context = [
    `User request: ${task}`,
    latestUser && latestUser !== task ? `Latest reviewer or user direction: ${latestUser}` : "",
    `Latest saved project readback: ${projectState}`,
    recentResults.length ? `Recent action results:\n${recentResults.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return [{ role: "user", content: context.slice(0, 12_000) }];
}

function visionInstruction(mode, request, timestamps, duration) {
  const times = timestamps.map((time) => `${Number(time).toFixed(1)}s`).join(", ");
  if (mode === "rendered_review") {
    return [
      "Independently review these rendered frames from the edited composition. The labels are timeline seconds.",
      "Do not rely on the editing assistant's claims or assume unshown frames look the same.",
      "Judge whether the visible sequence serves the user's goal, whether its visual beats progress, and whether sampled boundaries show black frames, accidental overlaps, abrupt framing changes, or an unfinished ending.",
      "Return a concise report with a provisional 1–10 visual-edit score, evidence tied to timestamps, and concrete corrections if visible evidence supports them.",
      "State explicitly that audio was not reviewed.",
      `User goal: ${request.slice(0, 3_000)}`,
      `Reviewed timeline times: ${times}`,
    ].join("\n");
  }
  if (mode === "motion_review") {
    return [
      "Review the labeled timeline contact sheet for motion graphics opportunities. Labels are timeline seconds.",
      "Describe observed visual beats and specific gaps using timestamps. Separate observation from suggestion.",
      "The user goal includes saved timeline clip boundaries. Use those for clip count and exact timing; sparse frames cannot establish every transition.",
      "The user goal may include exact authored clip text. Quote only that text if needed. Do not transcribe, translate, or identify languages from the small frame tiles, and do not treat clip labels as language codes.",
      "Do not quote these review instructions or present them as evidence. Base recommendations on the frames and saved timeline facts.",
      "Suggest at most two graphics that clarify visible content, with timing, placement, motion, and an exact message only when the frames support it.",
      "If captions already carry the message, recommend no extra graphic where it would compete with them. Do not suggest decorative textures or progress indicators without evidence that they serve the content.",
      "Frames between samples and audio were not reviewed. Do not invent speech, actions, or meaning not visible in these frames.",
      `User goal: ${request.slice(0, 3_000)}`,
      `Reviewed timeline times: ${times}`,
    ].join("\n");
  }
  return [
    "Analyze this labeled contact sheet from a user-selected source video before any edit is planned.",
    "Labels are exact source timestamps. Describe only what is visible in each sampled frame; do not invent dialogue, action between samples, or events that the frames do not establish.",
    "Identify visible scene changes, subjects, screen recordings, notable actions, framing/quality concerns, and promising ranges for the requested outcome. Recommend a clear hook, development, and payoff only when the samples support them.",
    "The frames are evenly sampled across the full duration, not continuous coverage. State this sampling limit and that audio was not analyzed.",
    `User request: ${request.slice(0, 3_000)}`,
    `Source duration: ${Number.isFinite(Number(duration)) ? Number(duration).toFixed(2) : "unknown"} seconds`,
    `Sampled source times: ${times}`,
  ].join("\n");
}

function validImageDataUrl(value) {
  if (typeof value !== "string") return false;
  const match = /^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(value);
  return Boolean(match && Buffer.byteLength(match[1], "base64") <= MAX_IMAGE_BASE64_BYTES);
}

async function analyzeStoryboard(body) {
  if (!primaryKey) return { status: 503, body: { error: "Assistant is not configured." } };
  const mode = ["rendered_review", "motion_review"].includes(body.mode) ? body.mode : "source";
  const request = typeof body.request === "string" ? body.request.trim() : "";
  const image = body.image;
  const timestamps = Array.isArray(body.timestamps)
    ? body.timestamps
        .filter((value) => typeof value === "number" && Number.isFinite(value))
        .slice(0, 24)
    : [];
  if (!request) return { status: 400, body: { error: "An editing request is required." } };
  if (!validImageDataUrl(image)) {
    return { status: 400, body: { error: "A valid storyboard image under 2 MB is required." } };
  }

  const prompt = visionInstruction(mode, request, timestamps, body.duration);
  const payload = {
    model: "qwen/qwen3.8-27b",
    temperature: 0.1,
    max_tokens: 900,
    messages: [
      {
        role: "system",
        content:
          "You are a cautious visual video editor and reviewer. Ground every statement in the provided image. Separate observed facts from suggestions. Never say you reviewed audio or frames outside the labeled samples.",
      },
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: image } },
        ],
      },
    ],
  };

  const providers = [
    { id: "groq-primary-vision", run: () => requestGroq(payload, primaryKey) },
    ...(geminiKey && geminiKey !== primaryKey
      ? [{ id: "gemini-fallback-vision", run: () => requestGemini(payload, geminiKey) }]
      : []),
    ...(fallbackKey && fallbackKey !== primaryKey
      ? [
          {
            id: "groq-fallback-vision",
            run: () =>
              requestGroq({ ...payload, model: fallbackVisionModel }, fallbackKey, {
                retryRateLimit: true,
                maxRetrySeconds: 20,
                maxRetries: 1,
              }),
          },
        ]
      : []),
  ];
  let provider = providers[0].id;
  let upstream = await providers[0].run();
  for (const candidate of providers.slice(1)) {
    if (upstream.status !== 429) break;
    provider = candidate.id;
    console.info(JSON.stringify({ event: "chat_vision_fallback", reason: "rate_limit", provider }));
    upstream = await candidate.run();
  }
  const data = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    const detail =
      typeof data?.error?.message === "string" ? data.error.message : "provider request rejected";
    console.error(
      JSON.stringify({
        provider,
        status: upstream.status,
        detail: detail.replace(/org_[a-z0-9]+/gi, "[redacted]").slice(0, 400),
      }),
    );
    return {
      status: upstream.status === 429 ? 429 : 502,
      body: {
        error:
          upstream.status === 429
            ? "Visual review is rate-limited. No footage edits were made from unseen frames; retry shortly."
            : `Visual review provider returned HTTP ${upstream.status}.`,
      },
    };
  }
  const analysis = data?.choices?.[0]?.message?.content;
  if (typeof analysis !== "string" || !analysis.trim()) {
    return { status: 502, body: { error: "Visual review returned no usable analysis." } };
  }
  return {
    status: 200,
    body: { analysis: analysis.trim().slice(0, 6_000), model: provider, mode },
  };
}

async function analyzeSourceUpload(req, url, res) {
  if (!primaryKey) return send(res, 503, { error: "Assistant is not configured." });
  const request = url.searchParams.get("request")?.trim() || "";
  if (!request) return send(res, 400, { error: "An editing request is required." });
  const contentType = req.headers["content-type"] || "";
  if (!contentType.startsWith("video/"))
    return send(res, 415, { error: "A video file is required." });
  if (activeSourceJobs >= MAX_ACTIVE_SOURCE_JOBS) {
    req.resume();
    return send(res, 503, { error: "Video review is busy. Please retry shortly." });
  }
  activeSourceJobs += 1;
  const requestTimer = setTimeout(
    () => req.destroy(new Error("Video upload timed out.")),
    SOURCE_UPLOAD_TIMEOUT_MS,
  );
  requestTimer.unref?.();

  const directory = await mkdtemp(join(tmpdir(), "hyperframes-source-"));
  const inputPath = join(directory, "source-video");
  const sheetPath = join(directory, "storyboard.jpg");
  try {
    let received = 0;
    await pipeline(
      req,
      new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          if (received > MAX_SOURCE_BYTES) {
            callback(
              Object.assign(new Error("Video exceeds the 520 MB review limit."), { status: 413 }),
            );
          } else callback(null, chunk);
        },
      }),
      createWriteStream(inputPath, { flags: "wx" }),
    );
    if (!received) return send(res, 400, { error: "The uploaded video was empty." });

    const probe = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        inputPath,
      ],
      { timeout: 20_000, maxBuffer: 64 * 1024 },
    );
    const duration = Number(probe.stdout.trim());
    if (!Number.isFinite(duration) || duration <= 0 || duration > 3 * 60 * 60) {
      return send(res, 422, { error: "Video duration must be between 0 and 3 hours." });
    }
    const count = 72;
    const timestamps = Array.from(
      { length: count },
      (_, index) => (Math.max(0, duration - 0.05) * index) / (count - 1),
    );
    const rate = (count - 1) / Math.max(0.01, duration - 0.05);
    const filter = `fps=${rate.toFixed(10)},scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,drawtext=text='%{pts\\:hms}':x=4:y=h-th-4:fontsize=10:fontcolor=white:box=1:boxcolor=black@0.8,tile=8x9`;
    await execFileAsync(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        // The fps filter must see ordinary decoded frames. Skipping non-keyframes
        // makes its frame labels and the returned evenly spaced timestamps diverge.
        "-threads",
        "2",
        "-i",
        inputPath,
        "-vf",
        filter,
        "-frames:v",
        "1",
        "-q:v",
        "5",
        "-y",
        sheetPath,
      ],
      { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 },
    );
    const sheet = await readFile(sheetPath);
    if (sheet.byteLength > MAX_IMAGE_BASE64_BYTES) {
      return send(res, 422, {
        error: "The generated source storyboard exceeded the vision size limit.",
      });
    }
    const result = await analyzeStoryboard({
      mode: "source",
      request,
      duration,
      timestamps,
      image: `data:image/jpeg;base64,${sheet.toString("base64")}`,
    });
    return send(res, result.status, { ...result.body, duration, timestamps });
  } catch (error) {
    const status =
      typeof error === "object" && error !== null && "status" in error ? error.status : 502;
    const message = error instanceof Error ? error.message : "Source video analysis failed.";
    console.error(
      JSON.stringify({ event: "source_storyboard_error", status, detail: message.slice(0, 300) }),
    );
    return send(res, typeof status === "number" ? status : 502, {
      error:
        status === 413
          ? message
          : "The server could not prepare a visual storyboard from this video.",
    });
  } finally {
    clearTimeout(requestTimer);
    activeSourceJobs = Math.max(0, activeSourceJobs - 1);
    await rm(directory, { recursive: true, force: true });
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && new URL(req.url || "/", "http://localhost").pathname === "/health") {
    return send(res, 200, {
      ok: true,
      configured: Boolean(primaryKey),
      activeSourceJobs,
      maxSourceJobs: MAX_ACTIVE_SOURCE_JOBS,
    });
  }
  if (req.method === "OPTIONS") return send(res, 204, {});
  const url = new URL(req.url || "/", "http://localhost");
  if (req.method === "POST" && url.pathname === "/source") {
    try {
      return await analyzeSourceUpload(req, url, res);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Video review failed.";
      console.error(JSON.stringify({ event: "source_route_error", detail: message.slice(0, 300) }));
      if (!res.headersSent)
        return send(res, 502, {
          error: "Video review failed safely; the server remains available.",
        });
      if (!res.destroyed) res.end();
    }
  }
  if (req.method !== "POST" || (url.pathname !== "/chat" && url.pathname !== "/vision")) {
    return send(res, 404, { error: "Not found" });
  }
  try {
    const body = await readJson(req);
    if (url.pathname === "/vision") {
      const result = await analyzeStoryboard(body);
      return send(res, result.status, result.body);
    }
    return await answerChat(body, res);
  } catch (error) {
    const status =
      typeof error === "object" && error !== null && "status" in error ? error.status : 502;
    const message = error instanceof Error ? error.message : "Assistant provider unavailable.";
    if (!res.headersSent && !res.destroyed)
      return send(res, typeof status === "number" ? status : 502, { error: message });
    if (!res.destroyed) res.end();
  }
});

async function answerChat(body, res) {
  if (!primaryKey) return send(res, 503, { error: "Assistant is not configured." });
  const message = body.message;
  if (typeof message !== "string" || !message.trim())
    return send(res, 400, { error: "Message is required." });
  try {
    const conversation = Array.isArray(body.messages)
      ? body.messages
      : [{ role: "user", content: message.slice(0, 4_000) }];
    const compactMessages = compactChatContext(conversation, message);
    const defaultTools = [
      {
        type: "function",
        function: {
          name: "studio_look",
          description:
            "Inspect the active HyperFrames project, composition, duration, existing clips and assets.",
          parameters: {
            type: "object",
            properties: { filter: { type: "string" }, limit: { type: "integer" } },
            additionalProperties: false,
          },
        },
      },
      {
        type: "function",
        function: {
          name: "studio_select",
          description: "Select an element by handle.",
          parameters: {
            type: "object",
            properties: { handle: { type: "string" } },
            required: ["handle"],
            additionalProperties: false,
          },
        },
      },
      {
        type: "function",
        function: {
          name: "studio_set_text",
          description: "Set the text of an active composition element.",
          parameters: {
            type: "object",
            properties: {
              handle: { type: "string" },
              text: { type: "string" },
              field: { type: "string" },
            },
            required: ["handle", "text"],
            additionalProperties: false,
          },
        },
      },
      {
        type: "function",
        function: {
          name: "studio_set_style",
          description: "Set CSS styles on an active composition element.",
          parameters: {
            type: "object",
            properties: {
              handle: { type: "string" },
              styles: { type: "object", additionalProperties: { type: "string" } },
            },
            required: ["handle", "styles"],
            additionalProperties: false,
          },
        },
      },
      {
        type: "function",
        function: {
          name: "studio_seek",
          description: "Move the HyperFrames playhead.",
          parameters: {
            type: "object",
            properties: { time: { type: "number" } },
            required: ["time"],
            additionalProperties: false,
          },
        },
      },
    ];
    const tools =
      Array.isArray(body.tools) && body.tools.length > 0 ? body.tools.slice(0, 64) : defaultTools;
    const deeperReasoning = needsDeeperReasoning(message);
    const primaryPayload = {
      model: "qwen/qwen3.8-27b",
      temperature: 0.2,
      max_tokens: 1_000,
      tools,
      tool_choice: "auto",
      messages: [{ role: "system", content: systemPrompt }, ...compactMessages],
      ...(!deeperReasoning ? { reasoning_effort: "none" } : {}),
    };
    const providers = [
      { id: "groq-primary", run: () => requestGroq(primaryPayload, primaryKey) },
      ...(geminiKey && geminiKey !== primaryKey
        ? [
            {
              id: "gemini-fallback",
              run: () => requestGemini({ ...primaryPayload, max_tokens: 1_200 }, geminiKey),
            },
          ]
        : []),
      ...(fallbackKey && fallbackKey !== primaryKey
        ? [
            {
              id: "groq-fallback",
              run: () =>
                requestGroq(
                  {
                    ...primaryPayload,
                    model: fallbackModel,
                    max_tokens: 1_200,
                    reasoning_effort: "low",
                  },
                  fallbackKey,
                  { retryRateLimit: true, maxRetrySeconds: 20, maxRetries: 1 },
                ),
            },
          ]
        : []),
    ];
    let activeProvider = providers[0].id;
    let upstream = await providers[0].run();
    for (const candidate of providers.slice(1)) {
      if (upstream.status !== 429) break;
      activeProvider = candidate.id;
      console.info(
        JSON.stringify({ event: "chat_fallback", reason: "rate_limit", provider: activeProvider }),
      );
      upstream = await candidate.run();
    }
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      const detail =
        typeof data?.error?.message === "string" ? data.error.message : "provider request rejected";
      console.error(
        JSON.stringify({
          provider: activeProvider,
          status: upstream.status,
          detail: detail.replace(/org_[a-z0-9]+/gi, "[redacted]").slice(0, 500),
        }),
      );
      if (upstream.status === 429) res.setHeader("retry-after", "30");
      return send(res, upstream.status === 429 ? 429 : 502, {
        error:
          upstream.status === 429
            ? "The assistant is rate-limited right now. Please retry shortly."
            : `The assistant provider returned HTTP ${upstream.status}.`,
      });
    }
    const assistant = data?.choices?.[0]?.message;
    if (!assistant?.content && !assistant?.tool_calls?.length) {
      console.warn(
        JSON.stringify({
          event: "chat_empty_assistant_response",
          provider: activeProvider,
          finishReason: data?.choices?.[0]?.finish_reason ?? null,
          reasoningChars: typeof assistant?.reasoning === "string" ? assistant.reasoning.length : 0,
        }),
      );
    }
    const assistantMessage = assistant
      ? { ...assistant, content: assistant.content ?? null }
      : null;
    return send(res, 200, {
      reply: assistant?.content || "",
      toolCalls: assistant?.tool_calls || [],
      assistantMessage,
      provider: activeProvider,
    });
  } catch {
    return send(res, 502, { error: "Assistant provider unavailable." });
  }
}

server.on("clientError", (_error, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
});
server.listen(port, "127.0.0.1");
