(() => {
  "use strict";

  const CONFIG = window.APP_CONFIG || { ADMIN_PIN: "8262", DEFAULT_STUDENTS: [] };
  const STORAGE_KEY = "classroom-picker.mobile.v1";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const els = {
    resultName: $("#resultName"),
    resultCard: $("#resultCard"),
    resultWrap: $("#resultWrap"),
    drawButton: $("#drawButton"),
    drawLabel: $("#drawLabel"),
    stageNote: $("#stageNote"),
    absenceCount: $("#absenceCount"),
    absenceChips: $("#absenceChips"),
    clearAbsences: $("#clearAbsences"),
    absencePickList: $("#absencePickList"),
    historyPanel: $("#historyPanel"),
    historyList: $("#historyList"),
    adminList: $("#adminList"),
    availableCount: $("#availableCount"),
    pinInput: $("#pinInput"),
    pinError: $("#pinError"),
    toast: $("#toast")
  };

  const makeId = () => (window.crypto?.randomUUID ? crypto.randomUUID() : `p-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const cleanName = value => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 40);

  function createInitialState() {
    return {
      students: CONFIG.DEFAULT_STUDENTS.map(name => ({ id: makeId(), name, weight: 1 })),
      absent: [],
      history: [],
      lastResult: ""
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return createInitialState();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.students)) return createInitialState();
      const students = parsed.students
        .map(item => ({
          id: String(item.id || makeId()),
          name: cleanName(item.name),
          weight: Math.max(0, Math.min(100, Number(item.weight ?? 1)))
        }))
        .filter(item => item.name);
      const ids = new Set(students.map(item => item.id));
      return {
        students,
        absent: Array.isArray(parsed.absent) ? parsed.absent.filter(id => ids.has(id)) : [],
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 12).map(row => ({ name: cleanName(row.name), time: Number(row.time) || Date.now() })).filter(row => row.name) : [],
        lastResult: cleanName(parsed.lastResult)
      };
    } catch (error) {
      console.warn("Не удалось прочитать сохранённые данные. Загружен исходный список.", error);
      return createInitialState();
    }
  }

  let state = loadState();
  let isSpinning = false;
  let adminUnlocked = false;
  let toastTimer = 0;
  let spinFrame = 0;
  let lastFocusedElement = null;

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      showToast("Не удалось сохранить данные в браузере.");
      console.error(error);
    }
  }

  const absentSet = () => new Set(state.absent);
  const availableStudents = () => {
    const absent = absentSet();
    return state.students.filter(person => !absent.has(person.id) && person.weight > 0);
  };
  const participantsNotAbsent = () => state.students.filter(person => !absentSet().has(person.id));
  const totalWeight = list => list.reduce((sum, item) => sum + Math.max(0, Number(item.weight) || 0), 0);
  const chanceOf = person => {
    const list = availableStudents();
    const total = totalWeight(list);
    return total > 0 ? (person.weight / total) * 100 : 0;
  };

  function weightedChoice(list) {
    const total = totalWeight(list);
    if (!list.length || total <= 0) return null;
    let target = Math.random() * total;
    for (const person of list) {
      target -= person.weight;
      if (target < 0) return person;
    }
    return list[list.length - 1];
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => els.toast.classList.remove("is-visible"), 2400);
  }

  function formatTime(timestamp) {
    return new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp));
  }

  function renderMain() {
    const available = availableStudents();
    const participants = participantsNotAbsent();
    const absentPeople = state.students.filter(person => absentSet().has(person.id));

    els.absenceCount.textContent = String(absentPeople.length);
    els.absenceChips.replaceChildren();
    if (absentPeople.length === 0) {
      const empty = document.createElement("span");
      empty.className = "empty-state";
      empty.textContent = "Никого не отмечено";
      els.absenceChips.append(empty);
    } else {
      absentPeople.forEach(person => {
        const chip = document.createElement("span");
        chip.className = "absence-chip";
        const name = document.createElement("span");
        name.textContent = person.name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "chip-remove";
        remove.setAttribute("aria-label", `Вернуть ${person.name} в список`);
        remove.innerHTML = "<svg viewBox='0 0 16 16' aria-hidden='true'><path d='m4 4 8 8m0-8-8 8'/></svg>";
        remove.addEventListener("click", () => setAbsent(person.id, false));
        chip.append(name, remove);
        els.absenceChips.append(chip);
      });
    }

    els.clearAbsences.hidden = absentPeople.length === 0;
    els.drawButton.disabled = isSpinning || available.length === 0;
    if (available.length === 0) {
      if (state.students.length === 0) els.stageNote.textContent = "Добавь хотя бы одну фамилию";
      else if (participants.length === 0) els.stageNote.textContent = "Все отмечены отсутствующими";
      else els.stageNote.textContent = "У всех участников нулевой шанс";
    } else {
      els.stageNote.textContent = "";
    }

    renderHistory();
  }

  function renderHistory() {
    els.historyList.replaceChildren();
    const history = state.history.slice(0, 6);
    els.historyPanel.hidden = history.length === 0;
    history.forEach((row, index) => {
      const item = document.createElement("div");
      item.className = "history-item";
      const number = document.createElement("span");
      number.className = "history-number";
      number.textContent = String(index + 1).padStart(2, "0");
      const name = document.createElement("span");
      name.className = "history-name";
      name.textContent = row.name;
      const time = document.createElement("time");
      time.className = "history-time";
      time.textContent = formatTime(row.time);
      item.append(number, name, time);
      els.historyList.append(item);
    });
  }

  function renderAbsencePicker() {
    const absent = absentSet();
    const choices = state.students.filter(person => !absent.has(person.id));
    els.absencePickList.replaceChildren();
    if (!choices.length) {
      const empty = document.createElement("p");
      empty.className = "list-empty";
      empty.textContent = "Все уже отмечены.";
      els.absencePickList.append(empty);
      return;
    }
    choices.forEach(person => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "pick-row";
      const label = document.createElement("span");
      label.textContent = person.name;
      const plus = document.createElement("span");
      plus.className = "pick-plus";
      plus.textContent = "+";
      button.append(label, plus);
      button.addEventListener("click", () => {
        setAbsent(person.id, true);
        renderAbsencePicker();
      });
      els.absencePickList.append(button);
    });
  }

  function renderAdmin() {
    const absent = absentSet();
    const available = availableStudents();
    els.availableCount.textContent = `${available.length} / ${state.students.length}`;
    els.adminList.replaceChildren();
    state.students.forEach(person => {
      const row = document.createElement("article");
      row.className = `admin-person${absent.has(person.id) ? " is-absent" : ""}`;
      const top = document.createElement("div");
      top.className = "admin-person-top";
      const name = document.createElement("span");
      name.className = "admin-person-name";
      name.textContent = person.name;
      const chance = document.createElement("strong");
      chance.className = "admin-chance";
      chance.textContent = absent.has(person.id) || person.weight === 0 ? "0%" : `${formatChance(chanceOf(person))}%`;
      const remove = document.createElement("button");
      remove.className = "admin-remove";
      remove.type = "button";
      remove.setAttribute("aria-label", `Удалить ${person.name}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => removeStudent(person.id));
      top.append(name, chance, remove);

      const controls = document.createElement("div");
      controls.className = "admin-controls";
      const range = document.createElement("input");
      range.type = "range";
      range.min = "0";
      range.max = "5";
      range.step = "0.1";
      range.value = String(person.weight);
      range.setAttribute("aria-label", `Вес для ${person.name}`);
      range.addEventListener("input", () => {
        person.weight = Math.round(Number(range.value) * 10) / 10;
        chance.textContent = absent.has(person.id) || person.weight === 0 ? "0%" : `${formatChance(chanceOf(person))}%`;
        persist();
      });
      range.addEventListener("change", () => renderAdmin());
      const weight = document.createElement("span");
      weight.className = "weight-label";
      weight.textContent = `Вес ${Number(person.weight).toFixed(1)}`;
      range.addEventListener("input", () => { weight.textContent = `Вес ${Number(person.weight).toFixed(1)}`; });
      controls.append(range, weight);
      row.append(top, controls);
      els.adminList.append(row);
    });
  }

  function formatChance(value) {
    return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(value);
  }

  function setAbsent(id, shouldBeAbsent) {
    if (isSpinning) {
      showToast("Дождись завершения выбора.");
      return;
    }
    const exists = state.students.some(person => person.id === id);
    if (!exists) return;
    const current = new Set(state.absent);
    if (shouldBeAbsent) current.add(id); else current.delete(id);
    state.absent = [...current];
    persist();
    renderMain();
    if (!$("#absenceOverlay").hidden) renderAbsencePicker();
    if (!$("#settingsOverlay").hidden) renderAdmin();
  }

  function removeStudent(id) {
    const person = state.students.find(item => item.id === id);
    if (!person) return;
    if (!window.confirm(`Удалить фамилию «${person.name}»?`)) return;
    state.students = state.students.filter(item => item.id !== id);
    state.absent = state.absent.filter(item => item !== id);
    persist();
    renderMain();
    renderAdmin();
    renderAbsencePicker();
    showToast("Фамилия удалена.");
  }

  function openOverlay(id) {
    const overlay = document.getElementById(id);
    if (!overlay) return;
    lastFocusedElement = document.activeElement;
    overlay.hidden = false;
    document.body.classList.add("has-overlay");
    requestAnimationFrame(() => {
      overlay.classList.add("is-open");
      const target = overlay.querySelector("input, button, summary");
      target?.focus({ preventScroll: true });
    });
  }

  function closeOverlay(id) {
    const overlay = document.getElementById(id);
    if (!overlay || overlay.hidden) return;
    overlay.classList.remove("is-open");
    window.setTimeout(() => {
      overlay.hidden = true;
      if ($$(".overlay:not([hidden])").length === 0) document.body.classList.remove("has-overlay");
      if (lastFocusedElement?.isConnected) lastFocusedElement.focus({ preventScroll: true });
    }, 220);
  }

  function closeTopOverlay() {
    const open = $$(".overlay:not([hidden])").at(-1);
    if (open) closeOverlay(open.id);
  }

  function openSettingsGate() {
    if (isSpinning) {
      showToast("Дождись завершения выбора.");
      return;
    }
    els.pinInput.value = "";
    els.pinError.textContent = "";
    openOverlay("pinOverlay");
  }

  function beginSettings() {
    renderAdmin();
    closeOverlay("pinOverlay");
    window.setTimeout(() => openOverlay("settingsOverlay"), 240);
  }

  function draw() {
    if (isSpinning) return;
    const list = availableStudents();
    const chosen = weightedChoice(list);
    if (!chosen) {
      showToast("Некого выбирать. Проверь список и шансы.");
      return;
    }

    isSpinning = true;
    renderMain();
    els.drawButton.classList.add("is-spinning");
    els.drawLabel.textContent = "Выбираем";
    els.resultCard.classList.remove("is-reveal");
    els.resultCard.classList.add("is-spinning");

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reducedMotion ? 250 : 3400;
    const start = performance.now();
    let nextChange = 0;
    let previousDisplay = els.resultName.textContent;

    const tick = now => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3.2);
      if (now >= nextChange && progress < 1) {
        let next = list[Math.floor(Math.random() * list.length)].name;
        if (list.length > 1) {
          let attempts = 0;
          while (next === previousDisplay && attempts < 5) {
            next = list[Math.floor(Math.random() * list.length)].name;
            attempts += 1;
          }
        }
        previousDisplay = next;
        els.resultName.textContent = next;
        els.resultCard.classList.remove("name-tick");
        void els.resultCard.offsetWidth;
        els.resultCard.classList.add("name-tick");
        const interval = 45 + Math.pow(eased, 2.8) * 390;
        nextChange = now + interval;
      }
      if (progress < 1) {
        spinFrame = requestAnimationFrame(tick);
      } else {
        finishDraw(chosen);
      }
    };
    spinFrame = requestAnimationFrame(tick);
  }

  function finishDraw(chosen) {
    els.resultName.textContent = chosen.name;
    els.resultCard.classList.remove("is-spinning", "name-tick");
    els.resultCard.classList.add("is-reveal");
    els.drawButton.classList.remove("is-spinning");
    els.drawLabel.textContent = "Ещё раз";
    isSpinning = false;

    state.lastResult = chosen.name;
    state.history.unshift({ name: chosen.name, time: Date.now() });
    state.history = state.history.slice(0, 12);
    persist();
    renderMain();

    if (navigator.vibrate) navigator.vibrate(18);
  }

  function addStudent(name) {
    const normalized = cleanName(name);
    if (!normalized) return false;
    if (state.students.some(person => person.name.toLocaleLowerCase("ru") === normalized.toLocaleLowerCase("ru"))) {
      showToast("Такая фамилия уже есть.");
      return false;
    }
    state.students.push({ id: makeId(), name: normalized, weight: 1 });
    persist();
    renderMain();
    renderAdmin();
    renderAbsencePicker();
    return true;
  }

  function exportBackup() {
    const payload = { version: 1, exportedAt: new Date().toISOString(), data: state };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `class-picker-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
    showToast("Резервная копия скачана.");
  }

  async function importBackup(file) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const candidate = parsed.data || parsed;
      if (!candidate || !Array.isArray(candidate.students)) throw new Error("Неверный формат копии.");
      const next = candidate.students.map(item => ({
        id: String(item.id || makeId()),
        name: cleanName(item.name),
        weight: Math.max(0, Math.min(100, Number(item.weight ?? 1)))
      })).filter(item => item.name);
      if (next.length === 0) throw new Error("В копии нет фамилий.");
      const ids = new Set(next.map(item => item.id));
      state = {
        students: next,
        absent: Array.isArray(candidate.absent) ? candidate.absent.filter(id => ids.has(id)) : [],
        history: Array.isArray(candidate.history) ? candidate.history.slice(0, 12).map(row => ({ name: cleanName(row.name), time: Number(row.time) || Date.now() })).filter(row => row.name) : [],
        lastResult: cleanName(candidate.lastResult)
      };
      persist();
      els.resultName.textContent = state.lastResult || "—";
      renderMain();
      renderAdmin();
      renderAbsencePicker();
      showToast("Данные восстановлены.");
    } catch (error) {
      showToast(error.message || "Не удалось прочитать копию.");
    }
  }

  // Main interactions
  $("#settingsOpen").addEventListener("click", openSettingsGate);
  els.drawButton.addEventListener("click", draw);
  $("#absenceAdd").addEventListener("click", () => {
    if (isSpinning) return showToast("Дождись завершения выбора.");
    renderAbsencePicker();
    openOverlay("absenceOverlay");
  });
  els.clearAbsences.addEventListener("click", () => {
    if (isSpinning) return showToast("Дождись завершения выбора.");
    state.absent = [];
    persist();
    renderMain();
    renderAbsencePicker();
    showToast("Все снова участвуют.");
  });
  $("#clearHistory").addEventListener("click", () => {
    state.history = [];
    persist();
    renderHistory();
    showToast("История очищена.");
  });

  // Modal handling
  $$("[data-close]").forEach(button => button.addEventListener("click", () => closeOverlay(button.dataset.close)));
  $$(".overlay").forEach(overlay => {
    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeOverlay(overlay.id);
    });
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeTopOverlay();
  });

  // Admin gate and controls
  $("#pinForm").addEventListener("submit", event => {
    event.preventDefault();
    const savedPin = localStorage.getItem("classroom-picker.admin-pin") || CONFIG.ADMIN_PIN || "8262";
    if (els.pinInput.value === savedPin) {
      els.pinError.textContent = "";
      adminUnlocked = true;
      beginSettings();
    } else {
      els.pinError.textContent = "Неверный код. Попробуй ещё раз.";
      els.pinInput.select();
    }
  });

  $("#addStudentForm").addEventListener("submit", event => {
    event.preventDefault();
    const input = $("#newStudentName");
    if (addStudent(input.value)) input.value = "";
  });

  $("#changePin").addEventListener("click", () => {
    const input = $("#newPin");
    const value = input.value.trim();
    if (!/^\d{4,12}$/.test(value)) {
      showToast("Код должен содержать от 4 до 12 цифр.");
      return;
    }
    localStorage.setItem("classroom-picker.admin-pin", value);
    input.value = "";
    showToast("Код администратора изменён.");
  });

  $("#exportData").addEventListener("click", exportBackup);
  $("#importFile").addEventListener("change", event => {
    importBackup(event.target.files?.[0]);
    event.target.value = "";
  });
  $("#resetData").addEventListener("click", () => {
    if (!window.confirm("Вернуть исходные 17 фамилий? Текущие изменения будут заменены.")) return;
    state = createInitialState();
    localStorage.removeItem("classroom-picker.admin-pin");
    persist();
    els.resultName.textContent = "—";
    renderMain();
    renderAdmin();
    renderAbsencePicker();
    showToast("Исходный список восстановлен.");
  });

  // Initial render
  if (state.lastResult) els.resultName.textContent = state.lastResult;
  renderMain();
  renderAbsencePicker();

  // Installable app + offline shell. Service workers require HTTPS or localhost.
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Офлайн-режим не включён:", error));
    }, { once: true });
  }

  // If the browser tab is hidden mid-spin, complete the selection instead of leaving it stuck.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && isSpinning) {
      cancelAnimationFrame(spinFrame);
      const chosen = weightedChoice(availableStudents());
      if (chosen) finishDraw(chosen);
      else {
        isSpinning = false;
        els.resultCard.classList.remove("is-spinning");
        els.drawLabel.textContent = "Выбрать";
        renderMain();
      }
    }
  });
})();
