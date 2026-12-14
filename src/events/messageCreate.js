const { ChannelType } = require("discord.js");
const { db } = require("../db");
const { askNeon } = require("../ai");
const { getOrCreateUser } = require("../user");
const { estaNaBlacklist } = require("../moderation");
const { MASTER_KEY } = require("../config");
const { log } = require("../logger");
const { verificarRateLimit, auditar } = require("../permissions");
const { isOwner } = require("../perm");
const { adicionarGuest, removerGuest, guestRecords } = require("../perm");
const opencode = require("../../plugins/opencode");
const { enfileirar } = require("../fila");
const { add: addContexto } = require("../contexto");
const axios = require("axios");
const { PermissionFlagsBits } = require("discord.js");
const { ativaLockdown, desativaLockdown } = require("../lockdown");
const objetivo = require("../objetivo");
const { interpretarFalaComando } = require("../fala_comandos");
// envia a resposta em texto plano (sem molde/sem formatação staff-chat),
// dividindo em várias mensagens se passar do limite do Discord
async function enviarEmoldurado(message, texto) {
  const conteudo = String(texto || "").trim();
  if (!conteudo) return;
  const MAX = 2000;
  if (conteudo.length <= MAX) {
    await message.reply(conteudo);
    return;
  }
  const partes = [];
  let restante = conteudo;
  while (restante.length > MAX) {
    let corte = restante.lastIndexOf("\n", MAX);
    if (corte <= 0) corte = MAX;
    partes.push(restante.slice(0, corte));
    restante = restante.slice(corte).replace(/^\s+/, "");
  }
  if (restante) partes.push(restante);
  for (let i = 0; i < partes.length; i++) {
    if (i === 0) await message.reply(partes[i]);
    else await message.channel.send(partes[i]);
  }
}

// divide um texto plano em pedaços de até 2000 chars (sem molde/formatação)
function enquadrarPlano(texto) {
  const conteudo = String(texto || "").trim();
  if (!conteudo) return [];
  const MAX = 2000;
  if (conteudo.length <= MAX) return [conteudo];
  const partes = [];
  let restante = conteudo;
  while (restante.length > MAX) {
    let corte = restante.lastIndexOf("\n", MAX);
    if (corte <= 0) corte = restante.lastIndexOf(" ", MAX);
    if (corte <= 0) corte = MAX;
    partes.push(restante.slice(0, corte));
    restante = restante.slice(corte).replace(/^\s+/, "");
  }
  if (restante) partes.push(restante);
  return partes;
}

const processando = new Set();
const DEBOUNCE_MS = Math.max(250, parseInt(process.env.MESSAGE_DEBOUNCE_MS, 10) || 600);
const mensagensPendentes = new Map();

function chaveConversa(userId, channelId) {
  return `${userId}:${channelId}`;
}

function limparPendentesDoUsuario(userId) {
  for (const [chave, pendente] of mensagensPendentes) {
    if (String(chave).startsWith(`${userId}:`)) {
      clearTimeout(pendente.timer);
      mensagensPendentes.delete(chave);
    }
  }
}

async function verificarChaveMestra(message) {
  if (message.content.trim() !== MASTER_KEY) return false;
  if (message.channel.type !== ChannelType.DM) {
    log("WARN", "Chave mestra rejeitada — só funciona em DM");
    return false;
  }
  getOrCreateUser(db, message.author.id, message.author.username);
  db.data.users[message.author.id].mestre = true;
  await db.write();
  log("INFO", "Chave mestra validada", { usuario: message.author.username, id: message.author.id });
  try {
    await message.author.send("🔐 acesso mestre concedido.");
  } catch {
    log("WARN", "Falha ao enviar DM da chave mestra", { usuario: message.author.username });
  }
  return true;
}

function interpretarAbortar(message) {
  if (!isOwner(message.author.id)) return false;
  if (!/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+(?:aborta|abortar|pare|parar|cancela|cancelar)\b/i.test(message.content || "")) return false;
  limparPendentesDoUsuario(message.author.id);
  opencode.abortar();
  require("../fila").limpar(message.author.id);
  message.reply("🛑 Parei o processamento atual da Neon e limpei a fila.").catch(() => {});
  return true;
}

// Abortar respondendo (reply) a mensagem de progresso da Neon enquanto ela ainda
// estiver decidindo/executando. Funciona com qualquer texto, sem comando.
function interpretarAbortarReply(message) {
  if (!isOwner(message.author.id)) return false;
  const refId = message.reference?.messageId;
  if (!refId) return false;
  const progresso = require("../progresso");
  if (!progresso.isMsgIdProgresso(refId)) return false;
  const filaStatus = require("../fila").status(message.author.id);
  const ocupada = processando.size > 0 || filaStatus.processing || filaStatus.queueLength > 0 || mensagensPendentes.get(message.author.id) !== undefined;
  if (!ocupada) return false;

  (async () => {
    limparPendentesDoUsuario(message.author.id);
    opencode.abortar();
    require("../fila").limpar(message.author.id);
    await progresso.cancelarPorMsgId(refId, "Cancelado pelo chefe");
    message.reply("🛑 Cancelei o que estava fazendo, chefe. Parei o processamento.").catch(() => {});
  })();
  return true;
}

function interpretarObjetivo(message) {
  if (!isOwner(message.author.id)) return false;
  const m = (message.content || "").match(/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+(?:modo\s+)?objetivo\s+(on|off)\b/i);
  if (!m) return false;
  const ativo = m[1].toLowerCase() === "on";
  objetivo.setObjetivo(ativo).then(() => {
    message.reply(ativo
      ? "🎯 Modo objetivo LIGADO. Agora qualquer pedido seu vira uma missão: eu resolvo por todos os meios e só te entrego o resultado."
      : "✅ Modo objetivo DESLIGADO. Voltei ao comportamento normal.").catch(() => {});
  }).catch(() => {});
  return true;
}

