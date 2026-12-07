const http = require("node:http");
const nodemailer = require("nodemailer");
const { Pool } = require("pg");

const MAX_BODY_BYTES = 16 * 1024;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_ORDERS_PER_WINDOW = 5;
const EMAIL_SEND_LEASE_MS = 5 * 60 * 1000;
const prices = { postcard: 99, video: 299 };
const allowedValues = {
  relation: new Set(["маме", "папе", "любимому человеку", "другу", "коллеге", "родному человеку"]),
  character: new Set(["Дед Мороз", "Снегурочка", "Дед Мороз и Снегурочка", "Снеговик", "Волшебный северный олень"]),
  mood: new Set(["душевное", "с юмором", "сказочное", "торжественное"])
};
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || "https://aleshkagit.github.io")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);
const rateLimits = new Map();
let mailTransport;
let databasePool;
let databaseReady;

function sendJson(response, status, body, origin) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(origin && allowedOrigins.has(origin)
      ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
      : {})
  });
  response.end(JSON.stringify(body));
}

function validateOrder(payload) {
  if (!payload || !Object.hasOwn(prices, payload.format)) return "Выберите формат поздравления.";
  if (typeof payload.clientRequestId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.clientRequestId)) {
    return "Не удалось создать заказ. Обновите страницу и попробуйте ещё раз.";
  }

  const stringLimits = {
    recipientName: 40,
    scene: 600,
    wish: 160,
    customerEmail: 254
  };
  for (const [field, maxLength] of Object.entries(stringLimits)) {
    if (typeof payload[field] !== "string" || payload[field].length > maxLength) {
      return "Проверьте заполнение формы: некоторые поля пусты или слишком длинные.";
    }
  }

  if (!payload.recipientName.trim() || !payload.scene.trim()) {
    return "Укажите имя и сюжет поздравления.";
  }
  if (!allowedValues.relation.has(payload.relation)
    || !allowedValues.character.has(payload.character)
    || !allowedValues.mood.has(payload.mood)) {
    return "Проверьте выбранные значения формы.";
  }
  if (payload.wish.trim().length > 160) return "Пожелание слишком длинное.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.customerEmail.trim())) {
    return "Укажите корректный email для получения поздравления.";
  }
  return null;
}

async function readJsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Запрос слишком большой."), { status: 413 });
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Не удалось прочитать данные формы."), { status: 400 });
  }
}

async function getDatabase() {
  requireEnvironment(["DATABASE_URL"]);
  if (!databasePool) {
    databasePool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10
    });
  }
  if (!databaseReady) {
    databaseReady = databasePool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id UUID PRIMARY KEY,
        format TEXT NOT NULL CHECK (format IN ('postcard', 'video')),
        price INTEGER NOT NULL CHECK (price IN (99, 299)),
        customer_email TEXT NOT NULL,
        recipient_name TEXT NOT NULL,
        relation TEXT NOT NULL,
        character_name TEXT NOT NULL,
        scene TEXT NOT NULL,
        wish TEXT NOT NULL DEFAULT '',
        mood TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        email_status TEXT NOT NULL,
        payment_id TEXT,
        confirmation_url TEXT,
        email_sending_at TIMESTAMPTZ,
        email_sent_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS orders_expires_at_idx ON orders (expires_at);
    `).then(() => databasePool).catch((error) => {
      databaseReady = undefined;
      throw error;
    });
  }
  return databaseReady;
}

function requireEnvironment(names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length) {
    throw Object.assign(new Error("Приём заказов пока не настроен."), { status: 503 });
  }
}

function allowOrder(clientKey) {
  const now = Date.now();
  const current = rateLimits.get(clientKey);
  if (!current || now - current.startedAt >= RATE_WINDOW_MS) {
    rateLimits.set(clientKey, { startedAt: now, count: 1 });
    return true;
  }
  if (current.count >= MAX_ORDERS_PER_WINDOW) return false;
  current.count += 1;
  return true;
}

function getReturnUrl() {
  let returnUrl;
  try {
    returnUrl = new URL(process.env.PUBLIC_SITE_URL);
  } catch {
    throw Object.assign(new Error("Приём заказов пока не настроен."), { status: 503 });
  }
  if (returnUrl.protocol !== "https:" || !allowedOrigins.has(returnUrl.origin)) {
    throw Object.assign(new Error("Приём заказов пока не настроен."), { status: 503 });
  }
  returnUrl.searchParams.set("payment", "returned");
  return returnUrl.href;
}

async function yookassaRequest(pathname, { method = "GET", body, idempotencyKey } = {}) {
  requireEnvironment(["YOOKASSA_SHOP_ID", "YOOKASSA_SECRET_KEY"]);
  const authorization = Buffer.from(
    `${process.env.YOOKASSA_SHOP_ID}:${process.env.YOOKASSA_SECRET_KEY}`
  ).toString("base64");
  const headers = {
    Authorization: `Basic ${authorization}`,
    Accept: "application/json"
  };
  if (body) headers["Content-Type"] = "application/json";
  if (idempotencyKey) headers["Idempotence-Key"] = idempotencyKey;

  let response;
  try {
    response = await fetch(`https://api.yookassa.ru/v3${pathname}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw Object.assign(new Error("Сервис оплаты временно недоступен."), { status: 502 });
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw Object.assign(new Error("Сервис оплаты вернул некорректный ответ."), { status: 502 });
  }
  if (!response.ok) {
    console.error("YooKassa API returned status", response.status);
    throw Object.assign(
      new Error("Не удалось создать оплату. Проверьте данные заказа или попробуйте позже."),
      { status: response.status === 429 ? 429 : 502 }
    );
  }
  return result;
}

