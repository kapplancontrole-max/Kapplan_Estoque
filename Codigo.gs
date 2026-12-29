/**
 * Controle de Estoque Kapplan — Google Apps Script (API JSON)
 *
 * Arquitetura: a tela (index.html) fica hospedada no GitHub Pages
 * (https://kapplancontrole-max.github.io/Kapplan_Estoque/) e chama este
 * script como API JSON via doPost. O banco de dados é a própria planilha
 * "Kapplan — Controle de Estoque" (abas Materiais, OSs, Responsaveis e
 * Movimentacoes). Vários operadores usam o mesmo link; as escritas usam
 * LockService para não colidirem quando dois lançam ao mesmo tempo.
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
    'ResponsavelRetirada', 'LancadoPor', 'MotivoObs', 'LancamentoOriginalID', 'PrecoUnitario', 'ValorTotal']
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

    switch (acao) {
      case 'estado':           resultado = getState(); break;
      case 'lancamento':       resultado = createMovement(dados); break;
      case 'estorno':          resultado = reverseMovement(dados); break;
      case 'abrirOS':          resultado = createWorkOrder(dados); break;
      case 'fecharOS':         resultado = closeWorkOrder(dados); break;
      case 'reabrirOS':        resultado = reopenWorkOrder(dados); break;
      case 'salvarMaterial':   resultado = saveMaterial(dados); break;
      case 'salvarResponsavel': resultado = savePerson(dados); break;
      default:
        throw new Error('Ação desconhecida: "' + acao + '".');
    }

    // Funções de escrita já devolvem {ok, message}; as de leitura vão em "dados".
    if (resultado && resultado.ok === true) return jsonResponse_(resultado);
    return jsonResponse_({ ok: true, dados: resultado });
  } catch (err) {
    return jsonResponse_({ ok: false, erro: err && err.message ? err.message : String(err) });
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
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
  var n = parseFloat(String(v).replace(/\./g, '').replace(',', '.'));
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

function getState() {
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

  return { materials: materials, workOrders: workOrders, people: people, movements: movements };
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
    if (!operator) throw new Error('Selecione quem está lançando (operador) no topo da tela.');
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
    if (!operator) throw new Error('Selecione quem está lançando (operador) no topo da tela.');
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
    if (!operator) throw new Error('Selecione quem está lançando (operador) no topo da tela.');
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
    if (!operator) throw new Error('Selecione quem está lançando (operador) no topo da tela.');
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
    return { ok: true, message: 'Material salvo (' + code + ').' };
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
