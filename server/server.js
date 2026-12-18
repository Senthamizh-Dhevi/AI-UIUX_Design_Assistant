import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), ".env") });

const PORT = Number(process.env.PORT) || 5000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || "http://localhost:5173";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.6-flash";
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 30000;
const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN) || 10;

if (!process.env.GEMINI_API_KEY) {
  console.error("Missing GEMINI_API_KEY. Copy server/.env.example to server/.env and set it.");
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const app = express();

app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json({ limit: "200kb" }));

// ---------- tiny in-memory rate limiter (per IP) ----------
const hits = new Map();
const rateLimit = (req, res, next) => {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (recent.length >= RATE_LIMIT_PER_MIN) {
    return res.status(429).json({ error: "Too many requests. Please wait a minute and try again." });
  }
  recent.push(now);
  hits.set(req.ip, recent);
  next();
};

// ---------- helpers ----------
const text = (v, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");

const list = (v, max = 12) =>
  Array.isArray(v) ? v.map((x) => text(x, 300)).filter(Boolean).slice(0, max) : [];

const hex = (v, fallback) => (/^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback);

// Validate and normalize whatever the model returned so the UI never crashes.
const normalizeDesign = (d) => {
  if (!d || typeof d !== "object") throw new Error("AI returned an invalid design.");
  const ds = d.designSystem || {};
  return {
    projectName: text(d.projectName, 80) || "Untitled Project",
    summary: text(d.summary),
    problem: text(d.problem),
    solution: text(d.solution),
    targetUsers: list(d.targetUsers),
    goals: list(d.goals),
    features: list(d.features),
    pages: list(d.pages),
    userFlow: list(d.userFlow),
    designSystem: {
      style: text(ds.style, 80),
      primaryColor: hex(ds.primaryColor, "#2563eb"),
      secondaryColor: hex(ds.secondaryColor, "#64748b"),
      fontStyle: text(ds.fontStyle, 120),
    },
  };
};

const SCHEMA = `{
  "projectName": "short product name",
  "summary": "short product summary",
  "problem": "problem this product solves",
  "solution": "how the product solves it",
  "targetUsers": ["..."],
  "goals": ["...", "...", "..."],
  "features": ["...", "...", "...", "...", "..."],
  "pages": ["...", "...", "...", "...", "..."],
  "userFlow": ["...", "...", "...", "..."],
  "designSystem": {
    "style": "design style",
    "primaryColor": "#RRGGBB",
    "secondaryColor": "#RRGGBB",
    "fontStyle": "font recommendation"
  }
}`;

const askGemini = async (prompt) => {
  const call = ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: prompt,
    config: { responseMimeType: "application/json" },
  });
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error("The AI took too long to respond. Please try again.")), AI_TIMEOUT_MS)
  );
  const response = await Promise.race([call, timeout]);
  const raw = (response.text || "").replace(/```json|```/g, "").trim();
  try {
    return normalizeDesign(JSON.parse(raw));
  } catch {
    throw new Error("The AI returned a response in an unexpected format. Please try again.");
  }
};

const sendError = (res, label, error) => {
  console.error(`${label}:`, error?.message || error);
  const msg = error?.message || "Something went wrong.";
  const quota = /quota|RESOURCE_EXHAUSTED|429/i.test(msg);
  res.status(quota ? 429 : 500).json({
    error: quota ? "AI usage limit reached. Please wait a little while and try again." : msg,
  });
};

// ---------- routes ----------
app.get("/api/health", (_req, res) => res.json({ ok: true, model: GEMINI_MODEL }));

app.post("/api/generate-design", rateLimit, async (req, res) => {
  const idea = text(req.body?.idea, 2000);
  if (!idea) return res.status(400).json({ error: "Project idea is required." });

  const platform = text(req.body?.platform, 60);
  const style = text(req.body?.style, 60);
  const audience = text(req.body?.audience, 120);

  const prompt = `You are DesignAI, an expert UI/UX product designer.
Analyze the product idea and create a structured UX design blueprint.

PRODUCT IDEA: ${idea}
PLATFORM: ${platform}
DESIGN STYLE: ${style}
TARGET AUDIENCE: ${audience}

Return ONLY valid JSON in exactly this structure (colors must be #RRGGBB):
${SCHEMA}`;

  try {
    res.json(await askGemini(prompt));
  } catch (error) {
    sendError(res, "AI GENERATION ERROR", error);
  }
});

app.post("/api/edit-design", rateLimit, async (req, res) => {
  const editPrompt = text(req.body?.editPrompt, 1000);
  const currentDesign = req.body?.currentDesign;
  if (!editPrompt) return res.status(400).json({ error: "Edit instruction is required." });
  if (!currentDesign || typeof currentDesign !== "object") {
    return res.status(400).json({ error: "Current design is required." });
  }

  const prompt = `You are DesignAI, an expert UI/UX product designer.
Modify the existing design according to the user's request.

CURRENT DESIGN:
${JSON.stringify(currentDesign)}

USER'S EDIT REQUEST: ${editPrompt}

Rules: preserve everything the user did not ask to change. Return ONLY valid JSON
in exactly this structure (colors must be #RRGGBB):
${SCHEMA}`;

  try {
    res.json(await askGemini(prompt));
  } catch (error) {
    sendError(res, "AI EDIT ERROR", error);
  }
});

app.listen(PORT, () => console.log(`DesignAI server running on http://localhost:${PORT}`));