function getMailTransport() {
  requireEnvironment(["GMAIL_USER", "GMAIL_APP_PASSWORD"]);
  if (!mailTransport) {
    mailTransport = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD
      }
    });
  }
  return mailTransport;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function buildOrderEmail(order) {
  const formatLabel = order.format === "postcard" ? "Открытка" : "Видео";
  const lines = [
    `Заказ: ${order.id}`,
    `Оплата подтверждена: ${order.price} ₽`,
    `Формат: ${formatLabel}`,
    `Email клиента для доставки: ${order.customerEmail}`,
    `Кого поздравить: ${order.recipientName}`,
    `Кем приходится: ${order.relation}`,
    `Персонаж: ${order.character}`,
    `Сюжет: ${order.scene}`,
    `Пожелание: ${order.wish || "не указано"}`,
    `Настроение: ${order.mood}`,
    "",
    "Ответить клиенту можно на адрес отправителя письма."
  ];
  const text = lines.join("\n");
  const html = lines.map((line) => line
    ? `<p>${escapeHtml(line)}</p>`
    : "<br>").join("");
  return { formatLabel, text, html };
}

async function sendOrderEmail(order) {
  requireEnvironment(["OWNER_EMAIL", "GMAIL_USER", "GMAIL_APP_PASSWORD"]);
  const email = buildOrderEmail(order);
  await getMailTransport().sendMail({
    from: `"Тёплые слова" <${process.env.GMAIL_USER}>`,
    to: process.env.OWNER_EMAIL,
    replyTo: order.customerEmail,
    subject: `Оплаченный заказ ${email.formatLabel} — ${order.id}`,
    text: email.text,
    html: email.html
  });
}

