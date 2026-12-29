/**
 * Qdelícia Frutas — Controle de Caixas
 * Acesso ao Postgres do Supabase, via PostgREST. Sem dependência de pacote: usa `fetch` nativo.
 *
 * A chave usada aqui é a service_role, que ignora RLS. Ela vive só na variável de ambiente
 * da Vercel e nunca chega ao navegador — é justamente por isso que a API existe.
 *
 * Este arquivo também traduz os nomes: o Postgres usa snake_case, a lógica usa o formato
 * interno descrito em `_logica.js`.
 */
'use strict';

var URL_BASE = process.env.SUPABASE_URL || '';
var CHAVE = process.env.SUPABASE_SERVICE_KEY || '';

function configurado() { return !!(URL_BASE && CHAVE); }

function cabecalhos(extra) {
  var h = {
    apikey: CHAVE,
    Authorization: 'Bearer ' + CHAVE,
    'Content-Type': 'application/json'
  };
  if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
  return h;
}

async function req(caminho, opcoes) {
  var r = await fetch(URL_BASE.replace(/\/+$/, '') + caminho, opcoes);
  var texto = await r.text();
  if (!r.ok) {
    var detalhe = texto;
    try { detalhe = JSON.parse(texto).message || texto; } catch (e) { /* texto cru mesmo */ }
    var err = new Error('Supabase ' + r.status + ': ' + detalhe);
    err.status = r.status;
    err.corpo = texto;
    throw err;
  }
  if (!texto) return null;
  try { return JSON.parse(texto); } catch (e) { return texto; }
}

/* ================= LER A TABELA INTEIRA, PAGINA POR PAGINA =================
 *
 * O PostgREST do Supabase devolve NO MAXIMO 1.000 linhas por pedido (o `max-rows` do
 * projeto), e corta calado: sem erro, sem aviso, so' a lista menor. Enquanto `movimentos`
 * tinha menos de mil linhas, um pedido so' bastava. Em 04/11/2026, por volta das 17h, a
 * tabela passou de mil — e dali em diante a API so' via as mil primeiras:
 *   - o que foi lancado depois nao aparecia em tela nenhuma;
 *   - pior: o `novoId` calculava o proximo id a partir das mil linhas visiveis, gerava um
 *     id que JA EXISTIA, o banco recusava por chave repetida (23505), e o roteador lia isso
 *     como "reenvio da fila" e respondia SUCESSO. O lancamento se perdia, e a tela dizia
 *     que tinha gravado.
 *
 * AGORA LE ATE ACABAR. `PAGINA` e' o tamanho que o Supabase entrega por padrao; se um dia
 * alguem baixar o `max-rows` do projeto, a pagina tem de baixar junto — senao a primeira
 * pagina vem menor que `PAGINA` e a leitura para achando que terminou. Por isso o limite
 * tambem vai no pedido (`limit`): quem manda e' este numero, e nao o do servidor. */
var PAGINA = 1000;

async function selectAll(tabela, ordem) {
  var todas = [], de = 0;
  for (;;) {
    var q = '/rest/v1/' + tabela + '?select=*' + (ordem ? '&order=' + ordem : '') +
      '&limit=' + PAGINA + '&offset=' + de;
    var lote = await req(q, { method: 'GET', headers: cabecalhos() });
    if (!Array.isArray(lote)) return de ? todas : lote;
    todas = todas.concat(lote);
    if (lote.length < PAGINA) return todas;
    de += lote.length;
  }
}

/* UMA PAGINA CRUA, para o backup: as linhas como o banco as guarda (snake_case, todas as
   colunas), sem passar pelos tradutores — o arquivo tem de poder voltar ao banco igual. */
async function selectPagina(tabela, ordem, de) {
  var q = '/rest/v1/' + tabela + '?select=*' + (ordem ? '&order=' + ordem : '') +
    '&limit=' + PAGINA + '&offset=' + (de || 0);
  var lote = await req(q, { method: 'GET', headers: cabecalhos() });
  if (!Array.isArray(lote)) throw new Error('Não deu para ler ' + tabela + '.');
  return lote;
}

/* O MAIOR ID GRAVADO, perguntado ao banco e nao deduzido de uma lista. E' a segunda
   trava contra o defeito de 04/11: mesmo que a leitura venha incompleta por qualquer
   motivo, o proximo id parte do que o banco realmente tem. */
