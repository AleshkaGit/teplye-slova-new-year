const form = document.querySelector("#greeting-form");
const formatNote = document.querySelector("#format-note");
const generateButton = document.querySelector("#generate-button");
const orderDialog = document.querySelector("#order-dialog");
const orderForm = document.querySelector("#order-form");
const orderFormatLabel = document.querySelector("#order-format-label");
const orderPrice = document.querySelector("#order-price");
const customerEmail = document.querySelector("#customer-email");
const orderSubmit = document.querySelector("#order-submit");
const orderError = document.querySelector("#order-error");
const paymentWidgetContainer = document.querySelector("#payment-widget");
const closeOrderDialog = document.querySelector("#close-order-dialog");
const paymentReturn = document.querySelector("#payment-return");
const soundToggle = document.querySelector("#sound-toggle");
const soundStatus = document.querySelector("#sound-status");
const orderEndpoint = document.querySelector('meta[name="order-endpoint"]').content.trim();
let pendingOrder;
let checkoutWidget;

const formatDetails = {
  postcard: {
    button: "Создать открытку",
    note: "Персональная анимированная открытка — 99 ₽.",
    label: "Анимированная GIF-открытка",
    price: 99
  },
  video: {
    button: "Создать видео",
    note: "Персональное новогоднее видео — 299 ₽.",
    label: "Персональное новогоднее видео",
    price: 299
  }
};

function selectedFormat() {
  return new FormData(form).get("format");
}

function updateFormat() {
  const format = selectedFormat();
  const details = formatDetails[format];
  form.querySelectorAll(".format-option").forEach((option) => {
    const optionFormat = option.querySelector("input").value;
    option.classList.toggle("is-selected", optionFormat === format);
    option.querySelector(".format-option__detail").textContent =
      `${formatDetails[optionFormat].label} · ${formatDetails[optionFormat].price} ₽`;
  });
  if (details) {
    generateButton.innerHTML = `${details.button} · ${details.price} ₽ <span aria-hidden="true">↗</span>`;
    formatNote.textContent = details.note;
  } else {
    generateButton.innerHTML = 'Сначала выбери формат <span aria-hidden="true">↗</span>';
    formatNote.textContent = "Сначала выбери формат подарка.";
  }
}

form.addEventListener("change", (event) => {
  if (event.target.name === "format") updateFormat();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  const data = new FormData(form);
  const format = data.get("format");
  pendingOrder = {
    clientRequestId: crypto.randomUUID(),
    format,
    recipientName: data.get("name").trim(),
    relation: data.get("relation"),
    character: data.get("character"),
    scene: data.get("scene").trim(),
    wish: data.get("wish").trim(),
    mood: data.get("mood")
  };
  orderFormatLabel.textContent = formatDetails[format].label;
  orderPrice.textContent = `${formatDetails[format].price} ₽`;
  orderError.hidden = true;
  customerEmail.value = "";
  orderDialog.showModal();
  customerEmail.focus();
});

orderForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  orderError.hidden = true;
  if (!pendingOrder || !orderForm.reportValidity()) return;
  if (!window.YooMoneyCheckoutWidget) {
    orderError.textContent = "Не удалось загрузить форму ЮKassa. Обнови страницу и попробуй ещё раз.";
    orderError.hidden = false;
    return;
  }
  if (!orderEndpoint) {
    orderError.textContent = "Приём заказов ещё настраивается. Оплата пока недоступна — попробуй зайти позже.";
    orderError.hidden = false;
    return;
  }

  orderSubmit.disabled = true;
  orderSubmit.textContent = "Готовим форму оплаты…";
  try {
    const response = await fetch(orderEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...pendingOrder,
        customerEmail: customerEmail.value.trim()
      }),
      signal: AbortSignal.timeout(20000)
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(typeof result.message === "string"
        ? result.message
        : "Не удалось создать заказ. Попробуй ещё раз.");
    }

    if (typeof result.confirmationToken !== "string" || !result.confirmationToken) {
      if (typeof result.confirmationUrl === "string") {
        const checkout = new URL(result.confirmationUrl);
        const trustedHosts = ["yookassa.ru", "yoomoney.ru"];
        if (checkout.protocol === "https:"
          && trustedHosts.some((host) => checkout.hostname === host
            || checkout.hostname.endsWith(`.${host}`))) {
          window.location.assign(checkout.href);
          return;
        }
      }
      throw new Error("Сервис оплаты вернул некорректный ответ.");
    }

    const returnUrl = new URL(window.location.pathname, window.location.origin);
    returnUrl.searchParams.set("payment", "returned");
    checkoutWidget = new window.YooMoneyCheckoutWidget({
      confirmation_token: result.confirmationToken,
      return_url: returnUrl.href,
      error_callback: () => {
        orderError.textContent = "Не удалось открыть форму ЮKassa. Попробуй ещё раз.";
        orderError.hidden = false;
        paymentWidgetContainer.hidden = true;
        orderForm.hidden = false;
        checkoutWidget?.destroy();
        checkoutWidget = undefined;
      }
    });
    orderForm.hidden = true;
    paymentWidgetContainer.hidden = false;
    await checkoutWidget.render("payment-widget");
  } catch (error) {
    orderError.textContent = error.message || "Не удалось подключиться к оплате. Попробуй ещё раз.";
    orderError.hidden = false;
    paymentWidgetContainer.hidden = true;
    orderForm.hidden = false;
    checkoutWidget?.destroy();
    checkoutWidget = undefined;
  } finally {
    orderSubmit.disabled = false;
    orderSubmit.innerHTML = 'Открыть форму оплаты <span aria-hidden="true">↗</span>';
  }
});

closeOrderDialog.addEventListener("click", () => orderDialog.close());
orderDialog.addEventListener("click", (event) => {
  if (event.target === orderDialog) orderDialog.close();
});
orderDialog.addEventListener("close", () => {
  checkoutWidget?.destroy();
  checkoutWidget = undefined;
  paymentWidgetContainer.replaceChildren();
  paymentWidgetContainer.hidden = true;
  orderForm.hidden = false;
  orderError.hidden = true;
  pendingOrder = undefined;
});

let audioContext;
let musicTimer;
let noteIndex = 0;
const notes = [523.25, 659.25, 783.99, 659.25, 587.33, 698.46];

function playSoftNote() {
  const oscillator = audioContext.createOscillator();
  const volume = audioContext.createGain();
  const now = audioContext.currentTime;

  oscillator.type = "sine";
  oscillator.frequency.value = notes[noteIndex % notes.length];
  volume.gain.setValueAtTime(0.0001, now);
  volume.gain.exponentialRampToValueAtTime(0.018, now + 0.08);
  volume.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);
  oscillator.connect(volume);
  volume.connect(audioContext.destination);
  oscillator.start(now);
  oscillator.stop(now + 1.2);
  noteIndex += 1;
}

soundToggle.addEventListener("click", async () => {
  if (musicTimer) {
    window.clearInterval(musicTimer);
    musicTimer = undefined;
    soundToggle.textContent = "Включить звук";
    soundToggle.setAttribute("aria-pressed", "false");
    soundStatus.textContent = "";
    await audioContext?.suspend();
    return;
  }

  if (!window.AudioContext) {
    soundStatus.textContent = "Этот браузер не поддерживает звук.";
    return;
  }

  try {
    audioContext ||= new AudioContext();
    await audioContext.resume();
    playSoftNote();
    musicTimer = window.setInterval(playSoftNote, 1900);
    soundToggle.textContent = "Выключить звук";
    soundToggle.setAttribute("aria-pressed", "true");
    soundStatus.textContent = "";
  } catch {
    soundStatus.textContent = "Не удалось включить звук. Проверь разрешения браузера.";
  }
});

updateFormat();
if (new URLSearchParams(window.location.search).get("payment") === "returned") {
  paymentReturn.textContent = "Вы вернулись со страницы оплаты. Мы проверим статус; если платёж прошёл, заказ поступит в мастерскую, а результат отправим на указанный email.";
  paymentReturn.hidden = false;
  paymentReturn.scrollIntoView({ behavior: "smooth", block: "center" });
}