async function createOrder(payload) {
  const validationError = validateOrder(payload);
  if (validationError) throw Object.assign(new Error(validationError), { status: 400 });
  requireEnvironment([
    "YOOKASSA_SHOP_ID",
    "YOOKASSA_SECRET_KEY",
    "GMAIL_USER",
    "GMAIL_APP_PASSWORD",
    "OWNER_EMAIL",
    "PUBLIC_SITE_URL",
    "DATABASE_URL"
  ]);

  const orderId = payload.clientRequestId;
  const database = await getDatabase();
  const price = prices[payload.format];
  const client = await database.connect();
  let existingConfirmationUrl;
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO orders (
        id, format, price, customer_email, recipient_name, relation,
        character_name, scene, wish, mood, status, expires_at, email_status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'creating', $11, 'pending')
      ON CONFLICT (id) DO NOTHING`,
      [
        orderId,
        payload.format,
        price,
        payload.customerEmail.trim(),
        payload.recipientName.trim(),
        payload.relation,
        payload.character,
        payload.scene.trim(),
        payload.wish.trim(),
        payload.mood,
        new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      ]
    );

    if (inserted.rowCount === 0) {
      const { rows } = await client.query(
        `SELECT status, confirmation_url, format, price, customer_email, recipient_name,
          relation, character_name, scene, wish, mood
         FROM orders WHERE id = $1 FOR UPDATE`,
        [orderId]
      );
      const saved = rows[0];
      const matchesPayload = saved
        && saved.format === payload.format
        && saved.price === price
        && saved.customer_email === payload.customerEmail.trim()
        && saved.recipient_name === payload.recipientName.trim()
        && saved.relation === payload.relation
        && saved.character_name === payload.character
        && saved.scene === payload.scene.trim()
        && saved.wish === payload.wish.trim()
        && saved.mood === payload.mood;
      if (!matchesPayload) {
        throw Object.assign(
          new Error("Этот ID заказа уже использован для других данных. Обновите страницу и попробуйте снова."),
          { status: 409 }
        );
      }
      if (saved.confirmation_url && saved.status === "waiting_payment") {
        existingConfirmationUrl = saved.confirmation_url;
      } else if (saved.status === "creation_failed") {
        await client.query("UPDATE orders SET status = 'creating' WHERE id = $1", [orderId]);
      } else {
        throw Object.assign(
          new Error("Этот заказ уже обрабатывается. Подождите немного и попробуйте снова."),
          { status: 409 }
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (existingConfirmationUrl) return { confirmationUrl: existingConfirmationUrl };

  try {
    const payment = await yookassaRequest("/payments", {
      method: "POST",
      idempotencyKey: orderId,
      body: {
        amount: { value: `${price}.00`, currency: "RUB" },
        capture: true,
        confirmation: { type: "redirect", return_url: getReturnUrl() },
        description: `Новогоднее поздравление: ${payload.format === "video" ? "видео" : "открытка"}`,
        metadata: { order_id: orderId }
      }
    });
    if (typeof payment.id !== "string"
      || typeof payment.confirmation?.confirmation_url !== "string") {
      throw Object.assign(new Error("Сервис оплаты вернул некорректный ответ."), { status: 502 });
    }

    const confirmationUrl = new URL(payment.confirmation.confirmation_url);
    const trustedHosts = ["yookassa.ru", "yoomoney.ru"];
    if (confirmationUrl.protocol !== "https:"
      || !trustedHosts.some((host) => confirmationUrl.hostname === host
        || confirmationUrl.hostname.endsWith(`.${host}`))) {
      throw Object.assign(new Error("Сервис оплаты вернул недействительную ссылку."), { status: 502 });
    }
    await database.query(
      `UPDATE orders SET payment_id = $2, confirmation_url = $3, status = 'waiting_payment'
       WHERE id = $1`,
      [orderId, payment.id, confirmationUrl.href]
    );
    return { confirmationUrl: confirmationUrl.href };
  } catch (error) {
    await database.query("UPDATE orders SET status = 'creation_failed' WHERE id = $1", [orderId]);
    throw error;
  }
}

async function claimEmailDelivery(payment) {
  const orderId = payment.metadata?.order_id;
  if (typeof orderId !== "string"
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
    return { state: "invalid" };
  }

  const database = await getDatabase();
  const client = await database.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, format, price, customer_email AS "customerEmail",
        recipient_name AS "recipientName", relation, character_name AS "character",
        scene, wish, mood, payment_id AS "paymentId", status,
        email_status AS "emailStatus", email_sending_at AS "emailSendingAt"
       FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId]
    );
    const order = rows[0];
    if (!order) {
      await client.query("COMMIT");
      return { state: "invalid" };
    }

    const expectedAmount = `${order.price}.00`;
    if (order.paymentId !== payment.id
      || payment.status !== "succeeded"
      || payment.paid !== true
      || payment.amount?.currency !== "RUB"
      || payment.amount?.value !== expectedAmount) {
      await client.query("COMMIT");
      return { state: "invalid" };
    }
    if (order.emailStatus === "sent") {
      await client.query("COMMIT");
      return { state: "sent" };
    }
    const leaseTime = order.emailSendingAt ? new Date(order.emailSendingAt).getTime() : 0;
    if (order.emailStatus === "sending" && Date.now() - leaseTime < EMAIL_SEND_LEASE_MS) {
      await client.query("COMMIT");
      return { state: "busy" };
    }

    await client.query(
      `UPDATE orders SET status = 'paid', email_status = 'sending',
        email_sending_at = NOW(), expires_at = NOW() + INTERVAL '30 days'
       WHERE id = $1`,
      [orderId]
    );
    await client.query("COMMIT");
    return { state: "claimed", order };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function processPaymentNotification(notification) {
  const paymentId = notification.object?.id;
  if (typeof paymentId !== "string" || paymentId.length > 100) {
    return { status: 400, message: "Некорректное уведомление." };
  }

  const payment = await yookassaRequest(`/payments/${encodeURIComponent(paymentId)}`);
  if (payment.id !== paymentId) return { status: 400, message: "Некорректный платёж." };
  if (payment.status !== "succeeded") return { status: 200, message: "Платёж ещё не завершён." };

  const delivery = await claimEmailDelivery(payment);
  if (delivery.state === "sent") return { status: 200, message: "Заказ уже отправлен." };
  if (delivery.state === "busy") return { status: 503, message: "Заказ обрабатывается." };
  if (delivery.state !== "claimed") return { status: 400, message: "Данные платежа не совпали с заказом." };

  try {
    await sendOrderEmail(delivery.order);
    const database = await getDatabase();
    await database.query(
      `UPDATE orders SET status = 'completed', email_status = 'sent', email_sent_at = NOW()
       WHERE id = $1`,
      [delivery.order.id]
    );
    return { status: 200, message: "Заказ отправлен." };
  } catch (error) {
    const database = await getDatabase();
    await database.query(
      "UPDATE orders SET email_status = 'failed', email_sending_at = NULL WHERE id = $1",
      [delivery.order.id]
    );
    console.error("Order email delivery failed for order", delivery.order.id, error.code || "unknown");
    return { status: 503, message: "Не удалось отправить заказ." };
  }
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url, "http://localhost");
  const origin = request.headers.origin;
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");

  if (request.method === "OPTIONS" && requestUrl.pathname === "/api/orders") {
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
  if (request.method === "POST" && requestUrl.pathname === "/api/yookassa-webhook") {
    if (!request.headers["content-type"]?.startsWith("application/json")) {
      return sendJson(response, 415, { message: "Ожидается JSON-уведомление." });
    }
    const notification = await readJsonBody(request);
    if (notification.event !== "payment.succeeded") {
      return sendJson(response, 200, { message: "Уведомление проигнорировано." });
    }
    const result = await processPaymentNotification(notification);
    return sendJson(response, result.status, { message: result.message });
  }
  if (request.method !== "POST" || requestUrl.pathname !== "/api/orders") {
    return sendJson(response, 404, { message: "Страница не найдена." }, origin);
  }
  if (!origin || !allowedOrigins.has(origin)) {
    return sendJson(response, 403, { message: "Источник запроса не разрешён." });
  }
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    return sendJson(response, 415, { message: "Ожидаются данные формы в формате JSON." }, origin);
  }
  const clientIp = request.headers["x-forwarded-for"]?.split(",")[0]?.trim()
    || request.socket.remoteAddress
    || "unknown";
  if (!allowOrder(clientIp)) {
    return sendJson(response, 429, { message: "Слишком много попыток. Попробуйте позже." }, origin);
  }

  let payload;
  try {
    payload = await readJsonBody(request);
    const result = await createOrder(payload);
    return sendJson(response, 201, result, origin);
  } catch (error) {
    return sendJson(response, error.status || 500, {
      message: error.status ? error.message : "Не удалось оформить заказ. Попробуйте позже."
    }, origin);
  }
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error("Request handling failed:", error.code || error.status || "unknown");
    if (!response.headersSent) sendJson(response, error.status || 500, {
      message: error.status ? error.message : "Внутренняя ошибка сервера."
    }, request.headers.origin);
    else response.destroy();
  });
});

server.requestTimeout = 30000;
server.headersTimeout = 10000;
server.keepAliveTimeout = 5000;

function startOrderCleanup() {
  const cleanup = async () => {
    try {
      const database = await getDatabase();
      await database.query("DELETE FROM orders WHERE expires_at < NOW()");
    } catch (error) {
      console.error("Expired order cleanup failed:", error.code || "unknown");
    }
  };
  cleanup();
  const timer = setInterval(cleanup, 6 * 60 * 60 * 1000);
  timer.unref();
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  server.listen(port, "0.0.0.0", () => console.log(`Order API listening on ${port}`));
  startOrderCleanup();
}

module.exports = {
  buildOrderEmail,
  prices,
  processPaymentNotification,
  server,
  validateOrder
};