async function maiorId(tabela) {
  var r = await req('/rest/v1/' + tabela + '?select=id&order=id.desc&limit=1',
    { method: 'GET', headers: cabecalhos() });
  return (Array.isArray(r) && r[0] && r[0].id) || '';
}

function insert(tabela, linhas) {
  return req('/rest/v1/' + tabela, {
    method: 'POST',
    headers: cabecalhos({ Prefer: 'return=representation' }),
    body: JSON.stringify(linhas)
  });
}

function update(tabela, id, patch) {
  return req('/rest/v1/' + tabela + '?id=eq.' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: cabecalhos({ Prefer: 'return=representation' }),
    body: JSON.stringify(patch)
  });
}

function rpc(nome, args) {
  return req('/rest/v1/rpc/' + nome, {
    method: 'POST',
    headers: cabecalhos(),
    body: JSON.stringify(args || {})
  });
}

/** Upsert por chave — o Postgres resolve o conflito, sem precisar ler antes para decidir. */
function salvarConfig(chave, valor) {
  return req('/rest/v1/config?on_conflict=chave', {
    method: 'POST',
    headers: cabecalhos({ Prefer: 'resolution=merge-duplicates,return=representation' }),
    body: JSON.stringify([{ chave: String(chave), valor: String(valor == null ? '' : valor) }])
  });
}

/* O MESMO patch em vários de uma vez, pelo mesmo `in.(...)` do `removerVarios` — e pela
   mesma razão: um PATCH sem filtro no PostgREST reescreve a tabela inteira.

   Existe para o "Apagar o que está no filtro", que leva centenas de linhas. Linha a
   linha seriam centenas de idas ao banco numa função que tem tempo contado, e a metade
   do trabalho ficaria feita quando o tempo acabasse. */
