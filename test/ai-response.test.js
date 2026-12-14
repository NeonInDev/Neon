const test = require("node:test");
const assert = require("node:assert/strict");
const { isRespostaFalhaGenerica } = require("../src/ai");

test("classifies generic AI failures so Discord handlers can suppress them", () => {
  assert.equal(isRespostaFalhaGenerica("❌ Não consegui processar agora. Tenta de novo?"), true);
  assert.equal(isRespostaFalhaGenerica("A ação está demorando mais que o limite."), true);
  assert.equal(isRespostaFalhaGenerica(null), true);
});

test("keeps successful assistant replies visible", () => {
  assert.equal(isRespostaFalhaGenerica("A tarefa foi concluída."), false);
});
