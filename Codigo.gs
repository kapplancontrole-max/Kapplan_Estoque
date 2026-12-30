/**
 * Controle de Estoque Kapplan — Google Apps Script (API JSON)
 *
 * Arquitetura: a tela (index.html) fica hospedada no GitHub Pages
 * (https://kapplancontrole-max.github.io/Kapplan_Estoque/) e chama este
 * script como API JSON via doPost. O banco de dados é a própria planilha
 * "Kapplan — Controle de Estoque" (abas Materiais, OSs, Responsaveis e
 * Movimentacoes). Vários operadores usam o mesmo link, cada um com login
 * (nome + senha) e perfil de acesso conferido no servidor em cada ação;
 * as escritas usam LockService para não colidirem.
 *
 * doGet continua servindo a Pagina.html como alternativa (a mesma tela,
 * direto pelo link do Apps Script), mas o uso normal é pelo GitHub Pages.
 */

var SPREADSHEET_ID = '1rAONS6cewJ_ciZRwW7j1mtWXNDIi2PpGsKVaz252H0g';

var HEADERS = {
  Materiais: ['Codigo', 'Descricao', 'Unidade', 'PrecoUnitario', 'EstoqueMinimo', 'SaldoAtual', 'FotoURL', 'Local'],
  OSs: ['CodigoOS', 'ClienteLocal', 'Status', 'DataAbertura', 'DataFechamento', 'FechadaPor', 'Reaberturas'],
  Responsaveis: ['Codigo', 'Nome', 'Funcao', 'Ativo'],
  Movimentacoes: ['ID', 'DataHora', 'Tipo', 'CodigoMaterial', 'Descricao', 'Quantidade', 'CodigoOS',
    'ResponsavelRetirada', 'LancadoPor', 'MotivoObs', 'LancamentoOriginalID', 'PrecoUnitario', 'ValorTotal'],
  // Fluxo requisição -> separação -> ordem de compra (criadas sozinhas se faltarem)
  Requisicoes: ['ID', 'CodigoOS', 'Status', 'CriadaPor', 'DataCriacao', 'SeparadaPor', 'DataSeparacao'],
  ItensRequisicao: ['ID', 'RequisicaoID', 'CodigoOS', 'CodigoMaterial', 'Descricao',
    'QuantidadePedida', 'QuantidadeSeparada', 'QuantidadeFaltante'],
  OrdensCompra: ['ID', 'CodigoOS', 'RequisicaoID', 'Status', 'DataCriacao', 'ValorEstimado',
    'UltimoRecebimentoPor', 'DataUltimoRecebimento'],
  ItensOrdemCompra: ['ID', 'OrdemID', 'CodigoOS', 'CodigoMaterial', 'Descricao',
    'QuantidadeFaltante', 'QuantidadeRecebida', 'PrecoUnitarioEstimado', 'ValorEstimado'],
  // Login e perfis (criadas sozinhas; senha só como hash + salt, nunca texto puro)
  Usuarios: ['Codigo', 'Nome', 'Perfil', 'Salt', 'HashSenha', 'Ativo', 'CriadoEm', 'AtualizadoEm'],
  // Inventário / contagem física (criadas sozinhas se faltarem)
  Inventarios: ['ID', 'Status', 'CriadoPor', 'DataCriacao', 'FinalizadoPor', 'DataFinalizacao'],
  ItensInventario: ['ID', 'InventarioID', 'CodigoMaterial', 'Descricao', 'SaldoSistema',
    'QuantidadeContada', 'ContadoPor', 'DataContagem', 'Ajuste', 'MovimentacaoID'],
  Sessoes: ['TokenHash', 'CodigoUsuario', 'Nome', 'Perfil', 'CriadaEm', 'ExpiraEm']
};

var PERFIS = ['Gestor', 'Separador', 'Observador'];
var SESSAO_HORAS = 12;
// Quem pode fazer o quê — conferido aqui no servidor, não só escondendo botão.
var PERMISSOES = {
  estado:            ['Gestor', 'Separador', 'Observador'],
  lancamento:        ['Gestor', 'Separador'],
  estorno:           ['Gestor'],
  abrirOS:           ['Gestor'],
  fecharOS:          ['Gestor'],
  reabrirOS:         ['Gestor'],
  salvarMaterial:    ['Gestor'],
  enviarFotoMaterial: ['Gestor'],
  removerFotoMaterial: ['Gestor'],
  salvarResponsavel: ['Gestor'],
  salvarUsuario:     ['Gestor'],
  lancarOS:          ['Gestor'],
  separarOS:         ['Gestor', 'Separador'],
  receberOrdem:      ['Gestor'],
  salvarContagem:    ['Gestor', 'Separador'],
  finalizarInventario: ['Gestor'],
  cancelarInventario:  ['Gestor']
};