function atualizarVarios(tabela, ids, patch) {
  var lista = (ids || []).filter(function (x) { return x !== null && x !== undefined && x !== ''; });
  if (!lista.length) return Promise.resolve(null);
  var alvo = lista.map(function (x) { return '"' + String(x).replace(/"/g, '') + '"'; }).join(',');
  return req('/rest/v1/' + tabela + '?id=in.(' + encodeURIComponent(alvo) + ')', {
    method: 'PATCH',
    headers: cabecalhos({ Prefer: 'return=minimal' }),
    body: JSON.stringify(patch)
  });
}

/* Apaga vários de uma vez. O `in.(...)` é obrigatório: um DELETE sem filtro no PostgREST
   varre a tabela inteira, e é exatamente o engano que não pode acontecer aqui. */
function removerVarios(tabela, ids) {
  var lista = (ids || []).filter(function (x) { return x !== null && x !== undefined && x !== ''; });
  if (!lista.length) return Promise.resolve(null);
  var alvo = lista.map(function (x) { return '"' + String(x).replace(/"/g, '') + '"'; }).join(',');
  return req('/rest/v1/' + tabela + '?id=in.(' + encodeURIComponent(alvo) + ')', {
    method: 'DELETE',
    headers: cabecalhos()
  });
}

function remover(tabela, id) {
  return req('/rest/v1/' + tabela + '?id=eq.' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: cabecalhos()
  });
}

/**
 * Sobe assinatura ou foto (data URL base64) para o bucket `canhotos`.
 * Devolve a URL pública, ou '' se der qualquer problema — perder o canhoto
 * é ruim, mas derrubar o lançamento por causa dele é pior.
 */
async function subirArquivo(caminho, dataUrl, mime) {
  try {
    var s = String(dataUrl || '');
    var base64 = s.indexOf(',') >= 0 ? s.split(',')[1] : s;
    if (!base64 || base64.length < 50) return '';
    var bytes = Buffer.from(base64, 'base64');
    await fetch(URL_BASE.replace(/\/+$/, '') + '/storage/v1/object/canhotos/' + caminho, {
      method: 'POST',
      headers: {
        apikey: CHAVE,
        Authorization: 'Bearer ' + CHAVE,
        'Content-Type': mime,
        'x-upsert': 'true'
      },
      body: bytes
    });
    return URL_BASE.replace(/\/+$/, '') + '/storage/v1/object/public/canhotos/' + caminho;
  } catch (e) {
    return '';
  }
}

/* ============================ tradução das linhas ============================ */

function bool(v) {
  if (v === true || v === 1) return true;
  var s = String(v === undefined || v === null ? '' : v).trim().toUpperCase();
  return s === 'SIM' || s === 'TRUE' || s === 'S' || s === '1';
}
function nulo(v) { return (v === '' || v === undefined) ? null : v; }
/* Coluna jsonb pode voltar como texto se alguém gravar à mão pelo SQL Editor, e o
   navegador pode mandar string também. Normaliza aqui, uma vez, para o resto do
   código poder confiar que é array de id. */
function lista(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = []; } }
  if (!Array.isArray(v)) return [];
  return v.map(function (x) { return String(x); }).filter(function (x) { return !!x; });
}

var LOCAL = {
  de: function (r) {
    return {
      ID: r.id, Tipo: String(r.tipo || '').toUpperCase(), Nome: r.nome,
      Responsavel: r.responsavel || '', Telefone: r.telefone || '',
      LimiteCaixas: r.limite_caixas, DiasPrazo: r.dias_prazo,
      Token: r.token, Ativo: r.ativo !== false, Obs: r.obs || '',
      MotoristaId: r.motorista_id, RotaId: r.rota_id,
      /* Marcado, sair para este local — ou receber dele — exige dizer QUAL
         fornecedor. Quem decide e o cadastro, e nao o nome do local escrito no
         codigo: renomear a rota nao pode fazer o campo sumir da tela. */
      PedeFornecedor: r.pede_fornecedor === true,
      ConferirNaPrimeiraSaida: r.conferir_primeira_saida === true,
      /* Cadastro de clientes. `Nome` é o nome fantasia. */
      Codigo: r.codigo || '', RazaoSocial: r.razao_social || '', Cidade: r.cidade || '',
      Unidades: lista(r.unidades)
    };
  },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Tipo !== undefined) r.tipo = String(o.Tipo).toUpperCase();
    if (o.Nome !== undefined) r.nome = o.Nome;
    if (o.Responsavel !== undefined) r.responsavel = o.Responsavel || '';
    if (o.Telefone !== undefined) r.telefone = o.Telefone || '';
    if (o.LimiteCaixas !== undefined) r.limite_caixas = nulo(o.LimiteCaixas);
    if (o.DiasPrazo !== undefined) r.dias_prazo = nulo(o.DiasPrazo);
    if (o.Token !== undefined) r.token = o.Token;
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    if (o.Obs !== undefined) r.obs = o.Obs || '';
    if (o.MotoristaId !== undefined) r.motorista_id = nulo(o.MotoristaId);
    if (o.RotaId !== undefined) r.rota_id = nulo(o.RotaId);
    if (o.PedeFornecedor !== undefined) r.pede_fornecedor = bool(o.PedeFornecedor);
    if (o.ConferirNaPrimeiraSaida !== undefined) r.conferir_primeira_saida = bool(o.ConferirNaPrimeiraSaida);
    if (o.Codigo !== undefined) r.codigo = o.Codigo || '';
    if (o.RazaoSocial !== undefined) r.razao_social = o.RazaoSocial || '';
    if (o.Cidade !== undefined) r.cidade = o.Cidade || '';
    if (o.Unidades !== undefined) r.unidades = lista(o.Unidades);
    return r;
  }
};

var TIPO = {
  de: function (r) {
    return {
      ID: r.id, Nome: r.nome, Ativo: r.ativo !== false,
      Kg: r.kg === null || r.kg === undefined ? '' : Number(r.kg)
    };
  },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Nome !== undefined) r.nome = o.Nome;
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    if (o.Kg !== undefined) r.kg = (o.Kg === '' || o.Kg === null) ? null : Number(o.Kg);
    return r;
  }
};

