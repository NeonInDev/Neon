const axios = require("axios");
const { log } = require("./logger");
const config = require("./config");
const { criarPoolProvedores } = require("./llm-providers");

const DEFINICOES = criarPoolProvedores(config);

const estado = {};
let timer = null;

async function testarUm(p) {
  const t0 = Date.now();
  try {
    await axios.post(
      p.url,
      {
        model: p.model,
        messages: [{ role: "user", content: "diga apenas: ok" }],
        max_tokens: 5,
        temperature: 0,
      },
      { headers: { Authorization: `Bearer ${p.key}` }, timeout: p.ms }
    );
    estado[p.nome] = { ok: true, latencia: Date.now() - t0, erro: null, ts: Date.now() };
  } catch (err) {
    estado[p.nome] = {
      ok: false,
      latencia: Date.now() - t0,
      erro: err.response
        ? `${err.response.status} ${JSON.stringify(err.response.data).slice(0, 120)}`
        : err.message,
      ts: Date.now(),
    };
  }
}

async function checar() {
  await Promise.all(DEFINICOES.map(testarUm));
  const resumo = {};
  for (const p of DEFINICOES) resumo[p.nome] = estado[p.nome]?.ok || false;
  log("INFO", "[SAUDE] APIs verificadas", { resumo });
  return status();
}

function status() {
  return {
    ts: Date.now(),
    intervaloMs: 5 * 60 * 1000,
    provedores: DEFINICOES.map((p) => estado[p.nome] || { ok: null, latencia: null, erro: "nunca testado", ts: null }),
  };
}

function iniciar(intervaloMs = 5 * 60 * 1000) {
  if (timer) return;
  checar().catch(() => {});
  timer = setInterval(() => checar().catch(() => {}), intervaloMs);
  if (timer.unref) timer.unref();
}

module.exports = { checar, status, iniciar };