function doGet() {
  // Alternativa: a mesma tela servida direto pelo Apps Script.
  // O uso normal é o index.html no GitHub Pages chamando o doPost abaixo.
  return HtmlService.createTemplateFromFile('Pagina')
    .evaluate()
    .setTitle('Controle de Estoque Kapplan')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ---------------- API JSON (front no GitHub Pages) ---------------- */

/**
 * Recebe POST com corpo JSON: { "acao": "...", "dados": { ... } }
 * e devolve JSON: { "ok": true, "dados": ... } ou { "ok": false, "erro": "..." }.
 *
 * O front envia Content-Type text/plain de propósito: assim o navegador
 * não faz a requisição de preflight (OPTIONS), que o Apps Script não
 * responde — é o jeito padrão de chamar Apps Script de outra origem.
 */
function doPost(e) {
  try {
    var corpo = {};
    if (e && e.postData && e.postData.contents) {
      corpo = JSON.parse(e.postData.contents);
    }
    var acao = str_(corpo.acao);
    var dados = corpo.dados || {};
    var resultado;

    // Ações públicas (antes do login): só status do primeiro acesso,
    // criar a senha do gestor no primeiro acesso e entrar.
    if (acao === 'statusAcesso') return jsonResponse_({ ok: true, dados: accessStatus_() });
    if (acao === 'primeiroAcesso') return jsonResponse_(firstAccess_(dados));
    if (acao === 'login') return jsonResponse_(login_(dados));

    // Todo o resto exige sessão válida e perfil autorizado para a ação.
    var sessao = requireSession_(corpo.token || dados.token);
    if (acao === 'logout') return jsonResponse_(logout_(corpo.token || dados.token));
    var permitidos = PERMISSOES[acao];
    if (!permitidos) throw new Error('Ação desconhecida: "' + acao + '".');
    if (permitidos.indexOf(sessao.perfil) < 0) {
      throw new Error('Seu perfil (' + sessao.perfil + ') não tem permissão para esta ação.');
    }
    // "Quem lançou" é quem está logado — o que a tela mandar é ignorado.
    dados.operator = sessao.nome;

    switch (acao) {
      case 'estado':           resultado = getState(sessao); break;
      case 'lancamento':       resultado = createMovement(dados); break;
      case 'estorno':          resultado = reverseMovement(dados); break;
      case 'abrirOS':          resultado = createWorkOrder(dados); break;
      case 'fecharOS':         resultado = closeWorkOrder(dados); break;
      case 'reabrirOS':        resultado = reopenWorkOrder(dados); break;
      case 'salvarMaterial':   resultado = saveMaterial(dados); break;
      case 'enviarFotoMaterial': resultado = uploadMaterialPhoto(dados); break;
      case 'removerFotoMaterial': resultado = removeMaterialPhoto(dados); break;
      case 'salvarResponsavel': resultado = savePerson(dados); break;
      case 'salvarUsuario':    resultado = saveUser_(dados); break;
      case 'lancarOS':         resultado = createWorkOrderWithRequisition(dados); break;
      case 'separarOS':        resultado = separateRequisition(dados); break;
      case 'receberOrdem':     resultado = receivePurchaseOrder(dados); break;
      case 'salvarContagem':   resultado = saveInventoryCount(dados); break;
      case 'finalizarInventario': resultado = finishInventory(dados); break;
      case 'cancelarInventario':  resultado = cancelInventory(dados); break;
    }

    // Funções de escrita já devolvem {ok, message}; as de leitura vão em "dados".
    if (resultado && resultado.ok === true) return jsonResponse_(resultado);
    return jsonResponse_({ ok: true, dados: resultado });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      erro: err && err.message ? err.message : String(err),
      codigo: err && err.codigo ? err.codigo : ''
    });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


/* ---------------- login, senhas e sessões ----------------
 *
 * Perfis: Gestor (tudo), Separador (entrada/saída/devolução, separar OS,
 * consultar estoque/OSs/compras) e Observador (só visualizar estoque e
 * OSs pendentes/finalizadas e gerar o PDF da OS finalizada na tela;
 * sem acesso ao inventário). Gestor inclui Ivanildo e o supervisor.
 * A senha nunca é guardada em texto puro: fica o hash SHA-256 com salt
 * único por usuário (aba Usuarios). A sessão é um token aleatório que o
 * front guarda no aparelho; no servidor fica só o hash dele (aba Sessoes),
 * com validade de SESSAO_HORAS.
 */

function sha256Hex_(texto) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, texto, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

function hashSenha_(salt, senha) {
  // Algumas voltas de hash para encarecer tentativa de força bruta.
  var h = salt + '|' + senha;
  for (var i = 0; i < 1000; i++) h = sha256Hex_(h + '|' + salt);
  return h;
}

function nomeChave_(nome) {
  return str_(nome).toLowerCase();
}

/**
 * Garante um usuário para cada responsável ativo (Ivanildo = Gestor,
 * Anthony = Separador, demais = Observador), sem senha — usuário sem
 * senha definida não entra, até o gestor criar a senha dele.
 */
function ensureUsers_() {
  var usuarios = rows_('Usuarios');
  var porNome = {};
  usuarios.forEach(function (u) { porNome[nomeChave_(u.Nome)] = u; });
  var sh = sheet_('Usuarios');
  rows_('Responsaveis').forEach(function (p) {
    var nome = str_(p.Nome);
    var ativo = str_(p.Ativo).toUpperCase();
    if (!nome || ativo === 'FALSE' || ativo === 'NAO' || ativo === 'NÃO' || ativo === '0') return;
    if (porNome[nomeChave_(nome)]) return;
    var perfil = nomeChave_(nome) === 'ivanildo' ? 'Gestor'
      : nomeChave_(nome) === 'anthony' ? 'Separador' : 'Observador';
    sh.appendRow([newId_('USR'), nome, perfil, '', '', true, new Date(), new Date()]);
    porNome[nomeChave_(nome)] = { Nome: nome, Perfil: perfil };
  });
  if (!porNome['ivanildo']) {
    sh.appendRow([newId_('USR'), 'Ivanildo', 'Gestor', '', '', true, new Date(), new Date()]);
  }
  return rows_('Usuarios');
}

function findUserByName_(nome) {
  var found = null;
  ensureUsers_().forEach(function (u) {
    if (nomeChave_(u.Nome) === nomeChave_(nome)) found = u;
  });
  return found;
}

function userActive_(u) {
  var a = str_(u.Ativo).toUpperCase();
  return a !== 'FALSE' && a !== 'NAO' && a !== 'NÃO' && a !== '0';
}

function gestorComSenha_() {
  var achou = false;
  ensureUsers_().forEach(function (u) {
    if (str_(u.Perfil) === 'Gestor' && str_(u.HashSenha) && userActive_(u)) achou = true;
  });
  return achou;
}

/** Público: a tela de login precisa saber se ainda é o primeiro acesso. */
function accessStatus_() {
  return { primeiroAcesso: !gestorComSenha_() };
}

function setPassword_(usuario, senha) {
  if (!senha || String(senha).length < 6) {
    throw new Error('A senha precisa ter pelo menos 6 caracteres.');
  }
  var salt = Utilities.getUuid();
  var sh = sheet_('Usuarios');
  sh.getRange(usuario._row, 4, 1, 2).setValues([[salt, hashSenha_(salt, String(senha))]]);
  sh.getRange(usuario._row, 8).setValue(new Date());
}

function createSession_(usuario) {
  var token = Utilities.getUuid() + '.' + Utilities.getUuid();
  var agora = new Date();
  var expira = new Date(agora.getTime() + SESSAO_HORAS * 60 * 60 * 1000);
  sheet_('Sessoes').appendRow([
    sha256Hex_(token), str_(usuario.Codigo), str_(usuario.Nome),
    str_(usuario.Perfil), agora, expira
  ]);
  return {
    ok: true, token: token, expiraEm: expira.toISOString(),
    usuario: { nome: str_(usuario.Nome), perfil: str_(usuario.Perfil) }
  };
}

/**
 * Primeiro acesso: enquanto nenhum gestor tiver senha, o gestor cria a
 * dele por aqui. Depois que a senha existe, esta porta fecha para sempre.
 */
function firstAccess_(dados) {
  return withLock_(function () {
    if (gestorComSenha_()) {
      throw new Error('O primeiro acesso já foi feito. Entre com nome e senha.');
    }
    var nome = str_(dados.name) || 'Ivanildo';
    var usuario = findUserByName_(nome);
    if (!usuario || str_(usuario.Perfil) !== 'Gestor') {
      throw new Error('No primeiro acesso, quem cria a senha é o gestor (Ivanildo).');
    }
    setPassword_(usuario, dados.password);
    return createSession_(usuario);
  });
}

function login_(dados) {
  return withLock_(function () {
    var nome = str_(dados.name);
    var senha = dados.password == null ? '' : String(dados.password);
    if (!nome || !senha) throw new Error('Informe nome e senha.');
    var usuario = findUserByName_(nome);
    if (!usuario || !userActive_(usuario)) throw new Error('Usuário não encontrado ou desativado.');
    if (!str_(usuario.HashSenha)) {
      throw new Error('Este usuário ainda não tem senha. Peça ao gestor para criar a sua senha em Mais > Cadastros.');
    }
    if (hashSenha_(str_(usuario.Salt), senha) !== str_(usuario.HashSenha)) {
      throw new Error('Senha incorreta.');
    }
    return createSession_(usuario);
  });
}

function sessionError_() {
  var err = new Error('Sessão expirada ou inválida. Entre de novo com nome e senha.');
  err.codigo = 'SESSAO';
  return err;
}

/** Valida o token e devolve {nome, perfil}; apaga sessões vencidas. */
function requireSession_(token) {
  token = str_(token);
  if (!token) throw sessionError_();
  var hash = sha256Hex_(token);
  var agora = new Date();
  var sh = sheet_('Sessoes');
  var sessoes = rows_('Sessoes');
  var achada = null;
  // limpa vencidas de trás para frente para não bagunçar os números das linhas
  for (var i = sessoes.length - 1; i >= 0; i--) {
    var expira = sessoes[i].ExpiraEm instanceof Date
      ? sessoes[i].ExpiraEm : new Date(sessoes[i].ExpiraEm);
    if (isNaN(expira.getTime()) || expira <= agora) {
      sh.deleteRow(sessoes[i]._row);
    } else if (str_(sessoes[i].TokenHash) === hash) {
      achada = sessoes[i];
    }
  }
  if (!achada) throw sessionError_();
  // perfil vale o atual do usuário, não o da época do login
  var usuario = findUserByName_(achada.Nome);
  if (!usuario || !userActive_(usuario)) throw sessionError_();
  return { nome: str_(usuario.Nome), perfil: str_(usuario.Perfil) };
}

function logout_(token) {
  return withLock_(function () {
    var hash = sha256Hex_(str_(token));
    var sh = sheet_('Sessoes');
    var sessoes = rows_('Sessoes');
    for (var i = sessoes.length - 1; i >= 0; i--) {
      if (str_(sessoes[i].TokenHash) === hash) sh.deleteRow(sessoes[i]._row);
    }
    return { ok: true, message: 'Sessão encerrada.' };
  });
}

/**
 * Gestor cria usuário, define perfil e cria/reseta senha.
 * payload: { code (opcional), name, role, password (opcional no reset), active }
 */
function saveUser_(payload) {
  return withLock_(function () {
    var nome = str_(payload.name);
    var perfil = str_(payload.role);
    if (!nome) throw new Error('Informe o nome do usuário.');
    if (PERFIS.indexOf(perfil) < 0) throw new Error('Perfil inválido. Use Gestor, Separador ou Observador.');
    var usuarios = ensureUsers_();
    var existente = null;
    usuarios.forEach(function (u) {
      if ((payload.code && str_(u.Codigo) === str_(payload.code)) ||
          nomeChave_(u.Nome) === nomeChave_(nome)) existente = u;
    });
    var ativo = payload.active === false ? false : true;
    var sh = sheet_('Usuarios');
    var usuario;
    if (existente) {
      // não deixar o sistema sem nenhum gestor ativo com senha
      if (str_(existente.Perfil) === 'Gestor' && (perfil !== 'Gestor' || !ativo)) {
        var outrosGestores = usuarios.some(function (u) {
          return str_(u.Codigo) !== str_(existente.Codigo) &&
            str_(u.Perfil) === 'Gestor' && str_(u.HashSenha) && userActive_(u);
        });
        if (!outrosGestores) throw new Error('Não dá para tirar o único gestor do sistema.');
      }
      sh.getRange(existente._row, 2, 1, 2).setValues([[nome, perfil]]);
      sh.getRange(existente._row, 6).setValue(ativo);
      sh.getRange(existente._row, 8).setValue(new Date());
      usuario = existente;
      usuario.Nome = nome; usuario.Perfil = perfil;
    } else {
      var codigo = newId_('USR');
      sh.appendRow([codigo, nome, perfil, '', '', ativo, new Date(), new Date()]);
      usuario = findUserByName_(nome);
    }
    if (payload.password) setPassword_(usuario, payload.password);
    // usuário também entra como responsável (para poder ser "responsável" nos lançamentos)
    var jaResponsavel = rows_('Responsaveis').some(function (p) {
      return nomeChave_(p.Nome) === nomeChave_(nome);
    });
    if (!jaResponsavel) {
      sheet_('Responsaveis').appendRow([newId_('RESP'), nome, perfil, true]);
    }
    return {
      ok: true,
      message: 'Usuário ' + nome + ' salvo como ' + perfil +
        (payload.password ? ' (senha definida).' : '.')
    };
  });
}

/* ---------------- infra ---------------- */

function ss_() {
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function sheet_(name) {
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]]);
  }
  return sh;
}

