const test = require("node:test");
const assert = require("node:assert/strict");
const { makePrompt, validatePayload, getVideoData, server } = require("./server");

const validPayload = {
  format: "video",
  recipientName: "Егор",
  relation: "другу",
  character: "Дед Мороз",
  scene: "В лесу у горячего источника",
  wish: "Путешествий",
  mood: "душевное"
};

test("validates required fields and supported formats", () => {
  assert.equal(validatePayload(validPayload), null);
  assert.match(validatePayload({ ...validPayload, format: "audio" }), /формат/i);
  assert.match(validatePayload({ ...validPayload, scene: "" }), /обязательные поля/i);
  assert.match(validatePayload({ ...validPayload, scene: "x".repeat(601) }), /слишком длинные/i);
});

test("builds a Russian prompt with optional wish and selected output style", () => {
  const prompt = makePrompt(validPayload);
  assert.match(prompt, /Егор/);
  assert.match(prompt, /горячего источника/);
  assert.match(prompt, /Путешествий/);
  assert.match(prompt, /на русском языке/);
  assert.match(makePrompt({ ...validPayload, format: "postcard", wish: "" }), /GIF-открытки/);
});

test("extracts inline video data only from model output steps", () => {
  assert.equal(getVideoData({
    steps: [
      { type: "user_input", content: [{ type: "video", data: "bm90LXZpZGVv" }] },
      { type: "model_output", content: [{ type: "video", data: "dmlkZW8=" }] }
    ]
  }).toString(), "video");
  assert.equal(getVideoData({ steps: [] }), null);
});

test("serves health checks and rejects generation when the server key is missing", async (t) => {
  const previousKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    if (previousKey) process.env.GEMINI_API_KEY = previousKey;
    else delete process.env.GEMINI_API_KEY;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const response = await fetch(`${baseUrl}/api/generate`, {
    method: "POST",
    headers: {
      Origin: "https://aleshkagit.github.io",
      "Content-Type": "application/json"
    },
    body: JSON.stringify(validPayload)
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).message, /не настроен/i);
});