var USUARIO = {
  de: function (r) {
    return {
      // `String(null)` da o texto "null", e `loginPorPin` compara texto com texto:
      // quem digitasse a palavra null entraria como quem esta sem PIN no banco.
      // Vazio nao casa com nada, e o login ja recusa informado vazio.
      ID: r.id, Nome: r.nome, Perfil: r.perfil || '', PIN: r.pin == null ? '' : String(r.pin),
      Telefone: r.telefone || '', LocalPadrao: r.local_padrao, Ativo: r.ativo !== false,
      Email: r.email || '', Usuario: r.usuario || '', SenhaHash: r.senha_hash || '',
      PinProvisorio: r.pin_provisorio === true, SenhaProvisoria: r.senha_provisoria === true,
      CredencialEm: r.credencial_em || '',
      AcessoPainel: r.acesso_painel === true, SoProprios: r.so_proprios === true,
      VerLancamentos: r.ver_lancamentos !== false,
      /* `!== false` e nao `=== true`: a coluna nasceu com `default true` e linha antiga
         lida antes da migracao chegar nao pode perder o que ja fazia. */
      PodeCorrigir: r.pode_corrigir !== false,
      /* `=== true`: nasce desligada, e so' o admin liga. */
      PodeCancelar: r.pode_cancelar === true,
      /* AUSENTE (coluna ainda nao criada) fica `undefined`, e nao `[]`: e' o que deixa
         `acoesDe` cair no que valia antes, em vez de tirar tudo de todo mundo. */
      Acoes: r.acoes == null ? undefined : lista(r.acoes),
      /* O ARRANJO DA TELA. Objeto, e vazio quando a coluna ainda nao existe. */
      Preferencias: (r.preferencias && typeof r.preferencias === 'object' &&
                     !Array.isArray(r.preferencias)) ? r.preferencias : {},
      /* `viu_boas_vindas` E O NOME DE NASCENCA da coluna: ela veio com a tela de
         boas-vindas, que saiu. Quem ela marca hoje e o TUTORIAL. A coluna fica como
         esta — migracao aqui e so por acrescimo, e renomear coluna e apagar e
         recriar dado —, e a traducao para o nome verdadeiro mora aqui, que e o
         lugar dela. */
      ViuTutorial: r.viu_boas_vindas === true,
      UsuariosVistos: Array.isArray(r.usuarios_vistos) ? r.usuarios_vistos : [],
      /* AS DUAS BASES, LADO A LADO. `teste` e o nome de nascenca da coluna que diz
         "esta na Base Teste"; `base_producao` veio depois, para a pessoa poder estar
         nas duas. Ficaram com nomes desirmanados no banco de proposito: renomear
         coluna e apagar e recriar dado, e aqui so se acrescenta. */
      Teste: r.teste === true,
      BaseProducao: r.base_producao === true,
      BaseDeclaracao: r.base_declaracao === true,
      BaseTesteDeclaracao: r.base_teste_declaracao === true,
      /* O ENDEREÇO da foto, não a imagem: o byte mora no balde, e esta tabela é lida
         inteira a cada visita ao painel. */
      Foto: r.foto || '',
      Saidas: lista(r.saidas), Destinos: lista(r.destinos),
      Retornos: lista(r.retornos),
      TiposCaixa: lista(r.tipos_caixa), Motoristas: lista(r.motoristas),
      Veiculos: lista(r.veiculos), Fornecedores: lista(r.fornecedores),
      Operacoes: lista(r.operacoes), Abas: lista(r.abas),
      Ajustes: lista(r.ajustes), Unidades: lista(r.unidades),
      AlterarEm: Array.isArray(r.alterar_em) ? lista(r.alterar_em) : undefined
    };
  },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Nome !== undefined) r.nome = o.Nome;
    if (o.Perfil !== undefined) r.perfil = String(o.Perfil);   // a grafia é escolha de quem cadastra
    if (o.PIN !== undefined) r.pin = String(o.PIN);
    if (o.Telefone !== undefined) r.telefone = o.Telefone || '';
    if (o.LocalPadrao !== undefined) r.local_padrao = nulo(o.LocalPadrao);
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    if (o.Email !== undefined) r.email = nulo(String(o.Email).trim().toLowerCase());
    if (o.Usuario !== undefined) r.usuario = nulo(String(o.Usuario).trim().toLowerCase());
    if (o.SenhaHash !== undefined) r.senha_hash = nulo(o.SenhaHash);
    if (o.PinProvisorio !== undefined) r.pin_provisorio = bool(o.PinProvisorio);
    if (o.SenhaProvisoria !== undefined) r.senha_provisoria = bool(o.SenhaProvisoria);
    if (o.CredencialEm !== undefined) r.credencial_em = o.CredencialEm || null;
    if (o.AcessoPainel !== undefined) r.acesso_painel = bool(o.AcessoPainel);
    if (o.SoProprios !== undefined) r.so_proprios = bool(o.SoProprios);
    if (o.VerLancamentos !== undefined) r.ver_lancamentos = bool(o.VerLancamentos);
    if (o.PodeCorrigir !== undefined) r.pode_corrigir = bool(o.PodeCorrigir);
    if (o.PodeCancelar !== undefined) r.pode_cancelar = bool(o.PodeCancelar);
    if (o.Acoes !== undefined) r.acoes = lista(o.Acoes);
    if (o.Preferencias !== undefined) r.preferencias = o.Preferencias || {};
    if (o.ViuTutorial !== undefined) r.viu_boas_vindas = bool(o.ViuTutorial);
    if (o.UsuariosVistos !== undefined) r.usuarios_vistos = o.UsuariosVistos || [];
    if (o.Teste !== undefined) r.teste = bool(o.Teste);
    if (o.BaseProducao !== undefined) r.base_producao = bool(o.BaseProducao);
    if (o.BaseDeclaracao !== undefined) r.base_declaracao = bool(o.BaseDeclaracao);
    if (o.BaseTesteDeclaracao !== undefined)
      r.base_teste_declaracao = bool(o.BaseTesteDeclaracao);
    /* `nulo('')` limpa a coluna: tirar a foto é gravar vazio, e vazio aqui tem de virar
       nulo — a tela pergunta "tem foto?" e uma string vazia responderia que sim. */
    if (o.Foto !== undefined) r.foto = nulo(o.Foto);
    if (o.Saidas !== undefined) r.saidas = lista(o.Saidas);
    if (o.TiposCaixa !== undefined) r.tipos_caixa = lista(o.TiposCaixa);
    if (o.Motoristas !== undefined) r.motoristas = lista(o.Motoristas);
    if (o.Veiculos !== undefined) r.veiculos = lista(o.Veiculos);
    if (o.Fornecedores !== undefined) r.fornecedores = lista(o.Fornecedores);
    if (o.Operacoes !== undefined) r.operacoes = lista(o.Operacoes);
    if (o.Abas !== undefined) r.abas = lista(o.Abas);
    if (o.Ajustes !== undefined) r.ajustes = lista(o.Ajustes);
    if (o.Unidades !== undefined) r.unidades = lista(o.Unidades);
    if (o.AlterarEm !== undefined) r.alterar_em = lista(o.AlterarEm);
    if (o.Destinos !== undefined) r.destinos = lista(o.Destinos);
    if (o.Retornos !== undefined) r.retornos = lista(o.Retornos);
    return r;
  }
};

