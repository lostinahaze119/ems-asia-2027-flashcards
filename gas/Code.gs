/**
 * EMS Asia 2027 (Seoul) — 創傷初評字卡 APP 雲端後端 (Google Apps Script)
 *
 * 【2 分鐘部署步驟】
 * 1. 開啟 Google 試算表 → 上方選單「擴充功能」→「Apps Script」
 * 2. 將此檔案內容完整貼入 Code.gs 並存檔
 * 3. 左側「專案設定 (齒輪)」→「指令碼屬性」新增兩筆：
 *      - TEAM_PASSCODE : ems2027   （可改成你們自己的團隊通關碼）
 *      - GEMINI_API_KEY: 你的 Google AI Studio API Key（用於團隊共用 AI 考官精評）
 * 4. 右上角「部署」→「新增部署作業」→ 類型選「網頁應用程式」
 *      - 執行身分：我
 *      - 誰可以存取：所有人
 * 5. 複製部署後的「網頁應用程式網址 (.../exec)」，貼入 app/config.js 的 GAS_WEB_APP_URL！
 */

const SHEET_LOGS = "PracticeLogs";
const SHEET_MASTERY = "UserMastery";

function getProp_(key, fallback) {
  const val = PropertiesService.getScriptProperties().getProperty(key);
  return val && val.trim() ? val.trim() : fallback;
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function ensureSheets_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let logSheet = ss.getSheetByName(SHEET_LOGS);
  if (!logSheet) {
    logSheet = ss.insertSheet(SHEET_LOGS);
    logSheet.appendRow([
      "Timestamp", "UserName", "Role", "CardId", "CardZh",
      "Tier", "Mode", "Score", "SpokenOrFeedback"
    ]);
    logSheet.setFrozenRows(1);
  }

  let mastSheet = ss.getSheetByName(SHEET_MASTERY);
  if (!mastSheet) {
    mastSheet = ss.insertSheet(SHEET_MASTERY);
    mastSheet.appendRow([
      "UserName", "Role", "MasteredIdsJson", "MasteredCount", "LastActive"
    ]);
    mastSheet.setFrozenRows(1);
  }

  return { logSheet, mastSheet };
}

function checkPasscode_(passcode) {
  const expected = getProp_("TEAM_PASSCODE", "ems2027");
  return String(passcode || "").trim() === expected;
}

function doGet() {
  return jsonOut_({ ok: true, service: "EMS Asia 2027 Flashcard Sync API" });
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || "{}");
    const action = body.action || "";

    if (!checkPasscode_(body.passcode)) {
      return jsonOut_({ ok: false, error: "團隊通關碼錯誤，請向隊長確認。" });
    }

    const { logSheet, mastSheet } = ensureSheets_();

    if (action === "login") {
      return handleLogin_(mastSheet, body);
    }
    if (action === "syncMastery") {
      return handleSyncMastery_(mastSheet, body);
    }
    if (action === "logPractice") {
      return handleLogPractice_(logSheet, mastSheet, body);
    }
    if (action === "getDashboard") {
      return handleGetDashboard_(logSheet, mastSheet);
    }
    if (action === "aiEvaluate") {
      return handleAiEvaluate_(body);
    }

    return jsonOut_({ ok: false, error: "Unknown action: " + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function upsertUserRow_(mastSheet, userName, role, masteredIds) {
  const now = new Date().toISOString();
  const data = mastSheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]).trim() === userName) {
      const existingIds = masteredIds !== null
        ? masteredIds
        : JSON.parse(data[i][2] || "[]");
      const finalRole = role || data[i][1] || "隊員";
      mastSheet.getRange(i + 1, 2, 1, 4).setValues([[
        finalRole,
        JSON.stringify(existingIds),
        existingIds.length,
        now
      ]]);
      return existingIds;
    }
  }
  const initIds = masteredIds || [];
  mastSheet.appendRow([userName, role || "隊員", JSON.stringify(initIds), initIds.length, now]);
  return initIds;
}

function handleLogin_(mastSheet, body) {
  const userName = String(body.userName || "").trim();
  const role = String(body.role || "EMT-P").trim();
  if (!userName) return jsonOut_({ ok: false, error: "請輸入您的名字" });

  const masteredIds = upsertUserRow_(mastSheet, userName, role, null);
  return jsonOut_({ ok: true, userName, role, masteredIds });
}

function handleSyncMastery_(mastSheet, body) {
  const userName = String(body.userName || "").trim();
  const role = String(body.role || "EMT-P").trim();
  const masteredIds = Array.isArray(body.masteredIds) ? body.masteredIds : [];
  if (!userName) return jsonOut_({ ok: false, error: "Missing userName" });

  upsertUserRow_(mastSheet, userName, role, masteredIds);
  return jsonOut_({ ok: true, count: masteredIds.length });
}

