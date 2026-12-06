const form = document.querySelector("#greeting-form");
const guide = document.querySelector("#guide");
const guideTip = document.querySelector("#guide-tip");
const createSection = document.querySelector("#create");
const formSteps = [...form.querySelectorAll(".form-step")];
const formatNote = document.querySelector("#format-note");
const generateButton = document.querySelector("#generate-button");
const formError = document.querySelector("#form-error");
const result = document.querySelector("#result");
const resultFormat = document.querySelector("#result-format");
const output = document.querySelector("#greeting-output");
const generationStatus = document.querySelector("#generation-status");
const downloadLink = document.querySelector("#download-link");
const copyButton = document.querySelector("#copy-button");
const openGeminiLink = document.querySelector("#open-gemini-link");
const copyStatus = document.querySelector("#copy-status");
const editButton = document.querySelector("#edit-button");
const soundToggle = document.querySelector("#sound-toggle");
const soundStatus = document.querySelector("#sound-status");
const generationEndpoint = document.querySelector('meta[name="generation-endpoint"]').content.trim();
let currentDownloadUrl;

const formatDetails = {
  postcard: {
    button: "Создать открытку",
    note: "Сделаем живую GIF-открытку с вашей историей.",
    label: "Анимированная GIF-открытка",
    manualDetail: "Короткое видео в Gemini",
    manualNote: "Без API Gemini скачает видео-открытку в формате MP4; GIF получится только при серверном подключении.",
    manualLabel: "Видео-открытка (MP4)"
  },
  video: {
    button: "Создать видео",
    note: "Подготовим персональное видео, которое можно будет скачать.",
    label: "Персональное новогоднее видео",
    manualDetail: "Генерация в Gemini",
    manualNote: "Скопируй промпт и сгенерируй видео в Gemini вручную.",
    manualLabel: "Персональное новогоднее видео"
  }
};

const fieldTips = {
  format: "Для начала выбери подарок: открытка или видео. Я пока поправлю шапку.",
  name: "Тут укажи имя того, кого хочешь поздравить. Не волнуйся, я проверю, чтобы не перепутать буквы.",
  relation: "А кем тебе приходится этот человек? Мне важно знать, кому передавать привет.",
  character: "Выбирай, кто появится в истории: я, Снегурочка или кто-то из нашей сказочной команды.",
  scene: "Расскажи, где мы окажемся и что будет происходить. Горячий источник посреди леса? Записываю!",
  wish: "Что пожелать? Пиши от души — у меня в мешке найдётся место для самых смелых мечтаний.",
  mood: "И каким будет поздравление: душевным, смешным или совсем сказочным?"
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
    option.querySelector(".format-option__detail").textContent = generationEndpoint
      ? formatDetails[optionFormat].label
      : formatDetails[optionFormat].manualDetail;
  });
  if (details) {
    generateButton.innerHTML = `${details.button} <span aria-hidden="true">↗</span>`;
    formatNote.textContent = generationEndpoint ? details.note : details.manualNote;
  } else {
    generateButton.innerHTML = 'Сначала выбери формат <span aria-hidden="true">↗</span>';
    formatNote.textContent = "Сначала выбери, какой подарок мы будем готовить.";
  }
}

function updateGuideStop() {
  const createTop = createSection.getBoundingClientRect().top + window.scrollY;
  if (window.scrollY < createTop - window.innerHeight * 0.55) {
    guide.dataset.stop = "0";
    guide.dataset.vertical = "top";
    return;
  }

  const marker = window.innerHeight * 0.35;
  const visibleStep = formSteps.find((step) => {
    const bounds = step.getBoundingClientRect();
    return bounds.top <= marker && bounds.bottom > marker;
  }) || formSteps.find((step) => step.getBoundingClientRect().top > marker)
    || formSteps[formSteps.length - 1];
  guide.dataset.stop = visibleStep?.dataset.guideStop ?? "4";
  const focusedField = form.contains(document.activeElement)
    ? document.activeElement
    : visibleStep;
  const anchor = focusedField?.getBoundingClientRect();
  guide.dataset.vertical = anchor && anchor.top > window.innerHeight * 0.5 ? "top" : "bottom";
}

function setGuideTip(fieldName) {
  if (fieldName === "format") {
    const format = selectedFormat();
    guideTip.textContent = format === "video"
      ? "Ого, будет целый фильм! Теперь давай узнаем, кого поздравляем."
      : format === "postcard"
        ? "Отличный выбор! Такая открытка будет только у вашего человека."
        : fieldTips.format;
    return;
  }
  guideTip.textContent = fieldTips[fieldName] || fieldTips.format;
}

function updateGuide(event) {
  if (event?.target?.name === "format") updateFormat();

  if (event?.target?.name && fieldTips[event.target.name]) {
    setGuideTip(event.target.name);
  }

  updateGuideStop();
}