var LOCAL_PADRAO = {
  de: function (r) { return { ID: r.id, Nome: r.nome, Ativo: r.ativo !== false }; },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Nome !== undefined) r.nome = String(o.Nome).trim();
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    return r;
  }
};

var MOTORISTA = {
  de: function (r) {
    return {
      ID: r.id, Nome: r.nome, Apelido: r.apelido || '', Telefone: r.telefone || '', CPF: r.cpf || '',
      CNH: r.cnh || '', CNHCategoria: r.cnh_categoria || '', CNHValidade: r.cnh_validade || '',
      Placa: r.placa || '', Obs: r.obs || '', Empresa: r.empresa || '', Tipo: r.tipo || '',
      Ativo: r.ativo !== false,
      Rotas: lista(r.rotas),
      Unidades: lista(r.unidades),
      /* UM OBJETO {rotaId: sentido}, e nao uma lista paralela: vazio quer dizer AMBAS,
         que e' o que o sistema fazia antes desta coluna existir. */
      RotasSentido: (r.rotas_sentido && typeof r.rotas_sentido === 'object')
        ? r.rotas_sentido : {}
    };
  },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Nome !== undefined) r.nome = String(o.Nome).trim();
    if (o.Apelido !== undefined) r.apelido = nulo(String(o.Apelido || '').trim());
    if (o.Telefone !== undefined) r.telefone = o.Telefone || '';
    if (o.CPF !== undefined) r.cpf = o.CPF || '';
    if (o.CNH !== undefined) r.cnh = o.CNH || '';
    if (o.CNHCategoria !== undefined) r.cnh_categoria = String(o.CNHCategoria || '').toUpperCase();
    if (o.CNHValidade !== undefined) r.cnh_validade = nulo(o.CNHValidade);
    if (o.Placa !== undefined) r.placa = String(o.Placa || '').trim().toUpperCase();
    if (o.Obs !== undefined) r.obs = o.Obs || '';
    if (o.Empresa !== undefined) r.empresa = String(o.Empresa || '').trim();
    if (o.Tipo !== undefined) r.tipo = String(o.Tipo || '').trim();
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    if (o.Rotas !== undefined) r.rotas = lista(o.Rotas);
    if (o.Unidades !== undefined) r.unidades = lista(o.Unidades);
    if (o.RotasSentido !== undefined) {
      r.rotas_sentido = (o.RotasSentido && typeof o.RotasSentido === 'object')
        ? o.RotasSentido : {};
    }
    return r;
  }
};