function rows_(name) {
  var sh = sheet_(name);
  var values = sh.getDataRange().getValues();
  var headers = HEADERS[name];
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      if (row[c] !== '' && row[c] !== null) { empty = false; break; }
    }
    if (empty) continue;
    var obj = { _row: r + 1 };
    for (var i = 0; i < headers.length; i++) obj[headers[i]] = row[i];
    out.push(obj);
  }
  return out;
}

function num_(v) {
  if (v === '' || v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  var t = String(v).trim();
  var n = parseFloat(t.indexOf(',') >= 0 ? t.replace(/\./g, '').replace(',', '.') : t);
  return isNaN(n) ? 0 : n;
}

function str_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function dateStr_(v) {
  if (!v) return '';
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm');
  }
  return String(v);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function newId_(prefix) {
  return prefix + '-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMddHHmmss') +
    '-' + Math.floor(Math.random() * 9000 + 1000);
}

/* ---------------- cálculo de saldo e consumo ---------------- */

/** Efeito de uma movimentação no saldo físico (+ entra, - sai). */
function balanceEffect_(mov, byId) {
  var q = num_(mov.Quantidade);
  var tipo = str_(mov.Tipo).toUpperCase();
  if (tipo === 'ENTRADA' || tipo === 'DEVOLUCAO') return q;
  if (tipo === 'SAIDA') return -q;
  if (tipo === 'ESTORNO') {
    var orig = byId[str_(mov.LancamentoOriginalID)];
    if (!orig) return 0;
    var ot = str_(orig.Tipo).toUpperCase();
    if (ot === 'ENTRADA' || ot === 'DEVOLUCAO') return -q;
    if (ot === 'SAIDA') return q;
  }
  return 0;
}

/** Efeito de uma movimentação no consumo líquido da OS (+ consumiu, - voltou). */
function consumptionEffect_(mov, byId) {
  var q = num_(mov.Quantidade);
  var tipo = str_(mov.Tipo).toUpperCase();
  if (tipo === 'SAIDA') return q;
  if (tipo === 'DEVOLUCAO') return -q;
  if (tipo === 'ESTORNO') {
    var orig = byId[str_(mov.LancamentoOriginalID)];
    if (!orig) return 0;
    var ot = str_(orig.Tipo).toUpperCase();
    if (ot === 'SAIDA') return -q;
    if (ot === 'DEVOLUCAO') return q;
  }
  return 0;
}

function computeBalances_(movements) {
  var byId = {};
  movements.forEach(function (m) { byId[str_(m.ID)] = m; });
  var balances = {};
  movements.forEach(function (m) {
    var code = str_(m.CodigoMaterial);
    balances[code] = (balances[code] || 0) + balanceEffect_(m, byId);
  });
  return balances;
}

/** Recalcula o saldo de todos os materiais e grava na coluna SaldoAtual. */
function recalcBalances_() {
  var movements = rows_('Movimentacoes');
  var balances = computeBalances_(movements);
  var materials = rows_('Materiais');
  if (!materials.length) return balances;
  var sh = sheet_('Materiais');
  var lastRow = sh.getLastRow();
  var col = [];
  for (var r = 2; r <= lastRow; r++) col.push([0]);
  materials.forEach(function (m) {
    col[m._row - 2] = [balances[str_(m.Codigo)] || 0];
  });
  sh.getRange(2, 6, col.length, 1).setValues(col);
  return balances;
}

/* ---------------- estado para a tela ---------------- */