function handleLogPractice_(logSheet, mastSheet, body) {
  const userName = String(body.userName || "").trim();
  const role = String(body.role || "EMT-P").trim();
  if (!userName) return jsonOut_({ ok: false, error: "Missing userName" });

  const now = new Date().toISOString();
  const score = Number(body.score || 0);
  logSheet.appendRow([
    now,
    userName,
    role,
    String(body.cardId || ""),
    String(body.cardZh || ""),
    String(body.tier || ""),
    String(body.mode || ""),
    score,
    String(body.feedback || "").slice(0, 400)
  ]);

  // Update last active timestamp
  upsertUserRow_(mastSheet, userName, role, null);
  return jsonOut_({ ok: true });
}

function handleGetDashboard_(logSheet, mastSheet) {
  const mastRows = mastSheet.getDataRange().getValues().slice(1);
  const logRows = logSheet.getDataRange().getValues().slice(1);

  const memberMap = {};
  mastRows.forEach((r) => {
    const name = String(r[0] || "").trim();
    if (!name) return;
    memberMap[name] = {
      userName: name,
      role: String(r[1] || "隊員"),
      masteredCount: Number(r[3] || 0),
      lastActive: String(r[4] || ""),
      practiceCount: 0,
      scoreSum: 0,
      scoredCount: 0
    };
  });

  const cardStats = {};
  const recentLogs = [];

  logRows.forEach((r) => {
    const ts = String(r[0] || "");
    const name = String(r[1] || "").trim();
    const role = String(r[2] || "隊員");
    const cardId = String(r[3] || "");
    const cardZh = String(r[4] || "");
    const tier = String(r[5] || "");
    const mode = String(r[6] || "");
    const score = Number(r[7] || 0);
    const feedback = String(r[8] || "");

    if (name) {
      if (!memberMap[name]) {
        memberMap[name] = {
          userName: name, role, masteredCount: 0, lastActive: ts,
          practiceCount: 0, scoreSum: 0, scoredCount: 0
        };
      }
      memberMap[name].practiceCount += 1;
      if (score > 0) {
        memberMap[name].scoreSum += score;
        memberMap[name].scoredCount += 1;
      }
      if (ts > memberMap[name].lastActive) {
        memberMap[name].lastActive = ts;
      }
    }

    if (cardId && score > 0) {
      if (!cardStats[cardId]) {
        cardStats[cardId] = { cardId, cardZh, sum: 0, count: 0 };
      }
      cardStats[cardId].sum += score;
      cardStats[cardId].count += 1;
    }

    recentLogs.push({ ts, userName: name, role, cardId, cardZh, tier, mode, score, feedback });
  });

  const members = Object.values(memberMap).map((m) => ({
    userName: m.userName,
    role: m.role,
    masteredCount: m.masteredCount,
    practiceCount: m.practiceCount,
    avgScore: m.scoredCount ? Math.round(m.scoreSum / m.scoredCount) : 0,
    lastActive: m.lastActive
  })).sort((a, b) => (b.practiceCount - a.practiceCount) || (b.masteredCount - a.masteredCount));

  const weakCards = Object.values(cardStats)
    .map((c) => ({
      cardId: c.cardId,
      cardZh: c.cardZh,
      avgScore: Math.round(c.sum / c.count),
      attempts: c.count
    }))
    .sort((a, b) => a.avgScore - b.avgScore)
    .slice(0, 5);

  recentLogs.reverse();

  return jsonOut_({
    ok: true,
    members,
    weakCards,
    recentLogs: recentLogs.slice(0, 30)
  });
}

function handleAiEvaluate_(body) {
  const apiKey = getProp_("GEMINI_API_KEY", "");
  if (!apiKey) {
    return jsonOut_({ ok: false, error: "GAS 尚未設定 GEMINI_API_KEY 指令碼屬性" });
  }

  const prompt = String(body.prompt || "");
  const audioBase64 = String(body.audioBase64 || "");
  const mimeType = String(body.mimeType || "audio/webm");

  // Auto-fallback across models when Google experiences transient 503 high demand
  const models = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite"];
  let lastError = "";

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const resp = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "post",
      contentType: "application/json",
      headers: { "x-goog-api-key": apiKey },
      muteHttpExceptions: true,
      payload: JSON.stringify({
        model: model,
        input: [
          { type: "text", text: prompt },
          { type: "audio", data: audioBase64, mime_type: mimeType }
        ]
      })
    });

    const code = resp.getResponseCode();
    const text = resp.getContentText();
    if (code >= 200 && code < 300) {
      const data = JSON.parse(text);
      let reply = "";
      (data.steps || []).forEach((step) => {
        if (step.type === "model_output") {
          (step.content || []).forEach((item) => {
            if (item.type === "text" && item.text) reply += item.text;
          });
        }
      });
      if (!reply && data.output_text) reply = data.output_text;

      let parsedScore = 0;
      const m = reply.match(/(\d{1,3})\s*分/);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n >= 0 && n <= 100) parsedScore = n;
      }
      return jsonOut_({ ok: true, reply, score: parsedScore, modelUsed: model });
    }

    lastError = model + " HTTP " + code + ": " + text.slice(0, 140);
    if (code !== 503 && code !== 429 && code !== 500) break;
  }

  return jsonOut_({ ok: false, error: "AI 考官目前繁忙，請稍後再試（" + lastError + "）" });
}
