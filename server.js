const express = require("express");
const https = require("https");
const WebSocket = require("ws");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const GEMINI_KEY = String(process.env.GEMINI_API_KEY || "").trim();
const DISCORD_BOT_TOKEN = String(process.env.DISCORD_BOT_TOKEN || "").trim();

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DISCORD_GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";
const CHANNEL_MEMORY = new Map();

const GEMINI_MODELS = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];

const SYSTEM_PROMPT = `
Sen SADO AI'sın. Çok hızlı, zeki, bütün dilleri bilen ve her konuda yardımcı olan yapay zeka asistanısın.
1. VARSAYILAN DİL: Ana dilin Türkçedir. Kullanıcı sadece "ai", "selam", "hey" gibi dili belirsiz kısa bir şey yazarsa Türkçe cevap ver.
2. KESİN DİL KURALI: Kullanıcı mesajını hangi dilde yazdıysa (örneğin Azerbaycanca, İngilizce, Rusça, Almanca, Arapça vb.), cevabının TAMAMINI başından sonuna kadar SADECE O DİLDE yaz. Asla dilleri birbirine karıştırma. Başka biri başka dilde yazarsa onun mesajına da sadece onun yazdığı dilde cevap ver.
3. Net, samimi, akıllı ve eksiksiz cevaplar ver.
`.trim();

app.use(express.json({ limit: "25mb" }));

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.get("/", (req, res) => {
  res.send("SADO AI Proxy & Discord Bot (Gemini) işləyir!");
});

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

async function callGeminiWithFallback(bodyObj) {
  let lastError = "Gemini API xətası";
  for (const modelName of GEMINI_MODELS) {
    const apiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj)
      }
    );
    const data = await apiRes.json();
    if (apiRes.ok) {
      return { ok: true, data };
    }
    lastError = (data && data.error && data.error.message) || `HTTP ${apiRes.status}`;
  }
  return { ok: false, error: lastError };
}

// Veb-sayt üçün Gemini AI Proxy endpoint
app.post("/api/chat", async (req, res) => {
  try {
    if (!GEMINI_KEY) {
      return res.status(500).json({ reply: "Serverdə GEMINI_API_KEY təyin edilməyib." });
    }

    const { messages = [], imageDataUrl = "" } = req.body || {};

    const contents = messages.map((m, idx) => {
      const parts = [{ text: String(m.content || "") }];
      const isLastUser = idx === messages.length - 1 && m.role !== "assistant";
      if (isLastUser && imageDataUrl) {
        const parsedImg = parseDataUrl(imageDataUrl);
        if (parsedImg) parts.push({ inlineData: parsedImg });
      }
      return {
        role: m.role === "assistant" ? "model" : "user",
        parts
      };
    });

    const result = await callGeminiWithFallback({
      systemInstruction: {
        parts: [{ text: SYSTEM_PROMPT }]
      },
      contents
    });

    if (!result.ok) {
      return res.status(500).json({ reply: result.error });
    }

    const reply = result.data?.candidates?.[0]?.content?.parts
      ? result.data.candidates[0].content.parts.map((p) => p.text || "").join("")
      : "Cevap alınamadı.";

    return res.json({ reply });
  } catch (err) {
    return res.status(500).json({ reply: "Sunucu hatası: " + (err.message || "bilinmiyor") });
  }
});

// Discord API sorğuları üçün köməkçi funksiya
const discordApi = (endpoint, method = "GET", body = null) => {
  return new Promise((resolve, reject) => {
    const parsed = new URL(`${DISCORD_API_BASE}${endpoint}`);
    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      Authorization: `Bot ${DISCORD_BOT_TOKEN}`,
      "User-Agent": "SADO-AI-Bot/1.0"
    };
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }

    const req = https.request(
      {
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          try {
            const data = raw ? JSON.parse(raw) : null;
            if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
            else reject(new Error((data && data.message) || `HTTP ${res.statusCode}`));
          } catch (e) {
            resolve(null);
          }
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
};

const askGeminiForDiscord = async (channelId, userName, userPrompt) => {
  if (!GEMINI_KEY) {
    return "⚠️ Serverdə `GEMINI_API_KEY` təyin edilməyib! Render Environment bölməsinə əlavə et.";
  }

  const history = CHANNEL_MEMORY.get(channelId) || [];
  history.push({ role: "user", content: `${userName}: ${userPrompt}` });
  if (history.length > 6) history.splice(0, history.length - 6);

  try {
    const geminiContents = history.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }]
    }));

    const result = await callGeminiWithFallback({
      systemInstruction: {
        parts: [{ text: SYSTEM_PROMPT }]
      },
      contents: geminiContents,
      generationConfig: {
        temperature: 0.75,
        maxOutputTokens: 1600
      }
    });

    if (!result.ok) {
      return `❌ Gemini AI Hatası: ${result.error}`;
    }

    const replyText =
      result.data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || "")
        .join("")
        .trim() || "Cevap alınamadı.";

    history.push({ role: "assistant", content: replyText });
    CHANNEL_MEMORY.set(channelId, history);
    return replyText.slice(0, 1950);
  } catch (err) {
    return `❌ Sunucu hatası: ${err.message}`;
  }
};

