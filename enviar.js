// Fuso de Brasília (a nuvem usa outro fuso; sem isto os horários ficam errados)
process.env.TZ = 'America/Sao_Paulo';

// Atualiza sozinho a biblioteca do WhatsApp toda vez que o robô liga (não precisa rodar npm install)
try {
  console.log('Atualizando a biblioteca do WhatsApp...');
  require('child_process').execSync('npm install whatsapp-web.js@latest qrcode-terminal', { cwd: __dirname, stdio: 'inherit' });
} catch (e) { console.log('Não consegui atualizar agora, sigo com a versão atual.'); }

const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');

// ===== ONDE ESTÁ RODANDO =====
const NO_WINDOWS = process.platform === 'win32';
// Na nuvem, os dados ficam no volume (variável PASTA_DADOS=/data). No Windows, na própria pasta.
const PASTA_DADOS = process.env.PASTA_DADOS || __dirname;
fs.mkdirSync(PASTA_DADOS, { recursive: true });
const dado = nome => path.join(PASTA_DADOS, nome);

// ===== CONFIGURAÇÕES =====
const GRUPO_A = { min: 30, max: 40, porRodada: 6 };   // sem conversa de 30 a 40 dias
const GRUPO_B = { min: 90, max: 240, porRodada: 4 };  // sem conversa de 3 a 8 meses
const DIAS_SEM_REPETIR = 30;
const PASTA_MULHERES = path.join(__dirname, 'fotos_mulheres');
const PASTA_OUTROS = path.join(__dirname, 'fotos_outros');
const MIN_SEG = 900, MAX_SEG = 2100;    // de 15 a 35 minutos entre uma mensagem e outra
const INICIO_RAPIDO = 10, MIN_SEG_INICIO = 300, MAX_SEG_INICIO = 600;  // primeiros 10 envios: de 5 a 10 minutos
const META_MIN = 20, META_MAX = 30;  // meta diária sorteada entre 20 e 30 mensagens
const HORA_INICIO = 9, HORA_FIM = 22.5;  // só envia das 9h às 22h30
const HORA_SO_FOTO = 21;  // a partir das 21h manda só a foto, sem texto

const LEGENDAS = [
  '{saudacao} {nome}, chegou novidades! 😄',
  '{saudacao} {nome}, precisando de novidades?',
  '{saudacao} {nome}, precisando de perfume?'
];

const RESPOSTA_PIX = 'Segue a chave Pix:\n\nChave (celular): 11978243756\nBanco: Nubank\nNome: Cássio F M Oliveira';

const FEMININOS = ['maria','ana','juliana','fernanda','patricia','aline','camila','amanda','bruna','jessica','leticia','mariana','gabriela','larissa','beatriz','vanessa','carla','sandra','adriana','simone','luciana','claudia','raquel','renata','daniela','tatiane','priscila','michele','debora','natalia','isabela','julia','sofia','alice','laura','helena','vitoria','rafaela','carolina','luana','tais','ines','raissa','thais','eliane','rosana','silvia','monica','cristiane','andreia','kelly','karina','yasmin','lais','izabel','isabel','rose','sueli','rita','lucia','vera','regina','marcia','sonia','tereza','fatima','gisele','franciele','jaqueline','ingrid','evelyn','barbara','lorena','manuela','cecilia','heloisa','valentina','lara','livia','clara','elisa'];
const MASC_COM_A = ['luca','lucca','joshua','nikita','andrea','jonata'];

// ===== FUNÇÕES =====
function semAcento(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }

function ehMulher(nomeCompleto) {
  const primeiro = semAcento(nomeCompleto.trim().split(/\s+/)[0]);
  if (FEMININOS.includes(primeiro)) return true;
  if (MASC_COM_A.includes(primeiro)) return false;
  return primeiro.endsWith('a');
}

function saudacaoDoHorario() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return 'Bom dia';
  if (h >= 12 && h < 18) return 'Boa tarde';
  return 'Boa noite';
}

// Homem: em vez de "Oi", usa "Opa" ou "Beleza meu amigo"
function montarLegenda(nome, homem) {
  const frase = LEGENDAS[Math.floor(Math.random() * LEGENDAS.length)];
  const informal = homem ? (Math.random() < 0.5 ? 'Opa' : 'Beleza meu amigo') : 'Oi';
  const saudacao = Math.random() < 0.5 ? informal : saudacaoDoHorario();
  return frase.replace('{saudacao}', saudacao).replace('{nome}', nome);
}

function fotoAleatoria(pasta) {
  const fotos = fs.readdirSync(pasta).filter(f => /\.(jpg|jpeg|png)$/i.test(f));
  if (!fotos.length) {
    avisar(`A pasta ${pasta} está sem fotos. Robô parado para não mandar nada errado.`);
    setTimeout(() => process.exit(1), 8000);
    return null;
  }
  return path.join(pasta, fotos[Math.floor(Math.random() * fotos.length)]);
}

function embaralhar(lista) {
  for (let i = lista.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [lista[i], lista[j]] = [lista[j], lista[i]];
  }
  return lista;
}

const esperar = ms => new Promise(r => setTimeout(r, ms));
const comTempo = (promessa, ms) => Promise.race([
  promessa,
  new Promise((_, rej) => setTimeout(() => rej(new Error('demorou demais')), ms))
]);
// Os primeiros 10 envios depois de ligar o robô: de 5 a 10 minutos. Depois: de 15 a 35 minutos.
const intervalo = () => {
  // Rápido só nas 10 primeiras mensagens DO DIA (conta o que já foi enviado hoje, mesmo reiniciando o robô)
  conferirDia();
  const rapido = metaDia.enviados < INICIO_RAPIDO;
  const min = rapido ? MIN_SEG_INICIO : MIN_SEG;
  const max = rapido ? MAX_SEG_INICIO : MAX_SEG;
  return (Math.floor(Math.random() * (max - min + 1)) + min) * 1000;
};