/* O VEÍCULO. A placa sobe normalizada — sem hífen, sem espaço e em caixa alta — porque
   é assim que o índice único do banco compara: gravar "abc 1d23" ao lado de "ABC-1D23"
   criaria duas linhas para o mesmo carro, e o relatório dividiria a rota dele em duas.
   `MotoristaID` é o motorista HABITUAL, e só um padrão: a saída preenche com ele e
   deixa trocar. */
/* O CADASTRO MAIS SIMPLES DA CASA: nome e se esta em uso. Nada de telefone nem
   documento — a lista viaja na rota `dados`, que e publica, e documento pessoal nao
   sai por ela. O que a tela de lancamento precisa e so o nome. */
var FORNECEDOR = {
  de: function (r) {
    return { ID: r.id, Nome: r.nome || '', Apelido: r.apelido || '',
             Localidade: r.localidade || '', Placa: r.placa || '',
             Modelo: r.modelo || '', Tipo: r.tipo || '', Ativo: r.ativo !== false,
             Unidades: lista(r.unidades) };
  },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Nome !== undefined) r.nome = String(o.Nome || '').trim();
    if (o.Apelido !== undefined) r.apelido = String(o.Apelido || '').trim();
    if (o.Localidade !== undefined) r.localidade = String(o.Localidade || '').trim();
    if (o.Unidades !== undefined) r.unidades = lista(o.Unidades);
    /* A PLACA PELA MESMA LIMPEZA DA TABELA `veiculos`: sem hifen, sem espaco, em caixa
       alta. Duas grafias do mesmo carro fazem o relatorio por veiculo lista-lo duas
       vezes, com metade do total em cada — e o carro do fornecedor entra nos mesmos
       relatorios que o da casa. */
    if (o.Placa !== undefined) r.placa = placaLimpa(o.Placa);
    if (o.Modelo !== undefined) r.modelo = String(o.Modelo || '').trim();
    if (o.Tipo !== undefined) r.tipo = String(o.Tipo || '').trim();
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    return r;
  }
};

var VEICULO = {
  de: function (r) {
    return {
      ID: r.id, Placa: r.placa || '', Modelo: r.modelo || '', Tipo: r.tipo || '',
      MotoristaID: r.motorista_id || '', Obs: r.obs || '', Ativo: r.ativo !== false,
      Unidades: lista(r.unidades)
    };
  },
  para: function (o) {
    var r = {};
    if (o.ID !== undefined) r.id = o.ID;
    if (o.Placa !== undefined) r.placa = placaLimpa(o.Placa);
    if (o.Modelo !== undefined) r.modelo = String(o.Modelo || '').trim();
    if (o.Tipo !== undefined) r.tipo = String(o.Tipo || '').trim();
    if (o.MotoristaID !== undefined) r.motorista_id = nulo(o.MotoristaID);
    if (o.Unidades !== undefined) r.unidades = lista(o.Unidades);
    if (o.Obs !== undefined) r.obs = o.Obs || '';
    if (o.Ativo !== undefined) r.ativo = bool(o.Ativo);
    return r;
  }
};

/* UMA FORMA SÓ para a placa, e é esta. O índice único do banco compara
   `upper(replace(replace(placa,'-',''),' ',''))`; se a gravação usasse outra regra, o
   banco aceitaria duas linhas que a tela mostra como iguais. */
function placaLimpa(v) {
  return String(v || '').replace(/[-\s]/g, '').trim().toUpperCase();
}

