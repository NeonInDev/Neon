const test = require("node:test");
const assert = require("node:assert/strict");
const { criarPoolProvedores, criarRoteadorProvedores } = require("../src/llm-providers");

test("auto usa somente provedores com chave configurada", () => {
  const pool = criarPoolProvedores({
    GROQ_API_KEY: "configured",
    GEMINI_API_KEY: " ",
  });

  assert.deepEqual(pool.map((provider) => provider.nome), ["Groq"]);
});

test("auto prioriza o ultimo provedor funcional e pula quota esgotada", () => {
  const router = criarRoteadorProvedores();
  const providers = [{ nome: "Groq" }, { nome: "Gemini" }, { nome: "OpenRouter" }];
  router.respondeu("Gemini");

  assert.deepEqual(
    router.ordenar(providers, "auto", 1).map((provider) => provider.nome),
    ["Gemini", "OpenRouter", "Groq"],
  );

  const cooldown = router.falhou(
    "Gemini",
    { response: { status: 429, headers: { "retry-after": "120" } } },
    1,
  );
  assert.equal(cooldown, 120_000);
  assert.deepEqual(
    router.ordenar(providers, "auto", 2).map((provider) => provider.nome),
    ["OpenRouter", "Groq"],
  );
  assert.deepEqual(
    router.ordenar(providers, "auto", 120_001).map((provider) => provider.nome),
    ["Gemini", "OpenRouter", "Groq"],
  );
});

test("priority mantém a ordem configurada", () => {
  const router = criarRoteadorProvedores();
  const providers = [{ nome: "Groq" }, { nome: "Gemini" }];
  router.respondeu("Gemini");

  assert.deepEqual(
    router.ordenar(providers, "priority", 1).map((provider) => provider.nome),
    ["Groq", "Gemini"],
  );
});