// "neon status" — mostra status do PC e do bot (só dono)
function interpretarStatus(message) {
  if (!isOwner(message.author.id)) return false;
  const texto = (message.content || "").trim();
  const m = texto.match(/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+(?:status|status do pc|status do bot|situa[çc][ãa]o)\b/i);
  if (!m) return false;
  (async () => {
    const os = require("os");
    const { version } = require("../../package.json");
    const linhas = [];

    // PC
    try {
      const pc = require("../pc");
      const out = await pc.pcInfoJson();
      linhas.push(`🖥️ **PC**`);
      linhas.push(`• CPU: **${Math.round(out.cpuUso ?? 0)}%** — ${String(out.cpuNome || "?").split("@")[0].trim()}`);
      linhas.push(`• RAM: **${Math.round(out.ramUso ?? 0)}%** (${out.ramLivre ?? "?"} GB livres / ${out.ramTotal ?? "?"} GB)`);
      if (out.discoLivre != null) linhas.push(`• Disco C: **${Math.round(out.discoUso ?? 0)}%** (${out.discoLivre} GB livres)`);
      if (out.temperaturaDisponivel) linhas.push(`• Temp CPU: **${out.temperatura}°C**${out.temperaturaGpu ? ` · GPU: **${out.temperaturaGpu}°C**` : ""}`);
      else linhas.push(`• Temp: indisponível`);
    } catch {
      linhas.push(`🖥️ **PC**: falha ao coletar.`);
    }

    // BOT
    try {
      const uptime = process.uptime();
      const d = Math.floor(uptime / 86400), h = Math.floor((uptime % 86400) / 3600), min = Math.floor((uptime % 3600) / 60);
      const ping = message.client.ws?.ping ?? 0;
      const memoriaNeon = Math.round(process.memoryUsage().rss / 1024 / 1024);
      linhas.push(``);
      linhas.push(`🤖 **Bot**`);
      linhas.push(`• Versão: **v${version}** · Uptime: **${d}d ${h}h ${min}m**`);
      linhas.push(`• Ping: **${ping} ms** · RAM da Neon: **${memoriaNeon} MB**`);
      linhas.push(`• RAM do sistema: **${os.freemem() ? Math.round((1 - os.freemem() / os.totalmem()) * 100) : "?"}%**`);
      try {
        const economia = require("../economia");
        linhas.push(`• Modo economia: **${economia.estaAtivo() ? "ATIVO ⚠️" : "desativado"}**`);
      } catch {}
      const guilds = message.client.guilds?.cache?.size ?? 0;
      linhas.push(`• Guildas: **${guilds}**`);
    } catch {
      linhas.push(`🤖 **Bot**: falha ao coletar.`);
    }

    try { await message.reply(linhas.join("\n")); } catch {}
  })();
  return true;
}

// "neon resumo" / "neon resumo hoje" — manda o resumo do dia no chat (só dono)
function interpretarResumo(message) {
  if (!isOwner(message.author.id)) return false;
  const texto = (message.content || "").trim();
  const m = texto.match(/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+(?:resumo|resumo hoje|sumario|o que tem pra hoje)\b/i);
  if (!m) return false;
  (async () => {
    try {
      const { montarResumo } = require("../monitor");
      const { msg } = await montarResumo();
      await message.reply(msg);
    } catch (err) {
      log("WARN", "Erro ao montar resumo sob demanda", { erro: err.message });
      message.reply("⚠️ Falha ao montar o resumo agora.").catch(() => {});
    }
  })();
  return true;
}

// "neon desliga" / "neon desligar" — desliga a Neon pelo Discord (só dono)
function interpretarDesligarNeon(message) {
  if (!isOwner(message.author.id)) return false;
  const texto = (message.content || "").trim();
  const m = texto.match(/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+(?:desliga|desligar|se desliga|desligue-se|vai dormir|dorme)\b/i);
  if (!m) return false;
  const acao = m[1].toLowerCase();
  // marca pra o start.bat não reiniciar
  try {
    require("fs").writeFileSync(
      require("path").join(__dirname, "..", "..", "nao_religar.flag"),
      String(Date.now()),
      "utf8"
    );
  } catch {}
  message
    .reply(`😴 Tá bom, chefe. Desligando a Neon agora... Até mais!`)
    .catch(() => {});
  setTimeout(() => {
    try {
      process.emit("SIGINT");
    } catch {}
  }, 1000);
  log("INFO", "Neon desligada via Discord", { comando: acao, autor: message.author.tag });
  return true;
}

// "neon boa noite" / "boa noite" — desliga o PC instantaneamente (só dono)
function interpretarBoaNoite(message) {
  if (!isOwner(message.author.id)) return false;
  const texto = (message.content || "").trim();
  const m = texto.match(/^\s*(?:(?:neon|<@!?\d+>)[\s,!.\-:;]+)?boa\s*noite\b.*$/i);
  if (!m) return false;
  message
    .reply("🌙 Boa noite, chefe. Desligando o PC agora... Até amanhã!")
    .then(() => {
      setTimeout(() => {
        try {
          require("child_process").exec('shutdown /s /t 0 /c "Neon - boa noite"', { windowsHide: true }, () => {});
        } catch {}
      }, 1500);
    })
    .catch(() => {
      try {
        require("child_process").exec('shutdown /s /t 0 /c "Neon - boa noite"', { windowsHide: true }, () => {});
      } catch {}
    });
  log("INFO", "Comando boa noite (desliga PC)", { autor: message.author.tag });
  return true;
}