// ===== ROBÔ (Chrome do Windows ou Chromium da nuvem) =====
const client = new Client({
  authStrategy: new LocalAuth({ dataPath: dado('.wwebjs_auth') }),
  puppeteer: NO_WINDOWS
    ? { executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', protocolTimeout: 1800000 }
    : { executablePath: process.env.CHROME_PATH || undefined,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
        protocolTimeout: 1800000 }
});
client.on('qr', qr => qrcode.generate(qr, { small: true }));

// ===== AVISOS DE ERRO =====
const ARQ_ERROS = dado('erros.txt');
// Grupos de aviso: "Robo erros" e "Contatos Esfriando" (acha pelo nome, com ou sem acento).
// Se não achar o grupo, manda no seu próprio WhatsApp.
const gruposAviso = {};
async function acharGrupo(nome) {
  if (gruposAviso[nome]) return gruposAviso[nome];
  try {
    const chats = await client.getChats();
    const g = chats.find(ch => ch.isGroup && semAcento(ch.name || '').trim() === nome);
    if (g) gruposAviso[nome] = g.id._serialized;
  } catch (e) {}
  return gruposAviso[nome] || null;
}
let ultimoAviso = 0;
async function avisar(texto) {
  const linha = `[${new Date().toLocaleString('pt-BR')}] ${texto}`;
  console.log('AVISO: ' + linha);
  try { fs.appendFileSync(ARQ_ERROS, linha + '\n'); } catch (e) {}
  if (Date.now() - ultimoAviso < 10 * 60000) return;
  ultimoAviso = Date.now();
  try {
    if (client.info && client.info.wid) {
      await client.sendMessage((await acharGrupo('robo erros')) || client.info.wid._serialized,
        '⚠️ ROBÔ: ' + texto + '\n\nCopie esta mensagem e mande para o Claude corrigir.');
    }
  } catch (e) {}
}
client.on('disconnected', motivo => avisar('O robô foi desconectado do WhatsApp: ' + motivo));
client.on('auth_failure', m => avisar('Falha no login, escaneie o QR code de novo: ' + m));

// ===== HISTÓRICO =====
const ARQ_HIST = dado('enviados.json');
let historico = {};
try { historico = JSON.parse(fs.readFileSync(ARQ_HIST, 'utf8')); } catch (e) {}
function jaRecebeu(c) {
  const quando = historico[c.id._serialized];
  return quando && (Date.now() - quando) < DIAS_SEM_REPETIR * 86400000;
}
function marcarEnviado(c) {
  historico[c.id._serialized] = Date.now();
  fs.writeFileSync(ARQ_HIST, JSON.stringify(historico));
}

// ===== DATAS DAS CONVERSAS =====
const ARQ_DATAS = dado('datas_conversas.json');
let datasSalvas = {};
try { datasSalvas = JSON.parse(fs.readFileSync(ARQ_DATAS, 'utf8')); } catch (e) {}
function salvarData(num, ts) {
  if (num && ts && ts > (datasSalvas[num] || 0)) datasSalvas[num] = ts;
}
function gravarDatas() {
  try { fs.writeFileSync(ARQ_DATAS, JSON.stringify(datasSalvas)); } catch (e) {}
}
client.on('message_create', async msg => {
  try {
    const chat = await msg.getChat();
    if (chat.isGroup || chat.id.user === 'status') return;
    const ct = await chat.getContact();
    salvarData((ct && ct.number) || chat.id.user, msg.timestamp);
    gravarDatas();
  } catch (e) {}
});

// ===== SEM WHATSAPP (para reconferir, apague sem_whatsapp.json) =====
const ARQ_SEM_WHATS = dado('sem_whatsapp.json');
let semWhats = {};
try { semWhats = JSON.parse(fs.readFileSync(ARQ_SEM_WHATS, 'utf8')); } catch (e) {}
const semWhatsRecente = c => !!semWhats[c.id._serialized];

// ===== PULADOS POR CONVERSA RECENTE (reconfere depois de 10 dias) =====
const ARQ_PULADOS = dado('pulados_recentes.json');
const DIAS_RECHECAR = 10;
let pulados = {};
try { pulados = JSON.parse(fs.readFileSync(ARQ_PULADOS, 'utf8')); } catch (e) {}
const puladoRecente = c => pulados[c.id._serialized] && (Date.now() - pulados[c.id._serialized]) < DIAS_RECHECAR * 86400000;
function marcarPulado(c) {
  pulados[c.id._serialized] = Date.now();
  try { fs.writeFileSync(ARQ_PULADOS, JSON.stringify(pulados)); } catch (e) {}
}

// ===== META DIÁRIA (meta_dia.json) =====
const ARQ_META = dado('meta_dia.json');
let metaDia = {};
try { metaDia = JSON.parse(fs.readFileSync(ARQ_META, 'utf8')); } catch (e) {}
const hoje = () => new Date().toLocaleDateString('pt-BR');
function salvarMeta() { try { fs.writeFileSync(ARQ_META, JSON.stringify(metaDia)); } catch (e) {} }
function conferirDia() {
  // Se a meta guardada for maior que a máxima nova, sorteia de novo (mantém o que já foi enviado hoje)
  if (metaDia.dia === hoje() && metaDia.meta > META_MAX) {
    metaDia.meta = Math.floor(Math.random() * (META_MAX - META_MIN + 1)) + META_MIN;
    salvarMeta();
  }
  if (metaDia.dia !== hoje()) {
    metaDia = { dia: hoje(), enviados: 0,
      meta: Math.floor(Math.random() * (META_MAX - META_MIN + 1)) + META_MIN };
    salvarMeta();
    console.log(`Novo dia: meta de ${metaDia.meta} mensagens.`);
  }
}
async function aguardarMeta() {
  conferirDia();
  if (metaDia.enviados < metaDia.meta) return;
  console.log(`Meta do dia batida (${metaDia.enviados}). Pausado até amanhã às ${HORA_INICIO}h...`);
  while (true) {
    await esperar(5 * 60000);
    conferirDia();
    if (metaDia.enviados < metaDia.meta) return;
  }
}

// ===== NÃO ENTREGUES: depois de 1 dia sem chegar, manda o contato no grupo "Sem Whats e Bloqueados" =====
const NOME_GRUPO_BLOQ = 'sem whats e bloqueados';
const ARQ_PENDENTES = dado('pendentes_entrega.json');
let pendentes = {};
try { pendentes = JSON.parse(fs.readFileSync(ARQ_PENDENTES, 'utf8')); } catch (e) {}
function salvarPendentes() { try { fs.writeFileSync(ARQ_PENDENTES, JSON.stringify(pendentes)); } catch (e) {} }
function registrarPendente(c, m) {
  if (!m || !m.id) return;
  pendentes[c.id._serialized] = { msgId: m.id._serialized, quando: Date.now() };
  salvarPendentes();
}
let idGrupoBloq = null;
async function acharGrupoBloq() {
  if (idGrupoBloq) return idGrupoBloq;
  const chats = await client.getChats();
  const g = chats.find(ch => ch.isGroup && semAcento(ch.name || '').trim() === NOME_GRUPO_BLOQ);
  if (!g) { avisar('Não achei o grupo "Sem Whats e Bloqueados". Confira o nome do grupo.'); return null; }
  idGrupoBloq = g.id._serialized;
  return idGrupoBloq;
}
async function conferirNaoEntregues() {
  const grupo = await acharGrupoBloq();
  if (!grupo) return;
  for (const [contatoId, p] of Object.entries(pendentes)) {
    if (Date.now() - p.quando < 86400000) continue;  // ainda não passou 1 dia
    try {
      const m = await comTempo(client.getMessageById(p.msgId), 30000);
      // ack 2 ou mais = chegou no celular da pessoa
      if (m && m.ack < 2) {
        const contato = await client.getContactById(contatoId);
        await client.sendMessage(grupo, contato);
        console.log(`Não entregue em 1 dia: ${contato.name || contatoId} enviado ao grupo.`);
        await esperar(5000 + Math.random() * 10000);
      }
      delete pendentes[contatoId];
      salvarPendentes();
    } catch (e) { console.log('Erro ao conferir entrega: ' + e.message); }
  }
}

// ===== STATUS: posta uma foto a cada 5 a 15 min; com 6 no ar, apaga o mais antigo e posta o novo =====
// Só apaga o que o próprio robô postou (fica anotado em status_postados.json).
const ARQ_STATUS = dado('status_postados.json');
let statusPostados = {};
try { statusPostados = JSON.parse(fs.readFileSync(ARQ_STATUS, 'utf8')); } catch (e) {}
function salvarStatus() { try { fs.writeFileSync(ARQ_STATUS, JSON.stringify(statusPostados)); } catch (e) {} }
// A cada 3 fotos, posta 1 vídeo da pasta videos_status
const PASTA_VIDEOS = path.join(__dirname, 'videos_status');
let contadorStatus = 0;
// ===== VÍDEOS DO GRUPO "Postagens Status": baixa e salva em videos_status =====
const NOME_GRUPO_VIDEOS = 'postagens status';
try { fs.mkdirSync(PASTA_VIDEOS, { recursive: true }); } catch (e) {}
async function salvarVideo(msg) {
  try {
    if (!msg.hasMedia || msg.type !== 'video') return;
    const arq = path.join(PASTA_VIDEOS, `video_${msg.timestamp}_${msg.id.id}.mp4`);
    if (fs.existsSync(arq)) return;
    const media = await comTempo(msg.downloadMedia(), 120000);
    if (!media || !media.data) return;
    fs.writeFileSync(arq, Buffer.from(media.data, 'base64'));
    console.log(`Vídeo do grupo salvo: ${path.basename(arq)}`);
  } catch (e) { console.log('Erro ao baixar vídeo do grupo: ' + e.message); }
}
client.on('message_create', async msg => {
  try {
    if (msg.type !== 'video') return;
    const chat = await msg.getChat();
    if (!chat.isGroup || semAcento(chat.name || '').trim() !== NOME_GRUPO_VIDEOS) return;
    await salvarVideo(msg);
  } catch (e) {}
});
// Ao ligar, pega os vídeos que chegaram no grupo enquanto o robô estava desligado
async function baixarVideosAntigos() {
  try {
    const chats = await client.getChats();
    const g = chats.find(ch => ch.isGroup && semAcento(ch.name || '').trim() === NOME_GRUPO_VIDEOS);
    if (!g) { console.log('Grupo "Postagens Status" não encontrado.'); return; }
    const msgs = await comTempo(g.fetchMessages({ limit: 50 }), 60000);
    for (const m of msgs) await salvarVideo(m);
  } catch (e) { console.log('Erro ao ler o grupo de vídeos: ' + e.message); }
}
async function postarStatus() {  // posta 24 horas por dia
  contadorStatus++;
  if (contadorStatus % 4 === 0) {
    let videos = [];
    try { videos = fs.readdirSync(PASTA_VIDEOS).filter(f => /\.(mp4|mov|3gp)$/i.test(f)); } catch (e) {}
    if (videos.length) {
      const video = path.join(PASTA_VIDEOS, videos[Math.floor(Math.random() * videos.length)]);
      try {
        await comTempo(postarStatusPelaTela(video), 180000);
        console.log(`Status (vídeo) postado: ${path.basename(video)}`);
      } catch (e) { console.log('Erro ao postar vídeo no status: ' + e.message); }
      return;
    }
    console.log('Pasta videos_status vazia ou não existe. Postando foto no lugar.');
  }
  const pasta = Math.random() < 0.5 ? PASTA_MULHERES : PASTA_OUTROS;
  // Não repete produto que já está nos últimos 6 status (ex.: ventilador)
  const noAr = new Set(Object.values(statusPostados).map(v => v && v.produto).filter(Boolean));
  const todas = fs.readdirSync(pasta).filter(f => /\.(jpg|jpeg|png)$/i.test(f));
  const livres = todas.filter(f => !noAr.has(chaveProduto(f)));
  if (!livres.length) { console.log('Status: todos os produtos dessa pasta já estão nos últimos 6. Pulando.'); return; }
  const foto = path.join(pasta, livres[Math.floor(Math.random() * livres.length)]);
  await apagarStatusAntigos().catch(() => {});
  try {
    await comTempo(postarStatusPelaTela(foto), 90000);
    {
      statusPostados['tela_' + Date.now()] = { quando: Date.now(), produto: chaveProduto(foto) };
      salvarStatus();
      console.log(`Status postado: ${path.basename(foto)}`);
    }
  } catch (e) { console.log('Erro ao postar status: ' + e.message); }
}
// Produto da foto = primeira palavra do nome, sem acento ("Ventilador Mondial 40cm - R$ 189.jpg" vira "ventilador")
function chaveProduto(arquivo) {
  const nome = path.basename(arquivo).replace(/\.[^.]+$/, '').replace(/\(\d+\)/g, '').split(' - ')[0];
  return semAcento(nome).trim().split(/\s+/)[0] || nome;
}
const quandoDe = v => (typeof v === 'number' ? v : (v && v.quando) || 0);
// Mantém no máximo 6 status do robô: antes de postar o 7º, apaga o mais antigo
async function apagarStatusAntigos() {
  const lista = Object.entries(statusPostados).sort((a, b) => quandoDe(a[1]) - quandoDe(b[1]));
  while (lista.length >= 6) {
    const [id] = lista.shift();
    try {
      const m = await comTempo(client.getMessageById(id), 30000);
      if (m && m.fromMe) { await m.delete(true); console.log('Status antigo apagado.'); }
    } catch (e) { console.log('Erro ao apagar status: ' + e.message); }
    delete statusPostados[id];
    salvarStatus();
  }
}
// ===== POSTAR STATUS IMITANDO OS CLIQUES (a função interna do WhatsApp quebrou) =====
// Clica no primeiro botão cujo nome/ícone combina com o padrão
async function clicarNaTela(page, padrao, icones = []) {
  return page.evaluate((padrao, icones) => {
    const re = new RegExp(padrao, 'i');
    const els = [...document.querySelectorAll('[aria-label],[title],[data-icon],[role=button],button,li,span')];
    const alvo = els.find(e => {
      const nome = (e.getAttribute('aria-label') || e.getAttribute('title') || '').trim();
      const icone = e.getAttribute('data-icon') || '';
      return (nome && re.test(nome)) || (icone && icones.some(i => icone.includes(i)));
    }) || els.find(e => e.children.length === 0 && re.test((e.textContent || '').trim()));
    if (!alvo) return false;
    (alvo.closest('button,[role=button],[role=menuitem],li,div[tabindex]') || alvo).click();
    return true;
  }, padrao, icones);
}
async function postarStatusPelaTela(foto) {
  const page = client.pupPage;
  if (!page) throw new Error('página do WhatsApp não está aberta');
  // 1. Abre a aba de Status
  if (!await clicarNaTela(page, '^(status|atualizações|updates)$', ['status'])) throw new Error('não achei o botão Status');
  await esperar(2500);
  // 2. Botão de adicionar status
  if (!await clicarNaTela(page, '(adicionar status|add status|meu status|my status|novo status)', ['status-add', 'plus'])) throw new Error('não achei o botão de adicionar status');
  await esperar(1500);
  // 3. Escolhe a foto (pela janela de arquivo ou direto no campo de arquivo)
  const caminho = path.resolve(foto);
  // Procura o campo de arquivo escondido; se não tiver, abre o menu "Fotos e vídeos" e procura de novo
  const acharCampo = async () => {
    const campos = await page.$$('input[type=file]');
    for (const c of campos) {
      const aceita = await page.evaluate(el => el.getAttribute('accept') || '', c);
      if (!aceita || /image|video/i.test(aceita)) return c;
    }
    return null;
  };
  let campo = await acharCampo();
  if (!campo) {
    await clicarNaTela(page, '(fotos e vídeos|fotos|photos|mídia|media)', ['media', 'gallery']);
    for (let i = 0; i < 10 && !campo; i++) { await esperar(500); campo = await acharCampo(); }
  }
  if (!campo) throw new Error('não achei o campo para escolher a foto');
  await campo.uploadFile(caminho);
  await page.evaluate(el => el.dispatchEvent(new Event('change', { bubbles: true })), campo);
  await esperar(4000);
  // 4. Envia
  if (!await clicarNaTela(page, '^(enviar|send)$', ['send'])) throw new Error('não achei o botão de enviar');
  await esperar(4000);
  // 5. Volta para as conversas
  try { await page.keyboard.press('Escape'); } catch (e) {}
  await clicarNaTela(page, '^(conversas|chats)$', ['chats']).catch(() => {});
}
function iniciarStatus() {
  const proximo = async () => {
    await postarStatus();
    setTimeout(proximo, 30 * 60000);  // uma postagem a cada 30 minutos
  };
  proximo();
}

let total = 0;
async function aguardarHorario() {
  let avisou = false;
  while (true) {
    const agora = new Date();
    const h = agora.getHours() + agora.getMinutes() / 60;
    if (h >= HORA_INICIO && h < HORA_FIM) return;
    if (!avisou) { console.log(`Fora do horário. Pausado até as ${HORA_INICIO}h...`); avisou = true; }
    await esperar(5 * 60000);
  }
}

async function enviar(c, tipo) {
  await aguardarMeta();
  await aguardarHorario();
  // Depois das 21h, só contatos Quentes (10+ mensagens). Os outros esperam até as 9h.
  const ehQuente = (contagem[c.id._serialized] || 0) >= 10;
  if (!ehQuente && new Date().getHours() >= HORA_SO_FOTO) {
    console.log('Depois das 21h: só contatos Quentes. Pausado até as 9h...');
    while (new Date().getHours() >= HORA_SO_FOTO || new Date().getHours() < HORA_INICIO) {
      await esperar(5 * 60000);
    }
    await aguardarMeta();
  }
  let temWhats = false;
  try { temWhats = await comTempo(client.isRegisteredUser(c.id._serialized), 30000); }
  catch (e) { console.log(`Pulando ${c.name}: o WhatsApp demorou para responder.`); return false; }
  if (!temWhats) {
    console.log(`Pulando ${c.name}: não tem mais WhatsApp.`);
    semWhats[c.id._serialized] = Date.now();
    try { fs.writeFileSync(ARQ_SEM_WHATS, JSON.stringify(semWhats)); } catch (e) {}
    return false;
  }
  // Segurança extra: confere a última mensagem antes de enviar. Se não conseguir conferir, pula.
  try {
    const chat = await comTempo(client.getChatById(c.id._serialized), 30000);
    const TIPOS_AVISO = ['e2e_notification', 'notification', 'notification_template', 'gp2', 'protocol', 'call_log', 'ciphertext', 'revoked', 'broadcast_notification'];
    const msgs = await comTempo(chat.fetchMessages({ limit: 20 }), 45000);
    const reais = msgs.filter(m => m.timestamp && !TIPOS_AVISO.includes(m.type));
    const ts = reais.length ? reais[reais.length - 1].timestamp : 0;
    if (ts && (Date.now() / 1000 - ts) < 30 * 86400) {
      console.log(`Pulando ${c.name}: conversou nos últimos 30 dias (confere de novo em ${DIAS_RECHECAR} dias).`);
      marcarPulado(c);
      salvarData(c.number, ts); gravarDatas();
      return false;
    }
  } catch (e) { console.log(`Pulando ${c.name}: não consegui conferir a conversa.`); return false; }
  const mulher = ehMulher(c.name);
  const foto = fotoAleatoria(mulher ? PASTA_MULHERES : PASTA_OUTROS);
  if (!foto) return false;
  const primeiroNome = c.name.trim().split(/\s+/)[0];
  let estavaArquivado = false;
  try { estavaArquivado = (await client.getChatById(c.id._serialized)).archived; } catch (e) {}
  try {
    const semTexto = new Date().getHours() >= HORA_SO_FOTO;
    const legenda = montarLegenda(primeiroNome, !mulher);
    const msgEnviada = await client.sendMessage(c.id._serialized, MessageMedia.fromFilePath(foto),
      (semTexto ? {} : { caption: legenda }));
    total++;
    marcarEnviado(c);
    registrarPendente(c, msgEnviada);
    if (!semTexto && legenda.includes('precisando')) marcarPergunta(c, primeiroNome);
    conferirDia(); metaDia.enviados++; salvarMeta();
    if (estavaArquivado) {
      await esperar(2000);
      try { await (await client.getChatById(c.id._serialized)).archive(); } catch (e) {}
    }
    console.log(`[${total}] [hoje ${metaDia.enviados}/${metaDia.meta}] (${tipo}) ${c.name} (${mulher ? 'F' : 'M'}) -> ${path.basename(foto)}`);
  } catch (e) { avisar(`Erro ao enviar para ${c.name}:\n` + String(e.stack || e.message).slice(0, 1200)); return false; }
  const t = intervalo();
  console.log(`Aguardando ${Math.round(t / 60000 * 10) / 10} min...`);
  await esperar(t);
  return true;
}

async function rodada(fila, pos, quantos, tipo) {
  let enviados = 0;
  while (enviados < quantos && pos < fila.length) {
    if (await enviar(fila[pos++], tipo)) enviados++;
  }
  return pos;
}

let jaIniciou = false;
client.on('ready', async () => {
  console.log(`Conectado! (${NO_WINDOWS ? 'Windows' : 'nuvem'})`);
  if (jaIniciou) { console.log('Reconectado. O envio que já estava rodando continua.'); return; }
  jaIniciou = true;
  await baixarVideosAntigos();
  iniciarStatus();
  iniciarCobranca();  // cobrança automática da planilha
  // Confere quem esfriou agora e depois a cada 6 horas
  esfriarContatos().catch(() => {});
  setInterval(() => esfriarContatos().catch(() => {}), 6 * 3600000);
  // Confere as mensagens não entregues agora e depois a cada 1 hora
  conferirNaoEntregues().catch(() => {});
  setInterval(() => conferirNaoEntregues().catch(() => {}), 3600000);
  conferirDia();
  console.log(`Meta de hoje: ${metaDia.meta} (já enviadas: ${metaDia.enviados}).`);

  const vistos = new Set();
  const contatos = (await client.getContacts()).filter(c => {
    if (!c.isMyContact || c.isGroup || !c.name || c.id.server !== 'c.us') return false;
    if (vistos.has(c.id._serialized)) return false;
    if (jaRecebeu(c)) return false;
    if (semWhatsRecente(c)) return false;
    if (puladoRecente(c)) return false;
    vistos.add(c.id._serialized);
    return true;
  });

  const ultima = {};
  const ultimaNome = {};
  const guardar = (mapa, k, ts) => { if (k && ts > (mapa[k] || 0)) mapa[k] = ts; };
  const chats = await client.getChats();
  let comData = 0;
  for (const chat of chats) {
    if (chat.isGroup) continue;
    let ts = chat.timestamp || (chat.lastMessage && chat.lastMessage.timestamp) || 0;
    if (!ts) continue;
    comData++;
    if (chat.name) guardar(ultimaNome, semAcento(chat.name).trim(), ts);
    if (chat.id.server === 'c.us') guardar(ultima, chat.id.user, ts);
    try {
      const ct = await chat.getContact();
      if (ct) {
        guardar(ultima, ct.number, ts);
        if (ct.name) guardar(ultimaNome, semAcento(ct.name).trim(), ts);
      }
    } catch (e) {}
  }
  for (const num of Object.keys(ultima)) salvarData(num, ultima[num]);
  gravarDatas();
  for (const num of Object.keys(datasSalvas)) guardar(ultima, num, datasSalvas[num]);
  console.log(`${chats.length} conversas lidas, ${comData} com data, ${Object.keys(ultima).length} números e ${Object.keys(ultimaNome).length} nomes ligados.`);
  const diasSemConversa = c => {
    const ts = Math.max(ultima[c.number] || 0, ultima[c.id.user] || 0,
      ultimaNome[semAcento(c.name).trim()] || 0);
    return ts ? (Date.now() / 1000 - ts) / 86400 : Infinity;
  };
  const noGrupo = (c, g) => { const d = diasSemConversa(c); return d >= g.min && d <= g.max; };

  const filaA = embaralhar(contatos.filter(c => noGrupo(c, GRUPO_A)));
  const desconhecidos = contatos.filter(c => diasSemConversa(c) === Infinity);
  console.log(`${desconhecidos.length} contatos sem data entram no grupo antigo (conferidos um a um antes de enviar).`);
  const filaB = embaralhar(contatos.filter(c => noGrupo(c, GRUPO_B)).concat(desconhecidos));
  console.log(`${filaA.length} contatos de 30 a 40 dias e ${filaB.length} de 3 a 8 meses.`);
  if (!filaA.length && !filaB.length) {
    avisar(`Nenhum contato encontrado nos dois grupos (${contatos.length} contatos lidos). Pode ser erro ao ler as conversas.`);
  }

  let pa = 0, pb = 0;
  while (pa < filaA.length || pb < filaB.length) {
    pa = await rodada(filaA, pa, GRUPO_A.porRodada, '30-40 dias');
    pb = await rodada(filaB, pb, GRUPO_B.porRodada, '3-8 meses');
  }
  console.log(`Envio finalizado! ${total} mensagens enviadas. Respondendo Pix enquanto o robô estiver ligado.`);
});

// ===== ETIQUETAS (WhatsApp Business): Quente 10+, Morno 3 a 9, Frio 0 a 2 =====
const ARQ_CONTAGEM = dado('contagem_mensagens.json');
let contagem = {};
try { contagem = JSON.parse(fs.readFileSync(ARQ_CONTAGEM, 'utf8')); } catch (e) {}
const ETIQUETAS = [{ nome: 'Quente', min: 10 }, { nome: 'Morno', min: 3 }, { nome: 'Frio', min: 0 }];

// ===== ESFRIAR: Quente vira Morno depois de 30 dias sem mensagem; Morno vira Frio depois de mais 60 dias =====
// Te avisa no seu próprio WhatsApp a cada troca.
const DIAS_QUENTE_PARA_MORNO = 30, DIAS_MORNO_PARA_FRIO = 60;
const ARQ_ULTIMA_MSG = dado('ultima_mensagem.json');
let ultimaMsgEm = {};
try { ultimaMsgEm = JSON.parse(fs.readFileSync(ARQ_ULTIMA_MSG, 'utf8')); } catch (e) {}
function salvarUltimaMsg() { try { fs.writeFileSync(ARQ_ULTIMA_MSG, JSON.stringify(ultimaMsgEm)); } catch (e) {} }
async function avisarEu(texto) {
  try { if (client.info && client.info.wid) await client.sendMessage((await acharGrupo('contatos esfriando')) || client.info.wid._serialized, texto); } catch (e) {}
}
async function esfriarContatos() {
  // Contatos antigos sem data: o relógio começa agora
  for (const id of Object.keys(contagem)) if (!ultimaMsgEm[id]) ultimaMsgEm[id] = Date.now();
  salvarUltimaMsg();
  for (const [id, n] of Object.entries(contagem)) {
    const dias = (Date.now() - ultimaMsgEm[id]) / 86400000;
    let de = null, para = null;
    if (n >= 10 && dias >= DIAS_QUENTE_PARA_MORNO) { contagem[id] = 3; de = 'Quente'; para = 'Morno'; }
    else if (n >= 3 && n < 10 && dias >= DIAS_MORNO_PARA_FRIO) { contagem[id] = 0; de = 'Morno'; para = 'Frio'; }
    if (!para) continue;
    ultimaMsgEm[id] = Date.now();  // reinicia a contagem de dias
    try { fs.writeFileSync(ARQ_CONTAGEM, JSON.stringify(contagem)); } catch (e) {}
    salvarUltimaMsg();
    await etiquetar(id);
    let nome = id.split('@')[0];
    try { const ct = await client.getContactById(id); nome = `${ct.name || ct.pushname || nome} (${ct.number || nome})`; } catch (e) {}
    await avisarEu(`📉 ${nome} passou de ${de} para ${para}: ${Math.floor(dias)} dias sem te mandar mensagem.`);
    console.log(`${nome}: ${de} -> ${para}`);
    await esperar(3000);
  }
}
let idsEtiquetas = null;
async function carregarEtiquetas() {
  if (idsEtiquetas) return idsEtiquetas;
  const labels = await client.getLabels();
  idsEtiquetas = {};
  for (const e of ETIQUETAS) {
    const l = labels.find(x => semAcento(x.name).trim() === semAcento(e.nome));
    if (l) idsEtiquetas[e.nome] = l.id;
  }
  if (Object.keys(idsEtiquetas).length < ETIQUETAS.length) {
    avisar('Faltam etiquetas no WhatsApp Business. Crie: Quente (vermelha), Morno (laranja) e Frio (azul).');
  }
  return idsEtiquetas;
}
async function etiquetar(chatId) {
  try {
    const ids = await carregarEtiquetas();
    const n = contagem[chatId] || 0;
    const alvo = ETIQUETAS.find(e => n >= e.min).nome;
    if (!ids[alvo]) return;
    const atuais = ((await client.getChatLabels(chatId)) || []).map(l => l.id);
    if (atuais.includes(ids[alvo])) return;
    const nossas = Object.values(ids);
    const novas = atuais.filter(id => !nossas.includes(id)).concat(ids[alvo]);
    await client.addOrRemoveLabels(novas, [chatId]);
    console.log(`Etiqueta ${alvo} em ${chatId} (${n} mensagens).`);
  } catch (e) { console.log('Erro ao etiquetar: ' + e.message); }
}
client.on('message', async msg => {
  if (msg.fromMe || msg.from.endsWith('@g.us') || msg.from === 'status@broadcast') return;
  contagem[msg.from] = (contagem[msg.from] || 0) + 1;
  ultimaMsgEm[msg.from] = Date.now();
  salvarUltimaMsg();
  try { fs.writeFileSync(ARQ_CONTAGEM, JSON.stringify(contagem)); } catch (e) {}
  etiquetar(msg.from);
});

// ===== RESPOSTA AUTOMÁTICA DO PIX =====
const ultimoPix = {};
process.on('unhandledRejection', e => avisar('Erro inesperado (o robô continua):\n' + String((e && (e.stack || e.message)) || e).slice(0, 1200)));
client.on('message', async msg => {
  if (msg.fromMe || msg.from.endsWith('@g.us') || msg.from === 'status@broadcast') return;
  const texto = semAcento(msg.body || '');
  if (!/\bpix\b/.test(texto)) return;
  if (/\b(fiz|fez|feito|mandei|enviei|paguei|pago|caiu|comprovante|transferi|realizado)\b/.test(texto)) return;
  const agora = Date.now();
  if (ultimoPix[msg.from] && agora - ultimoPix[msg.from] < 2 * 3600000) return;
  ultimoPix[msg.from] = agora;
  await esperar(3000 + Math.random() * 5000);
  try {
    await msg.reply(RESPOSTA_PIX);
    console.log(`Pix enviado para ${msg.from}`);
  } catch (e) { console.log('Erro ao responder Pix: ' + e.message); }
});

// ===== RESPOSTA AO "SIM" DO "PRECISANDO DE NOVIDADES?" =====
// Se a pessoa responder sim em até 3 dias, o robô manda: Top Nome, precisando do que no momento?
const ARQ_PERGUNTAS = dado('perguntas_precisando.json');
let perguntas = {};
try { perguntas = JSON.parse(fs.readFileSync(ARQ_PERGUNTAS, 'utf8')); } catch (e) {}
function salvarPerguntas() { try { fs.writeFileSync(ARQ_PERGUNTAS, JSON.stringify(perguntas)); } catch (e) {} }
// Resposta pro "não": natural e conforme o horário
function respostaNao() {
  const h = new Date().getHours();
  const per = h >= 5 && h < 12 ? 'dia' : h < 18 ? 'tarde' : 'noite';
  const bom = per === 'dia' ? 'bom dia' : per === 'tarde' ? 'boa tarde' : 'boa noite';
  const otimo = per === 'dia' ? 'ótimo dia' : per === 'tarde' ? 'ótima tarde' : 'ótima noite';
  const opcoes = [
    `Tudo bem ${otimo} pra você`,
    `Tranquilo ${otimo}`,
    `Beleza ${bom} pra você`,
    `Tudo certo ${otimo} 😊`,
    `Tranquilo qualquer coisa me chama`,
    `Sem problemas ${otimo}`
  ];
  return opcoes[Math.floor(Math.random() * opcoes.length)];
}
function marcarPergunta(c, nome) {
  perguntas[c.id._serialized] = { nome, quando: Date.now() };
  salvarPerguntas();
}
client.on('message', async msg => {
  if (msg.fromMe || msg.from.endsWith('@g.us') || msg.from === 'status@broadcast') return;
  const p = perguntas[msg.from];
  if (!p) return;
  if (Date.now() - p.quando > 3 * 86400000) { delete perguntas[msg.from]; salvarPerguntas(); return; }
  const texto = semAcento(msg.body || '').replace(/[^a-z ]/g, '').trim();
  // Se tiver "não" no meio, não é sim
  const ehNao = /\b(nao|n|nem|agora nao)\b/.test(texto);
  // Jeitos de dizer sim
  const SIM = /\b(s|si+m+|claro|preciso|precisando|quero|queria|com certeza|certeza|opa|bora|manda|pode mandar|pode|to|tou|estou|sempre|uhum|aham|ss|isso|demais|com ctz|ctz|yes|ok|beleza|blz)\b/;
  if (!ehNao && !SIM.test(texto)) return;
  delete perguntas[msg.from];  // responde só uma vez
  salvarPerguntas();
  await esperar(3000 + Math.random() * 4000);  // espera de 3 a 7 segundos antes de responder
  try {
    const SIM_RESPOSTAS = [
      `Top ${p.nome}, precisando do que no momento?`,
      `Show ${p.nome}, precisando do quê?`,
      `Beleza ${p.nome}, precisando do quê?`,
      `Opa ${p.nome}, o que tá precisando?`,
      `Show ${p.nome}, me fala o que tá precisando`,
      `Top ${p.nome}, tá procurando o quê?`
    ];
    const resposta = ehNao ? respostaNao() : SIM_RESPOSTAS[Math.floor(Math.random() * SIM_RESPOSTAS.length)];
    await client.sendMessage(msg.from, resposta);
    console.log(`Respondeu o ${ehNao ? 'não' : 'sim'} de ${p.nome}.`);
  } catch (e) { console.log('Erro ao responder o sim: ' + e.message); }
});

// ===== COBRANÇA AUTOMÁTICA (planilha Cobranças do Google) =====
// Cole o link CSV da planilha abaixo (Arquivo > Compartilhar > Publicar na Web > aba Cobranças > .csv).
// Cobra 2 dias antes, no dia e 3 dias depois do vencimento, só das 9h às 20h. Confere a planilha a cada 10 minutos.
const LINK_PLANILHA = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQyT9gied0GA17sGo28MHrgady_A6uIf_gYWro192zhkSAehHr2QztLfpsShLFCszP2JmYDEWLLwrHD/pub?gid=0&single=true&output=csv';
const CHAVE_PIX_COB = 'Chave (celular): 11978243756\nBanco: Nubank\nNome: Cássio F M Oliveira';
const COB_DIAS_ANTES = 2, COB_DIAS_DEPOIS = 3;
const COB_HORA_INICIO = 9, COB_HORA_FIM = 20;
const COB_CHECAR_MIN = 10;
const MENSAGENS_COB = {
  antes: 'Oi, {nome}! Passando para lembrar que o valor de R$ {valor} vence dia {data}.\n\n',
  hoje: 'Oi, {nome}! Hoje vence o valor de R$ {valor}.\n\n',
  atrasado: 'Oi, {nome}, tudo bem? O valor de R$ {valor}, que venceu dia {data}, ainda está em aberto.\n\n'
};
const ARQ_COB = dado('cobrancas_enviadas.json');
let cobEnviadas = {};
try { cobEnviadas = JSON.parse(fs.readFileSync(ARQ_COB, 'utf8')); } catch (e) {}
const semAc = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Baixa o texto da planilha (segue os redirecionamentos do Google)
function baixarTexto(url, voltas = 0) {
  return new Promise((ok, erro) => {
    require('https').get(url, r => {
      if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && voltas < 5) {
        r.resume();
        return ok(baixarTexto(new URL(r.headers.location, url).toString(), voltas + 1));
      }
      if (r.statusCode !== 200) { r.resume(); return erro(new Error('a planilha respondeu ' + r.statusCode)); }
      let d = '';
      r.setEncoding('utf8');
      r.on('data', c => d += c);
      r.on('end', () => ok(d));
    }).on('error', erro);
  });
}
function lerCSV(txt) {
  const linhas = []; let lin = [], campo = '', aspas = false;
  for (let i = 0; i < txt.length; i++) {
    const ch = txt[i];
    if (aspas) {
      if (ch === '"') { if (txt[i + 1] === '"') { campo += '"'; i++; } else aspas = false; }
      else campo += ch;
    } else if (ch === '"') aspas = true;
    else if (ch === ',') { lin.push(campo); campo = ''; }
    else if (ch === '\n') { lin.push(campo); linhas.push(lin); lin = []; campo = ''; }
    else if (ch !== '\r') campo += ch;
  }
  if (campo || lin.length) { lin.push(campo); linhas.push(lin); }
  return linhas;
}
function lerDataCob(s) {
  const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return null;
  let a = +m[3]; if (a < 100) a += 2000;
  return new Date(a, m[2] - 1, +m[1]);
}
function diasAteCob(d) {
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  return Math.round((d - hoje) / 86400000);
}
let contatosCob = [], cargaCob = 0;
async function carregarContatosCob() {
  if (contatosCob.length && Date.now() - cargaCob < 3600000) return;
  contatosCob = (await client.getContacts()).filter(c =>
    c.isMyContact && !c.isGroup && c.name && c.id.server === 'c.us');
  cargaCob = Date.now();
}
function acharContatoCob(nome) {
  const alvo = semAc(nome);
  const exatos = contatosCob.filter(c => semAc(c.name) === alvo);
  if (exatos.length === 1) return exatos[0];
  if (exatos.length > 1) return 'varios';
  const parecidos = contatosCob.filter(c => semAc(c.name).includes(alvo));
  if (parecidos.length === 1) return parecidos[0];
  return parecidos.length > 1 ? 'varios' : null;
}
let cobRodando = false;
async function verificarCobrancas() {
  const h = new Date().getHours();
  if (cobRodando || h < COB_HORA_INICIO || h >= COB_HORA_FIM) return;
  if (LINK_PLANILHA.includes('COLE_AQUI')) { console.log('Cobrança: falta colar o link da planilha no código (LINK_PLANILHA).'); return; }
  cobRodando = true;
  try {
    const sep = LINK_PLANILHA.includes('?') ? '&' : '?';
    const linhas = lerCSV(await baixarTexto(LINK_PLANILHA + sep + 't=' + Date.now())).slice(1);
    await carregarContatosCob();
    for (const [nome, valor, venc, pago] of linhas) {
      if (!nome || String(pago).toUpperCase() === 'TRUE') continue;
      const data = lerDataCob(venc);
      if (!data) { console.log(`Cobrança: data inválida para ${nome}`); continue; }
      const d = diasAteCob(data);
      let etapa = null;
      if (d > 0 && d <= COB_DIAS_ANTES) etapa = 'antes';
      else if (d === 0) etapa = 'hoje';
      else if (d < 0 && d >= -COB_DIAS_DEPOIS) etapa = 'atrasado';
      if (!etapa) continue;
      const chave = `${semAc(nome)}|${venc}|${etapa}`;
      if (cobEnviadas[chave]) continue;
      const c = acharContatoCob(nome);
      if (c === 'varios') { console.log(`Cobrança: mais de um contato chamado "${nome}". Pulei, use o nome completo.`); continue; }
      if (!c) { console.log(`Cobrança: contato "${nome}" não encontrado no WhatsApp.`); continue; }
      const primeiro = c.name.trim().split(/\s+/)[0];
      const v = String(valor).replace(/R\$\s*/, '').trim();
      const texto = MENSAGENS_COB[etapa].replace('{nome}', primeiro).replace('{valor}', v)
        .replace('{data}', venc) + 'Segue a chave Pix:\n' + CHAVE_PIX_COB;
      try {
        await client.sendMessage(c.id._serialized, texto);
        cobEnviadas[chave] = Date.now();
        fs.writeFileSync(ARQ_COB, JSON.stringify(cobEnviadas));
        console.log(`Cobrança (${etapa}) enviada para ${c.name}`);
        await esperar((20 + Math.random() * 100) * 1000);
      } catch (e) { console.log(`Erro na cobrança de ${nome}: ${e.message}`); }
    }
  } catch (e) { console.log('Erro ao ler a planilha de cobrança: ' + e.message); }
  cobRodando = false;
}
function iniciarCobranca() {
  verificarCobrancas();
  setInterval(verificarCobrancas, COB_CHECAR_MIN * 60000);
}

client.initialize();