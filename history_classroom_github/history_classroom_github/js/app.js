(() => {
  "use strict";

  const CONFIG = window.APP_CONFIG || {};
  const STORAGE_KEY = "history-classroom.cloud-cache.v1";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const makeId = () => (window.crypto?.randomUUID ? crypto.randomUUID() : `p-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const cleanName = value => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 40);

  const els = {
    resultName: $("#resultName"),
    resultCard: $("#resultCard"),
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
    adminEmail: $("#adminEmail"),
    pinInput: $("#pinInput"),
    pinError: $("#pinError"),
    loginButton: $("#adminLoginButton"),
    adminSession: $("#adminSession"),
    syncStatus: $("#syncStatus"),
    syncStatusText: $("#syncStatusText"),
    toast: $("#toast")
  };

  function createInitialState() {
    const source = Array.isArray(CONFIG.DEFAULT_STUDENTS) ? CONFIG.DEFAULT_STUDENTS : [];
    return {
      students: source.map(item => typeof item === "string"
        ? { id: makeId(), name: cleanName(item), weight: 1 }
        : { id: String(item.id || makeId()), name: cleanName(item.name), weight: Number(item.weight ?? 1) })
        .filter(item => item.name),
      absent: [],
      history: [],
      lastResult: ""
    };
  }

  function normalizeState(value) {
    const source = value && Array.isArray(value.students) ? value : createInitialState();
    const students = source.students.map(item => ({
      id: String(item.id || makeId()),
      name: cleanName(item.name),
      weight: Math.max(0, Math.min(100, Number.isFinite(Number(item.weight)) ? Number(item.weight) : 1))
    })).filter(item => item.name);
    const ids = new Set(students.map(item => item.id));
    const history = Array.isArray(source.history)
      ? source.history.slice(0, 12).map(row => ({ name: cleanName(row.name), time: Number(row.time) || Date.now() })).filter(row => row.name)
      : [];
    return {
      students,
      absent: Array.isArray(source.absent) ? [...new Set(source.absent.map(String).filter(id => ids.has(id)))] : [],
      history,
      lastResult: cleanName(source.lastResult)
    };
  }

  function loadLocalCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? normalizeState(JSON.parse(raw)) : createInitialState();
    } catch (error) {
      console.warn("Не удалось прочитать локальный кэш.", error);
      return createInitialState();
    }
  }

  let state = loadLocalCache();
  let supabaseClient = null;
  let cloudReady = false;
  let adminUser = null;
  let isAdmin = false;
  let isSpinning = false;
  let toastTimer = 0;
  let spinFrame = 0;
  let saveTimer = 0;
  let saveQueue = Promise.resolve();
  let pendingRemotePayload = null;
  let lastFocusedElement = null;

  function setSyncStatus(status, label) {
    if (!els.syncStatus) return;
    els.syncStatus.dataset.status = status;
    els.syncStatus.title = label;
    els.syncStatusText.textContent = label;
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => els.toast.classList.remove("is-visible"), 2800);
  }

  function saveLocalCache() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      console.warn("Не удалось сохранить локальный кэш.", error);
    }
  }

  function persist(immediate = false) {
    saveLocalCache();
    if (!cloudReady || !isAdmin || !supabaseClient) return;
    clearTimeout(saveTimer);
    if (immediate) {
      saveTimer = 0;
      queueCloudSave();
    } else {
      saveTimer = window.setTimeout(() => {
        saveTimer = 0;
        queueCloudSave();
      }, 420);
    }
  }

  function queueCloudSave() {
    const payload = JSON.parse(JSON.stringify(state));
    saveQueue = saveQueue.catch(() => {}).then(async () => {
      const { error } = await supabaseClient.rpc("save_classroom_state", { p_payload: payload });
      if (error) {
        console.error("Cloud save failed:", error);
        setSyncStatus("error", "Ошибка сохранения");
        showToast("Не удалось сохранить изменения в облако. Проверь соединение.");
        return;
      }
      setSyncStatus("online", "Синхронизировано");
    });
    return saveQueue;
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
  const formatChance = value => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(value);
  const formatTime = timestamp => new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date(timestamp));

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
    els.drawButton.disabled = isSpinning || !cloudReady || available.length === 0;
    if (!cloudReady) {
      els.stageNote.textContent = cloudConfigurationReady()
        ? "Подключаем облако…"
        : "Нужно подключить облачную базу Supabase";
    } else if (available.length === 0) {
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
    els.adminSession.textContent = adminUser?.email || "Администратор";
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
      const weight = document.createElement("span");
      weight.className = "weight-label";
      weight.textContent = `Вес ${Number(person.weight).toFixed(1)}`;
      range.addEventListener("input", () => {
        person.weight = Math.round(Number(range.value) * 10) / 10;
        chance.textContent = absent.has(person.id) || person.weight === 0 ? "0%" : `${formatChance(chanceOf(person))}%`;
        weight.textContent = `Вес ${Number(person.weight).toFixed(1)}`;
        persist(false);
      });
      range.addEventListener("change", () => {
        persist(true);
        renderAdmin();
      });
      controls.append(range, weight);
      row.append(top, controls);
      els.adminList.append(row);
    });
  }

  function requireAdmin() {
    if (!cloudReady) {
      showToast("Облачная база ещё не подключена.");
      return false;
    }
    if (!isAdmin) {
      openSettingsGate();
      return false;
    }
    return true;
  }

  function setAbsent(id, shouldBeAbsent) {
    if (isSpinning) return showToast("Дождись завершения выбора.");
    if (!requireAdmin()) return;
    if (!state.students.some(person => person.id === id)) return;
    const current = new Set(state.absent);
    if (shouldBeAbsent) current.add(id); else current.delete(id);
    state.absent = [...current];
    persist(true);
    renderMain();
    if (!$("#absenceOverlay").hidden) renderAbsencePicker();
    if (!$("#settingsOverlay").hidden) renderAdmin();
  }

  function removeStudent(id) {
    if (!requireAdmin()) return;
    const person = state.students.find(item => item.id === id);
    if (!person || !window.confirm(`Удалить фамилию «${person.name}»?`)) return;
    state.students = state.students.filter(item => item.id !== id);
    state.absent = state.absent.filter(item => item !== id);
    persist(true);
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
    if (isSpinning) return showToast("Дождись завершения выбора.");
    if (!cloudReady) return showToast("Сначала подключи Supabase в js/config.js.");
    if (isAdmin) {
      renderAdmin();
      openOverlay("settingsOverlay");
      return;
    }
    els.adminEmail.value = "";
    els.pinInput.value = "";
    els.pinError.textContent = "";
    openOverlay("pinOverlay");
  }

  async function beginSettingsAfterLogin() {
    const { data, error } = await supabaseClient.rpc("is_classroom_admin");
    if (error || data !== true) {
      await supabaseClient.auth.signOut();
      adminUser = null;
      isAdmin = false;
      els.pinError.textContent = "У этого аккаунта нет прав администратора.";
      return false;
    }
    isAdmin = true;
    els.pinError.textContent = "";
    closeOverlay("pinOverlay");
    window.setTimeout(() => {
      renderAdmin();
      openOverlay("settingsOverlay");
    }, 240);
    return true;
  }

  function animateSelection(list) {
    return new Promise(resolve => {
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
          nextChange = now + 45 + Math.pow(eased, 2.8) * 390;
        }
        if (progress < 1) spinFrame = requestAnimationFrame(tick);
        else resolve();
      };
      spinFrame = requestAnimationFrame(tick);
    });
  }

  async function draw() {
    if (isSpinning) return;
    if (!cloudReady || !supabaseClient) return showToast("Нет подключения к общей базе.");
    const list = availableStudents();
    if (!list.length) return showToast("Некого выбирать. Проверь список и шансы.");

    isSpinning = true;
    renderMain();
    els.drawButton.classList.add("is-spinning");
    els.drawLabel.textContent = "Выбираем";
    els.resultCard.classList.remove("is-reveal");
    els.resultCard.classList.add("is-spinning");

    try {
      const drawPromise = supabaseClient.rpc("draw_classroom_student");
      await animateSelection(list);
      const { data, error } = await drawPromise;
      if (error) throw error;
      if (!data?.winner?.name || !data?.payload) throw new Error("Сервер вернул некорректный результат.");
      state = normalizeState(data.payload);
      saveLocalCache();
      finishDraw(data.winner);
    } catch (error) {
      console.error("Draw failed:", error);
      isSpinning = false;
      els.resultCard.classList.remove("is-spinning", "name-tick");
      els.drawButton.classList.remove("is-spinning");
      els.drawLabel.textContent = "Выбрать";
      renderMain();
      showToast(error.message?.includes("no_available_students") ? "Нет доступных участников." : "Не удалось связаться с базой. Попробуй ещё раз.");
    }
  }

  function finishDraw(chosen) {
    els.resultName.textContent = chosen.name;
    els.resultCard.classList.remove("is-spinning", "name-tick");
    els.resultCard.classList.add("is-reveal");
    els.drawButton.classList.remove("is-spinning");
    els.drawLabel.textContent = "Ещё раз";
    isSpinning = false;
    renderMain();
    if (navigator.vibrate) navigator.vibrate(18);

    if (pendingRemotePayload) {
      const remote = pendingRemotePayload;
      pendingRemotePayload = null;
      applyRemoteState(remote);
    }
  }

  function addStudent(name) {
    if (!requireAdmin()) return false;
    const normalized = cleanName(name);
    if (!normalized) return false;
    if (state.students.some(person => person.name.toLocaleLowerCase("ru") === normalized.toLocaleLowerCase("ru"))) {
      showToast("Такая фамилия уже есть.");
      return false;
    }
    state.students.push({ id: makeId(), name: normalized, weight: 1 });
    persist(true);
    renderMain();
    renderAdmin();
    renderAbsencePicker();
    return true;
  }

  function exportBackup() {
    const payload = { version: 2, exportedAt: new Date().toISOString(), data: state };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `history-classroom-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
    showToast("Резервная копия скачана.");
  }

  async function importBackup(file) {
    if (!file || !requireAdmin()) return;
    try {
      const parsed = JSON.parse(await file.text());
      const candidate = parsed.data || parsed;
      if (!candidate || !Array.isArray(candidate.students)) throw new Error("Неверный формат копии.");
      const next = normalizeState(candidate);
      if (next.students.length === 0) throw new Error("В копии нет фамилий.");
      state = next;
      persist(true);
      els.resultName.textContent = state.lastResult || "—";
      renderMain();
      renderAdmin();
      renderAbsencePicker();
      showToast("Данные отправлены в общую базу.");
    } catch (error) {
      showToast(error.message || "Не удалось прочитать копию.");
    }
  }

  function cloudConfigurationReady() {
    const url = String(CONFIG.SUPABASE_URL || "");
    const key = String(CONFIG.SUPABASE_PUBLISHABLE_KEY || "");
    return url.startsWith("https://") && !url.includes("ВСТАВЬ_") && key.length > 20 && !key.includes("ВСТАВЬ_");
  }

  function applyRemoteState(payload) {
    if (!payload || !Array.isArray(payload.students)) return;
    const next = normalizeState(payload);
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    saveLocalCache();
    renderMain();
    if (!$("#absenceOverlay").hidden) renderAbsencePicker();
    if (!$("#settingsOverlay").hidden && isAdmin) renderAdmin();
    showToast("Изменения синхронизированы.");
  }

  async function refreshAdminStatus(user) {
    adminUser = user || null;
    isAdmin = false;
    if (!adminUser || !supabaseClient) return;
    const { data, error } = await supabaseClient.rpc("is_classroom_admin");
    if (!error && data === true) isAdmin = true;
    if (!isAdmin && !$("#settingsOverlay").hidden) closeOverlay("settingsOverlay");
  }

  async function connectCloud() {
    if (!cloudConfigurationReady()) {
      setSyncStatus("error", "Нужна настройка");
      renderMain();
      return;
    }
    if (!window.supabase?.createClient) {
      setSyncStatus("error", "Нет библиотеки Supabase");
      showToast("Не удалось загрузить библиотеку Supabase. Проверь интернет.");
      renderMain();
      return;
    }

    setSyncStatus("connecting", "Подключение");
    supabaseClient = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });

    try {
      const { data, error } = await supabaseClient
        .from("classroom_state")
        .select("payload")
        .eq("id", 1)
        .single();
      if (error) throw error;
      state = normalizeState(data.payload);
      cloudReady = true;
      saveLocalCache();
      setSyncStatus("online", "Синхронизировано");
      if (state.lastResult) els.resultName.textContent = state.lastResult;
      renderMain();
      renderAbsencePicker();

      const { data: sessionData } = await supabaseClient.auth.getSession();
      await refreshAdminStatus(sessionData?.session?.user);

      supabaseClient.auth.onAuthStateChange((_event, session) => {
        window.setTimeout(() => refreshAdminStatus(session?.user), 0);
      });

      supabaseClient.channel("classroom-state-live")
        .on("postgres_changes", {
          event: "UPDATE",
          schema: "public",
          table: "classroom_state",
          filter: "id=eq.1"
        }, event => {
          const remotePayload = event.new?.payload;
          if (!remotePayload) return;
          if (isSpinning) pendingRemotePayload = remotePayload;
          else applyRemoteState(remotePayload);
        })
        .subscribe(status => {
          if (status === "SUBSCRIBED") setSyncStatus("online", "Синхронизировано");
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setSyncStatus("offline", "Нет синхронизации");
          }
        });
    } catch (error) {
      console.error("Cloud initialization failed:", error);
      cloudReady = false;
      setSyncStatus("offline", "Нет подключения");
      renderMain();
      showToast("Не удалось загрузить общую базу. Проверь настройки Supabase и подключение.");
    }
  }

  // Main interactions
  $("#settingsOpen").addEventListener("click", openSettingsGate);
  els.drawButton.addEventListener("click", draw);
  $("#absenceAdd").addEventListener("click", () => {
    if (isSpinning) return showToast("Дождись завершения выбора.");
    if (!requireAdmin()) return;
    renderAbsencePicker();
    openOverlay("absenceOverlay");
  });
  els.clearAbsences.addEventListener("click", () => {
    if (isSpinning) return showToast("Дождись завершения выбора.");
    if (!requireAdmin()) return;
    state.absent = [];
    persist(true);
    renderMain();
    renderAbsencePicker();
    showToast("Все снова участвуют.");
  });
  $("#clearHistory").addEventListener("click", () => {
    if (!requireAdmin()) return;
    state.history = [];
    persist(true);
    renderHistory();
    showToast("История очищена.");
  });

  // Modal handling
  $("[data-close]") && $$("[data-close]").forEach(button => button.addEventListener("click", () => closeOverlay(button.dataset.close)));
  $$(".overlay").forEach(overlay => {
    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeOverlay(overlay.id);
    });
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeTopOverlay();
  });

  // Secure email/password login — the email must be added to classroom_admins in Supabase.
  $("#pinForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!supabaseClient || !cloudReady) {
      els.pinError.textContent = "Облачная база не подключена.";
      return;
    }
    const email = els.adminEmail.value.trim();
    const password = els.pinInput.value;
    if (!email || !password) return;
    els.loginButton.disabled = true;
    els.loginButton.textContent = "Проверяем…";
    els.pinError.textContent = "";
    try {
      const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (error) throw error;
      adminUser = data.user;
      const allowed = await beginSettingsAfterLogin();
      if (!allowed) await supabaseClient.auth.signOut();
    } catch (error) {
      console.error("Admin login failed:", error);
      els.pinError.textContent = "Не удалось войти. Проверь почту и пароль.";
    } finally {
      els.loginButton.disabled = false;
      els.loginButton.textContent = "Войти";
    }
  });

  $("#signOutButton").addEventListener("click", async () => {
    if (!supabaseClient) return;
    await supabaseClient.auth.signOut();
    adminUser = null;
    isAdmin = false;
    closeOverlay("settingsOverlay");
    showToast("Ты вышел из панели администратора.");
  });

  $("#addStudentForm").addEventListener("submit", event => {
    event.preventDefault();
    const input = $("#newStudentName");
    if (addStudent(input.value)) input.value = "";
  });

  $("#exportData").addEventListener("click", exportBackup);
  $("#importFile").addEventListener("change", event => {
    importBackup(event.target.files?.[0]);
    event.target.value = "";
  });
  $("#resetData").addEventListener("click", () => {
    if (!requireAdmin()) return;
    if (!window.confirm("Вернуть исходные 17 фамилий? Текущие изменения будут заменены.")) return;
    state = createInitialState();
    persist(true);
    els.resultName.textContent = "—";
    renderMain();
    renderAdmin();
    renderAbsencePicker();
    showToast("Исходный список восстановлен.");
  });

  // First render uses a device cache only while the shared database loads.
  if (state.lastResult) els.resultName.textContent = state.lastResult;
  renderMain();
  renderAbsencePicker();
  connectCloud();

  // Service worker caches the app shell; Supabase data always comes from the network.
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Offline shell not enabled:", error));
    }, { once: true });
  }
})();
