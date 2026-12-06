const http = require("node:http");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const execFileAsync = promisify(execFile);
const MODEL = "gemini-omni-1.2-flash";
const MAX_BODY_BYTES = 16 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 3;
const rateLimits = new Map();
const MAX_DAILY_GENERATIONS = 10;
let serviceWindow = { startedAt: Date.now(), count: 0 };
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || "https://aleshkagit.github.io")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

function sendJson(response, status, body, origin) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {})
  });
  response.end(JSON.stringify(body));
}

function makePrompt({ recipientName, relation, character, scene, wish, mood, format }) {
  const formatHint = format === "postcard"
    ? "Создай короткую праздничную анимированную сцену, пригодную для новогодней GIF-открытки."
    : "Создай короткое персональное новогоднее видеопоздравление.";
  return [
    formatHint,
    `Поздравление адресовано ${recipientName}, это ${relation}.`,
    `Герой или герои: ${character}.`,
    `Сюжет и место действия: ${scene}.`,
    wish ? `Пожелание получателю: ${wish}.` : "",
    `Настроение: ${mood}.`,
    "Сгенерируй оригинальную цельную сцену на русском языке длительностью примерно 8–12 секунд. Герой произносит короткое доброе новогоднее поздравление, обращаясь к получателю по имени. Избегай текста и субтитров в кадре. Не добавляй других имён или пожеланий, которых нет в запросе."
  ].filter(Boolean).join("\n");
}

function validatePayload(payload) {
  const stringLimits = {
    recipientName: 40,
    relation: 60,
    character: 80,
    scene: 600,
    wish: 160,
    mood: 40
  };
  if (!payload || !["postcard", "video"].includes(payload.format)) return "Выберите формат поздравления.";
  for (const [field, maxLength] of Object.entries(stringLimits)) {
    if (typeof payload[field] !== "string" || payload[field].length > maxLength) {
      return "Проверьте заполнение формы: некоторые поля пусты или слишком длинные.";
    }
  }
  if (!payload.recipientName.trim() || !payload.relation.trim() || !payload.character.trim()
    || !payload.scene.trim() || !payload.mood.trim()) {
    return "Заполните обязательные поля формы.";
  }
  return null;
}

async function readJsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error("Запрос слишком большой."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Не удалось прочитать данные формы."), { status: 400 });
  }
}

function reserveGeneration(clientKey) {
  const now = Date.now();
  if (now - serviceWindow.startedAt >= RATE_WINDOW_MS) {
    serviceWindow = { startedAt: now, count: 0 };
    rateLimits.clear();
  }
  if (serviceWindow.count >= MAX_DAILY_GENERATIONS) return false;

  const entry = rateLimits.get(clientKey);
  if (!entry || now - entry.startedAt >= RATE_WINDOW_MS) {
    rateLimits.set(clientKey, { startedAt: now, count: 1 });
  } else {
    if (entry.count >= MAX_REQUESTS_PER_WINDOW) return false;
    entry.count += 1;
  }
  serviceWindow.count += 1;
  return true;
}

function getVideoData(interaction) {
  for (const step of interaction.steps || []) {
    if (step.type !== "model_output" || !Array.isArray(step.content)) continue;
    const video = step.content.find((item) => item.type === "video" && typeof item.data === "string");
    if (video) return Buffer.from(video.data, "base64");
  }
  return null;
}