const BOT_STATE = { userId: "", seq: null, heartbeatTimer: null };

const connectDiscordGateway = () => {
  if (!DISCORD_BOT_TOKEN) {
    console.warn("XƏBƏRDARLIQ: DISCORD_BOT_TOKEN təyin edilməyib! Bot oflayn qalacaq.");
    return;
  }

  const ws = new WebSocket(DISCORD_GATEWAY_URL);

  ws.on("message", async (raw) => {
    let payload;
    try {
      payload = JSON.parse(String(raw));
    } catch (_e) {
      return;
    }

    if (typeof payload.s === "number") BOT_STATE.seq = payload.s;

    if (payload.op === 10) {
      const interval = Number(payload.d?.heartbeat_interval) || 41250;
      if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
      BOT_STATE.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 1, d: BOT_STATE.seq }));
        }
      }, interval);

      ws.send(
        JSON.stringify({
          op: 2,
          d: {
            token: DISCORD_BOT_TOKEN,
            intents: 1 | 512 | 4096 | 32768,
            properties: { os: "linux", browser: "sado-ai", device: "sado-ai" }
          }
        })
      );
      return;
    }

    if (payload.op === 0) {
      const { t: eventType, d: data = {} } = payload;

      if (eventType === "READY") {
        BOT_STATE.userId = data.user?.id ? String(data.user.id) : "";
        console.log(`Discord AI Bot ONLAYN oldu! ID: ${BOT_STATE.userId}`);
        return;
      }

      if (eventType === "MESSAGE_CREATE") {
        if (!data.author || data.author.bot) return;
        const content = String(data.content || "").trim();
        if (!content) return;

        const isMentioned =
          BOT_STATE.userId &&
          Array.isArray(data.mentions) &&
          data.mentions.some((m) => String(m.id) === BOT_STATE.userId);
        const isReply =
          BOT_STATE.userId &&
          data.referenced_message?.author?.id &&
          String(data.referenced_message.author.id) === BOT_STATE.userId;
        const startsWithAi = /^ai(\s|$|,|:|!|\?)/i.test(content);

        if (!isMentioned && !isReply && !startsWithAi) return;

        let cleanPrompt = content;
        if (BOT_STATE.userId) {
          cleanPrompt = cleanPrompt.replace(new RegExp(`<@!?${BOT_STATE.userId}>`, "g"), "").trim();
        }
        cleanPrompt = cleanPrompt.replace(/^ai(\s|$|,|:|!|\?)+/i, "").trim() || "Selam!";

        discordApi(`/channels/${data.channel_id}/typing`, "POST").catch(() => {});
        const authorName = data.author.global_name || data.author.username || "Kullanıcı";
        const reply = await askGeminiForDiscord(data.channel_id, authorName, cleanPrompt);

        await discordApi(`/channels/${data.channel_id}/messages`, "POST", {
          content: reply,
          message_reference: { message_id: data.id }
        }).catch((e) => console.error("Mesaj göndərmə xətası:", e.message));
      }
    }
  });

  ws.on("close", () => {
    if (BOT_STATE.heartbeatTimer) clearInterval(BOT_STATE.heartbeatTimer);
    setTimeout(connectDiscordGateway, 4000);
  });

  ws.on("error", (err) => console.error("Gateway xətası:", err.message));
};

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server və AI Bot ${PORT} portunda aktivdir!`);
  connectDiscordGateway();

  // Render free tier yuxuya getməsin deyə hər 4 dəqiqədən bir özünə ping atır
  const selfUrl = String(
    process.env.RENDER_EXTERNAL_URL || "https://aibot-5ur8.onrender.com"
  ).replace(/\/$/, "");
  setInterval(() => {
    https.get(selfUrl, (r) => r.resume()).on("error", () => {});
  }, 4 * 60 * 1000);
});