function getState(sessao) {
  var materialsRaw = rows_('Materiais');
  var ossRaw = rows_('OSs');
  var peopleRaw = rows_('Responsaveis');
  var movementsRaw = rows_('Movimentacoes');

  var balances = computeBalances_(movementsRaw);
  var byId = {};
  movementsRaw.forEach(function (m) { byId[str_(m.ID)] = m; });

  // quanto de cada lançamento já foi estornado
  var reversed = {};
  movementsRaw.forEach(function (m) {
    if (str_(m.Tipo).toUpperCase() === 'ESTORNO') {
      var oid = str_(m.LancamentoOriginalID);
      reversed[oid] = (reversed[oid] || 0) + num_(m.Quantidade);
    }
  });

  var materials = materialsRaw.map(function (m) {
    var code = str_(m.Codigo);
    return {
      code: code,
      description: str_(m.Descricao),
      unit: str_(m.Unidade),
      unitPrice: num_(m.PrecoUnitario),
      minStock: num_(m.EstoqueMinimo),
      balance: balances[code] || 0,
      photoUrl: str_(m.FotoURL),
      location: str_(m.Local)
    };
  }).sort(function (a, b) { return a.description.localeCompare(b.description); });

  var matByCode = {};
  materials.forEach(function (m) { matByCode[m.code] = m; });

  // consumo líquido por OS
  var consumption = {}; // codigoOS -> codigoMaterial -> quantidade
  movementsRaw.forEach(function (m) {
    var os = str_(m.CodigoOS);
    if (!os) return;
    var eff = consumptionEffect_(m, byId);
    if (!eff) return;
    if (!consumption[os]) consumption[os] = {};
    var code = str_(m.CodigoMaterial);
    consumption[os][code] = (consumption[os][code] || 0) + eff;
  });

  var workOrders = ossRaw.map(function (o) {
    var code = str_(o.CodigoOS);
    var items = [];
    var total = 0;
    var cons = consumption[code] || {};
    Object.keys(cons).forEach(function (matCode) {
      var qty = cons[matCode];
      if (!qty) return;
      var mat = matByCode[matCode] || { description: matCode, unit: '', unitPrice: 0 };
      var subtotal = qty * mat.unitPrice;
      total += subtotal;
      items.push({
        code: matCode, description: mat.description, unit: mat.unit,
        quantity: qty, unitPrice: mat.unitPrice, subtotal: subtotal
      });
    });
    items.sort(function (a, b) { return a.description.localeCompare(b.description); });
    return {
      code: code,
      client: str_(o.ClienteLocal),
      status: str_(o.Status) || 'Aberta',
      openedAt: dateStr_(o.DataAbertura),
      closedAt: dateStr_(o.DataFechamento),
      closedBy: str_(o.FechadaPor),
      reopenings: str_(o.Reaberturas),
      items: items,
      total: total
    };
  }).sort(function (a, b) { return a.code.localeCompare(b.code); });

  var people = peopleRaw
    .filter(function (p) {
      var a = str_(p.Ativo).toUpperCase();
      return a !== 'FALSE' && a !== 'NAO' && a !== 'NÃO' && a !== '0';
    })
    .map(function (p) {
      return { code: str_(p.Codigo), name: str_(p.Nome), role: str_(p.Funcao) };
    })
    .sort(function (a, b) { return a.name.localeCompare(b.name); });

  var movements = movementsRaw.map(function (m) {
    var id = str_(m.ID);
    var tipo = str_(m.Tipo).toUpperCase();
    return {
      id: id,
      dateTime: dateStr_(m.DataHora),
      type: tipo,
      materialCode: str_(m.CodigoMaterial),
      description: str_(m.Descricao),
      quantity: num_(m.Quantidade),
      workOrderCode: str_(m.CodigoOS),
      responsible: str_(m.ResponsavelRetirada),
      operator: str_(m.LancadoPor),
      notes: str_(m.MotivoObs),
      originalId: str_(m.LancamentoOriginalID),
      unitPrice: num_(m.PrecoUnitario),
      total: num_(m.ValorTotal),
      remainingReversible: tipo === 'ESTORNO' ? 0 : Math.max(0, num_(m.Quantidade) - (reversed[id] || 0))
    };
  }).reverse();

  var reqData = requisitionsAndOrders_(matByCode, balances);
  var perfil = sessao ? sessao.perfil : 'Gestor';
  var invData = perfil === 'Observador'
    ? { inventory: null, lastInventory: null }
    : inventoryState_(matByCode, balances);
  var estado = {
    usuario: sessao ? { nome: sessao.nome, perfil: sessao.perfil } : null,
    materials: materials, workOrders: workOrders, people: people, movements: movements,
    requisitions: reqData.requisitions, purchaseOrders: reqData.purchaseOrders,
    inventory: invData.inventory, lastInventory: invData.lastInventory,
    users: []
  };
  if (perfil === 'Gestor') {
    // só o gestor vê a lista de usuários — e mesmo assim sem salt/hash
    estado.users = ensureUsers_().map(function (u) {
      return {
        code: str_(u.Codigo), name: str_(u.Nome), role: str_(u.Perfil),
        active: userActive_(u), hasPassword: !!str_(u.HashSenha)
      };
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  } else if (perfil === 'Separador') {
    // consulta estoque/OSs/compras; histórico/estorno e cadastros são do gestor
    estado.movements = [];
  } else { // Observador: só estoque e OSs pendentes/finalizadas, sem valores
    estado.materials = materials.map(function (m) {
      return {
        code: m.code, description: m.description, unit: m.unit, unitPrice: 0,
        minStock: 0, balance: m.balance, photoUrl: m.photoUrl, location: m.location
      };
    });
    estado.workOrders = workOrders.map(function (o) {
      return {
        code: o.code, client: o.client, status: o.status, openedAt: o.openedAt,
        closedAt: o.closedAt, closedBy: o.closedBy, reopenings: '',
        items: o.items.map(function (i) {
          return { code: i.code, description: i.description, unit: i.unit,
                   quantity: i.quantity, unitPrice: 0, subtotal: 0 };
        }),
        total: 0
      };
    });
    estado.requisitions = reqData.requisitions.map(function (r) {
      return {
        id: r.id, workOrderCode: r.workOrderCode, status: r.status,
        createdBy: r.createdBy, createdAt: r.createdAt,
        separatedBy: r.separatedBy, separatedAt: r.separatedAt,
        items: r.items.map(function (i) {
          return { code: i.code, description: i.description, unit: i.unit,
                   location: i.location, photoUrl: i.photoUrl, unitPrice: 0,
                   balance: i.balance, asked: i.asked,
                   separated: i.separated, missing: i.missing };
        })
      };
    });
    estado.people = [];
    estado.movements = [];
    estado.purchaseOrders = [];
  }
  return estado;
}

/* ---------------- validações ---------------- */

function findMaterial_(code) {
  var found = null;
  rows_('Materiais').forEach(function (m) {
    if (str_(m.Codigo) === code) found = m;
  });
  return found;
}

function findWorkOrder_(code) {
  var found = null;
  rows_('OSs').forEach(function (o) {
    if (str_(o.CodigoOS) === code) found = o;
  });
  return found;
}

function requireOpenWorkOrder_(code) {
  if (!code) throw new Error('Informe o código da OS.');
  var os = findWorkOrder_(code);
  if (!os) throw new Error('OS ' + code + ' não encontrada. Abra a OS antes de lançar.');
  if (str_(os.Status).toLowerCase() === 'fechada') {
    throw new Error('A OS ' + code + ' está fechada e não aceita movimentações.');
  }
  return os;
}

function appendMovement_(fields) {
  var id = newId_('MOV');
  sheet_('Movimentacoes').appendRow([
    id, new Date(), fields.type, fields.materialCode, fields.description,
    fields.quantity, fields.workOrderCode || '', fields.responsible || '',
    fields.operator || '', fields.notes || '', fields.originalId || '',
    fields.unitPrice, fields.quantity * fields.unitPrice
  ]);
  return id;
}

/* ---------------- lançamentos ---------------- */

/**
 * payload: { type: 'ENTRADA'|'SAIDA'|'DEVOLUCAO', materialCode, quantity,
 *            workOrderCode, responsible, operator, unitPrice (opcional, entrada), notes }
 */
function createMovement(payload) {
  return withLock_(function () {
    var type = str_(payload.type).toUpperCase();
    if (['ENTRADA', 'SAIDA', 'DEVOLUCAO'].indexOf(type) < 0) throw new Error('Tipo de lançamento inválido.');
    var materialCode = str_(payload.materialCode);
    var quantity = num_(payload.quantity);
    var operator = str_(payload.operator);
    var responsible = str_(payload.responsible);
    if (!materialCode) throw new Error('Selecione o material.');
    if (!(quantity > 0)) throw new Error('Informe uma quantidade maior que zero.');
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    if (!responsible) throw new Error('Informe o responsável.');

    var material = findMaterial_(materialCode);
    if (!material) throw new Error('Material ' + materialCode + ' não encontrado no catálogo.');

    var workOrderCode = '';
    if (type === 'SAIDA' || type === 'DEVOLUCAO') {
      workOrderCode = str_(payload.workOrderCode);
      requireOpenWorkOrder_(workOrderCode);
    }

    if (type === 'SAIDA') {
      var balances = computeBalances_(rows_('Movimentacoes'));
      var balance = balances[materialCode] || 0;
      if (quantity > balance) {
        throw new Error('Saldo insuficiente: há ' + balance + ' ' + str_(material.Unidade) +
          ' de ' + str_(material.Descricao) + ' em estoque.');
      }
    }

    var unitPrice = num_(material.PrecoUnitario);
    if (type === 'ENTRADA' && payload.unitPrice !== '' && payload.unitPrice !== null && payload.unitPrice !== undefined) {
      unitPrice = num_(payload.unitPrice);
      // preço informado na entrada atualiza o catálogo
      sheet_('Materiais').getRange(material._row, 4).setValue(unitPrice);
    }

    appendMovement_({
      type: type,
      materialCode: materialCode,
      description: str_(material.Descricao),
      quantity: quantity,
      workOrderCode: workOrderCode,
      responsible: responsible,
      operator: operator,
      notes: str_(payload.notes),
      unitPrice: unitPrice
    });
    recalcBalances_();
    return { ok: true, message: 'Lançamento registrado.' };
  });
}

/** Estorno vinculado: nada é apagado, cria-se um lançamento contrário. */
function reverseMovement(payload) {
  return withLock_(function () {
    var id = str_(payload.id);
    var quantity = num_(payload.quantity);
    var operator = str_(payload.operator);
    var reason = str_(payload.reason);
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    if (!reason) throw new Error('O motivo do estorno é obrigatório.');
    if (!(quantity > 0)) throw new Error('Informe a quantidade a estornar.');

    var movements = rows_('Movimentacoes');
    var original = null;
    var alreadyReversed = 0;
    movements.forEach(function (m) {
      if (str_(m.ID) === id) original = m;
      if (str_(m.Tipo).toUpperCase() === 'ESTORNO' && str_(m.LancamentoOriginalID) === id) {
        alreadyReversed += num_(m.Quantidade);
      }
    });
    if (!original) throw new Error('Lançamento não encontrado.');
    if (str_(original.Tipo).toUpperCase() === 'ESTORNO') throw new Error('Um estorno não pode ser estornado.');
    var remaining = num_(original.Quantidade) - alreadyReversed;
    if (quantity > remaining) {
      throw new Error('Só restam ' + remaining + ' para estornar deste lançamento.');
    }

    var workOrderCode = str_(original.CodigoOS);
    if (workOrderCode) requireOpenWorkOrder_(workOrderCode);

    // estornar uma entrada/devolução tira do estoque: não pode negativar
    var origType = str_(original.Tipo).toUpperCase();
    if (origType === 'ENTRADA' || origType === 'DEVOLUCAO') {
      var balances = computeBalances_(movements);
      var balance = balances[str_(original.CodigoMaterial)] || 0;
      if (quantity > balance) {
        throw new Error('Saldo insuficiente para estornar: há ' + balance + ' em estoque.');
      }
    }

    appendMovement_({
      type: 'ESTORNO',
      materialCode: str_(original.CodigoMaterial),
      description: str_(original.Descricao),
      quantity: quantity,
      workOrderCode: workOrderCode,
      responsible: str_(original.ResponsavelRetirada),
      operator: operator,
      notes: reason,
      originalId: id,
      unitPrice: num_(original.PrecoUnitario)
    });
    recalcBalances_();
    return { ok: true, message: 'Estorno registrado.' };
  });
}

/* ---------------- OSs ---------------- */

function createWorkOrder(payload) {
  return withLock_(function () {
    var code = str_(payload.code);
    var client = str_(payload.client);
    if (!code) throw new Error('Informe o código da OS.');
    if (findWorkOrder_(code)) throw new Error('Já existe uma OS com o código ' + code + '.');
    sheet_('OSs').appendRow([code, client, 'Aberta', new Date(), '', '', '']);
    return { ok: true, message: 'OS ' + code + ' aberta.' };
  });
}

function closeWorkOrder(payload) {
  return withLock_(function () {
    var code = str_(payload.code);
    var operator = str_(payload.operator);
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    var os = findWorkOrder_(code);
    if (!os) throw new Error('OS não encontrada.');
    if (str_(os.Status).toLowerCase() === 'fechada') throw new Error('Esta OS já está fechada.');
    var sh = sheet_('OSs');
    sh.getRange(os._row, 3).setValue('Fechada');
    sh.getRange(os._row, 5).setValue(new Date());
    sh.getRange(os._row, 6).setValue(operator);
    return { ok: true, message: 'OS ' + code + ' fechada. Não aceita mais movimentações.' };
  });
}

function reopenWorkOrder(payload) {
  return withLock_(function () {
    var code = str_(payload.code);
    var operator = str_(payload.operator);
    var reason = str_(payload.reason);
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    if (!reason) throw new Error('Informe o motivo da reabertura.');
    var os = findWorkOrder_(code);
    if (!os) throw new Error('OS não encontrada.');
    if (str_(os.Status).toLowerCase() !== 'fechada') throw new Error('Esta OS não está fechada.');
    var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm');
    var log = str_(os.Reaberturas);
    var entry = stamp + ' — ' + operator + ': ' + reason;
    var sh = sheet_('OSs');
    sh.getRange(os._row, 3).setValue('Aberta');
    sh.getRange(os._row, 5).setValue('');
    sh.getRange(os._row, 6).setValue('');
    sh.getRange(os._row, 7).setValue(log ? log + '\n' + entry : entry);
    return { ok: true, message: 'OS ' + code + ' reaberta.' };
  });
}

/* ---------------- cadastros ---------------- */

function saveMaterial(payload) {
  return withLock_(function () {
    var code = str_(payload.code) || newId_('MAT');
    var description = str_(payload.description);
    if (!description) throw new Error('Informe a descrição do material.');
    var existing = findMaterial_(code);
    var sh = sheet_('Materiais');
    if (existing) {
      sh.getRange(existing._row, 2, 1, 3).setValues([[
        description, str_(payload.unit), num_(payload.unitPrice)
      ]]);
      sh.getRange(existing._row, 5).setValue(num_(payload.minStock));
      sh.getRange(existing._row, 7, 1, 2).setValues([[
        str_(payload.photoUrl), str_(payload.location)
      ]]);
    } else {
      sh.appendRow([
        code, description, str_(payload.unit), num_(payload.unitPrice),
        num_(payload.minStock), 0, str_(payload.photoUrl), str_(payload.location)
      ]);
    }
    recalcBalances_();
    return { ok: true, message: 'Material salvo (' + code + ').', code: code };
  });
}

/* ---------------- foto do material (Drive) ----------------
 *
 * A foto vem do celular/PC já redimensionada e comprimida pela tela
 * (JPEG ~900px). Aqui ela é validada (tipo pelos bytes, tamanho máximo),
 * salva na pasta "Kapplan Estoque - Fotos" do Drive da conta dona da
 * planilha, compartilhada por link de leitura, e a URL exibível em <img>
 * fica gravada em FotoURL. Enviar outra foto do mesmo material manda a
 * anterior para a lixeira, sem acumular lixo.
 */

var FOTO_PASTA = 'Kapplan Estoque - Fotos';
var FOTO_MAX_BYTES = 3 * 1024 * 1024; // a tela comprime; isto é só a trava

function fotoPasta_() {
  var pastas = DriveApp.getFoldersByName(FOTO_PASTA);
  return pastas.hasNext() ? pastas.next() : DriveApp.createFolder(FOTO_PASTA);
}

function fotoNomeArquivo_(code, ext) {
  var limpo = str_(code).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return (limpo || 'material') + '.' + ext;
}

/** ID do Drive a partir de uma FotoURL nossa (thumbnail/uc/file/d). */
function fotoIdDaUrl_(url) {
  var u = str_(url);
  var m = u.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || u.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : '';
}

function fotoLixeira_(fileId) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) { /* já sumiu */ }
}