async function makeGif(video) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "greeting-"));
  const inputPath = path.join(directory, "video.mp4");
  const outputPath = path.join(directory, "greeting.gif");
  try {
    await writeFile(inputPath, video);
    await execFileAsync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-i", inputPath,
      "-filter_complex",
      "fps=8,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer",
      "-loop", "0", outputPath
    ], { timeout: 60000, maxBuffer: 1024 * 1024 });
    return await readFile(outputPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function generateVideo(prompt) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw Object.assign(new Error("Сервер генерации пока не настроен."), { status: 503 });

  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      model: MODEL,
      input: prompt,
      store: false,
      response_format: { type: "video", aspect_ratio: "16:9" }
    }),
    signal: AbortSignal.timeout(240000)
  });

  if (!response.ok) {
    console.error("Gemini API request failed with status", response.status);
    const status = response.status === 429 ? 429 : 502;
    throw Object.assign(
      new Error(response.status === 429
        ? "Сейчас превышен лимит генераций. Попробуйте позже."
        : "Не удалось создать видео. Попробуйте ещё раз позже."),
      { status }
    );
  }

  let interaction;
  try {
    interaction = await response.json();
  } catch {
    throw Object.assign(new Error("Сервис генерации вернул некорректный ответ."), { status: 502 });
  }
  const video = getVideoData(interaction);
  if (!video?.length || video.length > MAX_FILE_BYTES) {
    throw Object.assign(new Error("Сервис не вернул видео подходящего размера."), { status: 502 });
  }
  return video;
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url, "http://localhost");
  const origin = request.headers.origin;

  if (origin && allowedOrigins.has(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");

  if (request.method === "OPTIONS" && requestUrl.pathname === "/api/generate") {
    if (!origin || !allowedOrigins.has(origin)) {
      return sendJson(response, 403, { message: "Источник запроса не разрешён." });
    }
    response.writeHead(204, {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "600",
      Vary: "Origin"
    });
    return response.end();
  }

  if (request.method === "GET" && requestUrl.pathname === "/healthz") {
    return sendJson(response, 200, { status: "ok" });
  }

  if (request.method !== "POST" || requestUrl.pathname !== "/api/generate") {
    return sendJson(response, 404, { message: "Страница не найдена." }, origin);
  }
  if (!origin || !allowedOrigins.has(origin)) {
    return sendJson(response, 403, { message: "Источник запроса не разрешён." });
  }
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    return sendJson(response, 415, { message: "Ожидаются данные формы в формате JSON." }, origin);
  }

  let payload;
  try {
    payload = await readJsonBody(request);
  } catch (error) {
    return sendJson(response, error.status || 400, { message: error.message }, origin);
  }
  const validationError = validatePayload(payload);
  if (validationError) return sendJson(response, 400, { message: validationError }, origin);

  const clientIp = request.headers["x-forwarded-for"]?.split(",")[0]?.trim()
    || request.socket.remoteAddress
    || "unknown";
  if (!reserveGeneration(clientIp)) {
    return sendJson(response, 429, {
      message: "Достигнут лимит генераций. Попробуйте позже."
    }, origin);
  }

  try {
    const video = await generateVideo(makePrompt(payload));
    const isPostcard = payload.format === "postcard";
    const file = isPostcard ? await makeGif(video) : video;
    if (!file.length || file.length > MAX_FILE_BYTES) {
      return sendJson(response, 502, { message: "Готовый файл превышает допустимый размер." }, origin);
    }
    response.writeHead(200, {
      "Content-Type": isPostcard ? "image/gif" : "video/mp4",
      "Content-Length": file.length,
      "Content-Disposition": `attachment; filename="${isPostcard ? "novogodnyaya-otkrytka.gif" : "novogodnee-pozdravlenie.mp4"}"`,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
      "X-Content-Type-Options": "nosniff"
    });
    return response.end(file);
  } catch (error) {
    console.error("Video generation failed:", error.message);
    return sendJson(response, error.status || 502, {
      message: error.status === 503
        ? error.message
        : "Не получилось создать файл. Попробуйте ещё раз позже."
    }, origin);
  }
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error("Request handling failed:", error.message);
    if (!response.headersSent) sendJson(response, 500, { message: "Внутренняя ошибка сервера." });
    else response.destroy();
  });
});

server.requestTimeout = 270000;
server.headersTimeout = 30000;
server.keepAliveTimeout = 5000;

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  server.listen(port, "0.0.0.0", () => console.log(`Video API listening on ${port}`));
}

module.exports = { makePrompt, validatePayload, getVideoData, server };
