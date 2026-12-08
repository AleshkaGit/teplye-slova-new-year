const test = require("node:test");
const assert = require("node:assert/strict");
const { buildOrderEmail, buildPaymentRequest, prices, server, validateOrder } = require("./server");

const validOrder = {
  clientRequestId: "2f1e8ea6-5f80-4b79-9c2c-cdd125cf441b",
  format: "video",
  recipientName: "Егор",
  relation: "другу",
  character: "Дед Мороз",
  scene: "В лесу у горячего источника",
  wish: "Путешествий",
  mood: "душевное",
  customerEmail: "customer@example.com"
};

test("validates order fields and rejects unsupported values", () => {
  assert.equal(validateOrder(validOrder), null);
  assert.match(validateOrder({ ...validOrder, format: "audio" }), /формат/i);
  assert.match(validateOrder({ ...validOrder, customerEmail: "not-an-email" }), /email/i);
  assert.match(validateOrder({ ...validOrder, scene: "" }), /имя и сюжет/i);
  assert.match(validateOrder({ ...validOrder, mood: "aggressive" }), /значения/i);
  assert.match(validateOrder({ ...validOrder, clientRequestId: "not-a-uuid" }), /заказ/i);
});

test("uses fixed server prices regardless of any client-provided amount", () => {
  assert.deepEqual(prices, { postcard: 99, video: 299 });
  assert.equal(validateOrder({ ...validOrder, price: 1 }), null);
});

test("creates embedded YooKassa payments at the fixed server price", () => {
  assert.deepEqual(buildPaymentRequest(validOrder.clientRequestId, "postcard", prices.postcard), {
    amount: { value: "99.00", currency: "RUB" },
    capture: true,
    confirmation: { type: "embedded" },
    description: "Новогоднее поздравление: открытка",
    metadata: { order_id: validOrder.clientRequestId }
  });
  assert.deepEqual(buildPaymentRequest(validOrder.clientRequestId, "video", prices.video), {
    amount: { value: "299.00", currency: "RUB" },
    capture: true,
    confirmation: { type: "embedded" },
    description: "Новогоднее поздравление: видео",
    metadata: { order_id: validOrder.clientRequestId }
  });
});

test("builds a plain-text and escaped HTML fulfillment email", () => {
  const email = buildOrderEmail({
    ...validOrder,
    id: validOrder.clientRequestId,
    price: 299,
    recipientName: "<Егор>",
    scene: "Сцена & чудо"
  });
  assert.match(email.text, /Email клиента для доставки: customer@example\.com/);
  assert.match(email.text, /Оплата подтверждена: 299 ₽/);
  assert.match(email.html, /&lt;Егор&gt;/);
  assert.match(email.html, /Сцена &amp; чудо/);
  assert.doesNotMatch(email.html, /<Егор>/);
});

test("serves health checks and rejects invalid orders before payment setup", async (t) => {
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const invalidOrder = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: {
      Origin: "https://aleshkagit.github.io",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ ...validOrder, format: "invalid" })
  });
  assert.equal(invalidOrder.status, 400);
  assert.match((await invalidOrder.json()).message, /формат/i);

  const validButUnconfiguredOrder = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: {
      Origin: "https://aleshkagit.github.io",
      "Content-Type": "application/json"
    },
    body: JSON.stringify(validOrder)
  });
  assert.equal(validButUnconfiguredOrder.status, 503);
  assert.match((await validButUnconfiguredOrder.json()).message, /не настроен/i);
});