var MOV = {
  de: function (r) {
    return {
      ID: r.id, ClientKey: r.client_key, Registro: r.registro || '',
      DataHora: r.data_hora ? new Date(r.data_hora) : new Date(),
      DataRef: r.data_ref ? new Date(r.data_ref + 'T00:00:00') : new Date(),
      Tipo: String(r.tipo || '').toUpperCase(),
      OrigemID: r.origem_id, DestinoID: r.destino_id, TipoCaixaID: r.tipo_caixa_id,
      Qtd: Number(r.qtd), QtdConferida: r.qtd_conferida === null ? null : Number(r.qtd_conferida),
      Status: String(r.status || '').toUpperCase(),
      Romaneio: r.romaneio || '', UsuarioID: r.usuario_id, Perfil: r.perfil, Obs: r.obs || '',
      AssinaturaURL: r.assinatura_url, FotoURL: r.foto_url,
      ConferidoEm: r.conferido_em, ConferidoPor: r.conferido_por,
      /* A MARCA DA CHEGADA, e nao a do lancamento: `conferido_por` nasce apontando para
         quem LANCOU, e estas duas nascem nulas — nulo quer dizer que a casa que recebeu
         ainda nao contou. */
      ChegadaConferidaEm: r.chegada_conferida_em,
      ChegadaConferidaPor: r.chegada_conferida_por,
      /* A contagem que não bateu e espera (ou já teve) a decisão da Matriz. */
      QtdContada: (r.qtd_contada === null || r.qtd_contada === undefined) ? null : Number(r.qtd_contada),
      Diferenca: r.diferenca || '', DiferencaObs: r.diferenca_obs || '',
      DiferencaDecididaEm: r.diferenca_decidida_em, DiferencaDecididaPor: r.diferenca_decidida_por,
      DiferencaDecisaoObs: r.diferenca_decisao_obs || '',
      Cancelado: r.cancelado === true, MotivoCancel: r.motivo_cancel,
      /* DOIS NOMES, e a divisao nao e arbitraria: `Motorista` e o que se mostra
         curto — ja era isso nas 24 linhas gravadas antes desta coluna existir —, e
         `MotoristaNome` e o completo. Os dois sao COPIA do cadastro no momento do
         lancamento, pela mesma razao da placa: renomear alguem no cadastro nao pode
         reescrever o que um romaneio de agosto diz. */
      Motorista: r.motorista || '', MotoristaNome: r.motorista_nome || '',
      Veiculo: r.veiculo || '',
      /* COPIA do cadastro no instante do lancamento, como o motorista e a placa:
         renomear um fornecedor nao reescreve o que um romaneio de agosto diz. */
      Fornecedor: r.fornecedor || '',
      /* POR QUE o ajuste existe: '' = ajuste comum; 'COMPRA' = caixa comprada. */
      Motivo: r.motivo || '',
      Rota: r.rota || '', Teste: r.teste === true,
      Declaracao: r.declaracao === true,
      /* Date, e não o texto cru: `iso()` só sabe formatar Date, e devolve string vazia
         para qualquer outra coisa — sem estourar. A coluna "Excluído em" da lixeira
         nascia em branco por causa disto, com tudo o mais funcionando. */
      ExcluidoEm: r.excluido_em ? new Date(r.excluido_em) : null,
      ExcluidoPor: r.excluido_por || '',
      Historico: Array.isArray(r.historico) ? r.historico : []
    };
  },
  para: function (o) {
    var r = {};
    function pos(chave, campo, transforma) {
      if (o[chave] === undefined) return;
      r[campo] = transforma ? transforma(o[chave]) : o[chave];
    }
    pos('ID', 'id');
    pos('ClientKey', 'client_key');
    pos('Registro', 'registro');
    pos('DataHora', 'data_hora', function (d) { return d instanceof Date ? d.toISOString() : d; });
    pos('DataRef', 'data_ref', function (d) {
      if (!(d instanceof Date)) return String(d).slice(0, 10);
      function z(n) { return (n < 10 ? '0' : '') + n; }
      return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate());
    });
    pos('Tipo', 'tipo');
    pos('OrigemID', 'origem_id', nulo);
    pos('DestinoID', 'destino_id', nulo);
    pos('TipoCaixaID', 'tipo_caixa_id');
    pos('Qtd', 'qtd', Number);
    pos('QtdConferida', 'qtd_conferida', function (v) { return (v === '' || v === null) ? null : Number(v); });
    pos('Status', 'status');
    pos('Romaneio', 'romaneio');
    pos('UsuarioID', 'usuario_id', nulo);
    pos('Perfil', 'perfil', nulo);
    pos('Obs', 'obs');
    pos('Motorista', 'motorista', nulo);
    pos('MotoristaNome', 'motorista_nome', nulo);
    /* A PLACA COMO TEXTO, pela mesma razão do motorista: o histórico não muda
       quando o cadastro muda. Repintar um carro não reescreve o que já saiu. */
    pos('Veiculo', 'veiculo', nulo);
    pos('Fornecedor', 'fornecedor', nulo);
    /* SÓ VAI QUANDO HÁ MOTIVO. Mandando `motivo: null` em toda linha, um banco em que a
       migração da coluna ainda não rodou recusaria TODO lançamento — inclusive a saída do
       galpão, que nada tem com compra. Assim só a compra depende da coluna nova. */
    if (o.Motivo) r.motivo = String(o.Motivo);
    pos('Teste', 'teste', bool);
    pos('Declaracao', 'declaracao', bool);
    pos('Rota', 'rota', nulo);
    pos('AssinaturaURL', 'assinatura_url', nulo);
    pos('FotoURL', 'foto_url', nulo);
    pos('ConferidoEm', 'conferido_em', function (d) { return d instanceof Date ? d.toISOString() : nulo(d); });
    pos('ConferidoPor', 'conferido_por', nulo);
    pos('ChegadaConferidaEm', 'chegada_conferida_em', function (d) {
      return d instanceof Date ? d.toISOString() : nulo(d);
    });
    pos('ChegadaConferidaPor', 'chegada_conferida_por', nulo);
    pos('QtdContada', 'qtd_contada', Number);
    pos('Diferenca', 'diferenca', nulo);
    pos('DiferencaObs', 'diferenca_obs', nulo);
    pos('DiferencaDecididaEm', 'diferenca_decidida_em', function (d) {
      return d instanceof Date ? d.toISOString() : nulo(d);
    });
    pos('DiferencaDecididaPor', 'diferenca_decidida_por', nulo);
    pos('DiferencaDecisaoObs', 'diferenca_decisao_obs', nulo);
    pos('Cancelado', 'cancelado', function (v) { return v === true; });
    pos('MotivoCancel', 'motivo_cancel', nulo);
    /* `nulo` e não `undefined`: restaurar PRECISA escrever null na coluna, e um campo que
       some do patch deixaria a linha na lixeira sem ninguém ver. */
    pos('ExcluidoEm', 'excluido_em', function (d) {
      if (d === null || d === '') return null;
      return d instanceof Date ? d.toISOString() : d;
    });
    pos('ExcluidoPor', 'excluido_por', function (v) { return (v === null || v === '') ? null : v; });
    pos('Historico', 'historico');
    return r;
  }
};