/** Tipo real da imagem pelos primeiros bytes; '' se não for imagem aceita. */
function fotoTipoReal_(bytes) {
  function b(i) { return bytes[i] < 0 ? bytes[i] + 256 : bytes[i]; }
  if (bytes.length > 3 && b(0) === 0xFF && b(1) === 0xD8 && b(2) === 0xFF) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (bytes.length > 8 && b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4E && b(3) === 0x47) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (bytes.length > 12 &&
      b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && // RIFF
      b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) { // WEBP
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

function uploadMaterialPhoto(payload) {
  return withLock_(function () {
    var code = str_(payload.code);
    if (!code) throw new Error('Salve o material antes de enviar a foto.');
    var material = findMaterial_(code);
    if (!material) throw new Error('Material não encontrado: ' + code + '.');

    var base64 = str_(payload.base64).replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    if (!base64) throw new Error('Nenhuma foto foi enviada.');
    // trava antes de decodificar: base64 tem ~4/3 do tamanho real
    if (base64.length > Math.ceil(FOTO_MAX_BYTES * 4 / 3) + 4) {
      throw new Error('Foto muito grande. Tente outra foto (a tela reduz automaticamente).');
    }
    var bytes;
    try {
      bytes = Utilities.base64Decode(base64);
    } catch (e) {
      throw new Error('A foto enviada está ilegível. Tente de novo.');
    }
    if (!bytes || !bytes.length) throw new Error('Nenhuma foto foi enviada.');
    if (bytes.length > FOTO_MAX_BYTES) {
      throw new Error('Foto muito grande. Tente outra foto (a tela reduz automaticamente).');
    }
    var tipo = fotoTipoReal_(bytes);
    if (!tipo) throw new Error('O arquivo enviado não é uma imagem válida (JPG, PNG ou WebP).');

    var pasta = fotoPasta_();
    var nome = fotoNomeArquivo_(code, tipo.ext);
    // foto anterior do mesmo material (mesmo nome ou URL antiga) vai p/ lixeira
    var anteriores = pasta.getFilesByName(nome);
    var idsAnteriores = [];
    while (anteriores.hasNext()) idsAnteriores.push(anteriores.next().getId());
    var idUrlAntiga = fotoIdDaUrl_(material.FotoURL);
    if (idUrlAntiga && idsAnteriores.indexOf(idUrlAntiga) < 0) idsAnteriores.push(idUrlAntiga);

    var blob = Utilities.newBlob(bytes, tipo.mime, nome);
    var arquivo = pasta.createFile(blob);
    arquivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    var url = 'https://drive.google.com/thumbnail?id=' + arquivo.getId() + '&sz=w1200';
    sheet_('Materiais').getRange(material._row, 7).setValue(url);

    idsAnteriores.forEach(function (id) {
      if (id !== arquivo.getId()) fotoLixeira_(id);
    });
    return { ok: true, message: 'Foto do material ' + code + ' salva.', code: code, photoUrl: url };
  });
}

function removeMaterialPhoto(payload) {
  return withLock_(function () {
    var code = str_(payload.code);
    var material = code ? findMaterial_(code) : null;
    if (!material) throw new Error('Material não encontrado: ' + code + '.');
    fotoLixeira_(fotoIdDaUrl_(material.FotoURL));
    sheet_('Materiais').getRange(material._row, 7).setValue('');
    return { ok: true, message: 'Foto do material ' + code + ' removida.', code: code, photoUrl: '' };
  });
}

function savePerson(payload) {
  return withLock_(function () {
    var name = str_(payload.name);
    if (!name) throw new Error('Informe o nome do responsável.');
    var code = str_(payload.code);
    var sh = sheet_('Responsaveis');
    var existing = null;
    if (code) {
      rows_('Responsaveis').forEach(function (p) {
        if (str_(p.Codigo) === code) existing = p;
      });
    }
    if (existing) {
      sh.getRange(existing._row, 2, 1, 3).setValues([[name, str_(payload.role), true]]);
    } else {
      sh.appendRow([code || newId_('RESP'), name, str_(payload.role), true]);
    }
    return { ok: true, message: 'Responsável salvo.' };
  });
}

/* ---------------- requisição, separação e ordem de compra ----------------
 *
 * Fluxo: Ivanildo "lança a OS" já com a lista requisitada -> OS nasce
 * "Pendente de verificação". O operador do estoque separa o que achou:
 * o separado vira SAIDA para a OS; o que faltou gera uma Ordem de Compra
 * e a OS vai para "Aguardando compra" (ou "Separada", se atendeu tudo).
 * Ao receber a compra, lança ENTRADA e em seguida SAIDA para a OS;
 * quando a ordem completa, fecha como "Recebida" e a OS volta a "Separada".
 */

function setWorkOrderStatus_(osRow, status) {
  sheet_('OSs').getRange(osRow._row, 3).setValue(status);
}

/** Junta itens repetidos do payload e valida material/quantidade. */
function normalizeItems_(items, qtyField) {
  if (!items || !items.length) throw new Error('Informe pelo menos um item.');
  var byCode = {};
  var order = [];
  items.forEach(function (it) {
    var code = str_(it.materialCode);
    var qty = num_(it[qtyField]);
    if (!code) throw new Error('Selecione o material de cada item.');
    if (!(qty > 0)) throw new Error('Quantidade deve ser maior que zero em todos os itens.');
    if (!byCode[code]) { byCode[code] = 0; order.push(code); }
    byCode[code] += qty;
  });
  return order.map(function (code) {
    var material = findMaterial_(code);
    if (!material) throw new Error('Material ' + code + ' não encontrado no catálogo.');
    return { material: material, code: code, quantity: byCode[code] };
  });
}

/** Lançar OS: cria a OS com a requisição; nasce "Pendente de verificação". */
function createWorkOrderWithRequisition(payload) {
  return withLock_(function () {
    var code = str_(payload.code);
    var client = str_(payload.client);
    var operator = str_(payload.operator);
    if (!code) throw new Error('Informe o código da OS.');
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    if (findWorkOrder_(code)) throw new Error('Já existe uma OS com o código ' + code + '.');
    var items = normalizeItems_(payload.items, 'quantity');

    sheet_('OSs').appendRow([code, client, 'Pendente de verificação', new Date(), '', '', '']);
    var reqId = newId_('REQ');
    sheet_('Requisicoes').appendRow([reqId, code, 'Pendente de verificação', operator, new Date(), '', '']);
    var shItems = sheet_('ItensRequisicao');
    items.forEach(function (it) {
      shItems.appendRow([newId_('ITREQ'), reqId, code, it.code,
        str_(it.material.Descricao), it.quantity, '', '']);
    });
    return { ok: true, message: 'OS ' + code + ' lançada e pendente de verificação no estoque.' };
  });
}

function findRequisition_(reqId, workOrderCode) {
  var found = null;
  rows_('Requisicoes').forEach(function (r) {
    if (reqId && str_(r.ID) === reqId) found = r;
    else if (!reqId && workOrderCode && str_(r.CodigoOS) === workOrderCode &&
             str_(r.Status) === 'Pendente de verificação') found = r;
  });
  return found;
}

/**
 * Separação: payload { requisitionId, workOrderCode, operator,
 *                       items: [{materialCode, separated}] }
 * Item não informado conta como 0 separado (faltou tudo).
 */
function separateRequisition(payload) {
  return withLock_(function () {
    var operator = str_(payload.operator);
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    var req = findRequisition_(str_(payload.requisitionId), str_(payload.workOrderCode));
    if (!req) throw new Error('Requisição pendente não encontrada para esta OS.');
    if (str_(req.Status) !== 'Pendente de verificação') {
      throw new Error('Esta requisição já foi separada (' + str_(req.Status) + ').');
    }
    var osCode = str_(req.CodigoOS);
    var os = requireOpenWorkOrder_(osCode);

    var reqItems = rows_('ItensRequisicao').filter(function (i) {
      return str_(i.RequisicaoID) === str_(req.ID);
    });
    if (!reqItems.length) throw new Error('Requisição sem itens.');

    var separatedBy = {};
    (payload.items || []).forEach(function (it) {
      var code = str_(it.materialCode);
      var qty = num_(it.separated);
      if (qty < 0) throw new Error('Quantidade separada não pode ser negativa.');
      separatedBy[code] = (separatedBy[code] || 0) + qty;
    });

    var balances = computeBalances_(rows_('Movimentacoes'));
    // valida tudo antes de gravar qualquer coisa
    var plan = reqItems.map(function (i) {
      var code = str_(i.CodigoMaterial);
      var asked = num_(i.QuantidadePedida);
      var separated = separatedBy[code] || 0;
      if (separated > asked) {
        throw new Error('Separado maior que o pedido em ' + str_(i.Descricao) +
          ': pedido ' + asked + ', separado ' + separated + '.');
      }
      var balance = balances[code] || 0;
      if (separated > balance) {
        throw new Error('Saldo insuficiente para separar ' + str_(i.Descricao) +
          ': saldo ' + balance + ', separado ' + separated + '.');
      }
      var material = findMaterial_(code);
      return {
        row: i, code: code, asked: asked, separated: separated,
        missing: asked - separated,
        description: str_(i.Descricao),
        unitPrice: material ? num_(material.PrecoUnitario) : 0
      };
    });

    var shItems = sheet_('ItensRequisicao');
    var missingItems = [];
    plan.forEach(function (p) {
      shItems.getRange(p.row._row, 7, 1, 2).setValues([[p.separated, p.missing]]);
      if (p.separated > 0) {
        appendMovement_({
          type: 'SAIDA', materialCode: p.code, description: p.description,
          quantity: p.separated, workOrderCode: osCode,
          responsible: operator, operator: operator,
          notes: 'Separação da requisição ' + str_(req.ID),
          unitPrice: p.unitPrice
        });
      }
      if (p.missing > 0) missingItems.push(p);
    });

    var orderId = '';
    if (missingItems.length) {
      orderId = newId_('OC');
      var estimated = 0;
      missingItems.forEach(function (p) { estimated += p.missing * p.unitPrice; });
      sheet_('OrdensCompra').appendRow([orderId, osCode, str_(req.ID),
        'Aguardando compra', new Date(), estimated, '', '']);
      var shOrderItems = sheet_('ItensOrdemCompra');
      missingItems.forEach(function (p) {
        shOrderItems.appendRow([newId_('ITOC'), orderId, osCode, p.code, p.description,
          p.missing, 0, p.unitPrice, p.missing * p.unitPrice]);
      });
    }

    var newStatus = missingItems.length ? 'Aguardando compra' : 'Separada';
    var shReq = sheet_('Requisicoes');
    shReq.getRange(req._row, 3).setValue(newStatus);
    shReq.getRange(req._row, 6, 1, 2).setValues([[operator, new Date()]]);
    setWorkOrderStatus_(os, newStatus);
    recalcBalances_();
    return {
      ok: true,
      message: missingItems.length
        ? 'Separação registrada. Faltaram ' + missingItems.length +
          ' item(ns): ordem de compra ' + orderId + ' gerada para a OS ' + osCode + '.'
        : 'Separação registrada: tudo atendido do estoque para a OS ' + osCode + '.'
    };
  });
}

/**
 * Recebimento da ordem de compra: payload { orderId, operator,
 *   items: [{materialCode, received, unitPrice (opcional)}] }
 * Cada item recebido lança ENTRADA e em seguida SAIDA para a OS.
 */
function receivePurchaseOrder(payload) {
  return withLock_(function () {
    var operator = str_(payload.operator);
    if (!operator) throw new Error('Entre com seu usuário para lançar.');
    var orderId = str_(payload.orderId);
    var order = null;
    rows_('OrdensCompra').forEach(function (o) {
      if (str_(o.ID) === orderId) order = o;
    });
    if (!order) throw new Error('Ordem de compra não encontrada.');
    if (str_(order.Status) === 'Recebida') throw new Error('Esta ordem já foi totalmente recebida.');
    var osCode = str_(order.CodigoOS);
    var os = requireOpenWorkOrder_(osCode);

    var orderItems = rows_('ItensOrdemCompra').filter(function (i) {
      return str_(i.OrdemID) === orderId;
    });
    var receivedBy = {};
    (payload.items || []).forEach(function (it) {
      var code = str_(it.materialCode);
      var qty = num_(it.received);
      if (qty < 0) throw new Error('Quantidade recebida não pode ser negativa.');
      if (!receivedBy[code]) receivedBy[code] = { qty: 0, unitPrice: null };
      receivedBy[code].qty += qty;
      if (it.unitPrice !== '' && it.unitPrice !== null && it.unitPrice !== undefined) {
        receivedBy[code].unitPrice = num_(it.unitPrice);
      }
    });

    var anyReceived = false;
    var plan = orderItems.map(function (i) {
      var code = str_(i.CodigoMaterial);
      var missing = num_(i.QuantidadeFaltante);
      var already = num_(i.QuantidadeRecebida);
      var info = receivedBy[code] || { qty: 0, unitPrice: null };
      if (info.qty > missing - already) {
        throw new Error('Recebido maior que o faltante em ' + str_(i.Descricao) +
          ': faltam ' + (missing - already) + ', recebido ' + info.qty + '.');
      }
      if (info.qty > 0) anyReceived = true;
      var material = findMaterial_(code);
      return {
        row: i, code: code, missing: missing, already: already,
        received: info.qty, unitPriceIn: info.unitPrice, material: material,
        description: str_(i.Descricao),
        catalogPrice: material ? num_(material.PrecoUnitario) : num_(i.PrecoUnitarioEstimado)
      };
    });
    if (!anyReceived) throw new Error('Informe a quantidade recebida de pelo menos um item.');

    var shOrderItems = sheet_('ItensOrdemCompra');
    var complete = true;
    plan.forEach(function (p) {
      var totalReceived = p.already + p.received;
      if (totalReceived < p.missing) complete = false;
      if (p.received <= 0) return;
      var price = p.unitPriceIn !== null ? p.unitPriceIn : p.catalogPrice;
      if (p.unitPriceIn !== null && p.material) {
        sheet_('Materiais').getRange(p.material._row, 4).setValue(price);
      }
      appendMovement_({
        type: 'ENTRADA', materialCode: p.code, description: p.description,
        quantity: p.received, workOrderCode: '',
        responsible: operator, operator: operator,
        notes: 'Recebimento da ordem de compra ' + orderId + ' (OS ' + osCode + ')',
        unitPrice: price
      });
      appendMovement_({
        type: 'SAIDA', materialCode: p.code, description: p.description,
        quantity: p.received, workOrderCode: osCode,
        responsible: operator, operator: operator,
        notes: 'Item comprado da ordem ' + orderId + ' direto para a OS',
        unitPrice: price
      });
      shOrderItems.getRange(p.row._row, 7).setValue(totalReceived);
    });

    var shOrder = sheet_('OrdensCompra');
    shOrder.getRange(order._row, 4).setValue(complete ? 'Recebida' : 'Recebimento parcial');
    shOrder.getRange(order._row, 7, 1, 2).setValues([[operator, new Date()]]);
    if (complete) {
      // sem outra ordem aberta para a OS, ela volta a "Separada"
      var otherOpen = rows_('OrdensCompra').some(function (o) {
        return str_(o.CodigoOS) === osCode && str_(o.ID) !== orderId &&
               str_(o.Status) !== 'Recebida';
      });
      if (!otherOpen && str_(os.Status) === 'Aguardando compra') {
        setWorkOrderStatus_(os, 'Separada');
      }
      rows_('Requisicoes').forEach(function (r) {
        if (str_(r.ID) === str_(order.RequisicaoID) && str_(r.Status) === 'Aguardando compra') {
          sheet_('Requisicoes').getRange(r._row, 3).setValue('Separada');
        }
      });
    }
    recalcBalances_();
    return {
      ok: true,
      message: complete
        ? 'Ordem de compra ' + orderId + ' recebida por completo; material lançado na OS ' + osCode + '.'
        : 'Recebimento parcial registrado na ordem ' + orderId + '; ainda falta item para a OS ' + osCode + '.'
    };
  });
}

/** Requisições e ordens de compra já enriquecidas para a tela. */
function requisitionsAndOrders_(matByCode, balances) {
  var reqItemsByReq = {};
  rows_('ItensRequisicao').forEach(function (i) {
    var key = str_(i.RequisicaoID);
    if (!reqItemsByReq[key]) reqItemsByReq[key] = [];
    var code = str_(i.CodigoMaterial);
    var mat = matByCode[code] || {};
    reqItemsByReq[key].push({
      code: code, description: str_(i.Descricao),
      unit: mat.unit || '', location: mat.location || '', photoUrl: mat.photoUrl || '',
      unitPrice: mat.unitPrice || 0, balance: balances[code] || 0,
      asked: num_(i.QuantidadePedida),
      separated: i.QuantidadeSeparada === '' ? null : num_(i.QuantidadeSeparada),
      missing: i.QuantidadeFaltante === '' ? null : num_(i.QuantidadeFaltante)
    });
  });
  var requisitions = rows_('Requisicoes').map(function (r) {
    return {
      id: str_(r.ID), workOrderCode: str_(r.CodigoOS), status: str_(r.Status),
      createdBy: str_(r.CriadaPor), createdAt: dateStr_(r.DataCriacao),
      separatedBy: str_(r.SeparadaPor), separatedAt: dateStr_(r.DataSeparacao),
      items: reqItemsByReq[str_(r.ID)] || []
    };
  }).reverse();

  var orderItemsByOrder = {};
  rows_('ItensOrdemCompra').forEach(function (i) {
    var key = str_(i.OrdemID);
    if (!orderItemsByOrder[key]) orderItemsByOrder[key] = [];
    var code = str_(i.CodigoMaterial);
    var mat = matByCode[code] || {};
    orderItemsByOrder[key].push({
      code: code, description: str_(i.Descricao), unit: mat.unit || '',
      missing: num_(i.QuantidadeFaltante), received: num_(i.QuantidadeRecebida),
      pending: Math.max(0, num_(i.QuantidadeFaltante) - num_(i.QuantidadeRecebida)),
      estimatedUnitPrice: num_(i.PrecoUnitarioEstimado),
      estimatedTotal: num_(i.ValorEstimado)
    });
  });
  var purchaseOrders = rows_('OrdensCompra').map(function (o) {
    var items = orderItemsByOrder[str_(o.ID)] || [];
    var pendingTotal = 0;
    items.forEach(function (i) { pendingTotal += i.pending * i.estimatedUnitPrice; });
    return {
      id: str_(o.ID), workOrderCode: str_(o.CodigoOS),
      requisitionId: str_(o.RequisicaoID), status: str_(o.Status),
      createdAt: dateStr_(o.DataCriacao), estimatedTotal: num_(o.ValorEstimado),
      pendingTotal: pendingTotal,
      lastReceivedBy: str_(o.UltimoRecebimentoPor),
      lastReceivedAt: dateStr_(o.DataUltimoRecebimento),
      items: items
    };
  }).reverse();

  return { requisitions: requisitions, purchaseOrders: purchaseOrders };
}

/* ---------------- inventário (contagem física) ----------------
 *
 * Gestor e Separador contam aos poucos e salvam parcial (nada é ajustado
 * nessa hora). Só o Gestor finaliza: para cada item contado cuja
 * quantidade difere do saldo atual do sistema, gera uma movimentação de
 * ajuste auditável (ENTRADA se contou a mais, SAIDA sem OS se contou a
 * menos, motivo "Ajuste de inventário <ID>") levando o saldo ao contado.
 * Item não contado fica como está. Um inventário aberto por vez.
 */

function openInventory_() {
  var found = null;
  rows_('Inventarios').forEach(function (inv) {
    if (str_(inv.Status) === 'Em andamento') found = inv;
  });
  return found;
}

function inventoryItems_(inventoryId) {
  return rows_('ItensInventario').filter(function (i) {
    return str_(i.InventarioID) === inventoryId;
  });
}

/** Inventário em andamento + relatório do último finalizado, para a tela. */
function inventoryState_(matByCode, balances) {
  var inventories = rows_('Inventarios');
  function pack(inv) {
    if (!inv) return null;
    var items = inventoryItems_(str_(inv.ID)).map(function (i) {
      var code = str_(i.CodigoMaterial);
      var mat = matByCode[code] || {};
      var counted = i.QuantidadeContada === '' ? null : num_(i.QuantidadeContada);
      var balance = balances[code] || 0;
      return {
        code: code, description: str_(i.Descricao),
        unit: mat.unit || '', location: mat.location || '',
        balance: balance, counted: counted,
        difference: counted === null ? null : counted - balance,
        countedBy: str_(i.ContadoPor), countedAt: dateStr_(i.DataContagem),
        adjustment: i.Ajuste === '' ? null : num_(i.Ajuste),
        movementId: str_(i.MovimentacaoID)
      };
    }).sort(function (a, b) { return a.description.localeCompare(b.description); });
    return {
      id: str_(inv.ID), status: str_(inv.Status),
      createdBy: str_(inv.CriadoPor), createdAt: dateStr_(inv.DataCriacao),
      finishedBy: str_(inv.FinalizadoPor), finishedAt: dateStr_(inv.DataFinalizacao),
      items: items
    };
  }
  var open = null, lastFinished = null;
  inventories.forEach(function (inv) {
    if (str_(inv.Status) === 'Em andamento') open = inv;
    if (str_(inv.Status) === 'Finalizado') lastFinished = inv;
  });
  return { inventory: pack(open), lastInventory: pack(lastFinished) };
}

/**
 * Salva contagem parcial (cria o inventário se não houver um aberto).
 * payload: { operator, items: [{materialCode, counted}] }
 * counted vazio/null apaga a contagem daquele item. Nada é ajustado aqui.
 */
function saveInventoryCount(payload) {
  return withLock_(function () {
    var operator = str_(payload.operator);
    if (!operator) throw new Error('Entre com seu usuário para contar.');
    var items = payload.items || [];
    if (!items.length) throw new Error('Informe a quantidade contada de pelo menos um item.');

    // valida tudo antes de gravar
    var plan = items.map(function (it) {
      var code = str_(it.materialCode);
      if (!code) throw new Error('Item sem código de material.');
      var material = findMaterial_(code);
      if (!material) throw new Error('Material ' + code + ' não encontrado no catálogo.');
      var counted = null;
      if (it.counted !== '' && it.counted !== null && it.counted !== undefined) {
        counted = num_(it.counted);
        if (isNaN(counted) || counted < 0) {
          throw new Error('Quantidade contada inválida em ' + str_(material.Descricao) + '.');
        }
      }
      return { code: code, material: material, counted: counted };
    });

    var inv = openInventory_();
    if (!inv) {
      var invId = newId_('INV');
      sheet_('Inventarios').appendRow([invId, 'Em andamento', operator, new Date(), '', '']);
      inv = { ID: invId, Status: 'Em andamento' };
    }
    var balances = computeBalances_(rows_('Movimentacoes'));
    var existing = {};
    inventoryItems_(str_(inv.ID)).forEach(function (i) { existing[str_(i.CodigoMaterial)] = i; });
    var sh = sheet_('ItensInventario');
    var saved = 0;
    plan.forEach(function (p) {
      var row = existing[p.code];
      if (p.counted === null) {
        if (row) sh.getRange(row._row, 6, 1, 3).setValues([['', '', '']]);
        return;
      }
      if (row) {
        sh.getRange(row._row, 5, 1, 4).setValues([[
          balances[p.code] || 0, p.counted, operator, new Date()
        ]]);
      } else {
        sh.appendRow([newId_('ITINV'), str_(inv.ID), p.code, str_(p.material.Descricao),
          balances[p.code] || 0, p.counted, operator, new Date(), '', '']);
      }
      saved++;
    });
    return {
      ok: true,
      message: 'Contagem salva (' + saved + ' item(ns)) no inventário ' + str_(inv.ID) +
        '. Nada foi ajustado ainda — o ajuste só acontece quando o gestor finalizar.'
    };
  });
}

/**
 * Finaliza (só Gestor — perfil conferido no doPost): gera os ajustes e
 * fecha o inventário com o relatório gravado nos itens.
 * payload: { operator, inventoryId (opcional) }
 */
function finishInventory(payload) {
  return withLock_(function () {
    var operator = str_(payload.operator);
    if (!operator) throw new Error('Entre com seu usuário para finalizar.');
    var inv = null;
    var wantedId = str_(payload.inventoryId);
    rows_('Inventarios').forEach(function (x) {
      if (wantedId ? str_(x.ID) === wantedId : str_(x.Status) === 'Em andamento') inv = x;
    });
    if (!inv) throw new Error('Nenhum inventário em andamento para finalizar.');
    if (str_(inv.Status) === 'Finalizado') {
      throw new Error('Este inventário já foi finalizado por ' + str_(inv.FinalizadoPor) + '.');
    }
    if (str_(inv.Status) !== 'Em andamento') {
      throw new Error('Este inventário não está em andamento (' + str_(inv.Status) + ').');
    }
    var countedItems = inventoryItems_(str_(inv.ID)).filter(function (i) {
      return i.QuantidadeContada !== '' && i.QuantidadeContada !== null;
    });
    if (!countedItems.length) {
      throw new Error('Nenhum item contado ainda. Salve a contagem antes de finalizar.');
    }

    var balances = computeBalances_(rows_('Movimentacoes'));
    // valida tudo antes de gravar: ajuste nunca deixa saldo negativo
    var plan = countedItems.map(function (i) {
      var code = str_(i.CodigoMaterial);
      var counted = num_(i.QuantidadeContada);
      if (counted < 0) throw new Error('Quantidade contada negativa em ' + str_(i.Descricao) + '.');
      var balance = balances[code] || 0;
      var material = findMaterial_(code);
      return {
        row: i, code: code, counted: counted, balance: balance,
        diff: counted - balance, description: str_(i.Descricao),
        unitPrice: material ? num_(material.PrecoUnitario) : 0
      };
    });

    var shItems = sheet_('ItensInventario');
    var adjusted = 0;
    plan.forEach(function (p) {
      var movementId = '';
      if (p.diff !== 0) {
        movementId = appendMovement_({
          type: p.diff > 0 ? 'ENTRADA' : 'SAIDA',
          materialCode: p.code, description: p.description,
          quantity: Math.abs(p.diff), workOrderCode: '',
          responsible: operator, operator: operator,
          notes: 'Ajuste de inventário ' + str_(inv.ID) +
            ' (contado ' + p.counted + ', sistema tinha ' + p.balance + ')',
          unitPrice: p.unitPrice
        });
        adjusted++;
      }
      shItems.getRange(p.row._row, 5).setValue(p.balance);
      shItems.getRange(p.row._row, 9, 1, 2).setValues([[p.diff, movementId]]);
    });

    var shInv = sheet_('Inventarios');
    shInv.getRange(inv._row, 2).setValue('Finalizado');
    shInv.getRange(inv._row, 5, 1, 2).setValues([[operator, new Date()]]);
    recalcBalances_();
    return {
      ok: true,
      message: 'Inventário ' + str_(inv.ID) + ' finalizado: ' + countedItems.length +
        ' item(ns) contado(s), ' + adjusted + ' ajuste(s) lançado(s) no histórico. ' +
        'Itens não contados ficaram como estavam.'
    };
  });
}

/** Descarta o inventário em andamento sem ajustar nada (só Gestor). */
function cancelInventory(payload) {
  return withLock_(function () {
    var operator = str_(payload.operator);
    if (!operator) throw new Error('Entre com seu usuário.');
    var inv = openInventory_();
    if (!inv) throw new Error('Nenhum inventário em andamento para descartar.');
    var shInv = sheet_('Inventarios');
    shInv.getRange(inv._row, 2).setValue('Cancelado');
    shInv.getRange(inv._row, 5, 1, 2).setValues([[operator, new Date()]]);
    return { ok: true, message: 'Inventário ' + str_(inv.ID) + ' descartado. Nenhum saldo foi alterado.' };
  });
}
