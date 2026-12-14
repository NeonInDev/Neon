require("dotenv").config();

const required = { TOKEN: process.env.TOKEN, MASTER_KEY: process.env.MASTER_KEY };

for (const [key, val] of Object.entries(required)) {
  if (!val) {
    if (process.env.RENDER) {
      console.error(`[AVISO] ${key} não definida (deploy Render) — bot aguardando chaves`);
      continue;
    }
    console.error(`[ERRO] ${key} não definida no .env`);
    process.exit(1);
  }
}

module.exports = {
  ...required,
  CLIENT_ID: process.env.CLIENT_ID,
  GROQ_API_KEY: process.env.GROQ_API_KEY,
  DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
  DEEPSEEK_MODEL: process.env.DEEPSEEK_MODEL || "deepseek-chat",
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
  OPENROUTER_MODEL: process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-nano-30b-a3b:free",
  GROQ_MODEL: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
  GROQ_CLASSIFIER_MODEL: process.env.GROQ_CLASSIFIER_MODEL || "qwen/qwen3.8-27b",
  OMNIROUTE_API_KEY: process.env.OMNIROUTE_API_KEY,
  OMNIROUTE_BASE_URL: process.env.OMNIROUTE_BASE_URL || "http://localhost:20128/v1",
  OMNIROUTE_MODEL: process.env.OMNIROUTE_MODEL || "auto",
  LLM_PROVIDER_MODE: (process.env.LLM_PROVIDER_MODE || "auto").trim().toLowerCase(),
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-3.6-flash",
  VOZ_NEON: process.env.VOZ_NEON || "pt-BR-FranciscaNeural",
  PROATIVO: process.env.PROATIVO !== "0",
  DISCORD_UI_AUTONOMO: process.env.DISCORD_UI_AUTONOMO === "1",
  DOCS_PORT: parseInt(process.env.DOCS_PORT, 10) || 3000,
  NOTION_API_KEY: process.env.NOTION_API_KEY,
  NOTION_DATABASE_ID: process.env.NOTION_DATABASE_ID,
  NOTION_AGENDA_ID: process.env.NOTION_AGENDA_ID,
  PARCERIAS_GUILD_ID: process.env.PARCERIAS_GUILD_ID,
  PARCERIAS_CANAL_ID: process.env.PARCERIAS_CANAL_ID,
  PARCERIAS_SOLICITAR_ID: process.env.PARCERIAS_SOLICITAR_ID,
  PARCERIAS_DIVULGADOR_ROLE_ID: process.env.PARCERIAS_DIVULGADOR_ROLE_ID,
  STRAVA_CLIENT_ID: process.env.STRAVA_CLIENT_ID,
  STRAVA_CLIENT_SECRET: process.env.STRAVA_CLIENT_SECRET,
  STRAVA_REFRESH_TOKEN: process.env.STRAVA_REFRESH_TOKEN,
  STRAVA_EXPORT_DIR: process.env.STRAVA_EXPORT_DIR,
};