/* A linha de falta (e o desfecho dela) cai junto com a carga de origem cancelada ou excluída:
   sem isto, cancelar a carga deixaria a falta cobrando caixa que não existe. A lista vem por
   id, e a linha filha é sempre mais nova que a mãe. */
function amarrarApuracao(movs) {
  var porId = {};
  movs.forEach(function (m) {
    porId[String(m.ID)] = m;
    var v = /^(?:falta|apurado):(.+)$/.exec(String(m.ClientKey || ''));
    var mae = v && porId[v[1]];
    if (mae && (mae.Cancelado || mae.ExcluidoEm)) m.Cancelado = true;
  });
  return movs;
}

/** Carrega tudo de uma vez — é o mesmo que o Apps Script fazia, e mantém a lógica igual. */
async function carregarTudo() {
  var partes = await Promise.all([
    selectAll('locais', 'id'),
    selectAll('tipos_caixa', 'id'),
    selectAll('usuarios', 'id'),
    selectAll('movimentos', 'id'),
    selectAll('config', 'chave'),
    selectAll('motoristas', 'nome'),
    selectAll('locais_padrao', 'nome'),
    selectAll('pedidos_senha', 'criado_em.desc'),
    selectAll('veiculos', 'placa'),
    selectAll('fornecedores', 'nome')
  ]);
  var config = {};
  (partes[4] || []).forEach(function (r) { config[r.chave] = r.valor; });
  return {
    locais: (partes[0] || []).map(LOCAL.de),
    tipos: (partes[1] || []).map(TIPO.de),
    usuarios: (partes[2] || []).map(USUARIO.de),
    movimentos: amarrarApuracao((partes[3] || []).map(MOV.de)),
    motoristas: (partes[5] || []).map(MOTORISTA.de),
    locaisPadrao: (partes[6] || []).map(LOCAL_PADRAO.de),
    pedidosSenha: (partes[7] || []).filter(function (r) { return r.atendido !== true; }),
    veiculos: (partes[8] || []).map(VEICULO.de),
    fornecedores: (partes[9] || []).map(FORNECEDOR.de),
    config: config
  };
}

module.exports = {
  configurado: configurado,
  selectAll: selectAll, selectPagina: selectPagina, maiorId: maiorId, PAGINA: PAGINA, insert: insert, update: update, remover: remover,
  removerVarios: removerVarios, atualizarVarios: atualizarVarios, salvarConfig: salvarConfig,
  rpc: rpc,
  subirArquivo: subirArquivo, carregarTudo: carregarTudo,
  LOCAL: LOCAL, TIPO: TIPO, USUARIO: USUARIO, MOV: MOV, MOTORISTA: MOTORISTA,
  VEICULO: VEICULO, FORNECEDOR: FORNECEDOR, placaLimpa: placaLimpa,
  LOCAL_PADRAO: LOCAL_PADRAO
};
