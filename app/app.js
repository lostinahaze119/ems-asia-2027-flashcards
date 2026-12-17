(() => {
  const ALL_CARDS = window.EMS_CARDS || [];
  const CONFIG = window.EMS_CONFIG || {};
  const GAS_URL = (CONFIG.GAS_WEB_APP_URL || "").trim();
  const CATEGORIES = ["全部", "開場", "X", "C-spine", "A", "B", "C", "D", "E"];

  const STORAGE_USER = "ems2027_user_v1";
  const STORAGE_MASTERED = "ems2027_mastered_v1";
  const STORAGE_LOGS = "ems2027_local_logs_v1";
  const STORAGE_APIKEY = "ems2027_gemini_key_v1";

  let user = JSON.parse(localStorage.getItem(STORAGE_USER) || "null");

  let state = {
    view: "study", // 'study' | 'dashboard'
    category: "全部",
    onlyUnmastered: false,
    shuffled: false,
    deck: [...ALL_CARDS],
    index: 0,
    flipped: false,
    rate: 1.0,
    mastered: new Set(JSON.parse(localStorage.getItem(STORAGE_MASTERED) || "[]")),
    localLogs: JSON.parse(localStorage.getItem(STORAGE_LOGS) || "[]"),
    speechMode: "fast",
    practiceTier: "minimal",
    speechOpen: false,
    isRecording: false,
    selectedRole: "EMT-P",
  };

  let currentAudio = null;
  let recognition = null;
  let mediaRecorder = null;
  let audioChunks = [];
  let recordTimer = null;
  let recordSeconds = 0;

  // DOM refs
  const loginOverlay = document.getElementById("loginOverlay");
  const loginNameInput = document.getElementById("loginNameInput");
  const loginPassInput = document.getElementById("loginPassInput");
  const passcodeWrap = document.getElementById("passcodeWrap");
  const loginSubmitBtn = document.getElementById("loginSubmitBtn");
  const loginError = document.getElementById("loginError");
  const userPill = document.getElementById("userPill");
  const categoryBar = document.getElementById("categoryBar");
  const flashcardEl = document.getElementById("flashcard");
  const masteredStats = document.getElementById("masteredStats");
  const flipBtn = document.getElementById("flipBtn");
  const masterBtn = document.getElementById("masterBtn");
  const prevBtn = document.getElementById("prevBtn");
  const nextBtn = document.getElementById("nextBtn");
  const unmasteredBtn = document.getElementById("unmasteredBtn");
  const shuffleBtn = document.getElementById("shuffleBtn");
  const speechPanel = document.getElementById("speechPanel");
  const targetPreview = document.getElementById("targetPreview");
  const micBtn = document.getElementById("micBtn");
  const evalResult = document.getElementById("evalResult");
  const closeSpeechBtn = document.getElementById("closeSpeechBtn");
  const settingsBtn = document.getElementById("settingsBtn");
  const settingsModal = document.getElementById("settingsModal");
  const settingsUserInfo = document.getElementById("settingsUserInfo");
  const apiKeyInput = document.getElementById("apiKeyInput");
  const saveKeyBtn = document.getElementById("saveKeyBtn");
  const closeModalBtn = document.getElementById("closeModalBtn");
  const resetProgressBtn = document.getElementById("resetProgressBtn");
  const switchUserBtn = document.getElementById("switchUserBtn");
  const refreshDashBtn = document.getElementById("refreshDashBtn");
  const syncBannerSlot = document.getElementById("syncBannerSlot");
  const memberLeaderboard = document.getElementById("memberLeaderboard");
  const weakCardsList = document.getElementById("weakCardsList");
  const recentLogsList = document.getElementById("recentLogsList");

  // --- Cloud GAS Helper (text/plain avoids CORS preflight) ---
  async function callGas(payload) {
    if (!GAS_URL) return null;
    const resp = await fetch(GAS_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    return resp.json();
  }

  function saveUser(u) {
    user = u;
    localStorage.setItem(STORAGE_USER, JSON.stringify(u));
    updateUserBadge();
  }

  function updateUserBadge() {
    if (user && user.userName) {
      userPill.textContent = `👤 ${user.userName}`;
    } else {
      userPill.textContent = "👤 未登入";
    }
  }

  function saveMastered() {
    const arr = [...state.mastered];
    localStorage.setItem(STORAGE_MASTERED, JSON.stringify(arr));
    if (GAS_URL && user) {
      callGas({
        action: "syncMastery",
        passcode: user.passcode,
        userName: user.userName,
        role: user.role,
        masteredIds: arr,
      }).catch(() => {});
    }
  }

  function recordPractice(card, tier, mode, score, feedback) {
    const entry = {
      ts: new Date().toISOString(),
      userName: user ? user.userName : "本機使用者",
      role: user ? user.role : "EMT-P",
      cardId: card.id,
      cardZh: card.zh,
      tier: tier === "minimal" ? "極簡版" : "道地版",
      mode: mode === "fast" ? "即時比對" : "AI考官",
      score: Number(score || 0),
      feedback: String(feedback || "").slice(0, 300),
    };
    state.localLogs.unshift(entry);
    state.localLogs = state.localLogs.slice(0, 60);
    localStorage.setItem(STORAGE_LOGS, JSON.stringify(state.localLogs));

    if (GAS_URL && user) {
      callGas({
        action: "logPractice",
        passcode: user.passcode,
        ...entry,
      }).catch(() => {});
    }
  }

  // --- Login Flow (One-Time per Device) ---
  function openLoginModal() {
    loginError.textContent = "";
    passcodeWrap.style.display = GAS_URL ? "block" : "none";
    if (user) {
      loginNameInput.value = user.userName || "";
      loginPassInput.value = user.passcode || "";
    }
    loginOverlay.classList.add("open");
    setTimeout(() => loginNameInput.focus(), 100);
  }

  document.querySelectorAll(".role-opt").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".role-opt").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.selectedRole = btn.dataset.role;
    };
  });

  loginSubmitBtn.onclick = async () => {
    const name = loginNameInput.value.trim();
    const pass = loginPassInput.value.trim() || "ems2027";
    if (!name) {
      loginError.textContent = "請先輸入您的名字或暱稱！";
      return;
    }

    loginError.textContent = "";
    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = GAS_URL ? "連線驗證中..." : "進入中...";

    try {
      if (GAS_URL) {
        const res = await callGas({
          action: "login",
          userName: name,
          role: state.selectedRole,
          passcode: pass,
        });
        if (!res || !res.ok) {
          loginError.textContent = (res && res.error) || "連線失敗，請檢查網路或通關碼。";
          return;
        }
        // Merge cloud mastered IDs with local
        if (Array.isArray(res.masteredIds) && res.masteredIds.length) {
          res.masteredIds.forEach((id) => state.mastered.add(id));
          localStorage.setItem(STORAGE_MASTERED, JSON.stringify([...state.mastered]));
        }
      }

      saveUser({ userName: name, role: state.selectedRole, passcode: pass });
      loginOverlay.classList.remove("open");
      render();
    } catch (err) {
      loginError.textContent = "雲端連線失敗：" + err.message;
    } finally {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = "開始練習（本機長期記住）";
    }
  };

  // --- View Switching ---
  document.querySelectorAll(".main-tab").forEach((tab) => {
    tab.onclick = () => {
      const target = tab.dataset.view;
      state.view = target;
      document.querySelectorAll(".main-tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById("viewStudy").classList.toggle("active", target === "study");
      document.getElementById("viewDashboard").classList.toggle("active", target === "dashboard");
      if (target === "dashboard") {
        stopAudio();
        stopAnyRecording();
        loadDashboard();
      }
    };
  });

  // --- Flashcard Helpers ---
  function getAudienceBadgeClass(aud) {
    if (aud === "對患者") return "badge-patient";
    if (aud === "對隊友") return "badge-team";
    return "badge-examiner";
  }

  function rebuildDeck() {
    let list = ALL_CARDS.filter((c) => {
      if (state.category !== "全部" && c.category !== state.category) return false;
      if (state.onlyUnmastered && state.mastered.has(c.id)) return false;
      return true;
    });
    if (state.shuffled) {
      list = [...list];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
    }
    state.deck = list;
    state.index = 0;
    state.flipped = false;
    closeSpeechPanel();
    render();
  }

  function jumpToCard(cardId) {
    state.category = "全部";
    state.onlyUnmastered = false;
    state.shuffled = false;
    renderCategories();
    state.deck = [...ALL_CARDS];
    const idx = state.deck.findIndex((c) => c.id === cardId);
    state.index = idx >= 0 ? idx : 0;
    state.flipped = true;
    document.querySelector('.main-tab[data-view="study"]').click();
    render();
  }

  function currentCard() {
    return state.deck.length ? state.deck[state.index] : null;
  }

  function stopAudio() {
    if (currentAudio) {
      try {
        currentAudio.pause();
        currentAudio.currentTime = 0;
        currentAudio.removeAttribute("src");
        currentAudio.load();
      } catch (_) {}
      currentAudio = null;
    }
    document.querySelectorAll(".audio-btn.playing").forEach((b) => b.classList.remove("playing"));
  }

  function playCardAudio(tier, btnEl) {
    const card = currentCard();
    if (!card) return;
    stopAudio();
    const src = tier === "minimal" ? card.audioMinimal : card.audioNative;
    const audio = new Audio(src);
    audio.playbackRate = state.rate;
    currentAudio = audio;
    if (btnEl) btnEl.classList.add("playing");

    audio.onended = () => { if (btnEl) btnEl.classList.remove("playing"); };
    audio.onerror = () => {
      if (btnEl) btnEl.classList.remove("playing");
      if ("speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance(tier === "minimal" ? card.minimal : card.native);
        u.lang = "en-US";
        u.rate = state.rate;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      }
    };
    audio.play().catch(() => { if (btnEl) btnEl.classList.remove("playing"); });
  }

  function renderCategories() {
    categoryBar.innerHTML = "";
    CATEGORIES.forEach((cat) => {
      const btn = document.createElement("button");
      btn.className = "chip" + (state.category === cat ? " active" : "");
      btn.textContent = cat;
      btn.onclick = () => {
        state.category = cat;
        renderCategories();
        rebuildDeck();
      };
      categoryBar.appendChild(btn);
    });
  }

  function render() {
    const total = state.deck.length;
    const card = currentCard();
    unmasteredBtn.classList.toggle("active", state.onlyUnmastered);
    shuffleBtn.classList.toggle("active", state.shuffled);

    if (!card) {
      masteredStats.textContent = `00 / 00 · 已熟記 ${state.mastered.size} 張`;
      flashcardEl.className = "flashcard front-mode";
      flashcardEl.innerHTML = `
        <div class="front-body">
          <div class="front-zh">🎉 此分類已全部熟記！</div>
          <div class="front-context">可取消「只練未熟記」或切換其他 XABCDE 分類繼續衝刺。</div>
        </div>
      `;
      flipBtn.disabled = true;
      masterBtn.disabled = true;
      return;
    }

    flipBtn.disabled = false;
    masterBtn.disabled = false;
    const num = String(state.index + 1).padStart(2, "0");
    const den = String(total).padStart(2, "0");
    masteredStats.textContent = `${num} / ${den} · 已熟記 ${state.mastered.size} / ${ALL_CARDS.length} 張`;

    const isDone = state.mastered.has(card.id);
    masterBtn.classList.toggle("is-done", isDone);
    masterBtn.textContent = isDone ? "已熟記 ✓" : "標記熟記";

    const audClass = getAudienceBadgeClass(card.audience);

    if (!state.flipped) {
      flashcardEl.className = "flashcard front-mode";
      flipBtn.textContent = "翻面看解答";
      flashcardEl.innerHTML = `
        <div class="card-meta">
          <span class="badge ${audClass}">${card.audience} ${card.audienceEn}</span>
          <span class="badge-stage">${card.stageLabel}</span>
        </div>
        <div class="front-body">
          <div class="front-zh">${card.zh}</div>
          <div class="front-context">情境：${card.context}</div>
        </div>
        <div class="front-hint">點擊卡片翻面看英文與發音 ↻</div>
      `;
    } else {
      flashcardEl.className = "flashcard back-mode";
      flipBtn.textContent = "翻回正面";
      flashcardEl.innerHTML = `
        <div class="card-meta">
          <span class="badge ${audClass}">${card.audience} ${card.audienceEn}</span>
          <button class="flip-back-btn" id="inlineFlipBack">↻ 翻回正面</button>
        </div>
        <div class="back-zh">${card.zh}</div>

        <div class="tier-box tier-minimal">
          <div class="tier-top">
            <div class="tier-info">
              <div class="tier-label">⚡ 極簡生存版 (2–4字)</div>
              <div class="tier-en">${card.minimal}</div>
            </div>
            <button class="audio-btn" id="playMinBtn" aria-label="播放極簡版語音">🔊</button>
          </div>
          ${IS_MOBILE ? "" : `<div class="tier-actions"><button class="practice-trigger ${state.speechOpen && state.practiceTier === "minimal" ? "active" : ""}" id="pracMinBtn">🎙️ 跟讀評分</button></div>`}
        </div>

        <div class="tier-box tier-native">
          <div class="tier-top">
            <div class="tier-info">
              <div class="tier-label">🌟 道地實戰版 (Native)</div>
              <div class="tier-en">${card.native}</div>
            </div>
            <button class="audio-btn" id="playNatBtn" aria-label="播放道地版語音">🔊</button>
          </div>
          ${IS_MOBILE ? "" : `<div class="tier-actions"><button class="practice-trigger ${state.speechOpen && state.practiceTier === "native" ? "active" : ""}" id="pracNatBtn">🎙️ 跟讀評分</button></div>`}
        </div>

        <div class="tip-strip">💡 ${card.tip}</div>
      `;

      document.getElementById("inlineFlipBack").onclick = (e) => { e.stopPropagation(); toggleFlip(); };
      const playMinBtn = document.getElementById("playMinBtn");
      const playNatBtn = document.getElementById("playNatBtn");
      playMinBtn.onclick = (e) => { e.stopPropagation(); playCardAudio("minimal", playMinBtn); };
      playNatBtn.onclick = (e) => { e.stopPropagation(); playCardAudio("native", playNatBtn); };
      const pracMinBtn = document.getElementById("pracMinBtn");
      const pracNatBtn = document.getElementById("pracNatBtn");
      if (pracMinBtn) pracMinBtn.onclick = (e) => { e.stopPropagation(); openSpeechPanel("minimal"); };
      if (pracNatBtn) pracNatBtn.onclick = (e) => { e.stopPropagation(); openSpeechPanel("native"); };
    }

    updateSpeechPreview();
  }

  function toggleFlip() {
    stopAudio();
    state.flipped = !state.flipped;
    if (!state.flipped) closeSpeechPanel();
    render();
  }

  function go(delta) {
    if (!state.deck.length) return;
    stopAudio();
    stopAnyRecording();
    state.index = (state.index + delta + state.deck.length) % state.deck.length;
    state.flipped = false;
    closeSpeechPanel();
    render();
  }

  // --- Speech Practice ---
  function setSpeechMode(mode) {
    stopAnyRecording();
    state.speechMode = mode;
    document.querySelectorAll(".mode-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.mode === mode);
    });
    evalResult.classList.remove("visible");
    updateSpeechPreview();
  }

  function openSpeechPanel(tier) {
    state.practiceTier = tier;
    state.speechOpen = true;
    // On iOS Safari, webkitSpeechRecognition is notoriously unreliable after 1st use;
    // default to MediaRecorder + Gemini AI Examiner which works reliably every time on iPhone!
    if (IS_IOS && state.speechMode === "fast") {
      setSpeechMode("ai");
    }
    speechPanel.classList.add("open");
    evalResult.classList.remove("visible");
    evalResult.innerHTML = "";
    updateSpeechPreview();
    render();
    speechPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function closeSpeechPanel() {
    stopAnyRecording();
    state.speechOpen = false;
    speechPanel.classList.remove("open");
    evalResult.classList.remove("visible");
  }

  function getTargetSentence() {
    const card = currentCard();
    if (!card) return "";
    return state.practiceTier === "minimal" ? card.minimal : card.native;
  }

  function updateSpeechPreview() {
    const card = currentCard();
    if (!card || !state.speechOpen) return;
    const label = state.practiceTier === "minimal" ? "⚡ 極簡生存版" : "🌟 道地實戰版";
    targetPreview.innerHTML = `練習目標（${label}）：<strong>${getTargetSentence()}</strong>`;
    if (!state.isRecording) {
      micBtn.textContent = state.speechMode === "fast"
        ? "🎙️ 點擊開始即時跟讀"
        : "🤖 點擊錄音，送交 AI 考官精評";
    }
  }

  let recognitionUserStopped = false;
  let sharedRecognition = null;
  const IS_IOS = /iP(hone|ad|od)/i.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const IS_MOBILE = IS_IOS || /Android|webOS|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent || "");

  function teardownRecognition(abortIt) {
    if (!recognition) return;
    const old = recognition;
    recognition = null;
    try {
      if (abortIt) old.abort();
      else old.stop();
    } catch (_) {}
  }

  function stopAnyRecording() {
    recognitionUserStopped = true;
    state.isRecording = false;
    micBtn.classList.remove("recording");
    if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
    }
    if (wavSession) {
      const sess = wavSession;
      wavSession = null;
      try { sess.processor.disconnect(); } catch (_) {}
      try { sess.source.disconnect(); } catch (_) {}
      try { sess.gain.disconnect(); } catch (_) {}
      try { sess.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
    }
    updateSpeechPreview();
  }

  let fastLastHeard = "";
  let fastGotFinal = false;

  function finishFastSpeechGracefully() {
    if (!recognition) {
      stopAnyRecording();
      return;
    }
    recognitionUserStopped = true;
    micBtn.textContent = "⏳ 正在結算分數...";
    const activeRec = recognition;
    try {
      activeRec.stop();
    } catch (_) {
      stopAnyRecording();
      return;
    }
    setTimeout(() => {
      if (state.isRecording && recognition === activeRec) {
        recognition = null;
        state.isRecording = false;
        micBtn.classList.remove("recording");
        updateSpeechPreview();
        if (!fastGotFinal) {
          if (fastLastHeard) {
            fastGotFinal = true;
            renderFastDiff(getTargetSentence(), fastLastHeard);
          } else {
            evalResult.classList.add("visible");
            evalResult.innerHTML = `
              🤫 <strong>iPhone Safari 內建聽寫沒有回傳文字</strong><br />
              （這是 iOS Safari 內建語音引擎的已知限制）。<br />
              👉 強烈建議點上方 <strong>「🤖 AI 考官精評」</strong>，直接錄音交給 Gemini 評分，連續測 50 次都不會卡！
            `;
          }
        }
      }
    }, 1500);
  }

  function startFastSpeechCheck() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      evalResult.classList.add("visible");
      evalResult.innerHTML = `<strong>⚠️ 此瀏覽器不支援免費即時語音辨識</strong><br />請切換上方 <strong>「🤖 AI 考官精評」</strong>！`;
      return;
    }

    stopAudio();
    recognitionUserStopped = false;
    fastLastHeard = "";
    fastGotFinal = false;

    // On iOS Safari, reusing ONE single SpeechRecognition instance (without calling abort() beforehand)
    // avoids the infamous WebKit bug where the 2nd instance goes deaf.
    const rec = IS_IOS ? (sharedRecognition || (sharedRecognition = new SpeechRec())) : new SpeechRec();
    recognition = rec;
    rec.lang = "en-US";
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      if (rec !== recognition) return;
      let transcript = "";
      let isFinal = false;
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
        if (event.results[i].isFinal) isFinal = true;
      }
      transcript = transcript.trim();
      if (transcript) {
        fastLastHeard = transcript;
        evalResult.classList.add("visible");
        if (isFinal) {
          fastGotFinal = true;
          renderFastDiff(getTargetSentence(), transcript);
        } else {
          evalResult.innerHTML = `🎙️ 即時聽寫中：<em>"${transcript}"</em>`;
        }
      }
    };

    rec.onerror = (event) => {
      if (rec !== recognition) return;
      const err = event.error || "";
      if (fastGotFinal) return;
      if (err === "aborted" && recognitionUserStopped) return;
      if (err === "no-speech" && fastLastHeard) return;

      let msg = `⚠️ 辨識中斷（${err}），請再點一次試試看。`;
      if (err === "not-allowed" || err === "service-not-allowed") {
        msg = "⚠️ 麥克風權限被拒絕，請至 Safari 網址列左側「網站設定 → 麥克風 → 允許」。";
      } else if (err === "no-speech") {
        msg = "🤫 沒有偵測到聲音，請靠近麥克風再唸一次（或改用「🤖 AI 考官精評」更穩）！";
      } else if (err === "network") {
        msg = "📡 瀏覽器語音辨識連線不穩，建議切換「🤖 AI 考官精評」。";
      } else if (err === "aborted") {
        msg = "🔄 麥克風剛切換完畢，請再點一次即可開始！";
      }
      evalResult.classList.add("visible");
      evalResult.innerHTML = msg;
    };

    rec.onend = () => {
      if (rec !== recognition) return;
      recognition = null;
      state.isRecording = false;
      micBtn.classList.remove("recording");
      updateSpeechPreview();

      if (!fastGotFinal) {
        if (fastLastHeard) {
          fastGotFinal = true;
          renderFastDiff(getTargetSentence(), fastLastHeard);
        } else {
          evalResult.classList.add("visible");
          evalResult.innerHTML = `
            🤫 <strong>沒有收到英文聲音</strong><br />
            iPhone Safari 內建聽寫偶爾會漏接第二次語音，建議改點上方 <strong>「🤖 AI 考官精評」</strong>（直接錄音給 Gemini 聽，最穩定）！
          `;
        }
      }
    };

    state.isRecording = true;
    micBtn.classList.add("recording");
    micBtn.textContent = "⏹️ 聆聽中... 唸完請點我評分";
    evalResult.classList.add("visible");
    evalResult.innerHTML = "🎙️ 正在聆聽... 請直接唸出英文";

    try {
      rec.start();
    } catch (e) {
      recognition = null;
      state.isRecording = false;
      micBtn.classList.remove("recording");
      updateSpeechPreview();
      evalResult.classList.add("visible");
      evalResult.innerHTML = "🔄 語音引擎剛結束上一輪，請等 1 秒再點一次即可！";
    }
  }

  function normalizeWords(str) {
    return str.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  }

  function renderFastDiff(target, spoken) {
    const tWords = normalizeWords(target);
    const sSet = new Set(normalizeWords(spoken));
    let matched = 0;
    const chips = tWords.map((w) => {
      if (sSet.has(w)) { matched++; return `<span class="w-ok">${w}</span>`; }
      return `<span class="w-miss">${w}</span>`;
    });
    const score = tWords.length ? Math.round((matched / tWords.length) * 100) : 0;
    let verdict = "👍 發音清楚達標！";
    if (score < 60) verdict = "💪 先用 0.85x 再聽一次女聲，特別注意紅字發音！";
    else if (score < 90) verdict = "👌 很接近了！紅字部分再咬清楚一點。";

    evalResult.classList.add("visible");
    evalResult.innerHTML = `
      <div class="score-row">
        <strong>⚡ 即時逐字比對結果</strong>
        <span class="score-badge">${score}%</span>
      </div>
      <div>系統聽到：<em>"${spoken}"</em></div>
      <div class="word-diff">${chips.join("")}</div>
      <div>${verdict}</div>
    `;

    const card = currentCard();
    if (card) recordPractice(card, state.practiceTier, "fast", score, `聽到：${spoken}`);
  }

  // --- iOS-proof Web Audio PCM WAV Recorder (replaces flaky iOS MediaRecorder) ---
  let sharedAudioCtx = null;
  let wavSession = null;

  function encodeMonoWav(chunks, inputSampleRate, targetSampleRate) {
    let totalLen = 0;
    for (let i = 0; i < chunks.length; i++) totalLen += chunks[i].length;
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      merged.set(chunks[i], offset);
      offset += chunks[i].length;
    }

    // Downsample to 16kHz mono for small payload & crisp speech clarity
    const ratio = inputSampleRate / targetSampleRate;
    const outLen = Math.max(1, Math.round(merged.length / ratio));
    const samples = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = Math.min(merged.length - 1, Math.floor(i * ratio));
      const s = Math.max(-1, Math.min(1, merged[idx]));
      samples[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }

    const buf = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buf);
    const writeStr = (pos, str) => { for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i)); };

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, targetSampleRate, true);
    view.setUint32(28, targetSampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, samples.length * 2, true);

    let p = 44;
    for (let i = 0; i < samples.length; i++, p += 2) {
      view.setInt16(p, samples[i], true);
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  async function stopWavAndEvaluate() {
    if (!wavSession) return;
    const sess = wavSession;
    wavSession = null;
    if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }
    state.isRecording = false;
    micBtn.classList.remove("recording");

    try { sess.processor.disconnect(); } catch (_) {}
    try { sess.source.disconnect(); } catch (_) {}
    try { sess.gain.disconnect(); } catch (_) {}
    try { sess.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}

    if (!sess.chunks.length) {
      micBtn.disabled = false;
      updateSpeechPreview();
      evalResult.classList.add("visible");
      evalResult.innerHTML = "🤫 沒有收到麥克風聲音，請靠近手機麥克風再試一次！";
      return;
    }

    const blob = encodeMonoWav(sess.chunks, sess.sampleRate, 16000);
    if (blob.size < 2000) {
      micBtn.disabled = false;
      updateSpeechPreview();
      evalResult.classList.add("visible");
      evalResult.innerHTML = "🤫 錄音時間太短，請說完完整句子再點停止！";
      return;
    }

    micBtn.disabled = true;
    micBtn.textContent = "⏳ AI 考官評分中...";
    await evaluateWithGemini(blob, "audio/wav", sess.localKey);
    micBtn.disabled = false;
    updateSpeechPreview();
  }

  async function startAiRecording() {
    const localKey = (localStorage.getItem(STORAGE_APIKEY) || "").trim();
    if (!GAS_URL && !localKey) {
      settingsModal.classList.add("open");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      evalResult.classList.add("visible");
      evalResult.innerHTML = "⚠️ 無法存取麥克風（請透過 HTTPS 網址開啟並允許權限）。";
      return;
    }

    stopAudio();
    teardownRecognition(true);
    if (recordTimer) { clearInterval(recordTimer); recordTimer = null; }

    // Create / resume AudioContext synchronously inside user click for iOS Safari
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === "suspended") {
      try { await sharedAudioCtx.resume(); } catch (_) {}
    }

    evalResult.classList.add("visible");
    evalResult.innerHTML = "🎙️ 正在啟動麥克風...";

    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });

      const source = sharedAudioCtx.createMediaStreamSource(stream);
      const processor = sharedAudioCtx.createScriptProcessor(4096, 1, 1);
      const gain = sharedAudioCtx.createGain();
      gain.gain.value = 0; // silent monitor so iOS keeps processing without echo

      const chunks = [];
      let peakLevel = 0;

      processor.onaudioprocess = (e) => {
        if (!wavSession) return;
        const input = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(input));
        let max = 0;
        for (let i = 0; i < input.length; i += 16) {
          const v = Math.abs(input[i]);
          if (v > max) max = v;
        }
        peakLevel = max;
      };

      source.connect(processor);
      processor.connect(gain);
      gain.connect(sharedAudioCtx.destination);

      wavSession = {
        stream,
        source,
        processor,
        gain,
        chunks,
        sampleRate: sharedAudioCtx.sampleRate || 44100,
        localKey
      };

      state.isRecording = true;
      recordSeconds = 0;
      micBtn.classList.add("recording");
      micBtn.textContent = "⏹️ 錄音中 (0s) — 唸完請點我評分";
      evalResult.innerHTML = "🎙️ 收音中... 請唸出英文";

      let ticks = 0;
      recordTimer = setInterval(() => {
        ticks++;
        const sec = Math.floor(ticks / 2);
        const bars = "▮".repeat(Math.min(8, Math.max(1, Math.round(peakLevel * 28))));
        micBtn.textContent = `⏹️ 錄音中 (${sec}s) — 唸完請點我評分`;
        evalResult.innerHTML = `🎙️ 收音中（音量：${bars}）請唸完後點擊上方停止`;
        if (sec >= 12) stopWavAndEvaluate();
      }, 500);
    } catch (err) {
      if (stream) stream.getTracks().forEach((t) => t.stop());
      wavSession = null;
      state.isRecording = false;
      micBtn.classList.remove("recording");
      micBtn.disabled = false;
      updateSpeechPreview();
      evalResult.classList.add("visible");
      evalResult.innerHTML = `⚠️ 麥克風啟動失敗（${err.name || "Error"}）：${err.message}`;
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onloadend = () => resolve(String(r.result || "").split(",")[1] || "");
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  async function evaluateWithGemini(blob, mimeType, localKey) {
    evalResult.classList.add("visible");
    evalResult.innerHTML = "🤖 Gemini AI 考官正在聆聽您的發音與語氣...";

    const card = currentCard();
    const target = getTargetSentence();
    const prompt = `你是一位 EMS Asia 2027 國際院前急救競賽的英語口說評審與發音教練。
請仔細聆聽這段台灣救護員練習的英文錄音，並與目標句比對：
- 目標英文句：${target}
- 說話對象：${card.audience} (${card.audienceEn})
- 情境：${card.zh}

請用「繁體中文」簡潔、溫暖、具體地回覆（總長度 120 字內）：
1. 總分（例如：88分）＋ 發音 / 流暢度 / 語氣（各 1-5 顆星）
2. 聽到的英文內容
3. 具體發音或重音改進建議
4. 針對「${card.audience}」的語氣提醒`;

    try {
      const b64 = await blobToBase64(blob);
      let reply = "";
      let parsedScore = 0;

      if (GAS_URL && user) {
        const res = await callGas({
          action: "aiEvaluate",
          passcode: user.passcode,
          prompt,
          audioBase64: b64,
          mimeType,
        });
        if (!res || !res.ok) throw new Error((res && res.error) || "GAS AI 評分失敗");
        reply = res.reply || "";
        parsedScore = res.score || 0;
      } else {
        const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
          method: "POST",
          headers: { "x-goog-api-key": localKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "gemini-4-hydrogen",
            input: [
              { type: "text", text: prompt },
              { type: "audio", data: b64, mime_type: mimeType },
            ],
          }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        for (const step of data.steps || []) {
          if (step.type === "model_output") {
            for (const item of step.content || []) {
              if (item.type === "text" && item.text) reply += item.text;
            }
          }
        }
        const m = reply.match(/(\d{1,3})\s*分/);
        if (m) parsedScore = Math.min(100, parseInt(m[1], 10));
      }

      evalResult.innerHTML = `
        <strong>🤖 Gemini AI 考官精評</strong>
        <div style="margin-top:6px; white-space: pre-wrap;">${reply || "無法解析回覆，請再試一次。"}</div>
      `;
      if (card) recordPractice(card, state.practiceTier, "ai", parsedScore, reply);
    } catch (err) {
      evalResult.innerHTML = `⚠️ AI 評分失敗：${err.message}`;
    } finally {
      state.isRecording = false;
      micBtn.classList.remove("recording");
      updateSpeechPreview();
    }
  }

  // --- Team Dashboard ---
  function formatTime(iso) {
    if (!iso) return "尚未練習";
    try {
      const d = new Date(iso);
      return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    } catch (_) { return ""; }
  }

  function renderDashboardData(data) {
    const members = data.members || [];
    const weakCards = data.weakCards || [];
    const recentLogs = data.recentLogs || [];

    if (!members.length) {
      memberLeaderboard.innerHTML = `<div style="font-size:13px; color:#64748B;">目前尚無隊員練習紀錄，快去完成第一句跟讀吧！</div>`;
    } else {
      memberLeaderboard.innerHTML = members.map((m, idx) => {
        const pct = Math.min(100, Math.round((m.masteredCount / ALL_CARDS.length) * 100));
        const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : idx === 2 ? "🥉" : "🏅";
        return `
          <div class="member-row">
            <div class="member-top">
              <div class="member-name">${medal} ${m.userName} <span class="role-tag">${m.role}</span></div>
              <div class="member-metrics">平均 ${m.avgScore || "-"} 分 · ${m.practiceCount} 次跟讀</div>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%"></div></div>
            <div class="member-sub">
              <span>已熟記 ${m.masteredCount} / ${ALL_CARDS.length} 張 (${pct}%)</span>
              <span>最後上線：${formatTime(m.lastActive)}</span>
            </div>
          </div>
        `;
      }).join("");
    }

    if (!weakCards.length) {
      weakCardsList.innerHTML = `<div style="font-size:13px; color:#64748B;">累積幾次跟讀後，系統會自動抓出全隊最容易卡關的句子！</div>`;
    } else {
      weakCardsList.innerHTML = weakCards.map((w) => `
        <div class="weak-item" data-card-id="${w.cardId}">
          <div class="weak-title">#${w.cardId} ${w.cardZh} <small style="color:#64748B;">(${w.attempts}次)</small></div>
          <div class="weak-score">均 ${w.avgScore}% ›</div>
        </div>
      `).join("");
      weakCardsList.querySelectorAll(".weak-item").forEach((el) => {
        el.onclick = () => jumpToCard(el.dataset.cardId);
      });
    }

    if (!recentLogs.length) {
      recentLogsList.innerHTML = `<div style="font-size:13px; color:#64748B;">尚無跟讀紀錄</div>`;
    } else {
      recentLogsList.innerHTML = recentLogs.slice(0, 15).map((l) => `
        <div class="log-item">
          <div class="log-meta">
            <strong>${l.userName}（${l.role}）· #${l.cardId} ${l.tier}</strong>
            <span>${formatTime(l.ts)}</span>
          </div>
          <div>${l.cardZh} — <strong>${l.mode} ${l.score ? l.score + "分" : ""}</strong></div>
          ${l.feedback ? `<div style="color:#64748B; margin-top:2px;">${l.feedback.slice(0, 120)}</div>` : ""}
        </div>
      `).join("");
    }
  }

  async function loadDashboard() {
    if (!GAS_URL) {
      syncBannerSlot.innerHTML = `
        <div class="sync-banner">
          📡 <strong>目前為本機單機預覽模式</strong>（只顯示您這台裝置的練習紀錄）。<br />
          只要把部署好的 Google Apps Script 網址貼進 <code>app/config.js</code>，就能即時比較全隊 5 人的進度與分數！
        </div>
      `;
      const myName = user ? user.userName : "我";
      const myRole = user ? user.role : "EMT-P";
      const scored = state.localLogs.filter((l) => l.score > 0);
      const avg = scored.length ? Math.round(scored.reduce((a, b) => a + b.score, 0) / scored.length) : 0;

      const cardMap = {};
      scored.forEach((l) => {
        if (!cardMap[l.cardId]) cardMap[l.cardId] = { cardId: l.cardId, cardZh: l.cardZh, sum: 0, count: 0 };
        cardMap[l.cardId].sum += l.score;
        cardMap[l.cardId].count += 1;
      });
      const weak = Object.values(cardMap)
        .map((c) => ({ cardId: c.cardId, cardZh: c.cardZh, avgScore: Math.round(c.sum / c.count), attempts: c.count }))
        .sort((a, b) => a.avgScore - b.avgScore)
        .slice(0, 5);

      renderDashboardData({
        members: [{
          userName: myName,
          role: myRole,
          masteredCount: state.mastered.size,
          practiceCount: state.localLogs.length,
          avgScore: avg,
          lastActive: state.localLogs[0] ? state.localLogs[0].ts : "",
        }],
        weakCards: weak,
        recentLogs: state.localLogs,
      });
      return;
    }

    syncBannerSlot.innerHTML = "";
    memberLeaderboard.innerHTML = `<div style="font-size:13px; color:#64748B;">正在從團隊雲端同步最新戰績...</div>`;
    try {
      const res = await callGas({
        action: "getDashboard",
        passcode: user ? user.passcode : "",
      });
      if (!res || !res.ok) throw new Error((res && res.error) || "無法取得團隊資料");
      renderDashboardData(res);
    } catch (err) {
      memberLeaderboard.innerHTML = `<div style="color:#DC2626; font-size:13px;">⚠️ 雲端同步失敗：${err.message}</div>`;
    }
  }

  refreshDashBtn.onclick = loadDashboard;

  // --- Event Bindings ---
  flashcardEl.addEventListener("click", () => { if (!state.flipped && currentCard()) toggleFlip(); });
  flipBtn.onclick = toggleFlip;
  prevBtn.onclick = () => go(-1);
  nextBtn.onclick = () => go(1);

  masterBtn.onclick = () => {
    const card = currentCard();
    if (!card) return;
    if (state.mastered.has(card.id)) state.mastered.delete(card.id);
    else state.mastered.add(card.id);
    saveMastered();
    if (state.onlyUnmastered && state.mastered.has(card.id)) rebuildDeck();
    else render();
  };

  unmasteredBtn.onclick = () => { state.onlyUnmastered = !state.onlyUnmastered; rebuildDeck(); };
  shuffleBtn.onclick = () => { state.shuffled = !state.shuffled; rebuildDeck(); };

  document.querySelectorAll(".speed-btn").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll(".speed-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.rate = parseFloat(btn.dataset.rate);
    };
  });

  document.querySelectorAll(".mode-tab").forEach((tab) => {
    tab.onclick = () => setSpeechMode(tab.dataset.mode);
  });

  micBtn.onclick = () => {
    if (state.isRecording) {
      if (state.speechMode === "fast") finishFastSpeechGracefully();
      else stopWavAndEvaluate();
      return;
    }
    if (state.speechMode === "fast") startFastSpeechCheck();
    else startAiRecording();
  };

  closeSpeechBtn.onclick = () => { closeSpeechPanel(); render(); };

  function openSettings() {
    settingsUserInfo.innerHTML = user
      ? `目前登入：<strong>${user.userName}</strong>（${user.role}）${GAS_URL ? " · 🟢 已連接團隊雲端" : " · 🟡 本機模式"}`
      : "尚未登入";
    apiKeyInput.value = localStorage.getItem(STORAGE_APIKEY) || "";
    settingsModal.classList.add("open");
  }

  settingsBtn.onclick = openSettings;
  userPill.onclick = openSettings;
  closeModalBtn.onclick = () => settingsModal.classList.remove("open");
  settingsModal.onclick = (e) => { if (e.target === settingsModal) settingsModal.classList.remove("open"); };

  saveKeyBtn.onclick = () => {
    const val = apiKeyInput.value.trim();
    if (val) localStorage.setItem(STORAGE_APIKEY, val);
    else localStorage.removeItem(STORAGE_APIKEY);
    settingsModal.classList.remove("open");
  };

  switchUserBtn.onclick = () => {
    settingsModal.classList.remove("open");
    openLoginModal();
  };

  resetProgressBtn.onclick = () => {
    if (confirm("確定要清除本機所有「已熟記」紀錄嗎？")) {
      state.mastered.clear();
      saveMastered();
      settingsModal.classList.remove("open");
      rebuildDeck();
    }
  };

  // Swipe gestures on mobile
  let touchStartX = 0;
  flashcardEl.addEventListener("touchstart", (e) => { touchStartX = e.changedTouches[0].clientX; }, { passive: true });
  flashcardEl.addEventListener("touchend", (e) => {
    const dx = e.changedTouches[0].clientX - touchStartX;
    if (Math.abs(dx) > 65) go(dx < 0 ? 1 : -1);
  }, { passive: true });

  // Desktop keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (settingsModal.classList.contains("open") || loginOverlay.classList.contains("open") || state.view !== "study") return;
    if (e.code === "Space") { e.preventDefault(); toggleFlip(); }
    else if (e.code === "ArrowRight") go(1);
    else if (e.code === "ArrowLeft") go(-1);
    else if (e.key === "1" && state.flipped) playCardAudio("minimal", document.getElementById("playMinBtn"));
    else if (e.key === "2" && state.flipped) playCardAudio("native", document.getElementById("playNatBtn"));
    else if (e.key.toLowerCase() === "m") masterBtn.click();
  });

  // Init
  updateUserBadge();
  renderCategories();
  render();
  if (!user || !user.userName) {
    openLoginModal();
  }
})();
