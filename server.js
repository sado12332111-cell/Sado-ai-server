const express = require("express");
const app = express();

const PORT = process.env.PORT || 3000;
const GEMINI_KEY = process.env.GEMINI_API_KEY;

app.use(express.json({ limit: "20mb" }));

app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.get("/", (req, res) => {
  res.send("SADO AI Proxy işləyir");
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!GEMINI_KEY) {
      return res.status(500).json({ reply: "Serverdə GEMINI_API_KEY təyin edilməyib." });
    }

    const { messages = [] } = req.body || {};
    const contents = messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: String(m.content || "") }]
    }));

    const apiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(GEMINI_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: "Sən SADO AI-san. Azərbaycan dilində aydın, səmimi və dəqiq cavab ver." }]
          },
          contents
        })
      }
    );

    const data = await apiRes.json();
    if (!apiRes.ok) {
      return res.status(apiRes.status).json({
        reply: (data && data.error && data.error.message) || "Gemini API xətası"
      });
    }

    const reply =
      data &&
      data.candidates &&
      data.candidates[0] &&
      data.candidates[0].content &&
      data.candidates[0].content.parts
        ? data.candidates[0].content.parts.map((p) => p.text || "").join("")
        : "Cavab alınmadı.";

    return res.json({ reply });
  } catch (err) {
    return res.status(500).json({ reply: "Server xətası: " + (err.message || "naməlum") });
  }
});

app.listen(PORT, () => {
  console.log("Server aktivdir:", PORT);
});