function makePrompt(data) {
  const format = data.get("format");
  const wish = data.get("wish").trim();
  return [
    format === "postcard"
      ? "Создай оригинальную короткую зацикленную новогоднюю видеосцену в стиле живой поздравительной открытки. Результат должен быть видео, которое можно скачать из Gemini; для GIF потребуется отдельная конвертация."
      : "Создай оригинальное короткое персональное новогоднее видеопоздравление.",
    `Поздравление для: ${data.get("name").trim()} (${data.get("relation")}).`,
    `Главный герой: ${data.get("character")}.`,
    `Сюжет и место действия: ${data.get("scene").trim()}`,
    wish ? `Особое пожелание: ${wish}.` : "",
    `Настроение: ${data.get("mood")}.`,
    "Сгенерируй цельный ролик примерно на 8–12 секунд в вертикальном формате 9:16. Герой произносит короткое доброе поздравление на русском языке, обращаясь к получателю по имени. Не добавляй субтитры, надписи, чужие имена или пожелания, которых нет в запросе. Придумай сцену и текст с нуля, без готового шаблона."
  ].filter(Boolean).join("\n\n");
}

function showResult(format, prompt) {
  resultFormat.textContent = generationEndpoint
    ? formatDetails[format].label
    : formatDetails[format].manualLabel;
  output.textContent = prompt;
  generationStatus.textContent = "";
  copyStatus.textContent = "";
  downloadLink.hidden = true;
  openGeminiLink.hidden = Boolean(generationEndpoint);
  result.hidden = false;
  result.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function requestMedia(payload) {
  if (!generationEndpoint) {
    throw new Error("Сервер генерации ещё не подключён.");
  }

  const response = await fetch(generationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(240000)
  });

  if (!response.ok) {
    let message = `Сервис генерации ответил с ошибкой (${response.status}).`;
    try {
      const error = await response.json();
      if (typeof error.message === "string") message = error.message;
    } catch {
      // Keep the generic error when the service does not return JSON.
    }
    throw new Error(message);
  }

  const contentType = response.headers.get("content-type") || "";
  const expectedType = payload.format === "postcard" ? "image/gif" : "video/mp4";
  if (!contentType.includes(expectedType)) {
    throw new Error("Сервис генерации вернул файл в неподдерживаемом формате.");
  }

  const media = await response.blob();
  if (!media.size) throw new Error("Сервис вернул пустой файл.");

  if (currentDownloadUrl) URL.revokeObjectURL(currentDownloadUrl);
  currentDownloadUrl = URL.createObjectURL(media);
  downloadLink.href = currentDownloadUrl;
  downloadLink.download = payload.format === "postcard"
    ? "novogodnyaya-otkrytka.gif"
    : "novogodnee-pozdravlenie.mp4";
  downloadLink.hidden = false;
  generationStatus.textContent = "Готово. Файл можно скачать.";
}

form.addEventListener("input", updateGuide);
form.addEventListener("change", updateGuide);
form.addEventListener("focusin", (event) => {
  if (event.target.name) setGuideTip(event.target.name);
  updateGuideStop();
});
window.addEventListener("scroll", () => requestAnimationFrame(updateGuideStop), { passive: true });
window.addEventListener("resize", updateGuideStop);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  formError.hidden = true;
  if (!form.reportValidity()) return;

  const data = new FormData(form);
  const payload = {
    format: data.get("format"),
    recipientName: data.get("name").trim(),
    relation: data.get("relation"),
    character: data.get("character"),
    scene: data.get("scene").trim(),
    wish: data.get("wish").trim(),
    mood: data.get("mood"),
    prompt: makePrompt(data)
  };

  showResult(payload.format, payload.prompt);
  guide.hidden = true;

  if (!generationEndpoint) {
    generationStatus.textContent = "Скопируй промпт, открой Gemini, вставь текст в чат и запусти создание видео. Готовый MP4 можно скачать в Gemini; вернуть файл сюда автоматически без API нельзя.";
    guideTip.textContent = "Запрос готов! Скопируй его и открой Gemini — там можно сгенерировать и скачать видео.";
    return;
  }

  generateButton.disabled = true;
  generateButton.textContent = "Готовим ваше поздравление…";
  generationStatus.textContent = "Отправляю запрос на создание. Это может занять несколько минут.";

  try {
    await requestMedia(payload);
    guideTip.textContent = "Готово! Забирай файл и отправляй тому, кто тебе дорог.";
  } catch (error) {
    generationStatus.textContent = `Не получилось создать файл. ${error.message}`;
    formError.textContent = "Запрос остался на странице. Проверь подключение сервера и попробуй ещё раз.";
    formError.hidden = false;
    guideTip.textContent = "Похоже, волшебная мастерская пока занята. Запрос остался на месте — попробуй ещё раз чуть позже.";
  } finally {
    generateButton.disabled = false;
    updateFormat();
  }
});

copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(output.innerText);
    copyStatus.textContent = "Запрос скопирован.";
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(output);
    selection.removeAllRanges();
    selection.addRange(range);
    copyStatus.textContent = "Текст выделен — скопируй его.";
  }
});

editButton.addEventListener("click", () => {
  result.hidden = true;
  guide.hidden = false;
  guideTip.textContent = fieldTips.format;
  createSection.scrollIntoView({ behavior: "smooth", block: "start" });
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
updateGuideStop();