// Sistema de parcerias (só dono):
// - "neon convite" → gera um convite permanente do servidor pro canal #parcerias
// - "neon parceria com <nome> <invite>" → registra e anuncia no #parcerias
// - "neon parcerias" → lista todas as parcerias
// - "neon remove parceria <nome>" → remove uma parceria
async function interpretarParcerias(message) {
  if (!isOwner(message.author.id)) return false;
  if (message.channel.type === ChannelType.DM) return false;
  const texto = (message.content || "").trim();
  const m = texto.match(/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+/i);
  if (!m) return false;

  const parcerias = require("../parcerias");
  const resto = texto.slice(m[0].length);

  // rank/contagem por membro
  if (/^\s*(?:rank|ranking|contagem|contar|mais)\s+(?:de\s+)?parcerias?\b/i.test(resto)) {
    const dados = parcerias.contarPorMembro();
    if (!dados.length) {
      message.reply("📭 Nenhuma parceria registrada ainda pra contar.").catch(() => {});
      return true;
    }
    const medalhas = ["🥇", "🥈", "🥉"];
    const itens = dados.map((d, i) => `${medalhas[i] || "•"} <@${d.id || ""}>${d.tag ? ` (${d.tag})` : " (desconhecido)"} — **${d.total}** parceria${d.total !== 1 ? "s" : ""}`);
    message.reply(`🏆 **Rank de parcerias por membro**\n${itens.join("\n")}`).catch(() => {});
    return true;
  }

  // lista
  if (/^\s*(?:lista|listar|ver|mostra|mostrar)\s+(?:as\s+)?parcerias?\b/i.test(resto)) {
    const ativas = parcerias.listar();
    if (!ativas.length) {
      message.reply("📭 Nenhuma parceria registrada ainda.").catch(() => {});
      return true;
    }
    const itens = ativas.map((p, i) => `${i + 1}. **${p.nome}** — ${p.invite} (desde <t:${Math.floor(p.data / 1000)}:D>)`).join("\n");
    message.reply(`🤝 **Parcerias ativas (${ativas.length})**\n${itens}`).catch(() => {});
    return true;
  }

  // remove parceria
  const remover = resto.match(/^\s*(?:remove|remover|apaga|apagar|cancela|cancelar)\s+(?:a\s+)?parceria\s+(?:com\s+)?(.+)$/i);
  if (remover) {
    const nome = remover[1].trim().replace(/^["'“”]+|["'“”]+$/g, "");
    const ok = parcerias.remover(nome);
    message.reply(ok
      ? `🗑️ Parceria **${nome}** removida.`
      : `❌ Não achei parceria com **${nome}**.`).catch(() => {});
    return true;
  }

  // registra parceria
  const adicionar = resto.match(/^\s*parceria\s+(?:com\s+)?(.+)$/i) || resto.match(/^\s*(?:registra|registrar|adiciona|adicionar|cadastra|cadastrar)\s+(?:parceria\s+)?(?:com\s+)?(.+)$/i);
  if (adicionar) {
    const conteudo = adicionar[1].trim();
    const invite = parcerias.extrairInvite(conteudo);
    if (!invite) {
      message.reply("❌ Não achei um invite no texto. Uso: `neon parceria com <Nome do Server> discord.gg/xxxx`").catch(() => {});
      return true;
    }
    const nome = conteudo.replace(invite, "").replace(/discord(?:\s*\.\s*gg|app\.com\/invite)\/\s*[A-Za-z0-9_-]+/gi, "").replace(/\s+/g, " ").trim().replace(/^["'“”]+|["'“”]+$/g, "");
    if (!nome) {
      message.reply("❌ Faltou o nome do servidor. Uso: `neon parceria com <Nome> discord.gg/xxxx`").catch(() => {});
      return true;
    }
    parcerias.registrar({ nome, invite, porId: message.author.id, porTag: message.author.username });
    const an = await parcerias.anunciar(message.client, { nome, invite });
    message.reply(an.ok
      ? `✅ Parceria com **${nome}** registrada e anunciada no #parcerias!`
      : `✅ Registrada, mas não consegui postar no #parcerias: ${an.erro}`).catch(() => {});
    return true;
  }

  // gera convite
  if (/^\s*(?:me\s+)?(?:gera|gerar|cria|criar|da|d[áa]|manda|mandar|envia|enviar)?\s*(?:um\s+)?convite\b/i.test(resto)) {
    const r = await parcerias.gerarConvite(message.client);
    message.reply(r.ok
      ? `🔗 Convite permanente pra parceria: ${r.link}`
      : `❌ ${r.erro}`).catch(() => {});
    return true;
  }

  return false;
}

// Monitora o canal #solicitar: qualquer mensagem que marque o cargo "divulgador"
// é um pedido de parceria. Registra e avisa o dono. (qualquer pessoa)
async function interpretarSolicitacaoParceria(message) {
  try {
    const parcerias = require("../parcerias");
    if (message.channel.id !== parcerias.PARCERIAS_SOLICITAR_ID) return false;
    const marcouDivulgador = message.mentions?.roles?.some((r) => r.id === parcerias.PARCERIAS_DIVULGADOR_ROLE_ID);
    if (!marcouDivulgador) return false;

    parcerias.registrarSolicitacao({
      autorId: message.author.id,
      autorTag: message.author.tag,
      conteudo: message.content,
      url: message.url,
    });

    parcerias.avisarDono(message.client, [
      `📥 **Novo pedido de parceria** em <#${message.channel.id}>`,
      `De: **${message.author.tag}** (<@${message.author.id}>)`,
      message.content ? `Pedido: ${message.content.slice(0, 300)}` : "",
      message.url,
    ].filter(Boolean).join("\n"));

    return true;
  } catch (err) {
    return false;
  }
}

// "neon clipe" / "neon, me manda o clipe" — link do último clipe do Medal (só dono)
function interpretarClipe(message) {
  if (!isOwner(message.author.id)) return false;
  const texto = (message.content || "").trim();
  const m = texto.match(/^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+.*\b(clipe|clip|clips|melhor jogada|destaque)\b/i);
  if (!m) return false;
  const clipFlag = /\bclipar?\b/i.test(texto);
  const linkFlag = /\b(link|caminho|pasta|onde)\b/i.test(texto);
  (async () => {
    try {
      const medal = require("../plugins/medal");
      const item = medal.ultimaGravacao();
      if (!item) {
        message.reply("🎬 Não achei nenhum clipe gravado pelo Medal ainda.").catch(() => {});
        return;
      }
      const seg = Math.floor((Date.now() - item.modificadoEm) / 1000);
      const idade = seg < 60
        ? `${seg}s atrás`
        : seg < 3600
          ? `${Math.floor(seg / 60)}min atrás`
          : seg < 86400
            ? `${Math.floor(seg / 3600)}h atrás`
            : `${Math.floor(seg / 86400)}d atrás`;
      const link = `http://100.115.96.52:3000/api/medal/clipe?key=${encodeURIComponent(MASTER_KEY)}`;
      const podeLink = !clipFlag || linkFlag;
      message.reply([
        `🎬 **Último clipe do Medal** (${idade})`,
        `📁 ${item.caminho}`,
        clipFlag
          ? podeLink
            ? `🔗 Link: ${link}`
            : `🗂️ ${item.tamanho > 0 ? Math.round(item.tamanho / 1024 / 1024) : "?"} MB`
          : `🔗 Link: ${link}`,
      ].join("\n")).catch(() => {});
    } catch (err) {
      message.reply(`❌ Erro ao buscar o clipe: ${err.message}`).catch(() => {});
    }
  })();
  return true;
}

function interpretarConvidado(message) {
  if (!isOwner(message.author.id)) return false;
  const texto = message.content || "";
  const prefixo = /^\s*(?:neon|<@!?\d+>)[\s,!.\-:;]+/i;
  if (!prefixo.test(texto)) return false;
  if (/\b(list[ae]|listar|mostra|mostrar)\b.*\b(convidados?|casa)\b/i.test(texto)) {
    const lista = guestRecords();
    const resumo = lista.length
      ? lista.map((item) => {
        const inicio = item.addedAt ? `<t:${Math.floor(item.addedAt / 1000)}:F>` : "data não registrada";
        const fim = item.expiresAt ? `<t:${Math.floor(item.expiresAt / 1000)}:R>` : "nunca";
        return `• <@${item.id}> — adicionado: ${inicio} — expira: ${fim}`;
      }).join("\n")
      : "Nenhum convidado cadastrado.";
    message.reply(`👥 **Convidados**\n${resumo}`).catch(() => {});
    return true;
  }

  const mencionado = message.mentions?.users?.find((usuario) => usuario.id !== message.client.user?.id);
  const id = mencionado?.id || texto.match(/<@!?(\d+)>/)?.[1];
  if (!id) return false;
  const remover = /\b(tire|remova|remover|retire|remove|remover)\b/i.test(texto);
  const adicionar = /\b(coloque|adicion[ae]|adicionar|convid[ae]|convidar)\b/i.test(texto);
  if (!remover && !adicionar) return false;
  if (remover) {
    removerGuest(id);
    message.reply(`✅ <@${id}> foi removido da casa.`).catch(() => {});
    return true;
  }
  const duracao = texto.match(/\bpor\s+(\d+(?:[.,]\d+)?)\s*(minutos?|mins?|horas?|dias?|d)\b/i);
  let duracaoMs = null;
  let resumo = "permanentemente";
  if (duracao) {
    const valor = Number(duracao[1].replace(",", "."));
    const unidade = duracao[2].toLowerCase();
    const multiplicador = /^min/.test(unidade) ? 60000 : /^hor/.test(unidade) ? 3600000 : 86400000;
    duracaoMs = Math.round(valor * multiplicador);
    resumo = `por ${duracao[1]} ${unidade}`;
  }
  adicionarGuest(id, duracaoMs);
  message.reply(`✅ <@${id}> agora é convidado ${resumo}, podendo apenas conversar com a Neon.`).catch(() => {});
  return true;
}

// "protocolo lockdown" / "neon protocolo lockdown @user por 5 horas" por PREFIXO (mensagem)
// tbm aceita "unlockdown @user" simples (sem "protocolo") pra facilitar o release
async function interpretarLockdown(message) {
  const texto = message.content || "";
  const temMention = /<@!?\d+>/.test(texto);
  const protocolo = texto.match(/^\s*(?:neon[\s,!.\-:;]+)?protocolo\s+(lockdown|unlockdown)\b/i);
  const unlockSimples = temMention && /^\s*(?:neon[\s,!.\-:;]+)?unlockdown\b/i.test(texto);
  const acao = protocolo ? protocolo[1].toLowerCase() : unlockSimples ? "unlockdown" : null;
  if (!acao) return false;
  // string usada na msg, p/ tirar do motivo depois (ex.: "neon protocolo unlockdown")
  const acionadoPor = protocolo ? protocolo[0].trim() : (texto.match(/^\s*(?:neon[\s,!.\-:;]+)?unlockdown\b/i) || [])[0]?.trim() || "unlockdown";
  if (message.channel.type === ChannelType.DM) {
    message.reply("❌ Isso só funciona em servidores.").catch(() => {});
    return true;
  }

  const ehMod =
    message.member.permissions.has(PermissionFlagsBits.ModerateMembers) ||
    message.member.permissions.has(PermissionFlagsBits.ManageRoles);
  if (!ehMod && !isOwner(message.author.id)) {
    message.reply("🔒 Você não tem permissão de moderação pra usar isso.").catch(() => {});
    return true;
  }

  const alvo = message.mentions?.users?.find((u) => u.id !== message.client.user?.id);
  const idMencionado = alvo?.id || texto.match(/<@!?(\d+)>/)?.[1];
  if (!idMencionado) {
    message.reply(`❌ Uso: \`protocolo ${acao} @usuario\`${acao === "lockdown" ? " — opcional \`por N horas\` e um motivo" : ""}`).catch(() => {});
    return true;
  }

  const membro = await message.guild.members.fetch(idMencionado).catch(() => null);

  if (acao === "unlockdown") {
    const r = await desativaLockdown(message.guild, idMencionado);
    if (!r.ok) {
      await message.reply(`❌ ${r.erro}`).catch(() => {});
      return true;
    }
    let txt = `✅ ${alvo ? alvo.username : idMencionado} liberado do lockdown.\n• Cargos devolvidos: **${r.cargosRestaurados}**`;
    if (r.cargosRecriados > 0) txt += `\n• Cargos recriados (tinham sido deletados): **${r.cargosRecriados}**`;
    if (r.falhas?.length) txt += `\n⚠️ ${r.falhas.length} cargo(s) não puderam ser devolvidos: chame um admin.`;
    txt += "\n• Permissões dos cargos restauradas junto.";
    await message.reply(txt).catch(() => {});
    return true;
  }

  if (!membro) {
    await message.reply("❌ Esse usuário não está no servidor.").catch(() => {});
    return true;
  }
  if (membro.id === message.author.id) {
    await message.reply("❌ Você não pode dar lockdown em si mesmo 😅").catch(() => {});
    return true;
  }
  if (membro.id === message.guild.ownerId) {
    await message.reply("❌ Não posso dar lockdown no dono do servidor.").catch(() => {});
    return true;
  }
  if (!ehMod && membro.roles.highest.comparePositionTo(message.member.roles.highest) >= 0) {
    await message.reply("❌ O cargo dele é igual ou maior que o seu.").catch(() => {});
    return true;
  }

  const dur = texto.match(/\bpor\s+(\d+(?:[.,]\d+)?)\s*(minutos?|mins?|horas?|dias?|d)\b/i);
  let expiraEm = null;
  let resumoDur = "até /unlockdown";
  if (dur) {
    const valor = Number(dur[1].replace(",", "."));
    const unidade = dur[2].toLowerCase();
    const multiplicador = /^min/.test(unidade) ? 60000 : /^hor/.test(unidade) ? 3600000 : 86400000;
    expiraEm = Date.now() + Math.round(valor * multiplicador);
    resumoDur = `por ${dur[1]} ${unidade} (libera automaticamente)`;
  }

  const motivo = texto
    .replace(acionadoPor, "")
    .replace(new RegExp(`<@!?${membro.id}>`), "")
    .replace(/\bpor\s+\d+(?:[.,]\d+)?\s*(?:minutos?|mins?|horas?|dias?|d)\b/i, "")
    .trim() || null;

  const r = await ativaLockdown(membro, motivo, expiraEm);
  if (!r.ok) {
    await message.reply(`❌ ${r.erro}`).catch(() => {});
    return true;
  }

  let txt = `🔒 **${membro.user.username}** está em lockdown (cargos removidos temporariamente ${resumoDur}).\n• Cargos removidos: ${r.cargosSalvos}\n• Canais bloqueados: ${r.canaisAfetados}`;
  if (motivo) txt += `\n• Motivo: ${motivo}`;
  await message.reply(txt).catch(() => {});
  log("INFO", "[LOCKDOWN] Protocolo lockdown por prefixo", { autor: message.author.tag, alvo: membro.user.tag, dur: resumoDur, motivo });
  return true;
}

// "Neon, varredura #canal @user1 @user2" ou "Neon, varre 30 #canal @user"
// apaga uma quantidade (ou todas) das mensagens dos mencionados no canal mencionado.
async function interpretarVarredura(message) {
  const texto = message.content || "";
  if (!/^\s*(?:neon[\s,!.\-:;]+)?varre(?:dura)?\b/i.test(texto)) return false;
  if (message.channel.type === ChannelType.DM) {
    message.reply("❌ Isso só funciona em servidores.").catch(() => {});
    return true;
  }

  const temPerm =
    isOwner(message.author.id) ||
    message.guild.ownerId === message.author.id ||
    message.member?.permissions?.has(PermissionFlagsBits.ManageMessages);
  if (!temPerm) {
    message.reply("🔒 Você precisa de Gerenciar Mensagens pra usar a varredura.").catch(() => {});
    return true;
  }

  const canalMen = message.mentions.channels?.first?.();
  let alvoCanal = canalMen;
  if (!alvoCanal) {
    const id = texto.match(/(\d{17,20})/)?.[1];
    if (id) alvoCanal = await message.guild.channels.fetch(id).catch(() => null);
  }
  if (!alvoCanal) alvoCanal = message.channel;
  if (!alvoCanal?.isTextBased()) {
    message.reply("❌ Canal de texto não encontrado. Ex.: `Neon, varredura #canal @fulano`.").catch(() => {});
    return true;
  }

  const alvos = [...(message.mentions.users?.values() || [])].filter((u) => u.id !== message.client.user?.id);
  if (!alvos.length) {
    message.reply("❌ Marque quem varrer. Ex.: `Neon, varredura #canal @fulano`.").catch(() => {});
    return true;
  }

  const qtd = (texto.match(/\b(\d{1,4})\b/) || [])[1] ? Number(texto.match(/\b(\d{1,4})\b/)[1]) : null;

  const { varrer } = require("../varredura");
  const r = await varrer(alvoCanal, alvos.map((u) => u.id), qtd);
  const nomes = alvos.map((u) => u.username).join(", ");
  const resumo = qtd ? ` (limite ${qtd})` : " (todas)";
  await message
    .reply(
      r.apagadas > 0
        ? `🧹 Varredura em <#${alvoCanal.id}>: **${r.apagadas}** mensagens de **${nomes}** apagadas${resumo}.`
        : `✅ Nenhuma mensagem de **${nomes}** em <#${alvoCanal.id}> pra apagar.`
    )
    .catch(() => {});
  return true;
}

// "Neon, expulse o (ID) do server" — dispara a skill `kick_member` pelo prefixo
async function interpretarSkillPrefixo(message) {
  try {
    const skillsMod = require("../skills");
    const hit = skillsMod.buscarPorPrefixo(message.content || "");
    if (!hit) return false;
    const { skill, args } = hit;
    // Ações destrutivas (kick/ban): só dono ou alguém com a permissão correspondente no servidor
    const perms = skill.permissoes || (skill.id === "kick_member" ? ["KickMembers"] : []);
    const falta = perms.some((p) =>
      message.channel.type !== ChannelType.DM &&
      !isOwner(message.author.id) &&
      !message.member?.permissions?.has(PermissionFlagsBits[p] || 0)
    );
    if (falta) {
      message.reply(`🔒 Você não tem permissão pra isso (precisa de ${perms.join(" ou ")}).`).catch(() => {});
      return true;
    }
    log("INFO", "[SKILLS] Skill disparada por prefixo", { id: skill.id, autor: message.author.tag });
    if (!args.guildId && message.guild?.id) args.guildId = message.guild.id;
    const res = await skillsMod.executarSkill(`skill_${skill.id}`, args);
    await message.reply(String(res || "✅ Pronto.").slice(0, 2000));
    return true;
  } catch (err) {
    log("ERROR", "[SKILLS] Erro no prefixo de skill", { erro: err.message });
    message.reply(`❌ Erro ao executar skill: ${err.message}`).catch(() => {});
    return true;
  }
}

async function enviarResposta(message, texto) {
  if (!texto) { await message.reply("❌ erro interno"); return; }

  // Suporte a respostas continuadas (__CONTINUA__ no início = mensagem adicional)
  if (texto.startsWith("__CONTINUA__")) {
    const conteudo = texto.replace("__CONTINUA__", "").trim();
    if (conteudo) {
      for (const p of enquadrarPlano(conteudo)) {
        await message.channel.send(p);
      }
    }
    return;
  }

  const fileMatch = texto.match(/__FILE__:(.+)/);
  if (fileMatch) {
    try {
      const { AttachmentBuilder } = require("discord.js");
      const filePath = fileMatch[1].split("\n")[0].trim();
      const nome = `neon_${Date.now()}_${require("path").basename(filePath)}`;
      const attachment = new AttachmentBuilder(filePath, { name: nome });
      const bruto = texto.replace(fileMatch[0], "").trim();
      const pedacos = enquadrarPlano(bruto);
      await message.reply({ content: pedacos[0] || "", files: [attachment] });
      for (let i = 1; i < pedacos.length; i++) await message.channel.send(pedacos[i]);
    } catch {
      await message.reply("❌ Erro ao enviar arquivo.");
    }
    return;
  }

  const urlMatch = texto.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    const url = urlMatch[0];
    const isImageExt = /\.(png|jpg|jpeg|gif|webp)(\?|$)/i.test(url);
    const isImageApi = /(?:picsum|thecatapi|dog\.ceo|pollinations|qrserver\.com\/create-qr-code|placehold\.co)/i.test(url);
    if (isImageExt || isImageApi) {
      try {
        const resp = await axios.get(url, {
          responseType: "arraybuffer",
          timeout: 30000,
          maxContentLength: 10 * 1024 * 1024,
        });
        const ct = resp.headers["content-type"] || "";
        if (ct.startsWith("image/")) {
          const { AttachmentBuilder } = require("discord.js");
          const ext = ct.split("/")[1] || "png";
          const attachment = new AttachmentBuilder(Buffer.from(resp.data), { name: `neon_${Date.now()}.${ext}` });
          const bruto = texto.replace(url, "").trim();
          const pedacos = enquadrarPlano(bruto);
          await message.reply({ content: pedacos[0] || "", files: [attachment] });
          for (let i = 1; i < pedacos.length; i++) await message.channel.send(pedacos[i]);
          return;
        }
      } catch {}
    }
  }
  const MAX = 2000;
  // assinatura de "Xeque Mate": só entra se a Neon acabou de resolver algo
  // (warn, mute, expulsão, skill nova) para essa pessoa
  const textoAssinado = require("../resolucao").assinar(texto, message.author?.id);
  if (textoAssinado.length > MAX) {
    const partes = [];
    let restante = textoAssinado;
    while (restante.length > MAX) {
      let corte = restante.lastIndexOf("\n", MAX);
      if (corte <= 0) corte = MAX;
      partes.push(restante.slice(0, corte));
      restante = restante.slice(corte);
    }
    partes.push(restante);
    for (const parte of partes) {
      await enviarEmoldurado(message, parte);
    }
    return;
  }
  await enviarEmoldurado(message, textoAssinado);
}

function combinarTextoMensagens(mensagens) {
  const textos = mensagens
    .map(m => m.content.trim())
    .filter(t => t.length > 0);
  if (textos.length === 0) return "";
  return textos.join(" ");
}

function algumaAtiva(mensagens, message) {
  const bot = message.client.user;
  // 1) @mention real da Neon (ex.: "@Neon faz X") — @everyone/@here/cargo NÃO contam
  if (message.mentions?.has(bot?.id)) return true;
  for (const m of mensagens) {
    if (m.mentions?.has(bot?.id)) return true;
    const lower = m.content.toLowerCase();
    // 2) Prefixo neon no INÍCIO (ex.: "neon ..." ou "/neon ...") — nunca no final
    if (/^\s*neon[\s,!.\-:;]/.test(lower) || /^\s*\/neon\b/.test(lower)) return true;
  }
  // 3) Reply SOMENTE se for na mensagem da própria Neon (não em qualquer reply)
  if (message.reference?.messageId) {
    try {
      const referenciada = message.channel?.messages?.cache?.get(message.reference.messageId);
      if (referenciada?.author?.id === bot?.id) return true;
    } catch {}
  }
  // 4) DM
  if (message.channel.type === ChannelType.DM) return true;
  return false;
}

async function processarLote(chave, lote) {
  mensagensPendentes.delete(chave);
  const message = lote.ultimoObjeto;
  const userId = String(chave).split(":")[0];

  const imageUrls = lote.mensagens
    .flatMap((m) => [...(m.attachments?.values?.() || [])])
    .filter((a) => String(a.contentType || "").startsWith("image/") || /\.(png|jpe?g|gif|webp)(?:[?#]|$)/i.test(a.url || ""))
    .map((a) => a.url)
    .slice(0, 4);
  let combinedInput = combinarTextoMensagens(lote.mensagens);
  if (!combinedInput && imageUrls.length) combinedInput = "Descreva as imagens ou GIFs que enviei.";
  if (!combinedInput) return;
  if (!algumaAtiva(lote.mensagens, message)) return;
  // Remove "neon" do início/fim pra não poluir o contexto
  const textoLimpo = combinedInput
    .replace(/^\s*neon[\s,!.\-:;]+\s*/i, "")
    .replace(/[\s,!.\-:;]*\s*neon\s*$/i, "")
    .trim() || combinedInput;

  const progresso = await require("../progresso").iniciar(message, "Recebi, já estou vendo isso...");
  const onProgress = progresso.ok
    ? (texto, emoji) => progresso.atualizar(texto, emoji)
    : null;

  enfileirar(chave, async (signal) => {
    processando.delete(message.id);
    const typingTimer = setInterval(() => {
      message.channel.sendTyping().catch((err) => {
        log("DEBUG", "[AI] Falha ao renovar indicador de digitacao", { erro: err.message });
      });
    }, 8000);
    typingTimer.unref?.();
    try {
      const username = message.author.username;

      await message.channel.sendTyping().catch((err) => {
        log("DEBUG", "[AI] Falha ao iniciar indicador de digitacao", { erro: err.message });
      });
      const avisarAtraso = isOwner(userId)
        ? () => message.author.send("⚠️ O OpenCode está processando há mais de 3 minutos. A Neon continuará aguardando até 5 minutos antes de informar o erro.")
        : null;

      const objetivoAtivo = objetivo.objetivoAtivo();
      const guildId = message.guild?.id || null;
      const reply = objetivoAtivo && isOwner(userId)
        ? await objetivo.executarObjetivo(userId, username, textoLimpo, avisarAtraso)
        : await askNeon(userId, username, textoLimpo, imageUrls, false, avisarAtraso, onProgress, guildId, { signal });

      if (signal.aborted) return;

      const textoResposta = reply || "";
      const base = String(textoResposta).trim() || "Pronto!";
      if (progresso.ok) {
        // A mensagem de progresso (já enviada) vira a resposta final, editada.
        // Assim a Neon mostra a resposta "na mesma mensagem", sem mandar outra duplicada.
        const textoEdit = base.slice(0, 2000);
        await progresso.finalizar(textoEdit || "Pronto!");
        // Se a resposta exceder 2000 chars, envia o restante como continuação.
        const excedente = String(textoResposta).slice(2000);
        if (excedente && !message.replied) {
          addContexto(userId, username, textoLimpo, textoResposta);
          auditar(userId, username, textoLimpo, textoResposta?.slice(0, 100));
          for (const p of enquadrarPlano(excedente)) {
            await message.channel.send(p);
          }
        } else {
          addContexto(userId, username, textoLimpo, textoResposta);
          auditar(userId, username, textoLimpo, textoResposta?.slice(0, 100));
        }
      } else if (!message.replied) {
        addContexto(userId, username, textoLimpo, textoResposta);
        auditar(userId, username, textoLimpo, textoResposta?.slice(0, 100));
        await enviarResposta(message, base);
      }
    } catch (err) {
      if (signal.aborted) return;
      log("ERROR", "Erro ao processar lote", { usuario: message.author.username, erro: err.message });
      try {
        if (progresso.ok) await progresso.finalizar("Não consegui concluir agora. Pode tentar de novo?", "⚠️");
        else await message.reply("❌ Não consegui responder agora. Tenta de novo?");
      } catch {}
    } finally {
      clearInterval(typingTimer);
      processando.delete(message.id);
    }
  }).catch(async (err) => {
    if (err?.code === "FILA_TIMEOUT") {
      log("WARN", "[FILA] Pedido excedeu o tempo limite", { canal: message.channelId });
      if (progresso.ok) await progresso.finalizar("Demorei demais para concluir. Tenta mandar de novo?", "⚠️");
      else await message.reply("⚠️ Demorei demais para concluir. Tenta mandar de novo?").catch(() => {});
      return;
    }
    if (err?.message === "Fila limpa") return;
    log("ERROR", "[FILA] Falha ao enfileirar resposta", { erro: err?.message });
    if (progresso.ok) await progresso.finalizar("Não consegui responder agora. Tenta de novo?", "⚠️");
    else await message.reply("❌ Não consegui responder agora. Tenta de novo?").catch(() => {});
  });
}

module.exports = {
  name: "messageCreate",
  async execute(message) {
    if (message.author.bot) return;
    if (estaNaBlacklist(db, message.author.id)) return;

    // Em servidores grandes (>250) o Discord faz lazy loading de membros e o
    // discord.js entrega message.member = null. Sem isto, qualquer codigo que
    // leia member.permissions estoura com "reading 'permissions'".
    // Busca o membro completo uma vez e fixa na mensagem pra todo o resto.
    if (message.guild && !message.member?.permissions) {
      try {
        const completo = await message.guild.members.fetch(message.author.id).catch(() => null);
        if (completo) {
          Object.defineProperty(message, "member", { value: completo, configurable: true, writable: true });
        }
      } catch { /* sem membro: segue o fluxo normal */ }
    }

    // Automod: roda antes de tudo (filtros de spam/invite/mencao/link)
    if (message.guild) {
      try {
        const automod = require("../automod");
        automod.aplicarNoMembro(message, message.member);
        const violacao = automod.checarMensagem(message);
        if (violacao) {
          await automod.aplicarFiltro(violacao);
          return;
        }
      } catch (err) {
        log("WARN", "[AUTOMOD] erro no filtro", { erro: err.message });
      }

      // Cargos de chamada: precisa rodar em TODA mensagem, mesmo as que
      // nao bateram em nenhum filtro. Devolve o warn se marcou fora da regra.
      try {
        const automod = require("../automod");
        // O await e obrigatorio: marcouCargoForaDaRegra e async, e uma Promise sem
    // await e sempre truthy - o if virava "sempre verdade" e descartava TODA
    // mensagem de guild antes da IA. Era por isso que a Neon calava em todo canal.
    if (await automod.marcouCargoForaDaRegra(message)) {
      log("DEBUG", "[MSG] PORTAO inspiravel: cargo fora da regra", { autor: message.author.id });
      return;
    }
      } catch (err) {
        log("WARN", "[INSPIRAVEL] erro na checagem", { erro: err.message });
      }
    }

    // Pedidos de parceria em #solicitar (qualquer pessoa que marcar o cargo divulgador)
    if (await interpretarSolicitacaoParceria(message)) return;

    // Purgatório — rolagem de quirk com pool ajustável.
    // Fica ANTES do bloquear(): quem só pode rolar (purgatorio.json,
    // "liberados") não está em ALLOWED_USERS, então o gate geral devolvia
    // "acesso negado" e a rolagem nunca chegava aqui. O próprio purgatorio.js
    // tem o gate dele (podeRolar), que barra quem não tem permissão com
    // "exclusivo do chefe" — então mover aqui não abre nada, só deixa a
    // rolagem chegar nos liberados.
    try {
      const { interpretarPurgatorio } = require("../purgatorio");
      if (await interpretarPurgatorio(message)) {
        processando.delete(message.id);
        return;
      }
    } catch (err) {
      log("WARN", "[PURGATORIO] erro", { erro: err.message });
    }

    const { bloquear } = require("../perm");
    if (bloquear(message)) return;
    if (await verificarChaveMestra(message)) return;
    if (processando.has(message.id)) return;
    processando.add(message.id);

    if (interpretarAbortar(message)) {
      processando.delete(message.id);
      return;
    }

    if (interpretarAbortarReply(message)) {
      processando.delete(message.id);
      return;
    }

    if (interpretarObjetivo(message)) {
      processando.delete(message.id);
      return;
    }

    if (interpretarStatus(message)) {
      processando.delete(message.id);
      return;
    }
    if (interpretarResumo(message)) {
      processando.delete(message.id);
      return;
    }

    if (interpretarClipe(message)) {
      processando.delete(message.id);
      return;
    }

    if (interpretarBoaNoite(message)) {
      processando.delete(message.id);
      return;
    }

    if (interpretarDesligarNeon(message)) {
      processando.delete(message.id);
      return;
    }

    if (await interpretarParcerias(message)) {
      processando.delete(message.id);
      return;
    }

    const rl = verificarRateLimit(message.author.id);
    if (!rl.permitido) {
      processando.delete(message.id);
      const seg = Math.ceil(rl.tempoRestante / 1000);
      if (seg > 0) {
        try { await message.reply(`⏳ Calma la! Aguarde ${seg}s entre os comandos.`); } catch {}
      }
      return;
    }
    if (interpretarConvidado(message)) {
      processando.delete(message.id);
      return;
    }
    if (await interpretarLockdown(message)) {
      processando.delete(message.id);
      return;
    }

    if (await interpretarVarredura(message)) {
      processando.delete(message.id);
      return;
    }

    if (await interpretarSkillPrefixo(message)) {
      processando.delete(message.id);
      return;
    }

    // Comandos por fala natural (ex.: "Neon, me da a letra de X" -> /letra)
    try {
      if (await interpretarFalaComando(message)) {
        processando.delete(message.id);
        return;
      }
    } catch (err) {
      log("WARN", "[FALA] erro no roteador de comandos", { erro: err.message });
    }

    // Whisper: se ativo, reenvia a mensagem do dono no mesmo chat (e apaga com "del").
    try {
      const whisper = require("../whisper");
      if (await whisper.consumirMensagem(message)) {
        processando.delete(message.id);
        return;
      }
      if (whisper.interpretarComando(message)) {
        processando.delete(message.id);
        return;
      }
    } catch {}

    // Audio (voice message) — processa imediatamente, sem debounce
    const { processarAudioMessage } = require("../discord_audio");
    if (await processarAudioMessage(message)) {
      processando.delete(message.id);
      return;
    }

    // Debounce: agrupa mensagens do mesmo usuário no mesmo canal enviadas em sequência
    // (conversas de canais DIFERENTES rodam em fila própria → paralelo real)
    log("DEBUG", "[MSG] passou todos os portoes, indo pro debounce", { canal: message.channelId });
    const chave = chaveConversa(message.author.id, message.channelId);
    const pendente = mensagensPendentes.get(chave);
    if (pendente) {
      clearTimeout(pendente.timer);
      pendente.mensagens.push(message);
      pendente.ultimoObjeto = message;
      pendente.timer = setTimeout(() => processarLote(chave, pendente), DEBOUNCE_MS);
      return;
    }

    const lote = { mensagens: [message], ultimoObjeto: message, timer: null };
    lote.timer = setTimeout(() => processarLote(chave, lote), DEBOUNCE_MS);
    mensagensPendentes.set(chave, lote);
  },
};
