const COOLDOWN_TRANSITORIO_MS = 30_000;
const COOLDOWN_CREDENCIAIS_MS = 15 * 60_000;
const COOLDOWN_REQUISICAO_MS = 5 * 60_000;
const COOLDOWN_MAXIMO_MS = 60 * 60_000;

function criarPoolProvedores(config, timeoutOverrideMs) {
  const provedores = [
    {
      nome: "Groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: config.GROQ_API_KEY,
      model: config.GROQ_MODEL,
      ms: timeoutOverrideMs || 20_000,
    },
    {
      nome: "DeepSeek",
      url: "https://api.deepseek.com/chat/completions",
      key: config.DEEPSEEK_API_KEY,
      model: config.DEEPSEEK_MODEL || "deepseek-chat",
      ms: timeoutOverrideMs || 30_000,
    },
    {
      nome: "OmniRoute",
      url: `${String(config.OMNIROUTE_BASE_URL || "http://localhost:20128/v1").replace(/\/+$/, "")}/chat/completions`,
      key: config.OMNIROUTE_API_KEY,
      model: config.OMNIROUTE_MODEL || "auto",
      ms: timeoutOverrideMs || 30_000,
    },
    {
      nome: "OpenRouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: config.OPENROUTER_API_KEY,
      model: config.OPENROUTER_MODEL,
      ms: timeoutOverrideMs || 25_000,
    },
    {
      nome: "Gemini",
      url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key: config.GEMINI_API_KEY,
      model: config.GEMINI_MODEL,
      ms: timeoutOverrideMs || 30_000,
    },
  ];
  return provedores.filter((provedor) => typeof provedor.key === "string" && provedor.key.trim());
}

function cooldownDaFalha(erro, agora = Date.now()) {
  const status = Number(erro?.response?.status);
  if (status === 429) {
    const raw = erro?.response?.headers?.["retry-after"];
    const segundos = Number(raw);
    const data = typeof raw === "string" ? Date.parse(raw) : NaN;
    const retryMs = Number.isFinite(segundos)
      ? segundos * 1000
      : Number.isFinite(data)
        ? data - agora
        : COOLDOWN_CREDENCIAIS_MS;
    return Math.min(COOLDOWN_MAXIMO_MS, Math.max(COOLDOWN_TRANSITORIO_MS, retryMs));
  }
  if ([401, 402, 403].includes(status)) return COOLDOWN_CREDENCIAIS_MS;
  if (status >= 400 && status < 500) return COOLDOWN_REQUISICAO_MS;
  return COOLDOWN_TRANSITORIO_MS;
}

function criarRoteadorProvedores() {
  const indisponiveisAte = new Map();
  let ultimoSucesso;

  return {
    ordenar(provedores, modo = "auto", agora = Date.now()) {
      const lista = [...provedores];
      if (modo !== "auto" || lista.length < 2) return lista;

      const indiceUltimo = lista.findIndex((provedor) => provedor.nome === ultimoSucesso);
      const rotacionada =
        indiceUltimo > 0
          ? [...lista.slice(indiceUltimo), ...lista.slice(0, indiceUltimo)]
          : lista;
      return rotacionada.filter((provedor) => (indisponiveisAte.get(provedor.nome) ?? 0) <= agora);
    },

    falhou(nome, erro, agora = Date.now()) {
      const cooldownMs = cooldownDaFalha(erro, agora);
      indisponiveisAte.set(nome, agora + cooldownMs);
      return cooldownMs;
    },

    respondeu(nome) {
      indisponiveisAte.delete(nome);
      ultimoSucesso = nome;
    },
  };
}

module.exports = { criarPoolProvedores, criarRoteadorProvedores };
