/**
 * Qdelícia Frutas — Controle de Caixas
 * Regras de negócio, sem nenhum acesso a banco.
 *
 * Tudo aqui é função pura sobre arrays de objetos: entra linha, sai resultado.
 * É o que permite rodar os 38 testes no Node sem Supabase, sem rede e sem chave.
 * O acesso ao Postgres mora em `_supabase.js`; o roteamento, em `index.js`.
 *
 * Formato interno das linhas (o adaptador converte de/para snake_case do Postgres):
 *   local     { ID, Tipo, Nome, Responsavel, Telefone, LimiteCaixas, DiasPrazo, Token, Ativo:bool, Obs,
 *               MotoristaId, RotaId }   Tipo: GALPAO | FILIAL | CLIENTE | ROTA
 *   tipoCaixa { ID, Nome, Ativo:bool, Kg:number|'' }
 *   usuario   { ID, Nome, Perfil, PIN, Telefone, LocalPadrao, Ativo:bool, Email, Usuario, SenhaHash }
 *   motorista { ID, Nome, Telefone, CPF, CNH, CNHCategoria, CNHValidade, Placa, Obs, Ativo:bool }
 *   movimento { ID, ClientKey, DataHora:Date, DataRef:Date, Tipo, OrigemID, DestinoID, TipoCaixaID,
 *               Qtd:number, QtdConferida:number|null, Status, Romaneio, UsuarioID, Perfil, Obs,
 *               AssinaturaURL, FotoURL, ConferidoEm, ConferidoPor, Cancelado:bool, MotivoCancel,
 *               Motorista, Rota, Historico:[] }
 */
'use strict';

var TIPOS_MOV = ['SAIDA', 'DEVOLUCAO', 'TRANSFERENCIA', 'PERDA', 'AJUSTE'];
/* GALPAO ficou como apelido antigo de CONFERENTE: a migração troca as linhas do banco,
   mas uma sessão guardada no celular pode continuar dizendo GALPAO por dias. */
var PERFIS = ['Admin', 'Gestor', 'Gerente', 'Conferente', 'Motorista', 'Promotor'];
/* Guardado em MAIÚSCULA porque a comparação é que precisa ser insensível a caixa, não o
   que se mostra na tela. Quem lê perfil escrito nunca compara direto: usa podeConferir(). */
var CONFEREM = ['ADMIN', 'CONFERENTE', 'GALPAO'];

/* ================= QUEM CONFERE A CHEGADA =================
 * A Entrada REESCREVE a quantidade de uma carga que ja existe: a contagem vira o numero do
 * estoque. Por isso nao vem junto com o Retorno, e tem marca propria no cadastro.
 *
 * ATE 23/12/2026 SAIA DO CARGO (Admin, Gerente, Conferente). O escritorio usa cargos fora
 * dessa lista ("Carga e Descarga") e a pessoa ficava travada: agora e' a marca ENTRADA nas
 * operacoes, concedida por pessoa. O ADMIN pode sempre. Quem transporta nao deveria
 * conferir; isso deixou de ser cobrado pelo sistema e passou a ser escolha de quem marca. */
function podeConferirChegada(u) {
  if (!u) return false;
  if (String(u.Perfil || '').trim().toUpperCase() === 'ADMIN') return true;
  return Array.isArray(u.Operacoes) && u.Operacoes.map(String).indexOf('ENTRADA') >= 0;
}

/**
 * Perfil escrito à mão vira MAIÚSCULA sem espaço sobrando — "Supervisor " e "supervisor"
 * precisam ser a mesma coisa, senão a lista de sugestões se enche de gráfias do mesmo cargo.
 */
/* Conectores ficam em minúscula: "Supervisor de Área" se lê como nome de cargo, e
   "Supervisor De Área" se lê como erro. */
var MIUDAS = ['de', 'da', 'do', 'das', 'dos', 'e'];
function normalizarPerfil(v) {
  var s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, 30);
  if (!s) return '';
  return s.split(' ').map(function (p, i) {
    var b = p.toLowerCase();
    if (i > 0 && MIUDAS.indexOf(b) >= 0) return b;
    return b.charAt(0).toUpperCase() + b.slice(1);
  }).join(' ');
}

/**
 * O que o formulário oferece: os perfis de fábrica mais os que alguém já escreveu. Um perfil
 * novo nasce **sem poder nenhum** — não cadastra e não confere, e a devolução dele espera
 * conferência. É de propósito: permissão por digitação seria permissão por engano de digitação.
 */
function perfisConhecidos(usuarios) {
  var vistos = {};
  PERFIS.forEach(function (p) { vistos[p] = true; });
  (usuarios || []).forEach(function (u) {
    var p = normalizarPerfil(u.Perfil);
    if (p) vistos[p] = true;
  });
  return Object.keys(vistos).sort(function (a, b) {
    // Os de fábrica primeiro, na ordem em que foram pensados; os escritos depois, em ordem.
    var ia = PERFIS.indexOf(a), ib = PERFIS.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b, 'pt-BR');
  });
}

/* O movimento leva caixa embora ou traz caixa de volta?
   SAIDA e TRANSFERENCIA levam; DEVOLUCAO traz. PERDA e AJUSTE nao sao nem um nem outro —
   nao ha viagem, ha correcao de saldo — e por isso devolvem ''. Quem filtra por sentido
   nao os quer em lado nenhum, e somar uma perda como "saida" inflaria o que se cobra.

   Mora aqui, e nao repetida em cada quem-pergunta, porque a tela de Movimentos e os
   paineis precisam responder isso do MESMO jeito: se o filtro chamasse de entrada algo
   que o painel nao conta como retorno, os dois numeros brigariam sem ninguem saber por que. */
function sentidoDoMovimento(tipo) {
  if (tipo === 'SAIDA' || tipo === 'TRANSFERENCIA') return 'SAIDA';
  if (tipo === 'DEVOLUCAO') return 'ENTRADA';
  return '';
}

/* Mapa {tipo: quantidade} vira lista ordenada por nome.
   Ordenada aqui, e nao na tela, por dois motivos: a tela nao ordena de novo, e as colunas
   de SAIDA e RETORNO saem sempre na mesma ordem — que e o que deixa comparar uma com a
   outra de relance. Era codigo igual em dois lugares; duas copias da mesma regra so
   servem para uma delas mudar sozinha um dia. */
function detalharTipos(porTipo) {
  return Object.keys(porTipo || {}).sort(function (a, b) {
    return a.localeCompare(b, 'pt-BR');
  }).map(function (k) { return { caixa: k, qtd: porTipo[k] }; });
}

/* As operacoes que o app de campo oferece. Uma lista so, no servidor, porque tres
   lugares precisam concordar sobre elas: o formulario do cadastro, as abas do celular e
   a recusa na gravacao. Duas copias disso divergiriam no primeiro nome novo. */
var OPERACOES = [
  { ID: 'SAIDA', Nome: 'Saída', Tipos: ['SAIDA', 'TRANSFERENCIA'] },
  { ID: 'RETORNO', Nome: 'Retorno', Tipos: ['DEVOLUCAO'] },
  /* Sem tipos: e' um item do app que grava uma Saida, e por isso precisa dela tambem. */
  { ID: 'DEVOLVER', Nome: 'Devolver à Matriz (precisa de Saída)', Tipos: [] },
  /* Sem tipos: nao lanca carga, so' confere a que chegou. */
  { ID: 'ENTRADA', Nome: 'Entrada (conferir a chegada)', Tipos: [] },
  /* Sem tipos: e' um botao de Lancamentos. */
  { ID: 'DUPLICADOS', Nome: 'Revisar duplicados (lançamentos repetidos)', Tipos: [] },
  /* Sem tipos: e' um campo da Saida e do Retorno, nao um lancamento. */
  { ID: 'FORN_FILIAL', Nome: 'Fornecedor Filial (informar de quem é a carga)', Tipos: [] }
];

/* As abas do painel do escritorio. Como em OPERACOES, a lista mora num lugar so: o
   formulario do cadastro e a tela que esconde as abas precisam concordar sobre ela, e
   duas copias divergiriam no primeiro nome novo.

   Ajustes e Cadastros so aparecem para o admin, independente desta lista — quem confere a
   chegada e quem gera a divergencia, e dar a ele o ajuste de saldo seria deixa-lo apagar
   o proprio erro. */
var ABAS = [
  { ID: 'pgRetornos',   Nome: 'Painel de Ativos' },
  /* AS DUAS LEITURAS POR UNIDADE (30/11/2026, a pedido), logo abaixo do Painel de
     Ativos: a Vitrine mostra os numeros da Matriz e de cada filial; a Decisao, o que pede
     acao. Nao sao `sensivel`: so leem. Como toda aba nova, nascem NEGADAS para quem tem
     lista — a migracao `2026-11-30-abas-vitrine-decisao` marcou os administradores. */
  { ID: 'pgVitrine',    Nome: 'Painel Vitrine' },
  { ID: 'pgDecisao',    Nome: 'Painel Decisão' },
  { ID: 'pgPainel',     Nome: 'Painel' },
  { ID: 'pgExtrato',    Nome: 'Extratos' },
  /* `sensivel` nao quer mais dizer "so admin" — o administrador pode conceder estas
     duas a quem quiser. Quer dizer "so por marca EXPLICITA": elas ficam fora do "nada
     marcado = todas".

     Sao as duas que mexem em quem pode o que (Cadastros) e no saldo (Ajustes). No
     padrao, o proximo usuario criado com acesso ao painel e sem nenhuma marca ganharia o
     cadastro de usuarios de brinde — e dali se tornaria administrador sozinho.
     Concedida a dedo e escolha; concedida por omissao e acidente. */
  /* "AJUSTES" NAO DIZIA O QUE ERA. Esta pagina lanca ajuste de saldo e baixa de perda —
     ela MEXE NO ESTOQUE. O nome generico a fazia parecer configuracao do sistema, e foi
     ao lado das configuracoes que ela morava no menu. */
  { ID: 'pgLancar',     Nome: 'Ajuste Estoque', sensivel: true },
  { ID: 'pgMovimentos', Nome: 'Movimentos' },
  /* Preferencia de quem olha, e nao dado da operacao: escolher colunas nao muda saldo
     nenhum. Por isso nao e `sensivel` — quem ve uma tabela pode arrumar a propria. */
  { ID: 'pgColunas',    Nome: 'Colunas' },
  /* A APARENCIA vale para a empresa inteira, e por isso quem troca e o administrador.
     Nao ganha marca nenhuma no catalogo, pela MESMA razao do Colunas: `sensivel` diria
     "so por marca explicita", e nao e disso que se trata. Quem esconde o botao e o
     PERFIL, no desenho do menu, junto do Colunas.

     NAO VOLTAR COM `soAdmin`. Ele ja existiu aqui e saiu a pedido: o administrador
     concede qualquer aba a quem quiser, e uma trava por perfil no catalogo tirava isso
     dele. Ha uma assercao no `teste_api.js` escrita para segurar essa volta. */
  { ID: 'pgAparencia',  Nome: 'Aparência' },
  /* O VIDEO. Sem dado nenhum para ver: e a demonstracao de como se lanca, a mesma
     que o app de campo abre no primeiro acesso. Entra no catalogo como qualquer
     outra — o menu so mostra o que ESTE catalogo conhece, e o botao dela ficou
     escondido no ar por nao estar aqui. */
  /* A TELA QUE EXPLICA O SISTEMA a quem esta dentro dele. Como as duas abaixo, nao
     mostra dado de operacao: mostra quem entrou e o que essa pessoa pode abrir. */
  { ID: 'pgInstrucoes', Nome: 'Instruções' },
  { ID: 'pgVideo',      Nome: 'Vídeo Tutorial' },
  /* OS DOIS TUTORIAIS SEPARADOS, um por gesto: saida e retorno sao coisas diferentes,
     e quem vai fazer uma delas agora nao quer esperar a outra terminar. O tutorial
     completo continua existindo para quem quer os dois seguidos. */
  { ID: 'pgTutorialSaida',   Nome: 'Tutorial de Saída' },
  { ID: 'pgTutorialRetorno', Nome: 'Tutorial de Retorno' },
  /* OS LANCAMENTOS DO MOTORISTA. Aba propria, e nao um filtro de Movimentos, por uma
     razao que nao e de arrumacao: a contagem do conferente tem de ser CEGA. Se ele
     puder ler o que o motorista declarou antes de contar, ele copia o numero — e a
     comparacao entre os dois passa a nao comparar nada.
     Por isso esta aba faz mais do que abrir uma tela: e ela que decide quem RECEBE
     declaracao, em qualquer rota. Ver `veDeclaracao`. */
  /* O ID NAO MUDA COM O NOME. Ele esta gravado na marca de abas de quem ja recebeu esta
     tela; trocado, todo mundo perderia o acesso a ela no mesmo instante, e ninguem
     ligaria uma coisa a outra. O nome e o que aparece; o id e o que vale. */
  { ID: 'pgLancamentosMotorista', Nome: 'Motorista/Conferente' },
  /* A MESMA LISTA, COM MENOS COLUNAS. Movimentos Motoristas existe para COMPARAR duas
     contas — o que o motorista declarou e o que o conferente contou —, e por isso leva a
     diferenca entre elas. Esta responde outra pergunta, mais curta: quanto ele declarou,
     e se ja' conferiram. Sao as duas unicas colunas de numero e de estado.
     ABA PROPRIA, e nao um filtro da outra: quem abre esta nao quer a conta de
     divergencia na tela, e uma coluna escondida continua sendo uma coluna que se pode
     reabrir sem querer — e a contagem cega nao sobrevive a um "sem querer". */
  { ID: 'pgLancamentoMotorista', Nome: 'Lançamento Motorista' },
  /* O MANUAL, pela mesma razao do video: texto que explica o sistema, sem dado nenhum
     dentro. As tres passam pela marca como qualquer outra: houve tempo em que chegavam
     a todo mundo que entrasse, e um motorista com uma aba marcada via quatro. */
  { ID: 'pgManual',     Nome: 'Manual de Uso' },
  { ID: 'pgCadastros',  Nome: 'Cadastros', sensivel: true }
];

/* ==================================================================================
 * A CONVENÇÃO DAS LISTAS DE PERMISSÃO, num lugar só.
 *
 * **Nada marcado = nada liberado.** Marcar é conceder.
 *
 * Era o contrário: lista vazia queria dizer TODOS. A razão era boa — errar para o lado
 * de mostrar se corrige no cadastro, errar para o lado de trancar só se resolve com o
 * admin por perto — mas ela surpreendia justamente quem cadastra. O administrador
 * desmarcava tudo, esperava que a pessoa não visse nada, e ela continuava vendo cinco
 * páginas. Um formulário cuja marcação não faz o que aparenta é pior do que um
 * formulário rígido.
 *
 * O PREÇO, dito em voz alta: item novo nasce NEGADO. Um galpão, um motorista, um tipo de
 * caixa ou um usuário criado amanhã não aparece para ninguém até ser marcado, pessoa por
 * pessoa. É assim que funciona toda lista de permissão explícita, e é exatamente o que a
 * convenção antiga existia para evitar. Os formulários de cadastro avisam isso na hora
 * de criar, para não ser descoberto em silêncio.
 *
 * A migração `2026-09-22-marcar-o-que-ja-valia` gravou em cada usuário o que ele já
 * enxergava, então ninguém perdeu nada na virada.
 *
 * Virar a chave de volta é mudar esta constante — e é de propósito que ela seja UMA.
 * Espalhada por oito funções, metade delas discordaria na primeira mudança.
 * ================================================================================== */
var VAZIA_LIBERA = false;

/** Se `id` está liberado por `lista`. */
function podeItem(lista, id) {
  var l = Array.isArray(lista) ? lista : [];
  if (!l.length) return VAZIA_LIBERA;
  return l.map(String).indexOf(String(id)) >= 0;
}

/** Os itens de `itens` que `lista` libera. Cada item precisa ter `ID`. */
function peneirarPor(lista, itens) {
  var l = Array.isArray(lista) ? lista : [];
  var todos = Array.isArray(itens) ? itens : [];
  if (!l.length) return VAZIA_LIBERA ? todos : [];
  var querido = {};
  l.forEach(function (x) { querido[String(x)] = true; });
  return todos.filter(function (i) { return querido[String(i.ID)]; });
}

function podeAba(u, id) {
  return podeItem(u && u.Abas, id);
}

/* De que operacao este lancamento e. AJUSTE e PERDA devolvem '' de proposito: nascem no
   escritorio, na aba Ajustes, e nao no celular — governa-las por esta lista trancaria o
   administrador fora do proprio ajuste. */
function operacaoDoTipo(tipo) {
  var achou = '';
  OPERACOES.forEach(function (o) {
    if (o.Tipos.indexOf(String(tipo || '').toUpperCase()) >= 0) achou = o.ID;
  });
  return achou;
}

/* AJUSTE e PERDA devolvem `op` vazio em `operacaoDoTipo()`, e por isso passam direto:
   elas nascem no escritorio e quem manda nelas e a lista de locais. */
function podeOperacao(u, op) {
  if (!op) return true;
  return podeItem(u && u.Operacoes, op);
}

/**
 * Em QUAL local este lançamento mexe no saldo.
 *
 * AJUSTE mexe no destino — é o local que ganha (ou perde) as caixas. PERDA mexe na
 * origem — é quem as perdeu. Os outros tipos devolvem '' porque não são lançados na aba
 * Ajustes: eles nascem no campo e já são governados por `Saidas`/`Destinos`.
 *
 * A pergunta "qual local" mora AQUI, e não espalhada entre a tela e o roteador: espalhada,
 * a tela filtraria por um campo e a gravação cobraria outro, e a restrição passaria a
 * valer só na metade que alguém lembrasse.
 */
function localDoAjuste(tipo, p) {
  var t = String(tipo || '').toUpperCase();
  if (t === 'AJUSTE') return String((p && p.destinoId) || '');
  if (t === 'PERDA') return String((p && p.origemId) || '');
  return '';
}

/**
 * Se esta pessoa pode ajustar o saldo DESTE local.
 *
 * Vazia quer dizer NENHUM — a convenção do projeto, marcar é conceder.
 *
 * A aba Ajustes era tudo-ou-nada: quem a tinha mexia no saldo de qualquer galpão, filial,
 * cliente ou rota. Ter a aba passa a ser a porta; esta lista é o quarto.
 */
function podeAjustarEm(u, localId) {
  /* Sem local nao ha o que cobrar: quem recusa e a validacao do campo, com a mensagem
     que ajuda a corrigir. */
  if (!localId) return true;
  return podeItem(u && u.Ajustes, localId);
}

/** Quem confere devolução no galpão. */
function podeConferir(perfil) {
  return CONFEREM.indexOf(String(perfil || '').toUpperCase()) >= 0;
}
// A rota é o caminhão em circulação: guarda caixa como qualquer outro local, e é isso que
// impede o que subiu no caminhão e não foi entregue de sumir na conta do cliente.
var TIPOS_LOCAL = ['GALPAO', 'FILIAL', 'CLIENTE', 'ROTA', 'FORNECEDOR'];

/**
 * A CASA E NOSSA: galpao e filial.
 *
 * Caixa parada numa casa nossa e ESTOQUE; caixa parada num cliente ou num caminhao e
 * divida de alguem. A filial estava do lado errado dessa linha — somada com os clientes
 * em "caixas em poder de terceiros" —, e por isso o estoque dela nunca aparecia no total
 * e ela entrava no aging como se houvesse alguem a cobrar. Cobrar a filial e cobrar de
 * casa.
 *
 * A MESMA DUPLA QUE O PAINEL JA USA (`ehTipoDeUnidade`, em admin.html), e e por isso que
 * ela mora numa funcao: escrita solta nos dois lugares, o dia em que entrasse um terceiro
 * tipo de casa ela entraria num e ficaria faltando no outro — e aí uma tela conta como
 * estoque o que a outra cobra como divida.
 */
function ehCasaNossa(tipo) {
  var t = String(tipo == null ? '' : tipo).toUpperCase();
  return t === 'GALPAO' || t === 'FILIAL';
}

/**
 * Nome que a equipe lê nas listas: "Caixa Banana · 20 kg".
 * O peso entra no rótulo porque é o que separa duas caixas de mesmo nome no seletor,
 * na hora da conferência, quando a contagem precisa ser exata.
 */
/**
 * Só o necessário para o celular montar a lista de escolha. CPF, CNH e telefone ficam
 * de fora: a rota `dados` é pública, e documento de motorista não tem por que trafegar
 * para quem só abriu o endereço do app.
 */
/* OS VEÍCULOS QUE O APP DE CAMPO PODE VER. Sai a placa, o modelo e o motorista
   habitual — é ele que a saída usa para preencher o campo sozinha. `Obs` fica de fora:
   é anotação de oficina, não interessa a quem lança.

   Só os ATIVOS: carro vendido ou parado não some do cadastro, porque o histórico aponta
   para ele, mas não pode aparecer na lista de quem vai lançar hoje. */
function veiculosPublicos(veiculos) {
  return (veiculos || [])
    .filter(function (v) { return v.Ativo !== false; })
    .map(function (v) {
      return { ID: v.ID, Placa: v.Placa, Modelo: v.Modelo || '', Tipo: v.Tipo || '',
               MotoristaID: v.MotoristaID || '' };
    })
    .sort(function (a, b) {
      return pesoTeste(a.Placa) - pesoTeste(b.Placa) ||
             String(a.Placa).localeCompare(String(b.Placa), 'pt-BR');
    });
}

/**
 * COMO ESTA PESSOA E CHAMADA NA OPERACAO.
 *
 * O apelido e o nome de trabalho: no galpao ele e 'Isaque', e e assim que quem lanca o
 * procura numa lista de treze nomes. O nome completo e o do cadastro, da CNH e do
 * relatorio. Os dois existem e nenhum substitui o outro.
 *
 * ESCRITO AQUI, NUM LUGAR SO. A lista do app, a lista do painel, o que a linha grava e o
 * que o CSV exporta leem daqui — quatro copias de `Apelido || Nome` divergem no dia em
 * que alguem esquecer o `.trim()` numa delas, e ai a mesma pessoa aparece com dois nomes
 * em duas telas.
 *
 * SEM APELIDO E O NOME INTEIRO, e nao vazio: a maioria dos treze nao vai ter apelido
 * nenhum, e uma lista com linhas em branco e pior do que uma lista com nomes longos.
 */
function comoChamar(m) {
  var ap = String((m && m.Apelido) || '').trim();
  return ap || String((m && m.Nome) || '').trim();
}

/**
 * NOME E SOBRENOME, para onde o espaco e curto — a saudacao e o rodape do painel.
 *
 * O PRIMEIRO E O ULTIMO, e nao os dois primeiros: 'Jose Carlos da Silva Urbano' lido
 * pelos dois primeiros vira 'Jose Carlos', que e como ninguem o chama; pelo primeiro e o
 * ultimo vira 'Jose Urbano', que e como ele assina.
 * UM NOME SO CONTINUA SENDO ELE MESMO — a regra nao pode inventar sobrenome.
 */
function nomeESobrenome(nome) {
  var p = String(nome || '').trim().split(/\s+/).filter(function (x) { return x !== ''; });
  if (p.length < 2) return p[0] || '';
  return p[0] + ' ' + p[p.length - 1];
}

/* ================= EM QUE SENTIDO O MOTORISTA ATENDE ESTA ROTA =================
 *
 * `Rotas` diz QUAIS rotas. Esta funcao responde, para uma delas, se ele faz a saida, a
 * entrada ou as duas.
 *
 * AUSENTE QUER DIZER AMBAS, e e' por isso que ninguem perde nada: a rota marcada sempre
 * valeu para os dois sentidos, e quem nunca abrir este campo continua exatamente como
 * estava. So' quem escolher um sentido passa a ser filtrado por ele.
 *
 * SO' O TIPO FORNECEDOR tem sentido por rota, a pedido. Ele nasceu do carro que traz
 * fruta e leva vasilhame: os dois sentidos nao sao a mesma viagem. Para os outros
 * tipos, um sentido gravado por engano — numa troca de tipo, por exemplo — nao pode
 * passar a esconder o motorista de metade da operacao sem ninguem ter pedido.
 *
 * E' UMA FUNCAO PURA e mora aqui porque o app de campo e o painel perguntam a mesma
 * coisa. Escrita nos dois, a primeira correcao que so' um recebesse faria a lista do
 * celular discordar do cadastro que a gerou. */
var SENTIDOS_ROTA = ['ambas', 'saida', 'entrada'];

function sentidoDaRota(motorista, rotaId) {
  var m = motorista || {};
  if (String(m.Tipo || '').toUpperCase() !== 'FORNECEDOR') return 'ambas';
  var mapa = (m.RotasSentido && typeof m.RotasSentido === 'object') ? m.RotasSentido : {};
  var v = String(mapa[String(rotaId)] || '').toLowerCase();
  return SENTIDOS_ROTA.indexOf(v) > 0 ? v : 'ambas';
}

function atendeNoSentido(motorista, rotaId, sentido) {
  var s = String(sentido || '').toLowerCase();
  /* SEM SENTIDO PERGUNTADO, nao ha o que filtrar: e' o caso de quem so' quer saber se
     ele atende a rota, sem direcao — e responder "nao" ali esconderia o motorista de
     uma tela que nem pergunta isso. */
  if (s !== 'saida' && s !== 'entrada') return true;
  var dele = sentidoDaRota(motorista, rotaId);
  return dele === 'ambas' || dele === s;
}

function motoristasPublicos(motoristas) {
  return (motoristas || [])
    .filter(function (m) { return m.Ativo !== false; })
    // A rota atendida entra: não é dado pessoal, e é o que deixa o celular filtrar a lista
    // sem uma segunda chamada. CPF, CNH e telefone continuam de fora.
    .map(function (m) {
      /* O APELIDO VIAJA e o nome completo tambem: o celular mostra um e grava os
         dois. Apelido nao e dado pessoal — e como a pessoa e chamada no galpao. */
      /* O SENTIDO DE CADA ROTA VIAJA JUNTO, pelo mesmo motivo que a rota: e' o que
         deixa o celular montar a lista certa sem uma segunda chamada. Nao e' dado
         pessoal — e' escala de trabalho. */
      return { ID: m.ID, Nome: m.Nome, Apelido: m.Apelido || '', Tipo: m.Tipo || '',
               Rotas: Array.isArray(m.Rotas) ? m.Rotas : [],
               RotasSentido: (m.RotasSentido && typeof m.RotasSentido === 'object')
                 ? m.RotasSentido : {} };
    })
    .sort(function (a, b) {
      return pesoTeste(a.Nome) - pesoTeste(b.Nome) ||
             String(a.Nome).localeCompare(String(b.Nome), 'pt-BR');
    });
}

/**
 * Motoristas que atendem uma rota.
 *
 * Sem rota escolhida, todos. Com rota, quem estiver atribuído a ela **mais** quem não
 * tem rota nenhuma marcada — aqui lista vazia quer dizer "serve qualquer uma".
 *
 * ESTA LISTA NÃO SEGUIU A VIRADA de "nada marcado = nada liberado", e é de propósito.
 * Ela não é permissão de pessoa: mora no cadastro do MOTORISTA e responde "que rotas ele
 * atende", que é uma regra de casamento, não de acesso. Invertê-la faria um motorista sem
 * rota marcada sumir de todas as saídas — e a válvula logo abaixo (rota sem ninguém
 * atribuído devolve todos) passaria a brigar com ela em vez de socorrer.
 *
 * Se um dia ela virar também, o `VAZIA_LIBERA` não a alcança: ela tem regra própria, aqui.
 *
 * Se a rota escolhida não tiver ninguém atribuído, devolve todos: melhor oferecer a lista
 * inteira do que travar a saída porque faltou um cadastro.
 */
/** Volante roda qualquer rota; é o que a palavra quer dizer. */
function ehVolante(m) {
  return String((m && m.Tipo) || '').trim().toUpperCase() === 'VOLANTE';
}

function motoristasDaRota(motoristas, rotaId) {
  var todos = motoristas || [];
  if (!rotaId) return todos;
  var alvo = String(rotaId);
  var atribuidos = todos.filter(function (m) {
    var r = Array.isArray(m.Rotas) ? m.Rotas : [];
    return r.length && r.map(String).indexOf(alvo) >= 0;
  });
  // Volante entra sempre; e quem não tem rota marcada também, que é a regra antiga —
  // sem ela, os onze motoristas já cadastrados sumiriam no dia em que a coluna nasceu.
  var curinga = todos.filter(function (m) {
    return atribuidos.indexOf(m) < 0 &&
           (ehVolante(m) || !(Array.isArray(m.Rotas) && m.Rotas.length));
  });
  if (!atribuidos.length && !curinga.length) return todos;
  return atribuidos.concat(curinga);
}

/** CNH vencida é impedimento real de rodar — o painel marca, não bloqueia. */
function cnhVencida(m, hoje) {
  if (!m || !m.CNHValidade) return false;
  return data(m.CNHValidade) < (hoje || new Date());
}

function mapaTipos(tipos) {
  var m = {};
  (tipos || []).forEach(function (t) { m[String(t.ID)] = rotuloTipo(t); });
  return m;
}

function rotuloTipo(t) {
  if (!t) return '';
  var s = String(t.Nome || '');
  if (t.Kg !== '' && t.Kg !== null && t.Kg !== undefined && Number(t.Kg) > 0) {
    s += ' · ' + String(Number(t.Kg)).replace('.', ',') + ' kg';
  }
  return s;
}

/* ============================ datas ============================ */

function data(v) {
  if (v instanceof Date) return v;
  var s = String(v == null ? '' : v).trim();
  if (!s) return new Date();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    var p = s.slice(0, 10).split('-');
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    var q = s.split('/');
    return new Date(Number(q[2]), Number(q[1]) - 1, Number(q[0]));
  }
  var d = new Date(s);
  return isNaN(d.getTime()) ? new Date() : d;
}

function fimDoDia(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59); }
function iso(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  function z(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + '-' + z(d.getMonth() + 1) + '-' + z(d.getDate()) +
    'T' + z(d.getHours()) + ':' + z(d.getMinutes()) + ':' + z(d.getSeconds());
}
function soData(d) { return iso(d).slice(0, 10); }

/* ============================ utilidades ============================ */

function mapaNomes(lista) {
  var m = {};
  lista.forEach(function (x) { m[String(x.ID)] = x.Nome; });
  return m;
}
function nome(mapa, id) { return mapa[String(id)] || (id ? String(id) : ''); }

/**
 * Ativo chega booleano do Postgres, mas o formulário manda 'SIM'/'NAO'. Normaliza os dois.
 * O navegador tem a sua cópia em app.js — este arquivo não importa nada, de propósito.
 */
function ativo(v) {
  if (v === false || v === 0) return false;
  var s = String(v === undefined || v === null ? '' : v).trim().toUpperCase();
  return !(s === 'NAO' || s === 'NÃO' || s === 'FALSE' || s === 'N' || s === '0');
}

/** Movimentos que valem: cancelado não conta para nada, e o que está na lixeira também não.
 *
 * ESTA É A ÚNICA PENEIRA. Saldo, painel, extrato, ciclo da carga e a lista de Movimentos
 * passam todos por aqui — foi por isso que a exclusão pôde virar marca em vez de apagão
 * sem precisar lembrar de filtrar em seis lugares. Esquecido um deles, o lançamento
 * "excluído" continuaria pesando no saldo de alguém, e ninguém teria como ver por quê.
 *
 * O que NÃO passa por aqui é de propósito: a conferência de chave do celular, para uma
 * fila offline não ressuscitar o que o escritório acabou de excluir, e as travas de
 * "local tem movimento", porque a linha continua existindo no banco e a chave estrangeira
 * continua apontando para ela.
 */
/* O QUE VALE. Fora o cancelado e o que esta na lixeira, sai tambem a DECLARACAO: ela
   existe como linha e nao existe como movimento — e quem chama esta funcao e todo mundo
   que SOMA (saldo, aging, painel, extrato, fluxo por pessoa).
   E a unica peneira desses seis: escrita em cada um deles, o setimo nasceria sem ela e
   contaria a declaracao no estoque sem dar erro nenhum — so um numero plausivel. */
function ativos(movimentos) {
  return movimentos.filter(function (m) {
    return !m.Cancelado && !m.ExcluidoEm && !ehDeclaracao(m);
  });
}

/** O avesso: o que está na lixeira, e só. */
function naLixeira(movimentos) {
  return movimentos.filter(function (m) { return !!m.ExcluidoEm; });
}

/* AS LINHAS QUE EXISTEM. Era apelido de `ativos` e deixou de ser no dia em que nasceu um
   lancamento que EXISTE e NAO VALE: a declaracao do motorista. A lista de Movimentos e o
   ciclo da carga chamam esta — eles mostram o que aconteceu, e esconder a declaracao
   deixaria a pessoa com uma tabela cujo total nao bate com o saldo e sem nada na tela
   dizendo por que. */
function naoCancelados(movimentos) {
  return movimentos.filter(function (m) { return !m.Cancelado && !m.ExcluidoEm; });
}

/* DECLARACAO: o motorista informa o que trouxe, e quem conta e o conferente. A linha
   existe, aparece e nao entra em conta nenhuma.
   LIDA DA LINHA, e nao do cadastro de quem lancou: no cadastro, promover um motorista a
   conferente faria as declaracoes dele de meses atras passarem a contar, de uma vez e em
   silencio. E a mesma razao do nome do motorista e da placa, que o lancamento guarda
   como texto. */
function ehDeclaracao(m) {
  return !!m && m.Declaracao === true;
}

/* OS QUATRO LIVROS, e o nome de cada um. Escrito aqui, num lugar so: a tela, o CSV e o
   seletor do app de campo leem daqui, e tres copias do mesmo nome divergem no dia em que
   alguem renomeia um deles numa so.

   A ORDEM E A DE QUANTO CADA LIVRO PESA NA OPERACAO, e ela e a mesma no cadastro, no
   filtro, na coluna da tabela e no seletor do app: quatro ordens diferentes para as
   mesmas quatro palavras fazem a pessoa reler a lista toda vez.

   OS IDS NAO SAO OS NOMES. `teste` continua sendo o id do ensaio de producao porque e o
   que esta gravado em milhares de linhas; renomea-lo seria apagar e recriar dado para
   trocar uma palavra que so aparece na tela. */
var BASES = [
  { id: 'reais',      nome: 'Base Produção',         campo: 'BaseProducao' },
  { id: 'teste',      nome: 'Base Teste Produção',   campo: 'Teste' },
  { id: 'declaracao', nome: 'Base Declaração',       campo: 'BaseDeclaracao' },
  { id: 'testeDecl',  nome: 'Base Teste Declaração', campo: 'BaseTesteDeclaracao' }
];

function nomeDaBase(id) {
  var b = BASES.filter(function (x) { return x.id === String(id); })[0];
  return b ? b.nome : '';
}

/* AS BASES QUE ESTA PESSOA TEM, na ordem em que o app as oferece.
 *
 * As tres convivem: producao, ensaio e declaracao sao livros diferentes, e o escritorio
 * decidiu que a mesma pessoa pode escrever em mais de um — os relatorios os leem
 * separados. Quando ha mais de uma, quem escolhe e ela, lancamento a lancamento. */
function basesDoUsuario(u) {
  return BASES.filter(function (b) { return !!u && u[b.campo] === true; })
              .map(function (b) { return b.id; });
}

/* AS BASES QUE VALEM DE VERDADE, com o caso de ninguem resolvido NUM LUGAR SO'.
 *
 * Sem nenhuma marcada, a gravacao ja' tratava a pessoa como se fosse de Producao — era
 * um `if (!tem.length) return 'reais'` dentro de `baseEscolhida`, e so' la'. A peneira
 * de LEITURA que nasce agora precisa da mesma resposta: dando lista vazia, a pessoa
 * lancaria na Producao e nao enxergaria o proprio lancamento. Duas respostas diferentes
 * para a mesma pergunta e' o tipo de divergencia que ninguem relaciona com a causa. */
function basesEfetivas(u) {
  var tem = basesDoUsuario(u);
  return tem.length ? tem : ['reais'];
}

/* ================= O LIVRO E' DO CADASTRO, E NAO DO PEDIDO =================
 *
 * `recorteTeste` ja' existia e peneira pelo que a TELA pediu — e' o filtro "Lancamentos"
 * da gaveta. Isto aqui e' a outra pergunta, e ela estava sem resposta: o que esta pessoa
 * PODE ver. Sem ela, o conferente marcado so' na Base Teste Producao recebia as linhas
 * da Producao e as via na tabela, nos cartoes e no saldo — a peneira existia e era a do
 * pedido, que e' justamente quem nao pode decidir isso.
 *
 * E' O MESMO DESENHO DE `recorteProprios` e de `recorteDeclaracao`: a permissao sai do
 * CADASTRO de quem pergunta, e o pedido nao opina. Os tres se somam, e a ordem nao
 * importa.
 *
 * ELE NAO VAI NA ROTA DA CONCILIACAO, e isto e' decisao e nao esquecimento: la' cada par
 * tem as duas metades em LIVROS diferentes — a declaracao do motorista num, a contagem
 * do conferente noutro — e quem governa aquela tela e' `veDeclaracao`. Peneirando por
 * base, metade de cada par sumiria e a tabela diria "So declaracao" para todo mundo. */
function recorteBases(dados, usuario) {
  /* NAO HA' EXCECAO, NEM PARA O ADMINISTRADOR, e isto foi decidido duas vezes.
   *
   * Houve uma: quando esta peneira nasceu, o painel do administrador ficou vazio — o
   * cadastro dele diz "Base Producao", porque e' nela que ele lanca, e a operacao inteira
   * desta empresa esta' hoje na Base Teste Producao. Eu abri uma excecao para ele.
   *
   * A EXCECAO CRIOU UMA CONTRADICAO PIOR: o filtro "Lancamentos" da gaveta le' o
   * cadastro e mostrava so' "Base Producao", enquanto a tabela ao lado mostrava linha
   * atras de linha marcada "Teste Producao". A tela afirmava duas coisas opostas ao
   * mesmo tempo, e quem olha nao tem como saber qual acreditar.
   *
   * A REGRA PEDIDA E' UMA SO': a base vem do cadastro, e de mais lugar nenhum. Quem
   * precisa ver outro livro marca esse livro no proprio cadastro — e' uma caixa, e quem
   * a marca e' o administrador, que e' justamente quem estava trancado.
   *
   * O QUE NAO PODE E' A TELA FICAR VAZIA E CALADA. Por isso a mensagem de "nenhum
   * movimento" passa a dizer QUAIS livros esta pessoa tem, quando ela nao tem todos. */
  var tem = basesEfetivas(usuario);
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (m) {
    return tem.indexOf(baseDoMovimento(m)) >= 0;
  });
  return copia;
}

/**
 * EM QUE BASE ESTE LANCAMENTO ENTRA.
 *
 * O pedido diz qual ela escolheu; o CADASTRO diz quais ela pode escolher. Sem a segunda
 * metade, um pedido montado a mao mandaria para a producao a contagem de quem so
 * declara — e o estoque mudaria por causa de uma informacao.
 *
 * SEM ESCOLHA POSSIVEL, nao ha o que perguntar: uma base so, e e ela.
 *
 * E SEM RESPOSTA, QUANDO HA ESCOLHA, devolve nulo — e a rota RECUSA. Adivinhar aqui e o
 * pior dos caminhos: chutar producao faz uma declaracao baixar estoque, chutar
 * declaracao faz um retorno de verdade sumir da conta, e nos dois casos ninguem fica
 * sabendo. Recusado, quem esta com o dedo na tela conserta na hora.
 *
 * A EXCECAO E O MUNDO DE ANTES: quem tem so producao e ensaio continua sendo entendido
 * pelo `teste` do pedido, que e o que os aparelhos com a fila cheia ainda mandam.
 */
function baseEscolhida(u, p) {
  var tem = basesDoUsuario(u);
  /* O CASO DE NINGUEM MORA EM `basesEfetivas`, e a resposta aqui e' a mesma que a
     peneira de leitura da': escritas separadas, a pessoa lancaria num livro e leria
     outro. */
  if (!tem.length) return basesEfetivas(u)[0];
  if (tem.length === 1) return tem[0];
  var pedida = String((p && p.base) || '').trim();
  if (pedida) return tem.indexOf(pedida) >= 0 ? pedida : null;
  if (tem.indexOf('declaracao') < 0) {
    var velho = p && (p.teste === true || String(p.teste) === 'true');
    return velho ? 'teste' : 'reais';
  }
  return null;
}

/**
 * QUEM PODE VER DECLARACAO.
 *
 * A contagem do conferente e CEGA: se ele ler o que o motorista declarou antes de
 * contar, ele copia o numero, e a comparacao entre os dois deixa de comparar. Entao a
 * declaracao nao e so uma tela a mais — e um dado que so chega a quem foi habilitado.
 *
 * DECIDIDO NO SERVIDOR, e nao escondendo a aba: esconder o botao e conveniencia; quem
 * filtra "Base Declaracao" na lista de Movimentos passa por cima dela. E a lista, o
 * extrato, a lixeira e o CSV leem do mesmo lugar.
 *
 * A MARCA SAO AS ABAS QUE MOSTRAM DECLARACAO, numa lista so: `ABAS_DE_DECLARACAO`.
 * Nao e' uma permissao nova ao lado delas — duas marcas para a mesma pergunta divergem
 * no primeiro cadastro em que alguem mexer so' numa, e ai a tela mostra o que a lista
 * esconde, ou o contrario.
 *
 * A REGRA DE QUEM ENTRA NA LISTA: toda tela que mostre o numero DECLARADO pelo
 * motorista. Nasceu com uma; quando "Lancamento Motorista" apareceu, mostrando a mesma
 * coluna com menos companhia, ela entrou junto — fora dali, quem recebesse so' a tela
 * nova abriria uma pagina que o servidor recusa, e a pessoa leria "sem permissao" numa
 * aba que lhe foi concedida.
 *
 * ADMIN SEM MARCA NENHUMA VE, pela mesma regra do painel: lista vazia quer dizer "todas"
 * so para ele, que e a origem da concessao.
 */
/* QUEM ESTA PERGUNTANDO, achado uma vez. Antes a busca vivia dentro do ;
   com a contagem cega passaram a ser duas perguntas sobre a MESMA pessoa, e duas buscas
   escritas separadas sao duas chances de uma delas comparar o id de outro jeito. */
function acharUsuario(usuarios, quem) {
  var id = String(quem == null ? '' : quem).trim();
  if (!id) return null;
  return (usuarios || []).filter(function (x) { return String(x.ID) === id; })[0] || null;
}

/* A SENHA DE QUEM CORRIGE É A DE ENTRADA DELE (28/12/2026, a pedido): o PIN do app ou a
   senha do painel. Vale para corrigir, corrigir a carga e desfazer correção; a marca do
   cadastro continua sendo conferida à parte, antes. Inativo não passa. `conferir` é o do
   `_senha.js`, recebido de fora para este arquivo continuar sem dependência. */
function senhaDoUsuario(usuarios, quem, digitada, conferir) {
  var u = acharUsuario(usuarios, quem);
  var texto = String(digitada == null ? '' : digitada);
  if (!u || !texto) return false;
  if (u.Ativo === false || String(u.Ativo).toUpperCase() === 'NAO') return false;
  var pin = String(u.PIN || '').trim();
  if (pin && pin === texto.trim()) return true;
  return !!u.SenhaHash && conferir(texto, u.SenhaHash) === true;
}

var ABAS_DE_DECLARACAO = ['pgLancamentosMotorista', 'pgLancamentoMotorista'];

function veDeclaracao(u) {
  if (!u) return false;
  var abas = Array.isArray(u.Abas) ? u.Abas : [];
  if (!abas.length) return ehAdministrador(u);
  return abas.some(function (a) { return ABAS_DE_DECLARACAO.indexOf(a) >= 0; });
}

/* ================= QUEM VE QUANTO FOI CONFERIDO =================
 *
 * NAO E A MESMA PERGUNTA DE `veDeclaracao`, e por isso sao duas listas e nao uma.
 * `veDeclaracao` responde "pode ver a fala do motorista?", e as DUAS abas de conciliacao
 * respondem sim. Esta responde "pode ver QUANTO o conferente contou?", e so' Movimentos
 * Motoristas responde sim: a aba Lancamento Motorista diz SE a carga foi conferida, pela
 * coluna Situacao, e nunca o numero.
 *
 * ESCONDER ERA A PORTA, ISTO E A FECHADURA. O `admin.html` ja' tinha o interruptor
 * `veConferencia` no descritor de cada tela, e a tela parou de mostrar — mas a rota
 * continuava entregando o numero, e quem abrisse o navegador por baixo o encontrava
 * inteiro na resposta. Tela que esconde e' conveniencia; o que decide e' quem responde.
 */
var ABAS_DE_CONFERENCIA = ['pgLancamentosMotorista'];

function veConferencia(u) {
  if (!u) return false;
  var abas = Array.isArray(u.Abas) ? u.Abas : [];
  if (!abas.length) return ehAdministrador(u);
  return abas.some(function (a) { return ABAS_DE_CONFERENCIA.indexOf(a) >= 0; });
}

/* ================= A ROTA QUE TEM FILIAL COM O MESMO NOME (03/12/2026) =================
 *
 * "João Pessoa" (rota) e "Filial João Pessoa" (filial) são a MESMA praça, e quem lança
 * na chegada escolhia ora uma, ora a outra. O saldo se partia em dois lugares: a rota
 * ficava NEGATIVA (devolução sem saída) e a filial acumulava as transferências sem as
 * devoluções. A pedido do administrador, para GERENTE e CONFERENTE a rota gêmea deixa de
 * existir: o lançamento vai para a filial.
 *
 * A GÊMEA É ACHADA PELO NOME — "Filial " + o nome da rota, sem acento e sem caixa — e só
 * entre filiais ATIVAS. Uma lista de ids digitada aqui ficaria para trás no dia em que
 * abrirem a próxima filial.
 *
 * SÓ SAÍDA, DEVOLUÇÃO E TRANSFERÊNCIA. Ajuste e perda são correção de saldo feita de
 * propósito num lugar escolhido: trocá-lo por baixo seria corrigir o saldo errado.
 * O MOTORISTA FICA DE FORA, e as outras funções também: o pedido foi para quem recebe
 * a carga. */
/* TODOS OS PERFIS desde 03/12/2026 13h, a pedido: "deve ficar tudo como Filial João
   Pessoa, ainda que o motorista envie como rota". A declaração do motorista com a rota
   partia a mesma carga em duas origens na tela de Movimentos Motoristas. `null` = todos;
   uma lista volta a restringir. */
var PERFIS_QUE_USAM_A_FILIAL = null;
var TIPOS_QUE_USAM_A_FILIAL = ['SAIDA', 'DEVOLUCAO', 'TRANSFERENCIA'];

function chaveDeNome(s) {
  return semAcentoSimples(s).toLowerCase().replace(/\s+/g, ' ').trim();
}
function perfilUsaFilial(perfil) {
  if (!PERFIS_QUE_USAM_A_FILIAL) return true;
  return PERFIS_QUE_USAM_A_FILIAL.indexOf(chaveDeNome(perfil).toUpperCase()) >= 0;
}
/** A filial ativa chamada "Filial <nome da rota>", ou nada. */
function filialGemea(locais, id) {
  var lista = locais || [];
  var rota = lista.filter(function (l) { return String(l.ID) === String(id || ''); })[0];
  if (!rota || String(rota.Tipo).toUpperCase() !== 'ROTA') return null;
  var alvo = chaveDeNome('Filial ' + rota.Nome);
  return lista.filter(function (l) {
    return String(l.Tipo).toUpperCase() === 'FILIAL' && ativo(l.Ativo) &&
           chaveDeNome(l.Nome) === alvo;
  })[0] || null;
}
/** Troca, no pedido, a rota gêmea pela filial. Devolve o que trocou. */
function trocarRotaPelaFilial(p, perfil, locais) {
  var trocas = [];
  if (!p || !perfilUsaFilial(perfil)) return trocas;
  if (TIPOS_QUE_USAM_A_FILIAL.indexOf(String(p.tipo || '').toUpperCase()) < 0) return trocas;
  ['origemId', 'destinoId'].forEach(function (k) {
    var f = filialGemea(locais, p[k]);
    if (f) { trocas.push({ campo: k, de: String(p[k]), para: String(f.ID) }); p[k] = f.ID; }
  });
  return trocas;
}

/* ==================== LANÇAMENTO INCOMUM (07/12/2026, a pedido) ====================
 *
 * ALERTA, NUNCA TRANCA. Motorista cobre rota que não é a dele, e uma filial às vezes
 * manda caixa para outra — isso acontece e tem de gravar. O que se quer pegar é o ENGANO
 * de origem ou destino: a devolução "Filial Ceasa → Filial Maceió" do Flávio, que roda as
 * duas casas e escolheu a errada. Por isso a régua é o HISTÓRICO, e não o cadastro: o que
 * nunca aconteceu nos últimos 60 dias é o que merece um segundo olhar.
 *
 * DUAS PERGUNTAS, contadas em CARGAS (lote), e não em linhas — uma carga de cinco tipos
 * de caixa é uma viagem só:
 *   - o CAMINHO (origem → destino) teve zero cargas na janela;
 *   - o MOTORISTA, conhecido (5+ cargas na janela), nunca passou por aquela ponta. A
 *     Matriz não conta como ponta: quase toda carga passa por ela.
 * Medido em 07/12/2026 com zero, e não "menos de 2": com menos de 2, a volta de quem fez
 * a ida uma vez só acusava (26 de 657 cargas em 30 dias); com zero, ficam as poucas que
 * de fato pedem conferência.
 * A CARGA SE EXCLUI DA PRÓPRIA CONTA: avaliada depois de gravada, ela não pode ser a
 * prova de que o caminho é comum. Cancelado, teste e declaração não contam. */
var INCOMUM = { janelaDias: 60, motoristaConhecido: 5, tipos: ['SAIDA', 'DEVOLUCAO', 'TRANSFERENCIA'] };
function chaveMotorista(nome) {
  return semAcentoSimples(nome).toLowerCase().replace(/\s+/g, ' ').trim();
}
function ehCentro(l) {
  return !!l && (String(l.Tipo).toUpperCase() === 'GALPAO' || /^matriz/i.test(String(l.Nome || '')));
}
/** Os contadores da janela, montados uma vez e usados para quantas cargas se quiser. */
function contarHistorico(movs, agora) {
  var limite = new Date((agora || new Date()).getTime() - INCOMUM.janelaDias * 864e5);
  var h = { caminho: {}, motorista: {}, motoristaLocal: {} };
  function por(mapa, k, lote) { (mapa[k] = mapa[k] || {})[lote] = 1; }
  (movs || []).forEach(function (m) {
    if (m.Cancelado || m.Teste || m.Declaracao || m.ExcluidoEm) return;
    if (INCOMUM.tipos.indexOf(String(m.Tipo).toUpperCase()) < 0) return;
    if (!(m.DataRef instanceof Date) || m.DataRef < limite) return;
    var lote = loteDo(m);
    por(h.caminho, m.OrigemID + '>' + m.DestinoID, lote);
    var mo = chaveMotorista(m.MotoristaNome || m.Motorista);
    if (!mo) return;
    por(h.motorista, mo, lote);
    [m.OrigemID, m.DestinoID].forEach(function (id) { if (id) por(h.motoristaLocal, mo + '@' + id, lote); });
  });
  return h;
}
function contaSem(mapa, k, lote) {
  var s = mapa[k]; if (!s) return 0;
  var n = Object.keys(s).length;
  return lote && s[lote] ? n - 1 : n;
}
/** Os avisos de UMA carga. `c`: { tipo, origemId, destinoId, motorista, lote? }. */
function avisosIncomuns(h, c, locais) {
  var tipo = String((c && c.tipo) || '').toUpperCase();
  if (INCOMUM.tipos.indexOf(tipo) < 0 || !c.origemId || !c.destinoId) return [];
  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  function nome(id) { return (porId[String(id)] || {}).Nome || String(id); }
  var av = [];
  if (contaSem(h.caminho, c.origemId + '>' + c.destinoId, c.lote) === 0) {
    av.push({ tipo: 'caminho', texto: 'Nenhuma carga de ' + nome(c.origemId) + ' para ' +
              nome(c.destinoId) + ' nos últimos ' + INCOMUM.janelaDias + ' dias.' });
  }
  var mo = chaveMotorista(c.motorista);
  if (mo && contaSem(h.motorista, mo, c.lote) >= INCOMUM.motoristaConhecido) {
    [c.origemId, c.destinoId].forEach(function (id) {
      if (ehCentro(porId[String(id)])) return;
      if (contaSem(h.motoristaLocal, mo + '@' + id, c.lote) === 0) {
        av.push({ tipo: 'motorista', texto: String(c.motorista).trim() + ' não passou por ' +
                  nome(id) + ' nos últimos ' + INCOMUM.janelaDias + ' dias.' });
      }
    });
  }
  return av;
}
/* A MESMA CARGA LANÇADA DUAS VEZES (07/12/2026, a pedido).
 * Filial → Matriz passou a ter dois caminhos: a filial lança a SAÍDA e a Matriz confere
 * na Entrada; e, quando a filial não lançou e o motorista chega com a caixa, a Matriz
 * lança o RETORNO como sempre. Os dois juntos tiram as caixas da filial DUAS vezes.
 * Daqui sai o aviso dos dois lados, entre duas casas nossas, olhando 7 dias:
 *   - Retorno na Matriz com saída da filial ainda NÃO conferida → "confira na Entrada";
 *   - Saída na filial com retorno já lançado pela Matriz → "a Matriz já lançou".
 * Alerta, como o resto: a segunda carga pode ser outra viagem de verdade. */
function avisosDuplicidade(movs, c, locais, agora) {
  var tipo = String((c && c.tipo) || '').toUpperCase();
  if (['SAIDA', 'DEVOLUCAO', 'TRANSFERENCIA'].indexOf(tipo) < 0 || !c.origemId || !c.destinoId) return [];
  if (!ehCasaNossa(tipoDoLocal(locais, c.origemId)) || !ehCasaNossa(tipoDoLocal(locais, c.destinoId))) return [];
  agora = agora || new Date();
  var ehRetorno = tipo === 'DEVOLUCAO';
  /* A SAÍDA OLHA SÓ 3 DIAS, e só o retorno mais recente: a Matriz lança retorno de filial
     quase todo dia, e numa janela de 7 a primeira saída listava três cargas de outras
     viagens — aviso que diz três coisas é aviso que ninguém lê. A carga atrasada que
     importa é a de ontem ou anteontem. */
  var desde = new Date(agora.getTime() - (ehRetorno ? 7 : 3) * 864e5);
  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  function nome(id) { return (porId[String(id)] || {}).Nome || String(id); }
  var cargas = {};
  naoCancelados(movs).forEach(function (m) {
    if (m.Teste || m.Declaracao || m.ExcluidoEm) return;
    if (String(m.OrigemID) !== String(c.origemId) || String(m.DestinoID) !== String(c.destinoId)) return;
    if (!(m.DataRef instanceof Date) || m.DataRef < desde) return;
    var t = String(m.Tipo).toUpperCase();
    if (ehRetorno ? (t === 'DEVOLUCAO' || m.ChegadaConferidaEm) : t !== 'DEVOLUCAO') return;
    var k = m.Registro || loteDo(m);
    if (!cargas[k]) cargas[k] = { reg: m.Registro || m.ID, dia: m.DataRef, qtd: 0 };
    cargas[k].qtd += Number(m.Qtd) || 0;
  });
  var chaves = Object.keys(cargas);
  if (!ehRetorno && chaves.length > 1) {
    chaves = [chaves.sort(function (a, b) { return cargas[b].dia - cargas[a].dia; })[0]];
  }
  return chaves.map(function (k) {
    var x = cargas[k], dia = iso(x.dia).slice(8, 10) + '/' + iso(x.dia).slice(5, 7);
    return { tipo: 'duplicada', registro: x.reg, texto: ehRetorno
      ? 'A carga ' + x.reg + ' (' + x.qtd + ' caixas, ' + dia + ') de ' + nome(c.origemId) + ' para ' +
        nome(c.destinoId) + ' está esperando conferência na Entrada. Se for esta carga, confira lá: ' +
        'lançando o retorno aqui, as caixas saem duas vezes de ' + nome(c.origemId) + '.'
      : 'Já existe retorno de ' + nome(c.origemId) + ' para ' + nome(c.destinoId) + ' lançado em ' + dia +
        ' (' + x.reg + ', ' + x.qtd + ' caixas). Se for a mesma carga, não lance de novo.' };
  });
}

/* DEVOLUÇÃO DA FILIAL À MATRIZ, medida antes de gravar (28/12/2026, a pedido). Duas pessoas
 * com a tela aberta veem o mesmo saldo e mandam as mesmas caixas. Avisa: (1) devolução da
 * mesma filial lançada nas últimas 24h e ainda não conferida na Entrada, com quem lançou;
 * (2) quantidade acima do saldo, por tipo. Alerta, nunca tranca: duas viagens no dia existem. */
function avisosDevolucao(dados, c, movsDoSaldo, agora) {
  var locais = dados.locais || [];
  function matriz(l) { return !!l && (l.Tipo === 'GALPAO' || /^matriz/i.test(l.Nome || '')); }
  function local(id) { return locais.filter(function (l) { return String(l.ID) === String(id); })[0]; }
  var de = local(c.origemId), para = local(c.destinoId);
  if (String(c.tipo || '').toUpperCase() === 'DEVOLUCAO' || !de || de.Tipo !== 'FILIAL' ||
      matriz(de) || !matriz(para)) return [];
  agora = agora || new Date();
  var desde = agora.getTime() - 864e5;
  var nomes = mapaNomes(dados.usuarios || []);
  var cargas = {};
  naoCancelados(dados.movimentos).forEach(function (m) {
    if (m.Teste || m.Declaracao || m.ExcluidoEm || m.ChegadaConferidaEm) return;
    if (String(m.Tipo).toUpperCase() === 'DEVOLUCAO') return;
    if (String(m.OrigemID) !== String(c.origemId) || String(m.DestinoID) !== String(c.destinoId)) return;
    if (!m.DataHora || new Date(m.DataHora).getTime() < desde) return;
    var k = m.Registro || loteDo(m);
    if (!cargas[k]) cargas[k] = { reg: m.Registro || m.ID, quem: m.UsuarioID, hora: new Date(m.DataHora), qtd: 0 };
    cargas[k].qtd += Number(m.Qtd) || 0;
  });
  var avisos = Object.keys(cargas).map(function (k) {
    var x = cargas[k];
    var quando = x.hora.toLocaleString('pt-BR', { timeZone: 'America/Recife', day: '2-digit',
      month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', '');
    return { tipo: 'duplicada', registro: x.reg, texto: (nome(nomes, x.quem) || 'Alguém') +
      ' já lançou ' + x.qtd + ' caixas de ' + de.Nome + ' para a Matriz (' + x.reg + ', ' + quando +
      ') e a Matriz ainda não conferiu. Só registre se for outra carga.' };
  });
  var saldo = saldos(movsDoSaldo || dados.movimentos)[String(c.origemId)] || {};
  var nomesTipos = mapaNomes(dados.tipos || []);
  var acima = (c.itens || []).filter(function (i) {
    return Number(i.qtd) > Math.max(0, saldo[i.tipoCaixaId] || 0);
  }).map(function (i) {
    return nome(nomesTipos, i.tipoCaixaId) + ': ' + Number(i.qtd) + ' lançadas, o sistema mostra ' +
      (saldo[i.tipoCaixaId] || 0);
  });
  if (acima.length) avisos.push({ tipo: 'saldo', texto: 'Acima do saldo de ' + de.Nome + ' — ' +
    acima.join('; ') + '.' });
  return avisos;
}

/* QUEM FAZ O TRAJETO ENTRE A MATRIZ E CADA FILIAL (28/12/2026, a pedido). São os motoristas e
 * placas das cargas dos últimos 60 dias, na ida ou na volta. A tela Devolver à Matriz os soma
 * aos marcados no cadastro, para a filial não precisar marcar um a um os da Matriz. */
var DIAS_DO_TRAJETO = 60;
function trajetoDaMatriz(locais, movs, agora) {
  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  function matriz(l) { return !!l && (l.Tipo === 'GALPAO' || /^matriz/i.test(l.Nome || '')); }
  function filial(l) { return !!l && l.Tipo === 'FILIAL' && !matriz(l); }
  /* A rota ligada à filial em Definir unidades vale como a filial: a carga para o Ceasa
   * também é lançada na rota Recife. */
  function casasDe(l) {
    if (filial(l)) return [String(l.ID)];
    if (!l || l.Tipo !== 'ROTA') return [];
    return [].concat(l.Unidades || []).map(String).filter(function (id) { return filial(porId[id]); });
  }
  var desde = (agora || new Date()).getTime() - DIAS_DO_TRAJETO * 86400000;
  var saida = {}, visto = {};
  naoCancelados(movs).forEach(function (m) {
    if (m.Declaracao || m.ExcluidoEm || !m.DataRef || data(m.DataRef).getTime() < desde) return;
    var de = porId[String(m.OrigemID)], para = porId[String(m.DestinoID)];
    var casas = matriz(de) ? casasDe(para) : matriz(para) ? casasDe(de) : [];
    var nome = String(m.Motorista || '').trim();
    if (!casas.length || !nome) return;
    var placa = String(m.Veiculo || '').trim();
    casas.forEach(function (id) {
      var chave = [id, nome, placa].join('|');
      if (visto[chave]) return;
      visto[chave] = true;
      (saida[id] = saida[id] || []).push({ motorista: nome,
        completo: String(m.MotoristaNome || '').trim(), veiculo: placa });
    });
  });
  return saida;
}

/* PENDENTE DE ENVIO À MATRIZ, por dia e por tipo (28/12/2026, a pedido). Conta o que os
 * CLIENTES devolveram à filial e ela ainda não mandou. Não é o saldo: o saldo inclui caixa
 * cheia que veio da Matriz e nem foi entregue. O que sai para a Matriz ou direto ao
 * fornecedor baixa o retorno MAIS ANTIGO primeiro (as caixas são iguais), e o pendente nunca
 * passa do saldo da filial (caixa retornada pode ter sido reusada em nova entrega). */
function pendentesDevolucao(locais, movs) {
  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  function matriz(l) { return !!l && (l.Tipo === 'GALPAO' || /^matriz/i.test(l.Nome || '')); }
  function filial(l) { return !!l && l.Tipo === 'FILIAL' && !matriz(l); }
  function baixa(l) { return matriz(l) || (!!l && (l.Tipo === 'FORNECEDOR' || l.Tipo === LOCAL_APURAR || /fornecedor/i.test(l.Nome || ''))); }
  function quando(m) { return new Date(m.DataHora || 0).getTime() || 0; }
  var vivos = naoCancelados(movs).filter(function (m) { return !m.Declaracao && !m.ExcluidoEm; })
    .map(function (m) { return { m: m, dia: m.DataRef ? String(iso(data(m.DataRef))).slice(0, 10) : '' }; })
    .sort(function (a, b) { return a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : quando(a.m) - quando(b.m); });
  var lotes = {};   // filial -> tipo -> [{dia, q}], do mais antigo ao mais novo
  vivos.forEach(function (x) {
    var m = x.m, q = efetiva(m);
    var de = porId[String(m.OrigemID)], para = porId[String(m.DestinoID)];
    if (!(q > 0)) return;
    if (de && de.Tipo === 'CLIENTE' && filial(para)) {
      var T = lotes[para.ID] = lotes[para.ID] || {};
      (T[m.TipoCaixaID] = T[m.TipoCaixaID] || []).push({ dia: x.dia, q: q });
    } else if (filial(de) && baixa(para)) {
      var fila = (lotes[de.ID] || {})[m.TipoCaixaID] || [];
      while (q > 0 && fila.length) {
        var tira = Math.min(q, fila[0].q);
        fila[0].q -= tira; q -= tira;
        if (!fila[0].q) fila.shift();
      }
    }
  });
  var saldo = saldos(movs);
  var saida = {};
  Object.keys(lotes).forEach(function (f) {
    var dias = {};
    Object.keys(lotes[f]).forEach(function (t) {
      var fila = lotes[f][t];
      var sobra = fila.reduce(function (s, l) { return s + l.q; }, 0) -
                  Math.max(0, (saldo[f] || {})[t] || 0);
      fila.forEach(function (l) {
        var corte = Math.max(0, Math.min(sobra, l.q));
        sobra -= corte;
        var q = l.q - corte;
        if (!q) return;
        var d = dias[l.dia] = dias[l.dia] || { dia: l.dia, porTipo: {}, total: 0 };
        d.porTipo[t] = (d.porTipo[t] || 0) + q;
        d.total += q;
      });
    });
    var lista = Object.keys(dias).sort().map(function (k) { return dias[k]; });
    if (lista.length) saida[f] = lista;
  });
  return saida;
}

/* SUSPEITOS DE DUPLICIDADE (28/12/2026, a pedido). Dois registros com a mesma origem, o
 * mesmo destino, a mesma data e as mesmas quantidades por tipo, seja Saída ou Retorno, com ou
 * sem fornecedor. APONTA, não afirma: duas cargas iguais no dia existem. 'muito' = mesmo
 * motorista e lançados com até 30 minutos. `liberados` é a config: a chave 'dup:A|B' é o par
 * que alguém conferiu e disse que não é repetido. */
function podeRevisarDuplicados(u) {
  if (!u) return false;
  if (String(u.Perfil || '').trim().toUpperCase() === 'ADMIN') return true;
  return Array.isArray(u.Operacoes) && u.Operacoes.map(String).indexOf('DUPLICADOS') >= 0;
}
function chaveDuplicado(a, b) { return 'dup:' + [String(a), String(b)].sort().join('|'); }
function suspeitosDuplicidade(dados, liberados, dias, agora) {
  var desde = String(iso(new Date((agora || new Date()).getTime() - (dias || 30) * 864e5))).slice(0, 10);
  var locais = mapaNomes(dados.locais || []), tipos = mapaNomes(dados.tipos || []);
  var gente = mapaNomes(dados.usuarios || []);
  var cargas = {};
  naoCancelados(dados.movimentos || []).forEach(function (m) {
    if (m.Teste || m.Declaracao || ehDeApuracao(m) || !sentidoDoMovimento(m.Tipo) || !m.DataRef) return;
    var dia = String(iso(data(m.DataRef))).slice(0, 10);
    if (dia < desde) return;
    var reg = String(m.Registro || loteDo(m));
    var k = [reg, m.OrigemID, m.DestinoID, dia].join('~');
    var c = cargas[k] = cargas[k] || { registro: reg, ids: [], origemId: String(m.OrigemID),
      destinoId: String(m.DestinoID), origem: nome(locais, m.OrigemID), destino: nome(locais, m.DestinoID),
      dia: dia, hora: new Date(m.DataHora || m.DataRef).getTime(), sentido: sentidoDoMovimento(m.Tipo),
      motorista: String(m.Motorista || '').trim(), quemId: String(m.UsuarioID || ''),
      quem: nome(gente, m.UsuarioID), fornecedor: String(m.Fornecedor || '').trim(), porTipo: {}, total: 0 };
    var t = nome(tipos, m.TipoCaixaID);
    c.ids.push(String(m.ID));
    c.porTipo[t] = (c.porTipo[t] || 0) + (Number(m.Qtd) || 0);
    c.total += Number(m.Qtd) || 0;
  });
  var grupos = {};
  Object.keys(cargas).forEach(function (k) {
    var c = cargas[k];
    var igual = [c.origemId, c.destinoId, c.dia].concat(Object.keys(c.porTipo).sort().map(function (t) {
      return t + ':' + c.porTipo[t];
    })).join('~');
    (grupos[igual] = grupos[igual] || []).push(c);
  });
  var pares = [];
  Object.keys(grupos).forEach(function (g) {
    var v = grupos[g].sort(function (a, b) { return a.hora - b.hora; });
    for (var i = 0; i < v.length; i++) {
      for (var j = i + 1; j < v.length; j++) {
        var a = v[i], b = v[j], chave = chaveDuplicado(a.registro, b.registro);
        if (a.registro === b.registro || (liberados || {})[chave]) continue;
        var muito = !!a.motorista && a.motorista === b.motorista && Math.abs(b.hora - a.hora) <= 30 * 6e4;
        pares.push({ chave: chave, nivel: muito ? 'muito' : 'conferir', a: a, b: b });
      }
    }
  });
  return pares.sort(function (x, y) {
    return (x.nivel === y.nivel ? 0 : x.nivel === 'muito' ? -1 : 1) || y.b.hora - x.b.hora;
  });
}

/* O CICLO COM CADA FORNECEDOR, visto de uma unidade (07/12/2026, a pedido).
 * A filial manda caixa ao fornecedor e, muitas vezes, o fornecedor devolve DIRETO à
 * Matriz. O saldo de cada casa está certo assim (a caixa não está na filial), mas a filial
 * não via que o que ela mandou voltou. Aqui, por NOME de fornecedor (a coluna da linha),
 * soma-se: o que a unidade mandou, o que ele devolveu (a ela, à Matriz, a outros) e o que
 * outras casas também mandaram para ele.
 * CONTA COMPARTILHADA NÃO SE DIVIDE: se outra casa também abastece o fornecedor, a
 * devolução não diz de quem era a caixa. Aí vai `compartilhado` e o "ainda com ele" é do
 * fornecedor inteiro — dito assim na tela, em vez de uma divisão inventada.
 * Lê a operação INTEIRA de propósito: quem vê só a filial não enxerga a devolução direto
 * à Matriz, que é exatamente o que este quadro existe para mostrar. Devolve só números
 * por fornecedor que a unidade abasteceu. */
function cicloFornecedores(movs, locais, unidades, tipos) {
  var mTipos = mapaNomes(tipos || []);
  var minhas = {}; (unidades || []).forEach(function (u) { minhas[String(u)] = 1; });
  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  function ehFornecedor(id) {
    var l = porId[String(id)];
    return !!l && (String(l.Tipo).toUpperCase() === 'FORNECEDOR' || /fornecedor/i.test(String(l.Nome || '')));
  }
  function nome(id) { return (porId[String(id)] || {}).Nome || String(id); }
  var F = {};
  naoCancelados(movs).forEach(function (m) {
    if (m.Teste || m.Declaracao || m.ExcluidoEm) return;
    var f = String(m.Fornecedor || '').trim();
    if (!f) return;
    var q = efetiva(m);
    if (!q) return;
    var x = F[f] = F[f] || { fornecedor: f, enviou: 0, outrasEnviaram: 0, voltouAqui: 0, voltouMatriz: 0,
                             voltouOutros: 0, ultimoEnvio: '', ultimaVolta: '',
                             origens: {}, destinos: {}, porTipo: {}, movimentos: [] };
    function anotar(mapa, outro, sinal) {
      var casa = nome(outro), t = mTipos[m.TipoCaixaID] || String(m.TipoCaixaID || '');
      mapa[casa] = (mapa[casa] || 0) + q;
      x.porTipo[t] = (x.porTipo[t] || 0) + sinal * q;
      x.movimentos.push({ dia: m.DataRef instanceof Date ? String(iso(m.DataRef)).slice(0, 10) : '',
        registro: String(m.Registro || ''), tipo: t, q: q, casa: casa, sentido: sinal > 0 ? 'enviou' : 'voltou' });
    }
    var dia = m.DataRef instanceof Date ? String(iso(m.DataRef)).slice(0, 10) : '';
    if (ehFornecedor(m.DestinoID) && !ehFornecedor(m.OrigemID)) {
      if (minhas[String(m.OrigemID)]) { x.enviou += q; if (dia > x.ultimoEnvio) x.ultimoEnvio = dia; }
      else x.outrasEnviaram += q;
      anotar(x.origens, m.OrigemID, 1);
    } else if (ehFornecedor(m.OrigemID) && !ehFornecedor(m.DestinoID)) {
      if (minhas[String(m.DestinoID)]) x.voltouAqui += q;
      else if (/^matriz/i.test(nome(m.DestinoID)) || String((porId[String(m.DestinoID)] || {}).Tipo).toUpperCase() === 'GALPAO') x.voltouMatriz += q;
      else x.voltouOutros += q;
      if (dia > x.ultimaVolta) x.ultimaVolta = dia;
      anotar(x.destinos, m.DestinoID, -1);
    }
  });
  return Object.keys(F).map(function (k) { return F[k]; })
    .filter(function (x) { return x.enviou > 0; })
    .map(function (x) {
      x.compartilhado = x.outrasEnviaram > 0;
      x.comEle = x.enviou + x.outrasEnviaram - x.voltouAqui - x.voltouMatriz - x.voltouOutros;
      x.movimentos.sort(function (a, b) { return a.dia < b.dia ? 1 : a.dia > b.dia ? -1 : 0; });
      x.movimentos = x.movimentos.slice(0, 30);
      /* A Matriz primeiro, depois quem mandou (ou recebeu) mais. */
      ['origens', 'destinos'].forEach(function (k) {
        x[k] = Object.keys(x[k]).map(function (n) { return { nome: n, q: x[k][n] }; })
          .sort(function (a, b) { return (/^matriz/i.test(b.nome) - /^matriz/i.test(a.nome)) || (b.q - a.q); });
      });
      return x;
    })
    .sort(function (a, b) { return b.enviou - a.enviou; });
}

/** O ACERTO DE CAIXAS (23/12/2026, a pedido): conta corrente por filial, fornecedor e cliente.
 *
 *  A filial responde pelo que está NELA e com os CLIENTES dela: o que vai ao cliente não sai
 *  da dívida. Entra e sai é só o que cruza essa fronteira (Matriz, fornecedor, rota, outra
 *  filial, ajuste, perda). Cliente é da filial que movimentou com ele.
 *
 *  A idade abate primeiro as caixas mais antigas. Tudo separado por tipo de caixa. */
function acertoDeCaixas(movs, locais, tipos, p) {
  p = p || {};
  var ate = String(p.ate || iso(new Date())).slice(0, 10);
  var periodo = Number(p.periodo) || 15, prazo = Number(p.prazo) || 15;
  function emDias(dia) { return Date.UTC(+dia.slice(0, 4), +dia.slice(5, 7) - 1, +dia.slice(8, 10)) / 864e5; }
  var de = new Date((emDias(ate) - periodo + 1) * 864e5).toISOString().slice(0, 10);
  var unidades = p.unidades || null;

  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  var mTipos = mapaNomes(tipos);  /* o nome puro, o mesmo que o painel filtra */
  function tipoDe(id) { return String((porId[id] || {}).Tipo || '').toUpperCase(); }
  function nomeDe(id) { return (porId[id] || {}).Nome || id; }
  function ehMatriz(id) { return tipoDe(id) === 'GALPAO' || (tipoDe(id) === 'FILIAL' && /^matriz/i.test(nomeDe(id))); }
  function ehFilial(id) { return tipoDe(id) === 'FILIAL' && !ehMatriz(id); }
  function ehCliente(id) { return tipoDe(id) === 'CLIENTE'; }
  function ehFornecedor(id) { return !!porId[id] && (tipoDe(id) === 'FORNECEDOR' || /fornecedor/i.test(nomeDe(id))); }
  function paraOnde(id) { return !id ? 'outros' : ehMatriz(id) ? 'matriz' : ehFornecedor(id) ? 'fornecedor' : ehCliente(id) ? 'clientes' : 'outros'; }

  var linhas = naoCancelados(movs).filter(function (m) {
    return !m.Teste && !ehDeclaracao(m) && !m.ExcluidoEm && iso(m.DataRef).slice(0, 10) <= ate;
  }).map(function (m) {
    var ajuste = m.Tipo === 'AJUSTE';
    var q = ajuste ? Number(m.Qtd) || 0 : efetiva(m);
    var o = ajuste ? '' : String(m.OrigemID || '');
    var d = m.Tipo === 'PERDA' ? '' : String(m.DestinoID || '');
    if (q < 0) { var t = o; o = d; d = t; q = -q; }  /* ajuste para baixo é uma saída */
    return { o: o, d: d, q: q, t: String(m.TipoCaixaID || ''), dia: iso(m.DataRef).slice(0, 10),
             r: String(m.Registro || '') };
  }).filter(function (m) { return m.q; })
    .sort(function (a, b) { return a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : 0; });

  /* De quais filiais é cada cliente: as que movimentaram com ele. */
  var donas = {};
  linhas.forEach(function (m) {
    [[m.o, m.d], [m.d, m.o]].forEach(function (x) {
      if (ehFilial(x[0]) && ehCliente(x[1])) (donas[x[1]] = donas[x[1]] || {})[x[0]] = 1;
    });
  });

  /* Uma conta é um grupo de locais: entra o que vem de fora, sai o que vai para fora. */
  /* `rotular` diz em que linha do quadro cada caixa entra, desde o início (sem o corte do
     período): [nome, sinal]. */
  function conta(dentro, rotular) {
    var T = {};
    linhas.forEach(function (m) {
      var entra = dentro(m.d, m.o), sai = dentro(m.o, m.d);
      if (entra === sai) return;
      var x = T[m.t] = T[m.t] || { antes: 0, entrou: 0, saiu: 0, matriz: 0, fornecedor: 0, clientes: 0, outros: 0, lotes: [], abate: 0 };
      var noPeriodo = m.dia >= de;
      if (rotular) {
        var rot = rotular(entra, entra ? m.o : m.d);
        x.g = x.g || {}; x.g[rot[0]] = (x.g[rot[0]] || 0) + rot[1] * m.q;
      }
      if (entra) {
        x.lotes.push({ dia: m.dia, q: m.q });
        if (noPeriodo) x.entrou += m.q; else x.antes += m.q;
      } else {
        x.abate += m.q;
        if (noPeriodo) { x.saiu += m.q; x[paraOnde(m.d)] += m.q; } else x.antes -= m.q;
      }
    });
    var res = {};
    Object.keys(T).forEach(function (t) {
      var x = T[t], resta = x.abate, atrasadas = 0;
      x.lotes.forEach(function (l) {
        var usa = Math.min(l.q, resta); resta -= usa;
        if (emDias(ate) - emDias(l.dia) > prazo) atrasadas += l.q - usa;
      });
      var r = res[mTipos[t] || t] = res[mTipos[t] || t] ||
        { antes: 0, entrou: 0, saiu: 0, matriz: 0, fornecedor: 0, clientes: 0, outros: 0, hoje: 0, atrasadas: 0 };
      ['antes', 'entrou', 'saiu', 'matriz', 'fornecedor', 'clientes', 'outros'].forEach(function (k) { r[k] += x[k]; });
      r.hoje += x.antes + x.entrou - x.saiu;
      Object.keys(x.g || {}).forEach(function (k) { r[k] = (r[k] || 0) + x.g[k]; });
      r.atrasadas += atrasadas;
    });
    return res;
  }
  function temAlgo(porTipo) {
    return Object.keys(porTipo).some(function (t) { var x = porTipo[t]; return x.hoje || x.entrou || x.saiu || x.antes || x.entregue || x.recolhido; });
  }

  var filiais = (locais || []).map(function (l) { return String(l.ID); }).filter(function (id) {
    return ehFilial(id) && (!unidades || unidades.indexOf(id) >= 0);
  });
  var saida = filiais.map(function (f) {
    var clientes = Object.keys(donas).filter(function (c) { return donas[c][f]; });
    /* O cliente de duas filiais só leva para cada uma o que passou por ela. */
    function meu(c, outro) { return !!(donas[c] && donas[c][f]) && (outro === f || (!ehFilial(outro) && Object.keys(donas[c]).length === 1)); }
    var total = conta(function (id, outro) {
      return id === f || (ehCliente(id) && meu(id, outro));
    }, function (entra, outro) {
      if (!outro) return ['ajustes', entra ? 1 : -1];
      if (entra) return [ehMatriz(outro) ? 'deMatriz' : 'deOutros', 1];
      return [ehMatriz(outro) ? 'paraMatriz' : ehFornecedor(outro) ? 'paraFornecedor' : 'paraOutros', 1];
    });
    var det = [{ id: f, nome: nomeDe(f), tipo: 'filial', porTipo: conta(function (id) { return id === f; }) }]
      .concat(clientes.map(function (c) {
        /* As entregas e os recolhimentos do período, um a um. */
        var movimentos = [];
        linhas.forEach(function (m) {
          if (m.dia < de) return;
          var entregou = m.d === c && meu(c, m.o), recolheu = m.o === c && meu(c, m.d);
          if (entregou === recolheu) return;
          movimentos.push({ dia: m.dia, registro: m.r, sentido: entregou ? 'entregou' : 'recolheu',
                            tipo: mTipos[m.t] || m.t, q: m.q });
        });
        return { id: c, nome: nomeDe(c), tipo: 'cliente', movimentos: movimentos.reverse(),
          porTipo: conta(function (id, outro) { return id === c && meu(c, outro); }, function (entra, outro) {
            if (outro === f) return [entra ? 'entregue' : 'recolhido', 1];
            return ['ajustes', entra ? 1 : -1];
          }) };
      }));
    /* O primeiro dia com lançamento: os quadros da filial somam desde ele. */
    var primeiro = linhas.filter(function (m) { return m.o === f || m.d === f; })[0];
    /* O que entrou e saiu da filial no período, lançamento a lançamento, pela mesma fronteira
       do total (a filial com os clientes dela). Ajuste e perda ficam só na soma. */
    function daCasa(id, outro) { return id === f || (ehCliente(id) && meu(id, outro)); }
    var movimentos = [];
    linhas.forEach(function (m) {
      if (m.dia < de || !m.o || !m.d) return;
      var entrou = daCasa(m.d, m.o), saiu = daCasa(m.o, m.d);
      if (entrou === saiu) return;
      movimentos.push({ dia: m.dia, registro: m.r, tipo: mTipos[m.t] || m.t, q: m.q,
        sentido: entrou ? 'recebeu' : ehMatriz(m.d) ? 'devolveu' : ehFornecedor(m.d) ? 'fornecedor' : 'outros' });
    });
    return { id: f, nome: nomeDe(f), desde: primeiro ? primeiro.dia : ate, movimentos: movimentos.reverse(), porTipo: total, linhas: det.filter(function (x) { return temAlgo(x.porTipo); }) };
  }).filter(function (u) { return temAlgo(u.porTipo); });

  var fornecedores = unidades ? [] : (locais || []).map(function (l) { return String(l.ID); }).filter(ehFornecedor)
    .map(function (id) { return { id: id, nome: nomeDe(id), porTipo: conta(function (x) { return x === id; }) }; })
    .filter(function (x) { return temAlgo(x.porTipo); });

  /* Os clientes que dá para escolher: os das filiais à vista, pelo cadastro (*Definir
     unidades*) ou por já terem movimento com elas, mesmo que ainda zerados. */
  var clientes = (locais || []).filter(function (l) {
    var id = String(l.ID);
    if (!ehCliente(id)) return false;
    var temMovimento = filiais.some(function (f) { return donas[id] && donas[id][f]; });
    var cadastrado = l.Ativo !== false && (l.Unidades || []).map(String).some(function (u) { return filiais.indexOf(u) >= 0; });
    return temMovimento || cadastrado;
  }).map(function (l) { return { id: String(l.ID), nome: l.Nome }; })
    .sort(function (a, b) { return String(a.nome).localeCompare(String(b.nome), 'pt-BR'); });

  return { de: de, ate: ate, periodo: periodo, prazo: prazo, unidades: saida,
           fornecedores: fornecedores, clientes: clientes };
}

/** As cargas incomuns dos últimos `dias`, para a revisão do escritório. `visiveis` é o
 *  que a pessoa pode ver; `todos` é a régua (o histórico da operação inteira). */
function cargasIncomuns(visiveis, todos, locais, usuarios, agora, dias) {
  agora = agora || new Date();
  var h = contarHistorico(todos, agora);
  var desde = new Date(agora.getTime() - (dias || 30) * 864e5);
  var porLote = {};
  (visiveis || []).forEach(function (m) {
    if (m.Cancelado || m.Teste || m.Declaracao || m.ExcluidoEm) return;
    if (INCOMUM.tipos.indexOf(String(m.Tipo).toUpperCase()) < 0) return;
    if (!(m.DataRef instanceof Date) || m.DataRef < desde) return;
    var k = loteDo(m);
    if (!porLote[k]) porLote[k] = { m: m, qtd: 0 };
    porLote[k].qtd += Number(m.Qtd) || 0;
  });
  var porId = {}; (locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  var quem = {}; (usuarios || []).forEach(function (u) { quem[String(u.ID)] = u.Nome; });
  var out = [];
  Object.keys(porLote).forEach(function (k) {
    var m = porLote[k].m;
    var av = avisosIncomuns(h, { tipo: m.Tipo, origemId: m.OrigemID, destinoId: m.DestinoID,
                                 motorista: m.MotoristaNome || m.Motorista, lote: k }, locais);
    if (!av.length) return;
    out.push({ registro: m.Registro || m.ID, data: String(iso(m.DataRef)).slice(0, 10), tipo: m.Tipo,
               origem: (porId[String(m.OrigemID)] || {}).Nome || m.OrigemID,
               destino: (porId[String(m.DestinoID)] || {}).Nome || m.DestinoID,
               motorista: m.Motorista || m.MotoristaNome || '', usuario: quem[String(m.UsuarioID)] || '',
               qtd: porLote[k].qtd, avisos: av });
  });
  return out.sort(function (a, b) { return a.data < b.data ? 1 : a.data > b.data ? -1 : 0; });
}

function semAcentoSimples(s) {
  var v = String(s == null ? '' : s);
  return v.normalize ? v.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : v;
}

/* A CONTAGEM E A LINHA DE QUEM CONFERIU, pela MESMA regra que a tela usa: perfil
   `conferente`, sem acento e sem caixa — "CONFERENTE" e "Conferente" sao a mesma funcao
   escrita por duas pessoas em dias diferentes.
   O PERFIL VEM GRAVADO NA LINHA e, quando nao veio, sai do cadastro pelo id de quem
   lancou. E' a mesma busca que o `admin.html` faz em `papelDoLancamento`, e no mesmo
   cadastro: por isso uma linha que ninguem consegue classificar nao e' contagem de
   nenhum dos dois lados — ela cai em "saida" la' e nao e' marcada aqui. Duas regras
   diferentes sobre a mesma linha dariam uma contagem que o servidor esconde e a tela
   soma, ou o contrario. */
function ehContagem(m, usuarios) {
  var p = String((m && m.perfil) || '').trim();
  if (!p) {
    var u = acharUsuario(usuarios, m && m.usuarioId);
    p = String((u && u.Perfil) || '').trim();
  }
  return !!p && semAcentoSimples(p).trim().toLowerCase() === 'conferente';
}

/* A PENEIRA DA CONTAGEM, na porta — do mesmo jeito que `semDeclaracao`.
 *
 * A LINHA FICA, E SO' O NUMERO SAI. Apagar a linha faria a tela dizer "Sem conferencia"
 * numa carga que FOI conferida: uma mentira pior que a de hoje, porque manda alguem
 * procurar um conferente que ja' fez o trabalho. Quem recebeu so' a aba de lancamento
 * precisa saber que a carga foi conferida — e' a pergunta que aquela tela existe para
 * responder — e nao quanto.
 *
 * `contagemOculta` E A MARCA, e e' ela que sustenta a Situacao do outro lado: sem marca,
 * o par com o numero zerado cairia em "Sem quantidade", e o rank perderia a linha. */
function semContagem(linhas, usuarios) {
  return (linhas || []).map(function (m) {
    if (!m || m.declaracao || !ehContagem(m, usuarios)) return m;
    var copia = {};
    for (var k in m) {
      if (Object.prototype.hasOwnProperty.call(m, k)) copia[k] = m[k];
    }
    copia.qtd = null;
    copia.qtdEfetiva = null;
    copia.qtdConferida = null;
    copia.contagemOculta = true;
    return copia;
  });
}

/* A PENEIRA DA CONTAGEM CEGA, na porta — do mesmo jeito que `recorteTeste` e
   `recorteProprios`. Aplicada em cada consumidor, o proximo nasceria sem ela e
   entregaria a declaracao a quem nao pode ve-la, sem dar erro nenhum.
   OS DOIS LIVROS DE DECLARACAO passam por ela: o ensaio de uma declaracao continua
   sendo o numero que o motorista disse, e le-lo antes de contar estraga a contagem do
   mesmo jeito — inclusive durante o ensaio, que e quando se treina o habito. */
/* A DECLARACAO SAI DE MOVIMENTOS DE VEZ, e nao por filtro.
 *
 * Ela nao e movimento de caixa — e o que o motorista DISSE que trazia. Dentro de
 * Movimentos ela entrava nos cartoes de Saida, Retorno e Saldo, porque aqueles cartoes
 * somam o que chega ate eles: o estoque passava a contar duas vezes a mesma carga, uma
 * pela contagem do conferente e outra pela fala do motorista.
 *
 * TIRADA AQUI E NAO POR OPCAO DE FILTRO, de proposito. Por filtro, o pedido que nao
 * escolhesse base nenhuma continuaria trazendo tudo — e e esse o pedido que a tela faz
 * ao abrir. Sem opcao nenhuma, nao ha pedido que a traga: a contagem cega deixa de
 * depender de alguem lembrar de marcar. */
/* `dono` E A UNICA EXCECAO, e ela nao afrouxa nada: e a propria pessoa vendo o que ELA
 * mandou. A contagem cega protege o CONFERENTE de ler o numero do motorista antes de
 * contar — nao protege o motorista de si mesmo. Sem esta excecao, quem digitou 450 no
 * lugar de 540 nao tinha onde ver o erro, muito menos onde conserta-lo.
 * PELO ID DE QUEM LANCOU, e nunca pelo perfil: "motoristas veem declaracoes" daria a um
 * motorista a declaracao de outro, e ai a cega seria so a do conferente.
 * A rota de Movimentos chama SEM dono, e continua sem excecao nenhuma. */
function semDeclaracao(dados, dono) {
  var eu = String(dono == null ? '' : dono).trim();
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (m) {
    if (!ehDeclaracao(m)) return true;
    return !!eu && String(m.UsuarioID) === eu;
  });
  return copia;
}

/* OS DOIS MUNDOS DA CONCILIACAO, e cada um tem DUAS bases.
 *
 * O motorista declara num livro e o conferente conta em OUTRO: a declaracao de verdade
 * casa com a contagem da Base Producao, e o ensaio de uma declaracao casa com a
 * contagem da Base Teste Producao. Um filtro que trouxesse literalmente "so a base de
 * declaracao" traria metade de cada par, e a tela inteira diria "So declaracao" — que e
 * como se le uma carga que chegou e ninguem conferiu.
 *
 * O ID DO MUNDO E O DA BASE DE DECLARACAO DELE, para que o rotulo na tela seja o nome
 * que o cadastro ja usa. Quem escolhe "Base Declaracao" pede a conciliacao daquele
 * livro, e nao as linhas dele soltas. */
var MUNDOS = [
  { id: 'declaracao', nome: 'Base Declaração',       bases: ['declaracao', 'reais'] },
  { id: 'testeDecl',  nome: 'Base Teste Declaração', bases: ['testeDecl', 'teste'] }
];

/* VAZIO NAO TRAZ NADA — e esta funcao e a UNICA do projeto em que "vazio" nao quer
 * dizer "todas". A excecao e pensada, e o motivo e o que a distingue das outras
 * peneiras:
 *
 *   · motorista, situacao e tipo PENEIRAM o que ja veio. Vazias, elas nao abrem porta
 *     nenhuma: o que esta na tela ja estava autorizado a estar la.
 *   · esta escolhe QUAL LIVRO E LIDO. Vazia com o sentido de "todos", ela e uma
 *     permissao dada por omissao — e que cresce sozinha a cada livro novo, sem ninguem
 *     decidir nada. Hoje sao dois mundos; no dia em que houver um terceiro, quem nunca
 *     mexeu no filtro passaria a ler o terceiro tambem.
 *
 * E A MESMA REGRA QUE JA VALE PARA ESCREVER: quem tem mais de uma base para lancar
 * escolhe na hora, e o servidor RECUSA quando vem ambiguo. Ler segue a escrita.
 *
 * QUEM PEDE TEM DE DIZER. A rota recusa antes de chegar aqui; esta funcao e a segunda
 * tranca, para o dia em que alguem escrever um segundo consumidor e esquecer a
 * primeira — e ela tranca pela UNICA condicao que existe abaixo: um mundo so entra na
 * conta quando foi NOMEADO. Havia aqui um `if (!quais.length) return []` a mais, e ele
 * nao defendia de nada: com a lista vazia, nenhum mundo e nomeado e a resposta ja saia
 * vazia. Linha que nao muda resposta nenhuma e linha que nenhuma prova pode defender,
 * e que se le como se estivesse segurando algo. */
function recorteMundos(movimentos, pedidos) {
  var quais = (Array.isArray(pedidos) ? pedidos
               : String(pedidos == null ? '' : pedidos).split('|'))
    .map(function (x) { return String(x).trim(); })
    .filter(function (x) { return !!x; });
  var livros = {};
  MUNDOS.forEach(function (m) {
    if (quais.indexOf(m.id) >= 0) {
      m.bases.forEach(function (b) { livros[b] = true; });
    }
  });
  return (movimentos || []).filter(function (m) {
    return livros[baseDoMovimento(m)] === true;
  });
}

/* OS MUNDOS QUE O PEDIDO CITOU, e so os que existem. Um nome desconhecido nao vira
   "todos" nem erro silencioso: ele simplesmente nao esta na conta, e a rota recusa
   porque sobrou lista vazia. */
function mundosPedidos(pedido) {
  var quais = (Array.isArray(pedido) ? pedido
               : String(pedido == null ? '' : pedido).split('|'))
    .map(function (x) { return String(x).trim(); });
  return MUNDOS.filter(function (m) { return quais.indexOf(m.id) >= 0; })
    .map(function (m) { return m.id; });
}

/* QUEM PODE MEXER NUMA DECLARACAO — e so nela.
 *
 * A regra NAO vale para os lancamentos comuns: la continua valendo o prazo do proprio
 * autor mais a senha do escritorio, que e o que o campo usa o dia inteiro. Trocar
 * aquilo por esta lista tiraria do conferente o conserto do proprio engano dez minutos
 * depois de come-lo, que nao foi o que se pediu.
 *
 * GESTOR ENTRA JUNTO. Ele esta ACIMA do Gerente na lista de perfis, e deixa-lo de fora
 * faria o cargo mais alto ter menos poder que o de baixo — confirmado com quem pediu. */
var PERFIS_DECLARACAO = ['ADMIN', 'GESTOR', 'GERENTE'];

function podeAlterarDeclaracao(u) {
  return !!u && PERFIS_DECLARACAO.indexOf(String(u.Perfil || '').toUpperCase()) >= 0;
}

/* A TRANCA MORA NA ROTA, e o perfil vem do CADASTRO.
 *
 * Esconder o botao na tela e cadeado pintado na porta: o POST direto passa do mesmo
 * jeito. E lido do pedido, o perfil seria escrito por quem manda o pedido — que e
 * justamente quem a regra pretende barrar.
 *
 * FECHA O CAMINHO INTEIRO: corrigir, cancelar, excluir e restaurar. Posta so em
 * "excluir", a mesma linha sairia de circulacao por um cancelamento sem motivo. */
function barraDeclaracao(mov, usuarios, quem) {
  if (!mov || !ehDeclaracao(mov)) return null;
  if (podeAlterarDeclaracao(acharUsuario(usuarios, quem))) return null;
  return { ok: false, erro: 'Só Admin, Gestor ou Gerente pode alterar uma declaração de motorista.' };
}

/* O QUE CADA PESSOA PODE ALTERAR NOS LANCAMENTOS — uma marca por acao, no cadastro,
 * dada pelo administrador (29/10/2026, a pedido).
 *
 * As oito acoes sao as mesmas oito que pedem senha (`SENHAS_OPERACAO` em index.js), mais
 * CANCELAR, que nao pede senha. Sao DUAS chaves e as duas valem: a marca diz QUEM pode;
 * a senha CONFIRMA o gesto. Marcado sem a senha nao faz; com a senha e sem a marca,
 * tambem nao.
 *
 * UMA LISTA, e nao oito colunas: e' a convencao das outras listas do cadastro (marcar e'
 * conceder, nada marcado e' nada), e a proxima acao entra aqui sem migracao nova.
 *
 * O ADMIN PODE TUDO, SEMPRE, marcado ou nao: e' quem concede, e um admin sem marca
 * perderia ate' o excluir cadastro — a volta seria por SQL. Desativado nao pode nada.
 *
 * A TRANCA E' A ROTA, que le o CADASTRO — nunca o pedido. A tela so' esconde o botao de
 * quem vai levar a recusa. */
var ACOES_LANCAMENTO = [
  { id: 'corrigir', nome: 'Corrigir lançamento',
    diz: 'muda quantidade, data, local ou caixa de uma linha' },
  { id: 'corrigirCarga', nome: 'Corrigir a carga inteira',
    diz: 'as linhas todas de um registro de uma vez' },
  { id: 'restaurar', nome: 'Desfazer a última correção',
    diz: 'devolve a linha aos valores de antes da correção' },
  { id: 'cancelar', nome: 'Cancelar lançamento',
    diz: 'sai do saldo e fica no histórico, com o motivo — não apaga' },
  { id: 'excluir', nome: 'Excluir lançamento',
    diz: 'manda para a lixeira, e tira de lá' },
  { id: 'apagarFiltro', nome: 'Apagar o que está no filtro',
    diz: 'manda para a lixeira centenas de linhas de uma vez' },
  { id: 'excluirCadastro', nome: 'Excluir cadastro',
    diz: 'usuário, local, veículo, motorista, fornecedor ou tipo de caixa' },
  { id: 'documento', nome: 'Baixar canhoto ou foto',
    diz: 'entrega o endereço do arquivo' },
  /* O BACKUP (03/12/2026, a pedido): o arquivo com TODAS as tabelas, inclusive nomes,
     telefones e o hash das senhas. Nasce desmarcado para todo mundo; o ADMIN pode sempre. */
  { id: 'backup', nome: 'Baixar backup',
    diz: 'o arquivo com todos os dados do sistema' },
  /* CARGA JÁ RECEBIDA (29/12/2026, a pedido): depois da conferência na chegada, só quem tem
     esta marca (e o ADMIN) corrige, cancela ou exclui. Nasce desmarcada para todos. */
  { id: 'alterarRecebida', nome: 'Alterar carga já recebida',
    diz: 'corrigir, cancelar ou excluir depois que quem recebeu conferiu' },
  { id: 'darPerda', nome: 'Dar falta como perda',
    diz: 'encerra uma falta a apurar como caixa perdida, com o motivo' },
  { id: 'verEnviado', nome: 'Ver o enviado antes de conferir',
    diz: 'sem a marca, quem confere não vê na lista a carga da filial antes de contar' }
];

/* A LISTA DA PESSOA. Antes da coluna existir (`Acoes` ausente), vale o que valia: as
   tres de correcao para quem corrigia, e cancelar para quem cancelava — senao o deploy
   tiraria o conserto da operacao inteira ate' a migracao rodar. */
function acoesDe(u) {
  if (!u) return [];
  if (Array.isArray(u.Acoes)) return u.Acoes.map(String);
  var l = [];
  if (u.PodeCorrigir !== false) l.push('corrigir', 'corrigirCarga', 'restaurar');
  if (u.PodeCancelar === true) l.push('cancelar');
  return l;
}

function podeAcao(u, id) {
  if (!u || !ativo(u.Ativo)) return false;
  if (String(u.Perfil || '').toUpperCase() === 'ADMIN') return true;
  return podeItem(acoesDe(u), id);
}

function nomeDaAcao(id) {
  var a = ACOES_LANCAMENTO.filter(function (x) { return x.id === id; })[0];
  return a ? a.nome : id;
}

function barraAcao(usuarios, quem, id) {
  if (podeAcao(acharUsuario(usuarios, quem), id)) return null;
  return { ok: false, semPermissao: true,
    erro: 'Você não tem permissão para "' + nomeDaAcao(id) + '". Quem libera é o ' +
      'administrador, no seu cadastro.' };
}

/* CADA PESSOA SÓ ALTERA LANÇAMENTOS DAS UNIDADES MARCADAS (28/12/2026, a pedido). Vale para
 * corrigir, desfazer correção, cancelar e excluir. A lista é `AlterarEm`, no cadastro; nada
 * marcado = nenhuma; ADMIN pode sempre. Banco sem a coluna (`AlterarEm` ausente) usa as unidades
 * vistas, e sem elas ou com a Matriz, todas.
 * Entre duas casas, a carga é de quem ENVIOU e lançou: senão a filial mudaria a remessa que a
 * Matriz mandou (e a dívida dela junto). Quem tem a Matriz marcada altera o que toca a Matriz. */
function barraUnidade(dados, mov, quem) {
  var eu = acharUsuario(dados.usuarios, quem);
  if (!mov || !eu || ehAdministrador(eu)) return null;
  if (mov.ChegadaConferidaEm && !podeAcao(eu, 'alterarRecebida')) {
    return { ok: false, semPermissao: true,
      erro: 'Esta carga já foi recebida e conferida. Só o gestor autorizado altera.' };
  }
  var porId = {};
  (dados.locais || []).forEach(function (l) { porId[String(l.ID)] = l; });
  function matriz(id) {
    var l = porId[String(id)];
    return !!l && (l.Tipo === 'GALPAO' || /^matriz/i.test(l.Nome || ''));
  }
  function casa(id) {
    var l = porId[String(id)];
    return !!l && (l.Tipo === 'FILIAL' || l.Tipo === 'GALPAO');
  }
  function unidades(u) { return (u && Array.isArray(u.Unidades) ? u.Unidades : []).map(String); }
  var minhas;
  if (Array.isArray(eu.AlterarEm)) minhas = eu.AlterarEm.map(String);
  else {
    var vistas = unidades(eu);
    if (!vistas.length || vistas.some(matriz)) return null;
    minhas = vistas;
  }
  var temMatriz = minhas.some(matriz);
  function minha(id) { return minhas.indexOf(id) >= 0; }
  var de = String(mov.OrigemID || ''), para = String(mov.DestinoID || '');
  var proprio = String(mov.UsuarioID) === String(eu.ID);
  var naMatriz = temMatriz && (matriz(de) || matriz(para));
  var pode;
  if (mov.Tipo === 'AJUSTE' || mov.Tipo === 'PERDA') {
    pode = (minha(de) || minha(para)) && (proprio || temMatriz);
  } else if (naMatriz) {
    pode = true;
  } else if (!casa(de) && !casa(para)) {
    pode = temMatriz || (proprio && minhas.length > 0);
  } else if (minha(de)) {
    var autor = unidades(acharUsuario(dados.usuarios, mov.UsuarioID));
    pode = !casa(para) || proprio || (autor.indexOf(de) >= 0 && !autor.some(matriz));
  } else {
    pode = minha(para) && !casa(de);
  }
  if (pode) return null;
  return { ok: false, semPermissao: true,
    erro: 'Este lançamento não é de uma unidade que você pode alterar. Quem altera é quem ' +
      'enviou a carga ou a Matriz.' };
}

/* Os dois nomes de antes, que o resto do codigo e os testes ja' usam. */
function podeCancelarLancamento(u) { return podeAcao(u, 'cancelar'); }
function barraCancelamento(usuarios, quem) { return barraAcao(usuarios, quem, 'cancelar'); }

function recorteDeclaracao(dados, u) {
  if (veDeclaracao(u)) return dados;
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (m) {
    return !ehDeclaracao(m);
  });
  return copia;
}

/* EM QUE LIVRO ESTA LINHA ENTROU — um, entre os quatro.
 *
 * As duas perguntas que a linha responde sao DIFERENTES — "isto conta no estoque?" e
 * "isto e ensaio ou e de verdade?" —, e e por isso que os livros sao quatro e nao tres.
 * A linha ja guardava as duas respostas em colunas separadas; aqui elas viram o nome do
 * livro.
 *
 * UM LIVRO SO, e nao uma lista: com a declaracao de ensaio em dois livros ao mesmo tempo,
 * quem filtrasse "Base Teste Producao" receberia declaracao junto — e os dois sao coisas
 * que nao se somam.
 *
 * PRODUCAO E A AUSENCIA das outras marcas, e nao uma marca propria: uma linha que nao e
 * declaracao nem ensaio e a operacao. */
function baseDoMovimento(m) {
  var decl = ehDeclaracao(m);
  var ens = lancamentoDeTeste(m);
  if (decl && ens) return 'testeDecl';
  if (decl) return 'declaracao';
  return ens ? 'teste' : 'reais';
}

/**
 * O CAMINHO DE VOLTA: dado o livro, que marcas a linha precisa ter.
 *
 * `baseDoMovimento` LÊ em que livro a linha está; esta ESCREVE o livro nela. A correção
 * precisou da segunda: até aqui a base era decidida no instante do lançamento e nunca
 * mais, e um retorno lançado por engano na Produção só saía de lá por SQL no banco.
 *
 * AS DUAS ANDAM AMARRADAS POR UMA PROVA: para todo livro, `baseDoMovimento` das marcas
 * devolve o próprio livro. Escritas soltas, bastava um livro novo entrar numa e não na
 * outra para a correção mandar a linha para um lugar e a tela mostrá-la noutro — e as
 * duas estariam certas cada uma por si, que é o jeito de o erro durar.
 */
function marcasDaBase(id) {
  return { Teste: id === 'teste' || id === 'testeDecl',
           Declaracao: id === 'declaracao' || id === 'testeDecl' };
}

/* O NOME DO LIVRO sai de `BASES`, que é onde ele já mora: escrito de novo aqui, renomear
   um livro no cadastro deixaria o histórico dizendo o nome antigo para sempre — e
   histórico é justamente o que não se reescreve depois. */
function nomeDaBase(id) {
  var b = BASES.filter(function (x) { return x.id === id; })[0];
  return b ? b.nome : String(id == null ? '' : id);
}

/* Lançamento de teste é o de quem tem "teste" no perfil — decisão do usuário: o perfil é
   texto livre, então "Teste", "Motorista Teste" e "Conferente de teste" entram todos, sem
   precisar de uma chave separada no cadastro para manter em dia.

   Ele CONTA em tudo, como qualquer outro: saldo, aging, painel, extrato. A separação é um
   filtro de leitura, não uma exclusão. `Teste` do movimento é o que o servidor gravou no
   lançamento; o perfil guardado na linha cobre o que veio antes desta coluna existir. */
function temTeste(v) {
  return /teste/i.test(String(v == null ? '' : v));
}

/* O mesmo teste com o nome do que ele responde em cada lugar: no perfil, "é de teste?";
   num nome de local ou de caixa, a mesma pergunta. */
var ehPerfilTeste = temTeste;

/* Peso de ordenação: 0 para o que é real, 1 para o que é ensaio. Entra como PRIMEIRA
   chave de toda ordenação, então o ensaio afunda para o fim sem bagunçar a ordem de
   dentro de cada grupo. */
function pesoTeste(v) { return temTeste(v) ? 1 : 0; }

/* A matriz abre as listas ordenadas por nome. Não entra nas ordenadas por saldo — lá a
   ordem É a resposta (quem deve mais primeiro), e furar a fila com a matriz esconderia
   justamente o que aquele quadro existe para mostrar. */
function pesoMatriz(v) { return /matriz/i.test(String(v == null ? '' : v)) ? 0 : 1; }

function lancamentoDeTeste(m) {
  return m.Teste === true || ehPerfilTeste(m.Perfil);
}

/**
 * O LOTE: de qual REMESSA esta linha faz parte.
 *
 * Um toque em Enviar vira VÁRIAS linhas — uma por tipo de caixa. Na tela de campo isso
 * aparecia como cinco lançamentos, repetindo data, rota e motorista cinco vezes para uma
 * carga só. A chave daqui é o que permite juntá-las de novo sem adivinhar.
 *
 * Ela sai do `ClientKey`, que é a identidade do envio e não uma semelhança: o
 * `montarMovimento` grava `base + '-' + índice`, com o MESMO `base` para todos os itens
 * do mesmo envio. Tirando o último pedaço, sobra o envio.
 *
 * Linha SEM chave — as que vieram do Apps Script, antes de a fila offline existir — cai
 * no carimbo de gravação mais a viagem. Também é exato para um envio só, porque as linhas
 * dele nascem do mesmo `agora`; o que ele não separa são dois envios idênticos gravados
 * no mesmo instante, e para isso quem olha é quem agrupa: tipo de caixa repetido dentro
 * de um lote quer dizer que não era um lote só.
 */
function loteDo(m) {
  var ck = String((m && m.ClientKey) || '');
  var corte = ck.lastIndexOf('-');
  if (ck && corte > 0) return 'k:' + ck.slice(0, corte);
  return 'x:' + [iso(m.DataHora), m.Tipo, m.OrigemID, m.DestinoID,
                 m.UsuarioID, m.Motorista].join('|');
}

/* Recorte por BASE: 'todos' (padrão), ou uma lista de bases colada por "|" — 'reais',
   'teste', 'declaracao'. Devolve uma cópia rasa com os movimentos peneirados, para que
   `painel()` e companhia não precisem saber que o recorte existe.

   A DECLARAÇÃO NÃO PRECISA SER TIRADA AQUI: quem soma passa por `ativos()`, e é lá que
   ela fica de fora, num lugar só. Esta função é sobre o que se QUER VER. */
/* O TIPO DE CAIXA pedido pela tela (04/12/2026): `tipos` = ids separados por "|".
   Peneira os MOVIMENTOS na porta, como `recorteTeste`: o painel inteiro (saldo corrido,
   cartões, pessoas) sai só daqueles tipos. Vazio = todos (é filtro, não permissão). */
function recorteTipos(dados, tipos) {
  var pedidos = String(tipos == null ? '' : tipos).split('|')
    .map(function (x) { return String(x).trim(); }).filter(function (x) { return !!x; });
  if (!pedidos.length) return dados;
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (m) {
    return pedidos.indexOf(String(m.TipoCaixaID || '')) >= 0;
  });
  return copia;
}

function recorteTeste(dados, modo) {
  var pedidas = String(modo == null ? '' : modo).split('|')
    .map(function (x) { return String(x).trim(); })
    .filter(function (x) { return !!x && x !== 'todos'; });
  if (!pedidas.length) return dados;
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (x) {
    return pedidas.indexOf(baseDoMovimento(x)) >= 0;
  });
  return copia;
}

/**
 * O recorte de quem só vê o que lançou.
 *
 * Estreita `dados.movimentos` **na porta**, do mesmo jeito que `recorteTeste`, e por isso
 * tudo o que vem depois obedece sozinho: o Painel de Ativos, os saldos, os extratos e a
 * lista de Movimentos saem todos daqui.
 *
 * Filtrar só a lista de Movimentos seria pior do que não filtrar: as linhas sumiriam e os
 * mesmos números continuariam somados nos cartões logo acima — a pessoa veria o total do
 * galpão inteiro e uma tabela de três linhas, sem entender nem uma coisa nem outra.
 *
 * `usuarioId` vazio devolve os dados inteiros. É a convenção do projeto, e a única segura:
 * o contrário deixaria todo mundo com o painel vazio no dia em que a coluna nasceu.
 */
function recorteProprios(dados, quem) {
  /* `quem` e uma LISTA de ids — ou uma string com eles separados por virgula, que e como
     a tela manda. Antes era um id so, de quando a unica opcao era "so os proprios". */
  var ids = (Array.isArray(quem) ? quem : String(quem == null ? '' : quem).split(','))
    .map(function (x) { return String(x).trim(); })
    .filter(function (x) { return x !== ''; });
  if (!ids.length) return dados;
  var querido = {};
  ids.forEach(function (id) { querido[id] = true; });
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (m) {
    return querido[String(m.UsuarioID)];
  });
  return copia;
}

/* ================= POR ONDE A CARGA PASSOU =================
 *
 * A IRMA DE `recorteProprios`, e nao a substituta dela. As duas peneiram a mesma lista
 * por perguntas diferentes:
 *
 *   `recorteProprios`  — QUEM LANCOU. "Vejo os lancamentos do Nestor."
 *   `recorteLocais`    — POR ONDE PASSOU. "Vejo o que toca a Filial Maceio."
 *
 * O ESCRITORIO MANDOU O CASO: o gerente da matriz manda caixas para a Filial Maceio, e o
 * gerente de Maceio precisa ver o que chegou para ELE. Marcando o gerente da matriz em
 * "de quem ela ve os lancamentos", ele passava a ver TUDO o que aquela pessoa lanca —
 * Joao Pessoa, Ceasa, Recife, Caruaru. A peneira que existia nao fazia a pergunta certa.
 *
 * AS DUAS PONTAS CONTAM, e isto e' decisao e nao comodidade: o gerente de Maceio recebe
 * a carga (Maceio e' o DESTINO) e devolve a carga (Maceio e' a ORIGEM). Peneirando so'
 * pelo destino, ele veria o que chegou e nao veria o proprio retorno — metade da
 * operacao dele, e a metade que ele precisa conferir.
 *
 * VAZIA LIBERA, como toda lista de permissao deste projeto. Invertida, o dia do deploy
 * deixaria todo usuario com a tela vazia e ninguem relacionaria isso com uma coluna
 * nova.
 *
 * AS DUAS SE SOMAM, e a ordem nao importa: quem tiver as duas marcadas ve' os
 * lancamentos DAQUELAS pessoas que passaram por AQUELES locais.
 *
 * E O QUE A PROPRIA PESSOA LANCOU NUNCA SOME DA TELA DELA. A primeira versao tirava a
 * rota `meusLancamentos` do recorte inteiro, para proteger esse caso — e isso estava
 * errado por dois motivos, os dois descobertos na tela:
 *
 *   O NOME DA ROTA ENGANA. Ela nao e' "so' os meus": ela honra `UsuariosVistos` como as
 *   outras, e e' por ela que a tela Lancamentos do app de campo le'. Fora do recorte, o
 *   gerente de Maceio continuava vendo Natal, Caruaru, Recife e Joao Pessoa ali — a
 *   permissao existia e aquela tela passava por fora dela.
 *
 *   E EXCECAO DE ROTA E' A FORMA ERRADA DE DIZER ISSO. O que se quer proteger nao e' uma
 *   TELA, e' um LANCAMENTO: o que a pessoa fez. Dito como excecao de rota, a protecao
 *   vale demais numa tela e de menos nas outras — e some no dia em que alguem escrever a
 *   oitava rota. Dito aqui, vale em toda tela, sem ninguem ter de lembrar.
 *
 * SEM `dono` ELA PENEIRA TUDO, e e' assim que as contas do painel a chamam: la' nao ha
 * "quem lancou" a proteger, ha' um recorte a aplicar. */
function recorteLocais(dados, usuario, dono) {
  var lista = Array.isArray(usuario && usuario.Unidades) ? usuario.Unidades : [];
  if (!lista.length) return dados;
  var querida = {};
  lista.forEach(function (x) { querida[String(x)] = true; });
  var meu = String(dono == null ? '' : dono).trim();
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = (dados.movimentos || []).filter(function (m) {
    if (meu && String(m.UsuarioID) === meu) return true;
    return querida[String(m.OrigemID)] || querida[String(m.DestinoID)];
  });
  return copia;
}

/* OS DOIS RECORTES DE LANCAMENTO, NUMA CHAMADA SO'.
 *
 * Eram duas peneiras para lembrar de por em sete rotas, e a esquecida numa delas e'
 * exatamente o defeito que este projeto ja' cometeu: a rota `movimentos` passou meses
 * sem recorte nenhum porque quem o mandava era a TELA, e a tela esquecia. Um motorista
 * habilitado a ver so' os proprios lancamentos via a operacao inteira.
 *
 * Com uma chamada so', a rota nova nasce com as duas ou com nenhuma — e nenhuma se ve'
 * na primeira olhada. Uma delas faltando nao se ve' nunca.
 *
 * NAO HA EXCECAO DE ROTA, e isso foi uma correcao. A primeira versao tirava
 * `meusLancamentos` daqui para proteger o que a propria pessoa lancou — e com isso a
 * tela Lancamentos do app de campo ficou inteira fora da permissao: o gerente de Maceio
 * seguia vendo Natal, Caruaru e Recife ali. A protecao mudou de lugar: ela e' do
 * LANCAMENTO, dentro de `recorteLocais`, e por isso vale em toda rota sem ninguem ter
 * de lembrar. */
function recorteLancamentos(dados, usuarios, quem) {
  return recorteLocais(
    recorteProprios(dados, idsVisiveis(usuarios, quem)),
    acharUsuario(usuarios, quem),
    quem);
}

/**
 * De quem esta pessoa vê os lançamentos — a lista pronta para o recorte.
 *
 * Três respostas, e a ordem importa:
 *   - não vê lançamento nenhum  → devolve o id dela mesma antecedido de nada que exista,
 *     e quem chama trata pelo `verLancamentos`;
 *   - lista vazia               → **todos**, a convenção do projeto;
 *   - lista com ids            → só esses. Marcar só ela mesma é o antigo "só os próprios".
 */
function usuariosVistosDe(u) {
  var lista = Array.isArray(u && u.UsuariosVistos) ? u.UsuariosVistos : [];
  /* A compatibilidade com o `so_proprios` antigo mora AQUI, num lugar só: quem tinha a
     marca velha e ainda não tem lista vê a si mesmo. A migração já converte no banco;
     isto cobre o intervalo entre o deploy e a migração rodar. */
  if (!lista.length && u && u.SoProprios === true && u.ID) return [String(u.ID)];
  return lista.map(String);
}

/* NINGUEM: um id que cadastro nenhum tem. Ele e o jeito de dizer "esta pessoa nao ve
   lancamento de ninguem" usando o MESMO caminho de "ela ve os destes tres" — sem ele,
   esse caso precisaria de um `if` proprio em cada rota, e o `if` esquecido numa delas e
   exatamente o defeito que esta mudanca veio consertar. */
var NINGUEM = '__ninguem__';

/**
 * DE QUEM ESTA PESSOA VE OS LANCAMENTOS — decidido AQUI, a partir do cadastro.
 *
 * Antes quem decidia era o navegador: a tela lia a permissao da sessao, montava a lista
 * e a mandava no pedido; o servidor obedecia. Duas consequencias, e as duas aconteceram:
 *
 *   1. A TELA QUE ESQUECE MOSTRA TUDO. A lista de Movimentos nao mandava recorte nenhum,
 *      e um motorista habilitado a ver apenas os proprios lancamentos via a operacao
 *      inteira — cinco outras telas mandavam, e por isso o defeito passou despercebido.
 *   2. O RECORTE ERA UM PEDIDO, e nao uma regra: quem montasse o pedido a mao escolhia o
 *      proprio recorte.
 *
 * Agora o pedido diz apenas QUEM esta perguntando, e o recorte sai do cadastro.
 *
 * SEM IDENTIDADE, NINGUEM: a rota devolve lista vazia em vez da base inteira. Esta e a
 * unica escolha segura para o valor que falta — o contrario transforma qualquer
 * esquecimento futuro no mesmo vazamento de novo.
 *
 * ISTO NAO E AUTENTICACAO, e nao adianta fingir que e: a API continua sem nenhuma, e
 * quem souber o id de outra pessoa pode perguntar como ela. O que esta regra elimina e a
 * classe de defeito em que a TELA decide o que pode ver.
 */
function idsVisiveis(usuarios, quem) {
  var id = String(quem == null ? '' : quem).trim();
  if (!id) return [NINGUEM];
  var u = (usuarios || []).filter(function (x) { return String(x.ID) === id; })[0];
  /* Cadastro apagado no meio da sessao: nao ve mais nada. Devolver tudo aqui seria
     premiar justamente o pedido que nao corresponde a ninguem. */
  if (!u) return [NINGUEM];
  if (u.VerLancamentos === false) return [NINGUEM];
  /* Lista vazia quer dizer TODOS — a convencao do projeto, e a unica segura: invertida,
     o dia em que a coluna nascesse vazia no banco ninguem veria nada. */
  return usuariosVistosDe(u);
}

/* A RECUSA QUE E' SUCESSO, e so' ela: o banco barrou a linha porque o MESMO lancamento
   (mesmo `client_key`) ja' esta' gravado — a fila do celular reenviou. Chave primaria
   repetida e' outra coisa: o lancamento nao entrou. Ver o `catch` de `gravarMovimento`. */
function ehReenvioDuplicado(corpo, status) {
  var t = String(corpo || '');
  if (t.indexOf('23505') < 0 && status !== 409) return false;
  return /client_key/i.test(t);
}

function novoId(prefixo, existentes) {
  var largura = prefixo === 'M' ? 6 : 3;
  var max = 0;
  existentes.forEach(function (x) {
    var n = parseInt(String(x.ID || '').replace(/\D/g, ''), 10);
    if (!isNaN(n) && n > max) max = n;
  });
  var num = String(max + 1);
  while (num.length < largura) num = '0' + num;
  return prefixo + num;
}

/** Alfabeto sem caracteres que se confundem (0/o, 1/l) — o token é lido e digitado por gente. */
function novoToken(rnd) {
  var abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  var r = rnd || Math.random;
  var s = '';
  for (var i = 0; i < 10; i++) s += abc.charAt(Math.floor(r() * abc.length));
  return s;
}

/* ============================ login ============================ */

/* Uma frase só para "não existe" e para "senha errada". Mensagens diferentes contam a quem
   está tentando se aquele e-mail existe na empresa. */
var ERRO_ACESSO = 'Usuário ou senha incorretos.';
var ERRO_PIN = 'Nome ou senha incorretos.';

function normal(v) { return String(v == null ? '' : v).trim().toLowerCase(); }

/**
 * Quem entra no painel do escritório.
 *
 * Antes era consequência do perfil: ADMIN e GALPAO entravam, e não havia como separar o
 * conferente que precisa ver os números do que só lança no galpão. Agora é uma chave por
 * pessoa. ADMIN fica sempre de fora da chave — senão dá para trancar o último
 * administrador do lado de fora, e a volta seria por SQL no banco.
 */
/* QUEM É ADMINISTRADOR, num lugar só. A mesma pergunta era feita solta em três lugares,
   cada um escrevendo `String(u.Perfil).toUpperCase() === 'ADMIN'` por conta própria — e
   a quarta cópia é a que esquece o `toUpperCase`. */
function ehAdministrador(u) {
  return !!u && String(u.Perfil == null ? '' : u.Perfil).toUpperCase() === 'ADMIN';
}

function podeVerPainel(u) {
  if (!u || u.Ativo === false) return false;
  if (ehAdministrador(u)) return true;
  return u.AcessoPainel === true;
}

/**
 * De onde e para onde esta pessoa pode lançar. Segue a convenção de `peneirarPor`.
 */
function locaisPermitidos(ids, locais) {
  return peneirarPor(ids, locais);
}

/* ================= O ARRANJO DA TELA, NA PESSOA =================
 *
 * Ordem de colunas, de filtros, de cartoes e de graficos, e quais colunas estao
 * escondidas. Morava so' no navegador, e por isso o que o admin arrumava no computador
 * nao chegava ao celular dele.
 *
 * SO' AS CHAVES DE ARRANJO, e nao qualquer coisa: a coluna e' lida inteira a cada
 * visita, e uma rota que guardasse o que viesse viraria deposito. A LARGURA fica de
 * fora de proposito (`qdc_larg_*` nao passa): ela depende do tamanho da tela.
 *
 * `_v` marca que a pessoa ja' sincronizou uma vez. Sem ela nao ha como distinguir
 * "nunca guardou nada aqui" de "guardou e depois voltou ao padrao" — e no primeiro
 * caso a tela sobe o que o navegador ja' tinha, no segundo ela obedece. */
var CHAVE_ARRANJO = /^qdc_(ordem|cols)_[a-z0-9_]{1,60}$/;

function preferenciasDe(u) {
  var p = u && u.Preferencias;
  return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
}

function juntarArranjo(atuais, valores) {
  if (!valores || typeof valores !== 'object' || Array.isArray(valores)) {
    return { ok: false, erro: 'Nada para guardar.' };
  }
  var nova = {};
  Object.keys(atuais || {}).forEach(function (k) {
    if (k === '_v' || CHAVE_ARRANJO.test(k)) nova[k] = atuais[k];
  });
  var chaves = Object.keys(valores);
  for (var i = 0; i < chaves.length; i++) {
    var k = chaves[i], v = valores[k];
    if (!CHAVE_ARRANJO.test(k)) return { ok: false, erro: 'Preferência desconhecida: ' + k };
    if (v === null || v === undefined) { delete nova[k]; continue; }
    if (!Array.isArray(v) || v.length > 100) return { ok: false, erro: 'Arranjo inválido: ' + k };
    var limpa = [];
    for (var j = 0; j < v.length; j++) {
      var id = String(v[j] == null ? '' : v[j]);
      if (!id || id.length > 80) return { ok: false, erro: 'Arranjo inválido: ' + k };
      limpa.push(id);
    }
    nova[k] = limpa;
  }
  if (Object.keys(nova).length > 60) return { ok: false, erro: 'Arranjo grande demais.' };
  nova._v = 1;
  return { ok: true, preferencias: nova };
}

function sessaoDe(u) {
  return {
    id: u.ID, nome: u.Nome, perfil: normalizarPerfil(u.Perfil),
    /* A foto de quem está logada, para o círculo do rodapé e o da barra. Sem ela na
       sessão, a lateral mostraria as iniciais de quem já pôs foto — e a pessoa
       concluiria que a foto não salvou. */
    foto: u.Foto || '',
    localPadrao: u.LocalPadrao, acessoPainel: podeVerPainel(u),
    /* QUANDO O ESCRITORIO REDEFINIU A CREDENCIAL. A sessao guarda o valor que valia na
       hora em que a pessoa entrou; a renovacao compara com o de agora e, diferindo,
       encerra a sessao. Sem isto, redefinir a senha de alguem nao tirava essa pessoa de
       dentro — ela seguia lancando, e a senha nova so' valia no proximo login.
       VAZIO E' "NAO SEI", e nao "nunca": sessao aberta antes desta coluna existir nao
       tem carimbo, e expulsa-la seria deslogar a equipe inteira no deploy. */
    credencialEm: u.CredencialEm || '',
    /* SE ESTA PESSOA CORRIGE LANCAMENTO. Na sessao porque quem decide se MOSTRA o botao
       e' a tela, e ela so' tem a sessao na mao. A tranca de verdade continua na rota. */
    podeCorrigir: podeItem(acoesDe(u), 'corrigir'),
    /* O QUE ELA PODE ALTERAR, a lista crua do cadastro. O ADMIN pode tudo sempre, e
       quem soma as duas coisas e' o `Q.podeAcao` da tela. `podeCorrigir` e
       `podeCancelar` continuam, derivados da lista, para a tela velha em cache. */
    podeCancelar: podeItem(acoesDe(u), 'cancelar'),
    acoes: acoesDe(u),
    /* O ARRANJO DA TELA viaja na sessao: e' por ela que o celular recebe a ordem que o
       computador gravou. */
    preferencias: preferenciasDe(u),
    saidas: Array.isArray(u.Saidas) ? u.Saidas : [],
    destinos: Array.isArray(u.Destinos) ? u.Destinos : [],
    /* DE ONDE A CAIXA VOLTA. Lista propria desde 14/10/2026: antes a origem do retorno
       lia `destinos`, e os dois rotulos do cadastro queriam dizer uma coisa na Saida e a
       oposta no Retorno. */
    retornos: Array.isArray(u.Retornos) ? u.Retornos : [],
    // Mesma convenção das outras: lista vazia quer dizer NENHUM — marcar é conceder.
    tiposCaixa: Array.isArray(u.TiposCaixa) ? u.TiposCaixa : [],
    motoristas: Array.isArray(u.Motoristas) ? u.Motoristas : [],
    veiculos: Array.isArray(u.Veiculos) ? u.Veiculos : [],
    fornecedores: Array.isArray(u.Fornecedores) ? u.Fornecedores : [],
    // Idem: vazia = todas. E o celular esconde a aba que nao esta aqui.
    operacoes: Array.isArray(u.Operacoes) ? u.Operacoes : [],
    /* Em quais locais ela ajusta. Esquecido aqui, a tela do painel ofereceria todos
       os locais e a gravacao recusaria — a pessoa preenche o formulario inteiro para
       levar um nao no fim. */
    ajustes: Array.isArray(u.Ajustes) ? u.Ajustes : [],
    unidades: Array.isArray(u.Unidades) ? u.Unidades : [],
    /* A TELA PRECISA SABER DISTO PARA ESCONDER A ABA. Ela nao decide nada — quem decide
       sao as duas rotas —, mas um botao que leva a uma tela vazia e' um convite ao
       clique que nao vai a lugar nenhum. */
    confereChegada: podeConferirChegada(u),
    // As abas do painel do escritorio, mesma convencao.
    abas: Array.isArray(u.Abas) ? u.Abas : [],
    /* Painel restrito: entra no painel, mas so enxerga o que ela mesma lancou. Mantido
       para nao quebrar sessao ja guardada; quem manda agora e `usuariosVistos`. */
    soProprios: u.SoProprios === true,
    /* JA VIU O TUTORIAL? E o que decide se o app de campo abre no tutorial ou direto
       nos lancamentos. Vem na sessao porque a decisao e tomada na abertura, antes de
       qualquer outra ida a rede — buscando-a depois, a pessoa veria o app por um
       instante e seria jogada para o tutorial com o dedo ja a caminho de um botao. */
    viuTutorial: u.ViuTutorial === true,
    /* AS DUAS BASES VAO NA SESSAO porque e o app de campo que precisa delas: com as
       duas marcadas, a tela de lancamento pergunta em qual delas o lancamento entra.
       Buscadas numa ida a rede na hora de gravar, o app ficaria sem a pergunta
       justamente quando o galpao esta sem sinal — que e quando ele mais lanca. */
    baseTeste: u.Teste === true,
    baseProducao: u.BaseProducao === true,
    baseDeclaracao: u.BaseDeclaracao === true,
    baseTesteDeclaracao: u.BaseTesteDeclaracao === true,
    /* SE JA VIU A APRESENTACAO. Vai na sessao porque e ela que decide o que a tela de
       boas-vindas mostra no instante seguinte ao login — esperar a `equipe` chegar para
       descobrir faria a apresentacao piscar para quem ja a viu. */
    /* Se ve lancamentos, e de quem. Lista vazia = TODOS. */
    verLancamentos: u.VerLancamentos !== false,
    usuariosVistos: usuariosVistosDe(u),
    /* Se esta pessoa consegue entrar no app de lancamento. Sem PIN o `loginPorPin` recusa,
       entao o painel usa isto para decidir se mostra a porta de volta — porta que leva a
       uma recusa e pior do que porta nenhuma.

       Vai o SIM ou NAO, nunca o PIN. */
    temPin: !!String(u.PIN == null ? '' : u.PIN).trim()
  };
}

/** Acha por e-mail, apelido de login ou nome completo — o usuário digita o que lembrar. */
/**
 * A sessão de uma pessoa, relida do cadastro. É o que deixa a permissão mudada valer sem
 * a pessoa sair e entrar: a sessão guardada no aparelho é uma foto do login, e sozinha
 * ela congela o que valia naquele dia.
 *
 * Devolve `null` para quem não existe ou está inativo — as duas coisas querem dizer
 * "não tem mais sessão", e quem chama trata igual.
 *
 * Só a sessão: nada de e-mail, telefone, documento ou senha. É estritamente menos do que
 * a `equipe` já devolve.
 */
function meuAcesso(usuarios, id) {
  var alvo = String(id == null ? '' : id);
  if (!alvo) return null;
  var u = (usuarios || []).filter(function (x) { return String(x.ID) === alvo; })[0];
  if (!u || u.Ativo === false) return null;
  return sessaoDe(u);
}

function acharPorIdentificador(usuarios, ident) {
  var alvo = normal(ident);
  if (!alvo) return null;
  return usuarios.filter(function (u) {
    if (u.Ativo === false) return false;
    return normal(u.Email) === alvo || normal(u.Usuario) === alvo || normal(u.Nome) === alvo;
  })[0] || null;
}

/**
 * Login do escritório. A comparação do hash é injetada porque este arquivo não importa nada:
 * é o que permite rodar os testes sem `crypto` e sem rede.
 */
function loginPorSenha(usuarios, ident, senha, conferir) {
  var u = acharPorIdentificador(usuarios, ident);
  if (!u || !u.SenhaHash) return { ok: false, erro: ERRO_ACESSO };
  if (!conferir(senha, u.SenhaHash)) return { ok: false, erro: ERRO_ACESSO };
  // Senha que o admin definiu: a pessoa entra, mas a tela pede a troca antes de seguir.
  return { ok: true, usuario: sessaoDe(u), trocarSenha: u.SenhaProvisoria === true };
}

/** Login do campo: nome digitado + PIN curto. Sem lista de usuários na tela. */
function loginPorPin(usuarios, ident, pin) {
  var u = acharPorIdentificador(usuarios, ident);
  if (!u) return { ok: false, erro: ERRO_PIN };
  var informado = String(pin == null ? '' : pin).trim();
  if (!informado || String(u.PIN || '').trim() !== informado) return { ok: false, erro: ERRO_PIN };
  return { ok: true, usuario: sessaoDe(u), trocarSenha: u.PinProvisorio === true };
}

/**
 * UMA PORTA SO. A pessoa digita usuário e segredo; aqui se descobre qual é qual.
 *
 * Antes eram duas telas com dois pedidos diferentes, e quem abria o endereço errado
 * levava "usuário ou senha incorretos" — uma mensagem que não falava do erro de
 * verdade, que era a porta.
 *
 * A ordem importa: tenta a SENHA primeiro, depois o PIN. Ao contrário, alguém cuja
 * senha longa fosse por acaso seis dígitos entraria sempre como PIN, e perderia o
 * painel sem entender por quê.
 *
 * O `via` volta junto, e não é enfeite: **o painel continua exigindo a senha**. O que
 * o PIN protege é o lançamento, que fica registrado com nome e hora e pode ser
 * corrigido; o painel vê a operação inteira e mexe em cadastro. Se o PIN abrisse o
 * painel, a porta única teria rebaixado a tranca do escritório à do galpão — e sem
 * ninguém pedir. Quem decide PARA ONDE ir é o papel; a credencial decide até onde.
 */
function loginUnico(usuarios, ident, segredo, conferir) {
  var texto = String(segredo == null ? '' : segredo);
  if (!String(ident == null ? '' : ident).trim() || !texto) {
    return { ok: false, erro: ERRO_ACESSO };
  }
  var porSenha = loginPorSenha(usuarios, ident, texto, conferir);
  if (porSenha.ok) { porSenha.via = 'senha'; return porSenha; }
  var porPin = loginPorPin(usuarios, ident, texto);
  if (porPin.ok) { porPin.via = 'pin'; return porPin; }
  /* Uma mensagem só para os dois fracassos: dizer qual das duas falhou contaria a
     quem estiver testando se aquele identificador existe, e com que credencial. */
  return { ok: false, erro: ERRO_ACESSO };
}

/* ============================ montagem de movimento ============================ */

/**
 * Valida o pedido e devolve as linhas a gravar — sem tocar em banco.
 * `ctx` = { movimentos, agora, clientKeysExistentes:{chave:id}, assinaturaUrl, fotoUrl }
 * Devolve { ok, linhas:[], jaExistiam:[], status } ou { ok:false, erro }.
 */
/* ================= O FORNECEDOR DA CARGA =================
 *
 * O FORNECEDOR E' O PROPRIO MOTORISTA, e essa foi a virada. A primeira versao pedia um
 * campo a parte no lancamento, lido de um cadastro proprio de fornecedores. Na operacao
 * de verdade quem chega com a carga do fornecedor E' o motorista dele, ja' cadastrado
 * com nome, apelido, placa e rotas — e digitar o fornecedor de novo era a mesma
 * informacao pedida duas vezes, com duas chances de divergir.
 *
 * ENTAO A REGRA MUDOU DE PERGUNTA: quando o lancamento toca um local marcado, o que se
 * exige nao e' mais um NOME digitado — e' que quem dirigiu seja um motorista do tipo
 * FORNECEDOR, cadastrado. O campo saiu da tela, e a coluna `Fornecedor` do movimento
 * passa a ser preenchida pelo servidor a partir do motorista: um dado so', uma fonte
 * so'.
 *
 * AS DUAS PONTAS CONTAM. Na saida o fornecedor e' o DESTINO; no retorno, a ORIGEM. Uma
 * regra que olhasse so' um lado deixaria metade da operacao sem conferencia — e seria a
 * metade que varia conforme a tela.
 *
 * AJUSTE E PERDA ficam de fora: nascem no escritorio, mexem no saldo de um local so' e
 * nao sao viagem de caixa. Exigir motorista neles trancaria o administrador fora do
 * proprio ajuste.
 *
 * Devolve a frase do erro, ou null quando esta' tudo certo. */
function ehMotoristaFornecedor(m) {
  return !!m && String(m.Tipo || '').toUpperCase() === 'FORNECEDOR';
}

/* QUEM E' ESTE MOTORISTA NO CADASTRO, procurado pelo nome de TRABALHO — que e' o que o
   movimento grava — e tambem pelo nome do cadastro, para as linhas gravadas antes de o
   apelido existir continuarem podendo ser corrigidas. As duas portas levam ao mesmo
   cadastro. */
function acharMotorista(motoristas, nome) {
  var alvo = String(nome == null ? '' : nome).trim().toLowerCase();
  if (!alvo) return null;
  return (motoristas || []).filter(function (m) {
    var n = String(m.Nome || '').trim().toLowerCase();
    var ap = String(m.Apelido || '').trim().toLowerCase();
    return n === alvo || (ap && ap === alvo);
  })[0] || null;
}

function pontasQuePedemFornecedor(p, locais) {
  var tipo = String(p.tipo || '').toUpperCase();
  if (tipo === 'AJUSTE' || tipo === 'PERDA') return [];
  function local(id) {
    if (!id) return null;
    return (locais || []).filter(function (l) {
      return String(l.ID) === String(id);
    })[0] || null;
  }
  return [local(p.origemId), local(p.destinoId)].filter(function (l) {
    return l && l.PedeFornecedor === true;
  });
}

/* O FORNECEDOR SAI DO CADASTRO DE FORNECEDORES, e nao mais do de motoristas.
 *
 * POR QUE MUDOU: os vinte e oito estavam cadastrados nos DOIS lugares, e o lado do
 * motorista eram cascas — zero CPF, zero CNH, zero telefone, zero placa, zero rota
 * marcada. O unico campo preenchido era `Empresa`, e o que estava escrito nele era a
 * LOCALIDADE ("Fornecedor - Macaparana"): faltando onde por o dado, o escritorio dobrou
 * um campo para ele caber. Campo dobrado e' sintoma de cadastro errado — e era o de
 * motorista que estava errado para esta gente.
 *
 * O CADASTRO DE FORNECEDORES tem exatamente o que falta: Nome, Apelido e Localidade,
 * preenchida nos vinte e oito.
 *
 * A BUSCA E' A MESMA DE MOTORISTA — nome de trabalho ou nome do cadastro —, de
 * proposito: sao a mesma pergunta feita a outra lista, e duas formas de procurar um
 * nome divergem no primeiro acento. */
function acharFornecedor(fornecedores, nome) {
  return acharMotorista(fornecedores, nome);
}

function conferirFornecedor(p, locais, fornecedores) {
  var pontas = pontasQuePedemFornecedor(p, locais);
  if (!pontas.length) return null;

  var nome = String(p.motorista || '').trim();
  if (!nome) {
    return 'Escolha o fornecedor: ' + pontas[0].Nome +
      ' só recebe lançamento com um fornecedor do cadastro.';
  }
  var f = acharFornecedor(fornecedores, nome);
  if (!f) {
    return 'Fornecedor fora do cadastro: ' + nome +
      '. Cadastre-o em Cadastros → Fornecedores para poder lançar nele.';
  }
  /* INATIVO NAO ENTRA EM LANCAMENTO NOVO, e continua escrito nos antigos. E' a mesma
     regra de todo cadastro daqui, e e' ela que deixa aposentar um fornecedor sem
     reescrever o historico. */
  if (!ativo(f.Ativo)) {
    return 'Fornecedor inativo: ' + nome +
      '. Reative-o em Cadastros → Fornecedores para lançar nele.';
  }
  return null;
}

/* O NOME DO FORNECEDOR QUE VAI PARA A LINHA, derivado do CADASTRO — e nao digitado.
 *
 * Derivado AQUI, no servidor, e nao mandado pela tela: a tela esconder o campo e'
 * conveniencia, e um POST direto chegaria sem ele. Com uma fonte so', a coluna
 * `Fornecedor` de Movimentos nunca pode discordar da coluna `Motorista` da mesma linha.
 *
 * E' o nome de TRABALHO — o apelido quando existe —, o mesmo que a coluna Motorista
 * guarda: duas grafias da mesma pessoa partiriam o relatorio em dois. */
/* A CARGA QUE TOCA UMA FILIAL TEM DONO, e ate aqui nao havia onde dizer de quem.
 *
 * SAO DOIS CAMINHOS PARA A MESMA COLUNA, e e' de proposito que ela e' UMA so':
 *
 *   DERIVADO — a perna toca o local marcado `PedeFornecedor`, e entao o fornecedor E' o
 *   motorista, lido do cadastro. A tela nem mostra o campo. E' o caminho de sempre.
 *
 *   ESCOLHIDO — a perna toca uma FILIAL, e o escritorio diz de quem e' a carga. Aqui o
 *   motorista nao responde a pergunta: quem leva as caixas do Geraldo para Maceio e' um
 *   motorista da casa.
 *
 * A LISTA E FECHADA CONTRA O CADASTRO nos dois casos, e e' isso que faz os dois
 * caminhos darem o mesmo tipo de valor: nome livre vira grafia diferente do mesmo
 * fornecedor, e o extrato parte um em dois.
 *
 * O PEDIDO SO' E LIDO ONDE ELE PODE FALAR. Numa viagem que nao toca filial nenhuma, um
 * POST montado a mao nao tem onde injetar um nome — a funcao nem chega a olhar o campo.
 * E' a mesma guarda do caminho derivado, dita para o caminho novo. */
/* A PONTA DE LONGE, e nao as duas — a mesma regra da tela, dita de novo aqui porque
   esconder o campo e' conveniencia e um POST montado a mao passa por cima dela.
   NA SAIDA E O DESTINO; NO RETORNO, A ORIGEM. A pergunta "de quem e' esta carga" e'
   sobre O OUTRO LADO da viagem, e nao sobre a casa que esta' lancando.
   MEDIDO NA TELA: a Matriz Sao Vicente esta' cadastrada como tipo FILIAL. Olhando as
   duas pontas, uma saida da Matriz para um CLIENTE aceitaria o nome de um fornecedor —
   e essa perna CRUZA a fronteira, entao ela contaria como divida dele. O campo nao
   aparece ali na tela; a guarda e' o que impede que apareca pela porta dos fundos. */
function pontaDeFilial(p, locais) {
  var tipo = String((p && p.tipo) || '').toUpperCase();
  var longe = tipo === 'DEVOLUCAO' ? (p && p.origemId) : (p && p.destinoId);
  return tipoDoLocal(locais, longe) === 'FILIAL';
}

function fornecedorDoMovimento(p, locais, fornecedores) {
  if (!pontasQuePedemFornecedor(p, locais).length) {
    /* O CAMINHO NOVO, e so' ele: nome escolhido, perna de filial, cadastro conferido.
       Faltando qualquer um dos tres, a coluna fica VAZIA — que e' o pior caso aceitavel,
       porque vazio se ve'. */
    var pedido = String((p && p.fornecedorFilial) || '').trim();
    if (!pedido || !pontaDeFilial(p, locais)) return '';
    var fil = acharFornecedor(fornecedores, pedido);
    return fil ? String(fil.Nome || fil.Apelido || '').trim() : '';
  }
  var f = acharFornecedor(fornecedores, p.motorista);
  if (!f) return '';
  /* O NOME DO CADASTRO, e nao o apelido.
     As duas colunas da linha respondem perguntas diferentes: `Motorista` diz QUEM
     DIRIGIU, pelo nome de trabalho — e' por ele que o galpao chama a pessoa —, e
     `Fornecedor` diz DE QUEM E A CARGA, que e' o que vai para a cobranca. Com o apelido
     nas duas, a linha mostra "Mundinho | Mundinho": o mesmo texto repetido, e nenhuma
     das duas perguntas respondida por inteiro. */
  return String(f.Nome || f.Apelido || '').trim();
}

/* ================= OS DOIS NOMES, COMO A TELA OS MOSTRA =================
 *
 * O movimento guarda o nome COPIADO — e' isso que faz o historico sobreviver a um
 * cadastro apagado, e nao muda. O que muda aqui e' a LEITURA: estando a pessoa no
 * cadastro, a tela mostra o que o cadastro diz HOJE.
 *
 * POR QUE: o escritorio renomeia. Trocado o apelido de um fornecedor, as linhas
 * antigas continuavam com o texto de ontem e as novas saiam com o de hoje — o mesmo
 * sitio partido em dois no relatorio, e os dois plausiveis.
 *
 * O QUE CADA COLUNA RESPONDE:
 *   Motorista  -> o APELIDO, o nome de trabalho de quem dirigiu;
 *   Fornecedor -> o NOME do cadastro, que e' o que se cobra.
 *
 * SUMINDO DO CADASTRO, VALE O QUE ESTA GRAVADO. E' a garantia que o projeto sempre deu
 * e que esta funcao nao tira: quem foi apagado continua escrito na linha, com o nome
 * que tinha no dia. Sem este `||`, apagar um cadastro esvaziaria a coluna de todas as
 * viagens dele — apagar o cadastro reescreveria o passado.
 *
 * E A COLUNA FORNECEDOR SO' E' RESOLVIDA QUANDO A LINHA JA' TEM UMA: numa viagem comum
 * ela e' vazia, e buscar o nome no cadastro de fornecedores ali inventaria um
 * fornecedor para uma carga que nao tinha nenhum — bastaria a mesma pessoa aparecer
 * nos dois cadastros.
 */
/* ================= DE QUEM E' ESTA CARGA =================
 *
 * UMA RESPOSTA SO', e tres telas bebendo dela. Eram tres leituras da mesma coluna:
 * a lista de Movimentos resolvia o nome contra o cadastro, a visao de Fornecedores
 * agrupava pelo TEXTO CRU gravado, e o ciclo da carga casava devolucao com remessa por
 * um terceiro criterio. A mesma pessoa aparecia escrita de um jeito numa tela e de
 * outro na vizinha — e as duas estavam certas cada uma por si, que e' o jeito de o erro
 * durar.
 *
 * O GALPAO MOSTROU O PRECO: "Geraldo" e "Geraldo Fonseca" lado a lado na lista de
 * fornecedores, um com a saida e o outro com o retorno, e cada um com um deficit que
 * ninguem conseguia cobrar.
 *
 * DUAS PORTAS PARA O CADASTRO, como `nomesDaLinha` ja' fazia: o texto da coluna
 * Fornecedor e o da coluna Motorista. A linha guarda TEXTO, e nao id — e' o que a faz
 * sobreviver a um cadastro apagado —, e o preco e' que trocar o texto no cadastro
 * cortaria o fio se houvesse so' uma porta.
 *
 * E A COLUNA VAZIA NUMA PERNA QUE TOCA FORNECEDOR E' DERIVADA DO MOTORISTA. Aqui esta'
 * a parte nova, e ela merece ser dita devagar:
 *
 *   A regra da casa e' "O FORNECEDOR E' O PROPRIO MOTORISTA" — quem chega com a carga
 *   do fornecedor e' o motorista dele, cadastrado. E' assim que o servidor preenche a
 *   coluna HOJE, em `fornecedorDoMovimento`. As linhas gravadas ANTES dessa regra
 *   existir ficaram com a coluna vazia, e sao invisiveis na visao de fornecedores: um
 *   retorno sem dono nao abate deficit de ninguem, e o fornecedor segue devendo caixas
 *   que ja devolveu.
 *
 *   ENTAO NAO E' UM PALPITE: e' a MESMA derivacao do lancamento, aplicada na leitura
 *   das linhas antigas. O limite esta' dito: so' vale quando uma PONTA da viagem e' um
 *   local marcado com `PedeFornecedor`. Numa viagem comum a coluna continua vazia, e
 *   buscar o nome no cadastro ali inventaria um fornecedor para uma carga que nao tinha
 *   nenhum — bastaria a mesma pessoa aparecer nos dois cadastros.
 *
 * SEM `locais` ELA NAO DERIVA NADA, e isso e' de proposito: quem chama sem a lista
 * recebe o comportamento antigo — texto gravado, resolvido contra o cadastro — em vez
 * de uma derivacao feita as cegas. */
function pontaDeFornecedor(m, locais) {
  if (!m || !locais) return false;
  return pontasQuePedemFornecedor(
    { tipo: m.Tipo, origemId: m.OrigemID, destinoId: m.DestinoID }, locais).length > 0;
}

function fornecedorDaCarga(m, fornecedores, locais) {
  var gravado = String((m && m.Fornecedor) || '').trim();
  var doMotorista = String((m && m.Motorista) || '').trim();
  if (gravado) {
    var f = acharFornecedor(fornecedores, gravado) ||
            acharFornecedor(fornecedores, doMotorista);
    /* O NOME DO CADASTRO manda; sumindo a pessoa de la', vale o que esta' gravado. E' a
       garantia que o projeto sempre deu: apagar o cadastro nao reescreve o passado. */
    return f ? (String(f.Nome || f.Apelido || '').trim() || gravado) : gravado;
  }
  if (!pontaDeFornecedor(m, locais)) return '';
  var fm = acharFornecedor(fornecedores, doMotorista);
  return fm ? String(fm.Nome || fm.Apelido || '').trim() : '';
}

function nomesDaLinha(m, motoristas, fornecedores, locais) {
  var gravado = String((m && m.Motorista) || '').trim();
  var gravadoForn = String((m && m.Fornecedor) || '').trim();
  /* DUAS PORTAS PARA O MESMO CADASTRO, e e' isto que faz o renome chegar nas linhas
     ja' gravadas.
     A linha guarda TEXTO, e nao id — e' o que a faz sobreviver a um cadastro apagado.
     O preco e' que trocar o texto no cadastro corta o fio: gravado o apelido de ontem,
     `acharFornecedor` nao acha mais ninguem com ele.
     ENTAO SE PROCURA PELOS DOIS TEXTOS que a linha guarda: o da coluna Motorista e o da
     coluna Fornecedor. Como a coluna Fornecedor passou a guardar o NOME do cadastro —
     que e' o que menos muda —, trocar o apelido deixa de cortar o fio.
     O LIMITE, dito em voz alta: mudando o nome E o apelido de uma vez, nenhuma das duas
     portas acha, e a linha mostra o que esta' gravada. E' o mesmo piso de sempre. */
  function doCadastro(txt) {
    if (!txt) return null;
    return acharMotorista(motoristas, txt) || acharFornecedor(fornecedores, txt);
  }
  /* A COLUNA MOTORISTA SO' SE RESOLVE PELO TEXTO DELA, e nunca pelo da coluna
     Fornecedor. Achar o fornecedor por aquele outro texto nao autoriza reescrever QUEM
     DIRIGIU: numa linha corrigida a mao, em que o motorista e' outro, a tela passaria a
     mostrar o nome do fornecedor ao volante — e seria uma mentira sobre a pessoa, que e'
     o tipo de erro que este sistema existe para nao cometer.
     Foi uma prova desta bancada que pegou isso; o preco esta' logo abaixo, escrito.
     MOTORISTAS PRIMEIRO, que e' o caso comum; o fornecedor entra depois porque ele
     tambem dirige, e desde que saiu do cadastro de motoristas e' la' que ele esta'. */
  var pessoa = doCadastro(gravado);
  var apelido = pessoa ? String(pessoa.Apelido || pessoa.Nome || '').trim() : '';
  return {
    motorista: apelido || gravado,
    /* A MESMA RESPOSTA DAS OUTRAS DUAS TELAS, e nao uma copia dela: duas leituras da
       mesma coluna divergem na primeira que for mexida, e as duas sao plausiveis. */
    fornecedor: fornecedorDaCarga(m, fornecedores, locais)
  };
}

/* OS MOTIVOS DE AJUSTE que existem. Lista fechada: texto livre aqui viraria um motivo
   por grafia, e o relatório de compras perderia as linhas escritas diferente. */
var MOTIVOS_AJUSTE = ['COMPRA'];
function motivoDoAjuste(v) {
  var m = String(v || '').trim().toUpperCase();
  return MOTIVOS_AJUSTE.indexOf(m) >= 0 ? m : '';
}

function montarMovimento(p, ctx) {
  var tipo = String(p.tipo || '').toUpperCase();
  if (TIPOS_MOV.indexOf(tipo) < 0) return { ok: false, erro: 'Tipo de movimento inválido: ' + tipo };

  var itens = p.itens;
  if (typeof itens === 'string') { try { itens = JSON.parse(itens); } catch (e) { itens = null; } }
  if (!itens || !itens.length) itens = [{ tipoCaixaId: p.tipoCaixaId, qtd: p.qtd }];
  /* COMPRA DE CAIXAS é um AJUSTE com motivo: no razão credita o destino como qualquer
     ajuste — saldo, aging e extrato não precisam de conta nova —, e o motivo separa a
     caixa comprada da correção de saldo. Só vale em AJUSTE; em outro tipo, é ignorado. */
  var motivo = tipo === 'AJUSTE' ? motivoDoAjuste(p.motivo) : '';
  // Ajuste aceita negativo (corrigir saldo inicial errado); os outros, só positivo.
  // Compra também só positivo: não se compra caixa a menos.
  itens = itens.filter(function (i) {
    return tipo === 'AJUSTE' && !motivo ? Number(i.qtd) !== 0 : Number(i.qtd) > 0;
  });
  if (!itens.length) return { ok: false, erro: 'Informe a quantidade de caixas.' };

  var origem = String(p.origemId || '');
  var destino = String(p.destinoId || '');
  if (tipo === 'SAIDA' || tipo === 'TRANSFERENCIA') {
    if (!origem || !destino) return { ok: false, erro: 'Informe origem e destino.' };
    if (origem === destino) return { ok: false, erro: 'Origem e destino não podem ser o mesmo local.' };
  } else if (tipo === 'DEVOLUCAO') {
    if (!origem || !destino) return { ok: false, erro: 'Informe de qual cliente/filial vieram as caixas e para onde foram.' };
    if (origem === destino) return { ok: false, erro: 'Origem e destino não podem ser o mesmo local.' };
  } else if (tipo === 'PERDA') {
    if (!origem) return { ok: false, erro: 'Informe o local que perdeu as caixas.' };
    destino = '';
  } else if (tipo === 'AJUSTE') {
    if (!destino) return { ok: false, erro: 'Informe o local do ajuste.' };
    origem = '';
  }

  var perfil = String(p.perfil || '');   // podeConferir() cuida da caixa
  // A regra central: contagem feita no cliente não baixa saldo sozinha.
  var status = String(p.status || '').toUpperCase();
  if (!status) {
    // Invertido de propósito: em vez de listar quem gera AGUARDANDO, pergunta quem pode
    // conferir. Dá no mesmo para os perfis antigos, e perfil novo entra pelo lado seguro —
    // esquecer de acrescentar alguém aqui passa a significar "a contagem dele espera
    // conferência", e não "a contagem dele baixa saldo sozinha".
    /* A etapa de conferência saiu da operação: o app de campo não tem mais a aba, e
       ela era o único lugar onde uma devolução era confirmada. Deixar nascer AGUARDANDO
       sem ninguém para confirmar travaria a caixa na conta do cliente para sempre. */
    status = 'CONFIRMADO';
  }

  var agora = ctx.agora || new Date();
  var dataRef = p.dataRef ? data(p.dataRef) : agora;
  var existentes = ctx.clientKeysExistentes || {};
  var base = p.clientKey ? String(p.clientKey) : ('K' + agora.getTime() + '-' + novoId('M', ctx.movimentos));

  var linhas = [], jaExistiam = [];
  var proximos = ctx.movimentos.slice();
  /* O REGISTRO E UM SO PARA O ENVIO INTEIRO, e sai da PRIMEIRA linha dele.
     Por que herdado e nao uma sequencia propria: o id da linha e chave primaria, entao
     dois envios simultaneos nao conseguem gravar o mesmo — e o registro herda essa
     defesa de graca. Numerado a parte, com o 'maior + 1' lido antes de gravar, ele seria
     o unico codigo do sistema sem protecao contra repeticao, e dois R000012 diferentes
     acabam com a unica coisa que o codigo serve para fazer.
     O preco e que os numeros pulam de quatro em quatro numa carga de quatro caixas. Ele
     e um codigo, e nao uma contagem. */
  itens.forEach(function (item, idx) {
    var ck = base + '-' + idx;
    if (existentes[ck]) { jaExistiam.push({ id: existentes[ck], duplicado: true }); return; }
    var id = novoId('M', proximos);
    var linha = {
      ID: id,
      ClientKey: ck,
      /* Preenchido depois do laco, quando se sabe qual foi a primeira linha GRAVADA:
         num reenvio em que parte dos itens ja existe, a primeira do laco nao e a
         primeira do envio. */
      Registro: '',
      DataHora: agora,
      DataRef: dataRef,
      Tipo: tipo,
      OrigemID: origem || null,
      DestinoID: destino || null,
      TipoCaixaID: String(item.tipoCaixaId || ''),
      Qtd: Number(item.qtd),
      QtdConferida: status === 'CONFIRMADO' ? Number(item.qtd) : null,
      Status: status,
      Romaneio: String(p.romaneio || ''),
      UsuarioID: String(p.usuarioId || '') || null,
      Perfil: perfil || null,
      Obs: String(p.obs || ''),
      Motorista: String(p.motorista || '').trim() || null,
      /* O COMPLETO CAI NO CURTO quando nao vier: e o que acontece com quem nao tem
         apelido, e com qualquer tela antiga que ainda mande um nome so. Deixar nulo
         aqui faria a coluna do relatorio nascer vazia para metade dos lancamentos. */
      MotoristaNome: String(p.motoristaNome || p.motorista || '').trim() || null,
      /* A PLACA, na mesma forma do cadastro: sem hífen, sem espaço, em caixa alta.
         Se o movimento guardasse "abc-1d23" e o cadastro "ABC1D23", um relatório
         por veículo listaria o mesmo carro duas vezes.
         A REGRA É A MESMA DA CORREÇÃO, e por isso mora fora daqui: escrita nos dois
         lugares, ela divergiria no primeiro ajuste que só um deles recebesse. */
      Veiculo: placa(p.veiculo) || null,
      /* O NOME, e nao o id: a mesma decisao do motorista e da placa. O cadastro pode
         ser renomeado ou sair de uso, e o que ja saiu do galpao continua dizendo de
         quem era a caixa.
         VEM DO `ctx`, E NUNCA DO PEDIDO. O fornecedor e' DERIVADO do motorista, e quem
         deriva e' a rota, contra o cadastro. Lendo `p.fornecedor`, um pedido montado a
         mao escreveria o nome que quisesse na coluna — e ela passaria a discordar da
         coluna Motorista da mesma linha, as duas plausiveis. Ignorando o pedido, o pior
         caso vira uma coluna VAZIA, que se ve'. */
      Fornecedor: String((ctx && ctx.fornecedor) || '').trim() || null,
      Motivo: motivo || null,
      Rota: String(p.rota || '').trim() || null,
      AssinaturaURL: ctx.assinaturaUrl || null,
      FotoURL: ctx.fotoUrl || null,
      ConferidoEm: status === 'CONFIRMADO' ? agora : null,
      ConferidoPor: status === 'CONFIRMADO' ? (String(p.usuarioId || '') || null) : null,
      Cancelado: false,
      MotivoCancel: null,
      /* O lançamento pode SUBIR para teste, nunca descer. O ctx vem do cadastro (perfil
         com "teste" no nome) e é o piso: quem é usuário de ensaio não consegue passar um
         lançamento por real, nem por engano nem por payload adulterado. Por cima disso, o
         escritório marca um ajuste como ensaio quando quiser — é o caso de quem tem
         perfil real e está só experimentando. */
      Teste: ctx.teste === true || p.teste === true || String(p.teste) === 'true',
      /* SÓ DO CADASTRO, e nunca do payload: "isto é declaração" não é uma escolha que se
         faça lançamento a lançamento. Aceitar do pedido abriria o caminho para um
         retorno de verdade entrar como informação — e sumir do estoque sem sumir da
         tela. */
      Declaracao: ctx.declaracao === true
    };
    linhas.push(linha);
    proximos.push(linha);
  });

  /* E AQUI O ENVIO GANHA O NOME DELE. Uma volta a mais depois do laco, e nao dentro:
     dentro, a primeira iteracao ainda nao sabe se vai gravar alguma coisa — um envio
     inteiro pode cair no `jaExistiam` e nao ter linha nenhuma. */
  var reg = linhas.length ? 'R' + String(linhas[0].ID).replace(/[^0-9]/g, '') : '';
  linhas.forEach(function (l) { l.Registro = reg; });

  return { ok: true, linhas: linhas, jaExistiam: jaExistiam, status: status,
           registro: reg };
}

/* ================= O QUE CHEGOU E NINGUEM CONTOU =================
 *
 * O ESCRITORIO NUNCA CONFERIU UMA CHEGADA. Quando a matriz manda 500 para Maceio, o
 * estoque da filial sobe 500 — o numero que a MATRIZ disse. Chegando 480, ninguem pega:
 * a filial fica 20 acima para sempre, e nao havia tela que perguntasse.
 *
 * A CARGA, E NAO A LINHA. Um registro sao tres ou quatro linhas, uma por tipo de caixa,
 * e quem esta' na doca conta a carga inteira de uma vez. Linha a linha, a mesma viagem
 * viraria quatro perguntas iguais e a quarta seria respondida no automatico.
 *
 * SO' O QUE CHEGOU EM CASA NOSSA, e so' o que veio de FORA dela: uma perna que comeca e
 * termina na mesma casa nao chegou em lugar nenhum.
 *
 * A DECLARACAO FICA DE FORA: ela existe como linha e nao existe como movimento — contar
 * a palavra do motorista seria conferir a carga contra ela mesma.
 *
 * E O QUE JA FOI CONTADO SAI DA LISTA, pela marca propria da chegada. `qtd_conferida` e
 * `conferido_por` nascem preenchidas no lancamento, e deduzir "a casa contou" delas
 * seria ler uma coincidencia. */
/* A CONFERÊNCIA QUE COMEÇA NA PRIMEIRA SAÍDA (23/12/2026, a pedido).
 * Filial marcada com `ConferirNaPrimeiraSaida` só passa a ter fila depois de lançar a
 * primeira saída a um cliente. Entra a última remessa da Matriz até aquele dia (ela viaja
 * na véspera ou de madrugada, e é a que abasteceu a saída) e tudo o que vier depois.
 * Calculado na hora: cancelar ou excluir a saída desliga de novo. Teste e declaração não
 * ligam. Recebe os lançamentos da operação INTEIRA, e não o recorte de quem pergunta.
 * Devolve, por filial marcada, o dia `desde` (AAAA-MM-DD) ou null se ainda não começou. */
function inicioDasConferencias(movimentos, locais) {
  var saida = {}, marcadas = {};
  (locais || []).forEach(function (l) {
    if (l.ConferirNaPrimeiraSaida === true && String(l.Tipo).toUpperCase() === 'FILIAL') {
      marcadas[String(l.ID)] = null;
    }
  });
  var validos = naoCancelados(movimentos).filter(function (m) {
    return !m.Teste && !m.ExcluidoEm && !ehDeclaracao(m) && m.DataRef;
  });
  function dia(m) { return iso(m.DataRef).slice(0, 10); }
  validos.forEach(function (m) {
    var o = String(m.OrigemID || '');
    if (!(o in marcadas) || String(tipoDoLocal(locais, m.DestinoID)).toUpperCase() !== 'CLIENTE') return;
    if (!saida[o] || dia(m) < saida[o]) saida[o] = dia(m);
  });
  var matriz = {};
  (locais || []).forEach(function (l) {
    if (String(l.Tipo).toUpperCase() === 'GALPAO' || /^matriz/i.test(l.Nome || '')) matriz[String(l.ID)] = true;
  });
  Object.keys(saida).forEach(function (f) {
    var remessa = '';
    validos.forEach(function (m) {
      if (String(m.DestinoID) !== f || !matriz[String(m.OrigemID)]) return;
      if (m.Tipo === 'PERDA' || m.Tipo === 'AJUSTE') return;
      var d = dia(m);
      if (d <= saida[f] && d > remessa) remessa = d;
    });
    marcadas[f] = remessa || saida[f];
  });
  return marcadas;
}

function aConferirNaChegada(movimentos, locais, tipos, usuarios, p) {
  p = p || {};
  var casa = String(p.local == null ? '' : p.local).trim();
  var mLocais = mapaNomes(locais), mTipos = mapaTipos(tipos);
  var mUsers = mapaNomes(usuarios);
  var porReg = {}, ordem = [];

  naoCancelados(movimentos).forEach(function (m) {
    if (ehDeclaracao(m)) return;
    if (m.ChegadaConferidaEm) return;
    var destino = String(m.DestinoID || '');
    if (!destino) return;
    if (casa && destino !== casa) return;
    if (!ehCasaNossa(tipoDoLocal(locais, destino))) return;
    /* NEM TODO MOVIMENTO E UMA CHEGADA. Perda e ajuste nascem no escritorio e nao tem
       carga para contar; e a perna que nao sai do lugar nao chegou de parte nenhuma. */
    if (m.Tipo === 'PERDA' || m.Tipo === 'AJUSTE') return;
    if (String(m.OrigemID || '') === destino) return;
    if (p.inicio && !m.Teste && destino in p.inicio &&
        (!p.inicio[destino] || iso(m.DataRef).slice(0, 10) < p.inicio[destino])) return;

    var reg = String(m.Registro || '') || ('#' + String(m.ID));
    if (!porReg[reg]) {
      porReg[reg] = {
        registro: reg,
        dataRef: iso(m.DataRef),
        tipo: m.Tipo,
        origemId: String(m.OrigemID || ''), origem: nome(mLocais, m.OrigemID),
        destinoId: destino, destino: nome(mLocais, destino),
        motorista: String(m.Motorista || '').trim(),
        veiculo: String(m.Veiculo || '').trim(),
        fornecedor: String(m.Fornecedor || '').trim(),
        lancadoPor: nome(mUsers, m.UsuarioID),
        /* QUANDO FOI DIGITADA, e nao a data do movimento: `dataRef` e' a data da
           VIAGEM — a do romaneio —, e `DataHora` e' o instante em que alguem lancou. As
           duas quase sempre diferem, e e' justamente a diferenca que interessa a quem
           esta' na doca: uma carga de ontem lancada agora chegou antes de existir no
           sistema. `iso` ja' carrega a hora; quem a corta e' o `soData`. */
        lancadoEm: iso(m.DataHora),
        declarado: 0, linhas: [],
        cega: ehEnvioDeFilial(m, locais)
      };
      ordem.push(reg);
    }
    var carga = porReg[reg];
    var alt = ultimaAlteracao(m, mUsers);
    if (alt && alt.por) carga.alteradaPor = alt.por;
    var q = Number(m.Qtd) || 0;
    carga.declarado += q;
    carga.linhas.push({ id: m.ID, caixa: nome(mTipos, m.TipoCaixaID),
                        tipoCaixaId: String(m.TipoCaixaID || ''), declarado: q });
  });

  /* A MAIS VELHA PRIMEIRO: e' a que esta' esperando ha mais tempo, e a fila da doca e'
     essa. Pela mais nova, a carga antiga desceria para o fim da lista toda vez que uma
     nova chegasse, e nunca seria contada. */
  return ordem.map(function (r) { return porReg[r]; }).sort(function (a, b) {
    return a.dataRef < b.dataRef ? -1 : (a.dataRef > b.dataRef ? 1 : 0);
  });
}

/* ENVIO DE FILIAL À MATRIZ (29/12/2026, a pedido): a perna que ganhou contagem sem ver o
   enviado, situação em Lançamentos e a trava do Retorno. As marcas valem a partir de
   RECEBIMENTO_DESDE: carga antiga sem conferência não passa a travar nem a esperar. */
var RECEBIMENTO_DESDE = new Date('2026-12-29T00:00:00-03:00').getTime();
function ehEnvioDeFilial(m, locais) {
  return !!m && ['DEVOLUCAO', 'AJUSTE', 'PERDA'].indexOf(m.Tipo) < 0 &&
    String(tipoDoLocal(locais, m.OrigemID)).toUpperCase() === 'FILIAL' &&
    !ehMatriz(locais, m.OrigemID) && ehMatriz(locais, m.DestinoID);
}
function doFluxoNovo(m) {
  return !!m.DataHora && new Date(m.DataHora).getTime() >= RECEBIMENTO_DESDE;
}
/* Enquanto há envio da filial esperando conferência, o RETORNO dela não entra: as mesmas
   caixas sairiam duas vezes. Só 7 dias, para carga esquecida não travar para sempre. */
function barraRetorno(p, movimentos, locais, quem, agora) {
  if (String(p.tipo || '').toUpperCase() !== 'DEVOLUCAO') return null;
  if (quem && (ehAdministrador(quem) || podeAcao(quem, 'alterarRecebida'))) return null;
  var desde = (agora || new Date()).getTime() - 7 * 864e5;
  var m = naoCancelados(movimentos).filter(function (x) {
    return !x.Teste && !x.Declaracao && !x.ChegadaConferidaEm && doFluxoNovo(x) &&
      new Date(x.DataHora).getTime() >= desde &&
      String(x.OrigemID) === String(p.origemId) && String(x.DestinoID) === String(p.destinoId) &&
      ehEnvioDeFilial(x, locais);
  })[0];
  if (!m) return null;
  return { ok: false, retornoBloqueado: true,
    erro: 'Retorno bloqueado: a carga ' + (m.Registro || m.ID) + (m.Motorista ? ' (' + m.Motorista + ')' : '') +
      ' desta filial está esperando conferência. Confira na Entrada, para as caixas não contarem ' +
      'duas vezes. Se for outra carga, a filial lança ou o gestor libera.' };
}
/* Onde está o envio, para quem mandou: 'aguardando', 'recebida', 'falta' ou 'sobra'. */
function situacaoDoEnvio(m, locais) {
  if (!ehEnvioDeFilial(m, locais) || m.Cancelado || m.ExcluidoEm || m.Declaracao) return '';
  if (!m.ChegadaConferidaEm) return doFluxoNovo(m) ? 'aguardando' : '';
  var c = efetiva(m), q = Number(m.Qtd) || 0;
  return c < q ? 'falta' : (c > q ? 'sobra' : 'recebida');
}
/* O QUE AS FILIAIS DESPACHARAM E A MATRIZ AINDA NÃO CONTOU, para o aviso de todos da Matriz.
 * Sem quantidade nem tipo: a contagem é cega. Quem é só de filial não recebe. */
function enviosACaminho(movimentos, locais, usuarios, u) {
  var unidades = ((u && u.Unidades) || []).map(String);
  if (!u || u.Ativo === false ||
      (unidades.length && !unidades.some(function (id) { return ehMatriz(locais, id); }))) return [];
  var mLocais = mapaNomes(locais), mUsers = mapaNomes(usuarios), por = {}, ordem = [];
  movimentos.forEach(function (m) {
    if (m.Cancelado || m.ExcluidoEm || m.Teste || m.Declaracao || m.ChegadaConferidaEm) return;
    if (!doFluxoNovo(m) || !ehEnvioDeFilial(m, locais)) return;
    var k = String(m.Registro || m.ID);
    if (por[k]) return;
    por[k] = { registro: k, origem: nome(mLocais, m.OrigemID), motorista: m.Motorista || '',
      veiculo: m.Veiculo || '', enviadoPor: nome(mUsers, m.UsuarioID), lancadoEm: iso(m.DataHora) };
    ordem.push(por[k]);
  });
  return ordem;
}
/* Cargas de filial canceladas há pouco: o conferente precisa saber se as caixas chegarem. */
function enviosCancelados(movimentos, locais, usuarios, agora) {
  var desde = (agora || new Date()).getTime() - 2 * 864e5;
  var mLocais = mapaNomes(locais), por = {}, ordem = [];
  movimentos.forEach(function (m) {
    if (!m.Cancelado || m.ExcluidoEm || m.Teste || m.Declaracao || m.ChegadaConferidaEm) return;
    if (!doFluxoNovo(m) || new Date(m.DataHora).getTime() < desde || !ehEnvioDeFilial(m, locais)) return;
    var k = m.Registro || m.ID;
    if (por[k]) return;
    por[k] = { registro: k, origem: nome(mLocais, m.OrigemID), motorista: m.Motorista || '',
               veiculo: m.Veiculo || '', motivo: m.MotivoCancel || '' };
    ordem.push(por[k]);
  });
  return ordem;
}

/* ================= FALTA A APURAR (29/12/2026, a pedido) =================
 * A filial sai devendo o que ENVIOU, a Matriz recebe o que CONTOU, e a diferença vira um
 * movimento à parte para o local `APURAR` (ou dele, na sobra), com o motorista da carga. Saldo,
 * extrato e acerto não precisaram de conta nova. `client_key` 'falta:<id>' amarra a linha à
 * carga (e impede gravar duas); 'apurado:<id>' é o desfecho dela. */
var LOCAL_APURAR = 'APURAR';

function ehDeApuracao(m) { return /^(falta|apurado):/.test(String((m && m.ClientKey) || '')); }

function linhaDeApuracao(base, extra) {
  var l = {
    Tipo: 'TRANSFERENCIA', Status: 'CONFIRMADO', Cancelado: false, Declaracao: false,
    Teste: base.Teste === true, TipoCaixaID: base.TipoCaixaID, UsuarioID: base.UsuarioID,
    Perfil: base.Perfil || '', Motorista: base.Motorista || '',
    MotoristaNome: base.MotoristaNome || '', Veiculo: base.Veiculo || ''
  };
  Object.keys(extra).forEach(function (k) { l[k] = extra[k]; });
  return l;
}

/* Depois da contagem: o que gravar (novas) e o que acertar (já existiam, de tentativa anterior). */
function montarFaltas(movs, patches, p) {
  var porId = {}, porChave = {};
  movs.forEach(function (m) {
    porId[String(m.ID)] = m;
    if (m.ClientKey) porChave[String(m.ClientKey)] = m;
  });
  var agora = p.agora || new Date();
  var base = (p.movimentosBase || movs).slice(), novas = [], acertos = [], falta = 0, sobra = 0, reg = '';
  patches.forEach(function (x) {
    var mov = porId[String(x.id)];
    if (!mov || !ehEnvioDeFilial(mov, p.locais) || mov.Declaracao) return;
    var dif = (Number(mov.Qtd) || 0) - (Number(x.patch.QtdConferida) || 0);
    if (!dif) return;
    if (dif > 0) falta += dif; else sobra -= dif;
    var campos = { OrigemID: dif > 0 ? mov.OrigemID : LOCAL_APURAR,
                   DestinoID: dif > 0 ? LOCAL_APURAR : mov.OrigemID, Qtd: Math.abs(dif),
                   Diferenca: 'APURAR', DiferencaObs: String(p.obs || '').trim(),
                   Cancelado: false, ChegadaConferidaEm: agora,
                   ChegadaConferidaPor: String(p.usuarioId || '') || null };
    var chave = 'falta:' + mov.ID;
    if (porChave[chave]) { acertos.push({ id: porChave[chave].ID, patch: campos }); return; }
    var id = novoId('M', base);
    if (!reg) reg = 'R' + id.replace(/[^0-9]/g, '');
    campos.ID = id; campos.ClientKey = chave; campos.Registro = reg;
    campos.DataHora = agora; campos.DataRef = mov.DataRef;
    campos.Obs = (dif > 0 ? 'Falta' : 'Sobra') + ' na carga ' + (mov.Registro || mov.ID);
    var l = linhaDeApuracao(mov, campos);
    novas.push(l); base.push(l);
  });
  return { novas: novas, acertos: acertos, falta: falta, sobra: sobra };
}

function faltasAbertas(movimentos, locais, tipos, usuarios) {
  var mLocais = mapaNomes(locais), mTipos = mapaTipos(tipos), mUsers = mapaNomes(usuarios);
  var porId = {};
  movimentos.forEach(function (m) { porId[String(m.ID)] = m; });
  return naoCancelados(movimentos).filter(function (m) {
    return m.Diferenca === 'APURAR' && /^falta:/.test(String(m.ClientKey || '')) && !m.ExcluidoEm;
  }).map(function (m) {
    var carga = porId[String(m.ClientKey).slice(6)] || {};
    var sobra = String(m.OrigemID) === LOCAL_APURAR;
    var casa = sobra ? m.DestinoID : m.OrigemID;
    return { id: m.ID, carga: carga.Registro || carga.ID || '', sobra: sobra, qtd: Number(m.Qtd),
      caixa: nome(mTipos, m.TipoCaixaID), origemId: casa, origem: nome(mLocais, casa),
      data: soData(m.DataRef), motorista: m.Motorista || '', veiculo: m.Veiculo || '',
      enviadoPor: nome(mUsers, m.UsuarioID), contadoPor: nome(mUsers, m.ChegadaConferidaPor),
      obs: m.DiferencaObs || '' };
  });
}

/* O desfecho: 'achada' (entra na Matriz), 'perda' (sai da conta, com motivo) ou 'sobra' (a
 * filial mandou a mais mesmo: debita dela). */
function montarDesfecho(movimentos, p) {
  var porId = {};
  movimentos.forEach(function (m) { porId[String(m.ID)] = m; });
  var mov = porId[String(p.id || '')];
  if (!mov || mov.Diferenca !== 'APURAR' || mov.Cancelado || mov.ExcluidoEm) {
    return { ok: false, erro: 'Essa falta já foi resolvida ou não existe mais.' };
  }
  var sobra = String(mov.OrigemID) === LOCAL_APURAR;
  var obs = String(p.obs || '').trim();
  if (sobra !== (p.desfecho === 'sobra') || ['achada', 'perda', 'sobra'].indexOf(p.desfecho) < 0) {
    return { ok: false, erro: 'Desfecho inválido para este caso.' };
  }
  if (p.desfecho === 'perda' && !obs) return { ok: false, erro: 'Escreva o motivo da perda.' };
  var carga = porId[String(mov.ClientKey || '').slice(6)];
  if (p.desfecho === 'achada' && !carga) return { ok: false, erro: 'Não achei a carga de origem.' };
  var agora = p.agora || new Date();
  var id = novoId('M', p.movimentosBase || movimentos);
  var extra = { ID: id, ClientKey: 'apurado:' + mov.ID, Registro: 'R' + id.replace(/[^0-9]/g, ''),
    DataHora: agora, DataRef: data(iso(agora).slice(0, 10)),
    ChegadaConferidaEm: agora, ChegadaConferidaPor: String(p.usuarioId || '') || null,
    OrigemID: LOCAL_APURAR };
  if (p.desfecho === 'achada') { extra.DestinoID = carga.DestinoID; extra.Obs = 'Caixa achada'; }
  if (p.desfecho === 'perda') { extra.Tipo = 'PERDA'; extra.DestinoID = null; extra.Obs = 'Perda: ' + obs; }
  if (p.desfecho === 'sobra') {
    extra.OrigemID = mov.DestinoID; extra.DestinoID = LOCAL_APURAR; extra.Obs = 'Sobra confirmada';
  }
  extra.Qtd = Number(mov.Qtd);
  return { ok: true, linha: linhaDeApuracao(mov, extra),
    patch: { Diferenca: { achada: 'ACHADA', perda: 'PERDA', sobra: 'SOBRA' }[p.desfecho],
             DiferencaDecididaEm: agora, DiferencaDecididaPor: String(p.usuarioId || '') || null,
             DiferencaDecisaoObs: obs } };
}

/* SEM A MARCA, QUEM CONFERE NÃO VÊ A CARGA DA FILIAL NA LISTA ANTES DE CONTAR. Quem enviou, e
 * quem envia por aquela filial, continua vendo. */
function escondeEnvio(m, u, locais) {
  return !!u && !ehAdministrador(u) && podeConferirChegada(u) && !podeAcao(u, 'verEnviado') &&
    !m.Cancelado && !m.ChegadaConferidaEm && doFluxoNovo(m) && ehEnvioDeFilial(m, locais) &&
    String(m.UsuarioID) !== String(u.ID) &&
    (u.Saidas || []).map(String).indexOf(String(m.OrigemID)) < 0;
}
function semEnviosAConferir(dados, u, locais) {
  var copia = {};
  Object.keys(dados).forEach(function (k) { copia[k] = dados[k]; });
  copia.movimentos = dados.movimentos.filter(function (m) { return !escondeEnvio(m, u, locais); });
  return copia;
}

/* NO ENVIO DE FILIAL QUEM CONTA DIGITA POR TIPO, qualquer tipo — inclusive um que a filial não
 * lançou, senão a caixa não tem onde ser contada. Aqui a contagem vira linha: as linhas do tipo
 * recebem o contado (até o enviado; a última leva o resto) e tipo sem linha nasce com enviado 0,
 * o que vira sobra em `montarFaltas`. */
function contagemPorTipo(movs, ids, porTipo, p) {
  var porId = {};
  movs.forEach(function (m) { porId[String(m.ID)] = m; });
  var linhas = (ids || []).map(function (id) { return porId[String(id)]; });
  var um = linhas[0];
  if (!um || linhas.some(function (m) {
    return !m || m.Cancelado || m.ExcluidoEm || m.ChegadaConferidaEm ||
      !ehEnvioDeFilial(m, p.locais) || String(m.Registro || m.ID) !== String(um.Registro || um.ID);
  })) return { ok: false, erro: 'Essa carga mudou ou já foi conferida. Atualize a tela.' };
  var contado = {}, total = 0, ruim = false;
  (porTipo || []).forEach(function (c) {
    var q = Number(c.qtd);
    if (!c.tipoCaixaId || !(q >= 0) || q !== Math.round(q)) { ruim = true; return; }
    contado[String(c.tipoCaixaId)] = (contado[String(c.tipoCaixaId)] || 0) + q;
    total += q;
  });
  if (ruim || !Object.keys(contado).length) return { ok: false, erro: 'Informe o que foi contado.' };
  var contagens = [], novas = [], base = (p.movimentosBase || movs).slice();
  var doTipo = {};
  linhas.forEach(function (m) { (doTipo[String(m.TipoCaixaID)] = doTipo[String(m.TipoCaixaID)] || []).push(m); });
  Object.keys(doTipo).forEach(function (t) {
    var resta = contado[t] || 0;
    doTipo[t].forEach(function (m, i) {
      var q = i === doTipo[t].length - 1 ? resta : Math.min(Number(m.Qtd) || 0, resta);
      resta -= q;
      contagens.push({ id: m.ID, qtd: q });
    });
  });
  Object.keys(contado).forEach(function (t) {
    if (doTipo[t] || !contado[t]) return;
    var nova = {};
    Object.keys(um).forEach(function (k) { nova[k] = um[k]; });
    nova.ID = novoId('M', base);
    nova.TipoCaixaID = t; nova.Qtd = 0; nova.Obs = 'Tipo não informado no envio';
    nova.ClientKey = 'extra:' + um.ID + ':' + t;
    nova.QtdConferida = null; nova.QtdContada = null; nova.Diferenca = '';
    base.push(nova); novas.push(nova);
    contagens.push({ id: nova.ID, qtd: contado[t] });
  });
  return { ok: true, contagens: contagens, novas: novas, total: total };
}

/* A CONTAGEM DA CHEGADA, LINHA A LINHA DE UMA CARGA.
 *
 * Reaproveita `montarConferencia` — e' a mesma gravacao, e duas copias dela divergiriam
 * na primeira que fosse mexida. O que ela acrescenta e' a MARCA DA CHEGADA, que e' o
 * que tira a carga da fila.
 *
 * NADA E GRAVADO SE UMA LINHA FOR RECUSADA. Gravando o que da', a carga ficaria meio
 * contada: metade com o numero novo, metade com o velho, e a marca da chegada decidindo
 * por sorte se ela some da fila. */
function montarConferenciaChegada(movs, contagens, p) {
  p = p || {};
  var agora = p.agora || new Date();
  var porId = {};
  (movs || []).forEach(function (m) { porId[String(m.ID)] = m; });

  var patches = [], erro = null, declarado = 0, conferido = 0;
  var obs = String(p.obs || '').trim().slice(0, 300);
  var pendentes = 0;
  (contagens || []).forEach(function (c) {
    if (erro) return;
    var mov = porId[String(c.id)];
    var r = montarConferencia(mov, { id: c.id, qtdConferida: c.qtd, obs: p.obs,
                                     usuarioId: p.usuarioId, agora: agora });
    if (!r.ok) { erro = r.erro; return; }
    /* CONTAGEM DIFERENTE FORA DA MATRIZ NÃO MEXE NO SALDO (23/12/2026, a pedido): vale a
       quantidade enviada até a Matriz decidir. Senão quem confere reduz a própria dívida.
       Na chegada à Matriz a contagem dela vale na hora. */
    /* No envio de filial a contagem é cega: exigir observação só quando não bate
       contaria ao conferente o número que ele não deve ver. */
    if (p.locais && r.divergencia && !ehEnvioDeFilial(mov, p.locais)) {
      if (!obs) { erro = 'A contagem não bate com o declarado: escreva a observação.'; return; }
      if (!ehMatriz(p.locais, mov.DestinoID)) {
        pendentes++;
        delete r.patch.QtdConferida;
        r.patch.QtdContada = r.conferida;
        r.patch.Diferenca = 'PENDENTE';
        r.patch.DiferencaObs = obs;
        r.patch.Obs = (mov.Obs ? mov.Obs + ' | ' : '') + 'Conferência: contadas ' + r.conferida +
          ' de ' + r.declarada + ' — ' + obs + ' (aguardando a Matriz)';
      }
    }
    r.patch.ChegadaConferidaEm = agora;
    r.patch.ChegadaConferidaPor = String(p.usuarioId || '') || null;
    patches.push({ id: mov.ID, patch: r.patch });
    declarado += r.declarada;
    conferido += r.conferida;
  });
  if (erro) return { ok: false, erro: erro };
  if (!patches.length) return { ok: false, erro: 'Nenhuma linha para conferir.' };
  return { ok: true, patches: patches, declarado: declarado, conferido: conferido,
           divergencia: conferido - declarado, pendente: pendentes > 0 };
}

function ehMatriz(locais, id) {
  var l = (locais || []).filter(function (x) { return String(x.ID) === String(id); })[0];
  return !!l && (String(l.Tipo).toUpperCase() === 'GALPAO' || /^matriz/i.test(l.Nome || ''));
}

/* Quem aceita ou recusa: o ADMIN, ou quem confere chegada e trabalha SÓ na Matriz (Matriz
   em Saída e nenhuma filial ali). Quem contou não decide a própria diferença. */
function podeDecidirDiferenca(u, locais) {
  if (!u) return false;
  if (String(u.Perfil || '').trim().toUpperCase() === 'ADMIN') return true;
  if (!podeConferirChegada(u)) return false;
  var saidas = (u.Saidas || []).map(String);
  if (!saidas.some(function (id) { return ehMatriz(locais, id); })) return false;
  return !saidas.some(function (id) {
    return String(tipoDoLocal(locais, id)).toUpperCase() === 'FILIAL' && !ehMatriz(locais, id);
  });
}

/* As diferenças que esperam a Matriz, agrupadas por carga. */
function diferencasPendentes(movimentos, locais, tipos, usuarios) {
  var mLocais = mapaNomes(locais), mTipos = mapaTipos(tipos), mUsers = mapaNomes(usuarios);
  var porReg = {}, ordem = [];
  naoCancelados(movimentos).forEach(function (m) {
    if (m.Diferenca !== 'PENDENTE' || m.ExcluidoEm) return;
    var reg = String(m.Registro || '') || ('#' + String(m.ID));
    if (!porReg[reg]) {
      porReg[reg] = {
        registro: reg, dataRef: iso(m.DataRef),
        origem: nome(mLocais, m.OrigemID), destinoId: String(m.DestinoID || ''),
        destino: nome(mLocais, m.DestinoID),
        motorista: String(m.Motorista || '').trim(),
        conferidoPorId: String(m.ChegadaConferidaPor || ''),
        conferidoPor: nome(mUsers, m.ChegadaConferidaPor),
        obs: String(m.DiferencaObs || ''), linhas: []
      };
      ordem.push(reg);
    }
    porReg[reg].linhas.push({ id: m.ID, caixa: nome(mTipos, m.TipoCaixaID),
                              enviado: Number(m.Qtd) || 0, contado: Number(m.QtdContada) || 0 });
  });
  return ordem.map(function (r) { return porReg[r]; }).sort(function (a, b) {
    return a.dataRef < b.dataRef ? -1 : (a.dataRef > b.dataRef ? 1 : 0);
  });
}

/* A decisão da Matriz sobre a carga: aceitar faz o contado valer no saldo; recusar deixa a
   quantidade enviada. Recusar exige dizer por quê. */
function montarDecisaoDiferenca(movimentos, ids, p) {
  p = p || {};
  var agora = p.agora || new Date();
  var aceitar = p.aceitar === true || String(p.aceitar) === 'true';
  var obs = String(p.obs || '').trim().slice(0, 300);
  if (!aceitar && !obs) return { ok: false, erro: 'Para recusar, escreva o motivo na observação.' };
  var porId = {};
  (movimentos || []).forEach(function (m) { porId[String(m.ID)] = m; });
  var patches = [];
  for (var i = 0; i < (ids || []).length; i++) {
    var mov = porId[String(ids[i])];
    if (!mov || mov.Diferenca !== 'PENDENTE' || mov.Cancelado || mov.ExcluidoEm) {
      return { ok: false, erro: 'Esta diferença já foi decidida ou o lançamento saiu. Atualize a tela.' };
    }
    if (String(mov.ChegadaConferidaPor || '') === String(p.usuarioId || '') && !p.admin) {
      return { ok: false, erro: 'Quem contou não decide a própria diferença.' };
    }
    var patch = {
      Diferenca: aceitar ? 'ACEITA' : 'RECUSADA',
      DiferencaDecididaEm: agora,
      DiferencaDecididaPor: String(p.usuarioId || '') || null,
      DiferencaDecisaoObs: obs,
      Obs: (mov.Obs ? mov.Obs + ' | ' : '') + 'Matriz ' + (aceitar ? 'aceitou' : 'recusou') +
        ' a diferença' + (obs ? ': ' + obs : '')
    };
    if (aceitar) patch.QtdConferida = Number(mov.QtdContada);
    patches.push({ id: mov.ID, patch: patch });
  }
  if (!patches.length) return { ok: false, erro: 'Nada para decidir.' };
  return { ok: true, patches: patches, aceita: aceitar };
}

/** Conferência na chegada. Devolve o patch a aplicar e a divergência apurada. */
function montarConferencia(mov, p) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado: ' + String(p.id || '') };
  if (mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento está na lixeira — restaure antes de conferir.' };
  var qtd = Number(p.qtdConferida);
  if (isNaN(qtd) || qtd < 0) return { ok: false, erro: 'Quantidade conferida inválida.' };
  var declarada = Number(mov.Qtd);
  var obs = mov.Obs || '';
  if (p.obs) obs = (obs ? obs + ' | ' : '') + 'Conferência: ' + p.obs;
  return {
    ok: true,
    patch: {
      QtdConferida: qtd,
      Status: 'CONFIRMADO',
      ConferidoEm: p.agora || new Date(),
      ConferidoPor: String(p.usuarioId || '') || null,
      Obs: obs
    },
    divergencia: qtd - declarada,
    declarada: declarada,
    conferida: qtd
  };
}

/**
 * Correção feita pelo escritório. Não sobrescreve em silêncio: devolve o patch e as linhas de
 * histórico a empilhar, com valor antigo, novo, autor e motivo. É o que mantém de pé a regra
 * de que nada se apaga.
 */
/* Tudo que uma correção alcança. A lista manda em três coisas de uma vez: os campos que
   o servidor aceita, o rótulo que vai para o histórico e como o valor vira texto legível.
   Acrescentar aqui é o bastante para o campo passar a ser corrigível.

   `mapa` diz de QUAL mapa de nomes o campo se serve — o histórico guarda o NOME e não o
   id, porque uma linha dizendo "origem: de L001 para L016" não serve para ninguém
   conferir nada. */
/* O `campo` que marca uma consulta no mesmo histórico das correções. Ele NÃO pode
   colidir com nenhum `rotulo` de `CORRIGIVEIS` — se colidisse, uma correção de verdade
   seria contada como consulta e sumiria da conta de alterações. Os dois parênteses estão
   aí para isso: nenhum rótulo de campo se chama assim. */
var MARCA_CONSULTA = '(consulta)';

/**
 * A FORMA DA PLACA: sem hífen, sem espaço, em caixa alta.
 *
 * Escrita num lugar só porque ela vale nos DOIS caminhos — o lançamento e a correção.
 * Se o lançamento guardasse `ABC1D23` e a correção `abc-1d23`, um relatório por veículo
 * listaria o MESMO carro duas vezes, e o total de cada um estaria certo e errado ao
 * mesmo tempo. O lançamento já fazia isso; a correção nasceu depois e não fazia.
 */
function placa(v) {
  return String(v == null ? '' : v).replace(/[-\s]/g, '').trim().toUpperCase();
}

/* DUAS FORMAS VALEM: a antiga, ABC1234, e a Mercosul, ABC1D23. A tela tambem confere,
   e isso aqui nao e' repeticao: a tela e' conveniencia, e um POST direto passa por cima
   dela. Desde que a placa pode ser DIGITADA, sem esta guarda a coluna Veiculo viraria
   campo livre — "caminhao do ze" numa planilha de placas.
   VAZIO CONTINUA VALENDO: ha lancamento sem veiculo, e quem decide se o campo e'
   obrigatorio e' o formulario. */
var PLACA_FORMATO = /^[A-Z]{3}[0-9][0-9A-Z][0-9]{2}$/;

function placaAceitavel(v) {
  var p = placa(v);
  return !p || PLACA_FORMATO.test(p);
}

var CORRIGIVEIS = [
  { campo: 'Qtd', rotulo: 'quantidade', numero: true },
  { campo: 'QtdConferida', rotulo: 'conferida', numero: true },
  { campo: 'DataRef', rotulo: 'data', data: true },
  { campo: 'OrigemID', rotulo: 'origem', mapa: 'locais' },
  { campo: 'DestinoID', rotulo: 'destino', mapa: 'locais' },
  { campo: 'TipoCaixaID', rotulo: 'tipo de caixa', mapa: 'tipos' },
  // O motorista é gravado pelo nome, não por id: não há o que mapear.
  { campo: 'Motorista', rotulo: 'motorista' },
  /* O NOME COMPLETO ANDA COM O CURTO. Sem ele aqui, trocar o motorista de uma linha
     reescrevia só metade do par: a coluna Motorista passava a dizer o nome novo e a
     Motorista (completo) continuava dizendo o antigo — a mesma viagem com dois nomes
     diferentes, e o relatório por motorista partido em duas pessoas.
     ENTRADA PRÓPRIA NO HISTÓRICO, e não escondida: quem lê o histórico tem de ver que os
     dois campos mudaram, senão a linha muda sozinha aos olhos de quem confere. */
  { campo: 'MotoristaNome', rotulo: 'motorista (nome completo)' },
  /* A PLACA NÃO SE CORRIGIA EM LUGAR NENHUM. Ela é gravada no lançamento, aparece na
     coluna Veículo e no relatório por carro — e trocar de caminhôo em cima da hora é o
     mais comum que existe no galpão. Lançada errada, ela ficava errada para sempre, e a
     única saída era cancelar o lançamento e refazê-lo.
     NORMALIZADA, pela mesma razão do lançamento: duas grafias da mesma placa fazem o
     relatório por veículo listar o mesmo carro duas vezes. */
  { campo: 'Veiculo', rotulo: 'veículo', normaliza: placa },
  { campo: 'Romaneio', rotulo: 'romaneio' },
  { campo: 'Obs', rotulo: 'observação' },
  { campo: 'UsuarioID', rotulo: 'quem lançou', mapa: 'usuarios' }
];

/* `nomes` é opcional: { locais, tipos, usuarios }, cada um um mapa de id para nome, usado
   só nos campos marcados com `mapa`. Quem chamar sem ele continua funcionando — o
   histórico cai no valor cru, que é feio mas não quebra nada. */
/* ------------------------- a janela do conserto livre -------------------------
 *
 * Corrigir sem pedir nada a ninguém vale por DEZ MINUTOS, para o PRÓPRIO autor, no
 * MESMO DIA. Passou disso, é outra pessoa, ou virou o dia: pede a senha de quem corrige.
 *
 * Os dez minutos são o tempo de quem digitou errado perceber e arrumar — passado isso, o
 * número já foi visto por alguém, já entrou num saldo, já pode ter virado conferência. O
 * "mesmo dia" existe para o lançamento das 23h55: dentro dos dez minutos, mas já é
 * amanhã, e amanhã o dia de ontem está fechado.
 *
 * O DIA É O DO GALPÃO, não o do servidor. A Vercel roda em UTC, e às 21h de Brasília lá
 * já é o dia seguinte: sem o deslocamento, todo lançamento do fim da tarde nasceria "de
 * outro dia" e pediria senha. Offset fixo porque a operação é no Nordeste, que não tem
 * horário de verão desde 2019 — muda isto quando a operação mudar de fuso, não antes.
 */
var JANELA_CORRECAO_MIN = 10;
var FUSO_OPERACAO_H = -3;

function diaDaOperacao(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  var local = new Date(d.getTime() + FUSO_OPERACAO_H * 3600000);
  return local.toISOString().slice(0, 10);
}

/**
 * Até quando este lançamento se corrige sem senha — ou '' quando já não se corrige.
 *
 * Quem calcula é o SERVIDOR, e a tela só compara com o relógio. Os dez minutos escritos
 * também no navegador seriam dois números sobre a mesma regra, e o dia em que eles
 * discordassem a tela ofereceria o conserto livre e o servidor pediria senha.
 */
function livreAte(m, agora) {
  if (!m || !(m.DataHora instanceof Date)) return '';
  agora = agora || new Date();
  /* Outro dia: nem começa. O prazo de um lançamento de ontem já não existe, e devolver
     um horário que já passou diria a mesma coisa de um jeito mais frágil. */
  if (diaDaOperacao(m.DataHora) !== diaDaOperacao(agora)) return '';
  return iso(new Date(m.DataHora.getTime() + JANELA_CORRECAO_MIN * 60000));
}

/** O conserto sai de graça? Próprio autor, dentro dos dez minutos, no mesmo dia. */
function correcaoLivre(m, usuarioId, agora) {
  if (!m) return false;
  var quem = String(usuarioId || '');
  if (!quem || String(m.UsuarioID || '') !== quem) return false;
  var ate = livreAte(m, agora);
  if (!ate) return false;
  return (agora || new Date()).getTime() <
         new Date(m.DataHora.getTime() + JANELA_CORRECAO_MIN * 60000).getTime();
}

/**
 * AS LINHAS DE UMA CARGA, pelo código do registro.
 *
 * O lançamento é feito de uma vez — quatro tipos de caixa num toque em Enviar — e vira
 * quatro linhas. Corrigir a carga uma linha de cada vez é abrir quatro formulários,
 * digitar o mesmo motivo quatro vezes e a mesma senha quatro vezes, e basta desistir no
 * terceiro para a carga ficar metade corrigida e metade não.
 *
 * CANCELADA E EXCLUÍDA FICAM DE FORA: `montarCorrecao` as recusa uma a uma de qualquer
 * jeito, e com elas dentro a carga inteira seria recusada por causa de uma linha que
 * ninguém queria mexer.
 *
 * REGISTRO VAZIO NÃO CASA COM NADA. As linhas gravadas antes de a coluna existir têm o
 * registro em branco; sem esta recusa, um pedido sem registro juntaria TODAS elas numa
 * carga só e uma correção de quantidade cairia sobre dezenas de lançamentos alheios.
 */
function linhasDoRegistro(movimentos, registro) {
  var reg = String(registro == null ? '' : registro).trim();
  if (!reg) return [];
  return (movimentos || []).filter(function (m) {
    return String(m.Registro || '').trim() === reg && !m.Cancelado && !m.ExcluidoEm;
  });
}

/* COMO SE ESCREVE UM VALOR NO HISTORICO, nas duas formas, num lugar so': a correcao e o
   restauro gravam o mesmo tipo de entrada, e escrito duas vezes o dia em que um campo
   novo precisasse de tratamento so' um dos dois o receberia. */
function legivelDe(c, v, nomes) {
  if (c.data) return soData(v);
  if (v === null || v === undefined) return '';
  return c.mapa && nomes && nomes[c.mapa] ? nome(nomes[c.mapa], v) : String(v);
}
function cruDe(c, v) {
  if (v === null || v === undefined) return '';
  if (c.data) return iso(v);
  if (c.numero) return Number(v);
  return String(v);
}

/**
 * O QUE DA' PARA DESFAZER.
 *
 * So' uma CORRECAO se desfaz: a consulta nao mudou nada, e um restauro ja' e' o desfazer
 * de alguma coisa — marcar o restauro como desfazivel faria o par ir e voltar para
 * sempre no mesmo lugar. Deixando-o de fora, apertar Restaurar de novo anda mais um
 * passo para tras, que e' o que se espera de um desfazer.
 *
 * E SO' O QUE TEM O VALOR CRU. As correcoes feitas antes deste campo existir guardaram
 * apenas o texto legivel; reconstruir o id a partir do nome acertaria quase sempre, e o
 * "quase" aqui e' mandar carga para o lugar errado sem avisar ninguem.
 */
function podeRestaurar(h) {
  return !!(h && h.campoId && h.deCru !== undefined && h.deCru !== null &&
            !h.restauro && String(h.campo || '') !== MARCA_CONSULTA);
}

/**
 * O RESTAURO: desfaz a ULTIMA correcao, e deixa rastro de que desfez.
 *
 * UMA CORRECAO DE CADA VEZ, e nao "volta ao original": a carga pode ter sido corrigida
 * tres vezes por tres razoes, e jogar tudo fora de uma vez desfaz duas que ninguem
 * pediu para desfazer. Um passo por toque e' previsivel, e dois toques andam dois
 * passos.
 *
 * O GRUPO INTEIRO DAQUELE INSTANTE, e nao uma linha: uma correcao mexe em varios campos
 * de uma vez — trocar o motorista reescreve o nome curto e o completo juntos —, e
 * desfazer so' um deixaria a linha com metade de cada versao.
 *
 * O RESTAURO ENTRA NO HISTORICO como qualquer mudanca. Desfazer sem deixar rastro
 * transformaria o historico num lugar onde se pode apagar o que incomoda, que e' o
 * oposto do que ele existe para fazer.
 */
function montarRestauro(mov, p, agora, nomes, guarda) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado.' };
  /* MESMA TRANCA DA CORRECAO: desfazer uma correcao e' corrigir de volta. Uma porta
     mais barata para o mesmo estrago seria a porta que se usa. */
  if (guarda && guarda.quem && !corrigeLancamento(guarda.quem, 'restaurar')) {
    return { ok: false, erro: 'Seu cadastro não permite desfazer correção.' };
  }
  if (mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento está na lixeira.' };
  if (mov.Cancelado) return { ok: false, erro: 'Movimento cancelado não se restaura.' };
  var motivo = String(p.motivo || '').trim();
  if (!motivo) return { ok: false, erro: 'Descreva o motivo do restauro.' };

  agora = agora || new Date();
  guarda = guarda || {};
  /* A MESMA TRANCA DA CORRECAO: restaurar muda o dado como corrigir muda, e uma porta
     mais barata para o mesmo estrago seria a porta que se usa. */
  if (!correcaoLivre(mov, p.usuarioId, agora) && guarda.senhaOk !== true) {
    return {
      ok: false, precisaSenha: true,
      erro: guarda.senhaErrada
        ? 'Senha incorreta.'
        : 'Passaram os ' + JANELA_CORRECAO_MIN + ' minutos de conserto livre. Informe a ' +
          'sua senha.'
    };
  }

  var hist = (mov.Historico || []);
  /* CADA RESTAURO DIZ QUAL CORRECAO DESFEZ, e e' por isso que o segundo toque anda de
     verdade. Sem essa marca, o varredor so' pulava os restauros e caia de novo na
     correcao que o restauro anterior ja' tinha desfeito: ele regravava o mesmo valor que
     ja' estava la', o toque nao fazia nada visivel, e o historico ganhava uma linha
     dizendo que mudou de 200 para 200. */
  var desfeitos = {};
  hist.forEach(function (h) {
    if (h && h.restauro && h.desfez) desfeitos[String(h.desfez)] = true;
  });
  function aindaDesfazivel(h) {
    return podeRestaurar(h) && !desfeitos[String(h.em)];
  }
  var i = hist.length - 1;
  while (i >= 0 && !aindaDesfazivel(hist[i])) i--;
  if (i < 0) {
    return { ok: false, erro: 'Não há correção para restaurar neste lançamento.' };
  }
  var quando = hist[i].em;
  var porCampo = {};
  CORRIGIVEIS.forEach(function (c) { porCampo[c.campo] = c; });

  var patch = {}, entradas = [];
  hist.forEach(function (h) {
    if (!aindaDesfazivel(h) || h.em !== quando) return;
    var c = porCampo[h.campoId];
    if (!c) return;
    var valor = c.data ? data(h.deCru) : (c.numero ? Number(h.deCru) : String(h.deCru));
    if (c.numero && isNaN(valor)) return;
    patch[c.campo] = valor;
    entradas.push({
      em: iso(agora), por: String(p.usuarioId || ''), campo: c.rotulo, motivo: motivo,
      de: legivelDe(c, mov[c.campo], nomes), para: legivelDe(c, valor, nomes),
      campoId: c.campo, deCru: cruDe(c, mov[c.campo]), paraCru: cruDe(c, valor),
      restauro: true, desfez: quando
    });
  });
  if (!entradas.length) {
    return { ok: false, erro: 'Não há correção para restaurar neste lançamento.' };
  }
  return { ok: true, patch: patch, historico: hist.concat(entradas),
           entradas: entradas, desfez: quando };
}

/* A PESSOA PODE CORRIGIR?
 *
 * A TELA ESCONDER NAO BASTA, e nunca bastou: esconder botao e' conveniencia, e um POST
 * direto passa por cima dela. A rota pergunta de novo, e e' esta a resposta que vale.
 *
 * AUSENTE E' SIM, como no cadastro: a coluna nasceu `default true` para nao tirar da
 * operacao inteira, no instante do deploy, o conserto do proprio engano de dedo. Quem
 * nao deve corrigir e' marcado um a um.
 */
/**
 * A FOTO DE PERFIL QUE A PROPRIA PESSOA MANDA.
 *
 * UMA PORTA ESTREITA, e nao `salvarUsuario`: aquela aceita o cadastro inteiro, e usa-la
 * para isto ensinaria a tela a mandar perfil, abas e permissoes num pedido que so'
 * deveria trocar um retrato. Aqui so' a foto passa.
 *
 * SO' IMAGEM, E COM TETO. O que chega e' um `data:` montado pelo navegador depois de
 * comprimir — mas quem manda para esta rota nao e' so' a nossa tela, porque a API nao
 * tem autorizacao nenhuma. Sem conferir o tipo, um `data:text/html` viraria foto; sem
 * teto, um arquivo de dez megabytes entraria na linha do cadastro e viajaria em TODA
 * leitura de equipe depois disso.
 *
 * VAZIO APAGA, de proposito: e' como se tira a foto e se volta as iniciais.
 */
function fotoDePerfil(valor) {
  var s = String(valor == null ? '' : valor).trim();
  if (!s) return { ok: true, foto: '' };
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) {
    return { ok: false, erro: 'Envie uma imagem PNG, JPG ou WEBP.' };
  }
  /* 400 mil caracteres sao uns 300 KB de imagem — folga larga para o retrato de 320px
     que a tela comprime, e teto para o que nao veio dela. */
  if (s.length > 400000) {
    return { ok: false, erro: 'Imagem grande demais. Escolha uma menor.' };
  }
  return { ok: true, foto: s };
}

function corrigeLancamento(u, acao) {
  return podeAcao(u, acao || 'corrigir');
}

function montarCorrecao(mov, p, agora, nomes, guarda) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado.' };
  /* `guarda.quem` e' o CADASTRO de quem pediu, e nao o id: quem o busca e' a rota, que
     tem a lista na mao. Ausente, a guarda nao roda — e quem chamar sem ela cai no lado
     que PERMITE, porque este caminho e' o do campo, que sempre pode consertar o proprio
     engano dentro da janela. A tranca nova e' para quem foi marcado, e marcar exige
     cadastro: sem cadastro em maos nao ha marca para ler. */
  if (guarda && guarda.quem && !corrigeLancamento(guarda.quem, guarda.acao)) {
    return { ok: false, erro: guarda.acao === 'corrigirCarga'
      ? 'Seu cadastro não permite corrigir a carga inteira.'
      : 'Seu cadastro não permite corrigir lançamentos.' };
  }
  if (mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento está na lixeira — restaure antes de corrigir.' };
  if (mov.Cancelado) return { ok: false, erro: 'Movimento cancelado não se corrige — lance um novo.' };
  var motivo = String(p.motivo || '').trim();
  if (!motivo) return { ok: false, erro: 'Descreva o motivo da correção.' };

  agora = agora || new Date();

  /* A SENHA, quando a janela livre já passou. Recusado AQUI, e não só escondendo o
     botão: esconder é conveniência, e um POST direto passa por cima dela.

     `senhaOk !== true` e não `=== false`: quem chamar sem a guarda cai no lado que pede
     senha. Um caminho novo esquecido passa a recusar correções antigas, que se percebe
     no mesmo dia — o contrário abriria a porta calado. */
  guarda = guarda || {};
  if (!correcaoLivre(mov, p.usuarioId, agora) && guarda.senhaOk !== true) {
    return {
      ok: false, precisaSenha: true,
      erro: guarda.senhaErrada
        ? 'Senha incorreta.'
        : 'Passaram os ' + JANELA_CORRECAO_MIN + ' minutos de conserto livre — ou o lançamento é ' +
          'de outra pessoa, ou de outro dia. Informe a sua senha.'
    };
  }
  var patch = {}, entradas = [];

  CORRIGIVEIS.forEach(function (c) {
    if (p[c.campo] === undefined || p[c.campo] === null) return;
    var novo = p[c.campo];
    var velho = mov[c.campo];
    if (c.numero) {
      if (String(novo).trim() === '') return;
      novo = Number(novo);
      if (isNaN(novo) || novo < 0) return;
      if (Number(velho) === novo) return;
    } else if (c.data) {
      novo = data(novo);
      if (soData(novo) === soData(velho)) return;
    } else {
      /* A FORMA VEM ANTES DA COMPARAÇÃO. Comparado cru, digitar `abc-1d23` sobre
         `ABC1D23` parecia mudança, gravava, e o histórico registrava uma correção que
         não corrigiu nada — além de partir o carro em dois no relatório. */
      novo = c.normaliza ? c.normaliza(novo) : String(novo);
      if ((c.normaliza ? c.normaliza(velho) : String(velho || '')) === novo) return;
    }
    patch[c.campo] = novo;
    /* O LEGIVEL E O CRU, LADO A LADO.
       O legivel e' para quem LE o historico: "origem: de Caruaru para Joao Pessoa". O
       cru e' para quem o DESFAZ — e' o id, a data e o numero como estao na linha. Sem
       ele o restauro teria de adivinhar o id a partir do nome, e dois locais de mesmo
       nome o mandariam para o lugar errado calado. */
    entradas.push({
      em: iso(agora), por: String(p.usuarioId || ''), campo: c.rotulo, motivo: motivo,
      de: legivelDe(c, velho, nomes), para: legivelDe(c, novo, nomes),
      campoId: c.campo, deCru: cruDe(c, velho), paraCru: cruDe(c, novo)
    });
  });

  /* ---------- A BASE: O LIVRO EM QUE O LANÇAMENTO VIVE ----------
   *
   * ELA NÃO ESTÁ EM `CORRIGIVEIS`, e não é esquecimento: aquela lista casa UM pedido com
   * UMA coluna, e o livro sai do PAR `Teste`/`Declaracao`. Forçada lá dentro, ou ela
   * mexeria em metade do par — e uma carga acabaria metade na produção e metade no
   * ensaio —, ou o histórico registraria "teste: de false para true", que não é uma
   * frase que alguém leia seis meses depois.
   *
   * SÓ O ADMINISTRADOR, e SEMPRE com a senha do escritório. Mudar de livro tira as
   * caixas do saldo de alguém no instante do clique, como o excluir — e, ao contrário
   * dele, não há lixeira de onde voltar: a volta é outra correção. A senha é exigida
   * AINDA DENTRO dos dez minutos de conserto livre, porque aquela janela existe para o
   * engano de dedo do próprio autor, e não para mudar o livro de uma carga inteira.
   *
   * A RECUSA É DA ROTA, e não da tela: esconder o seletor é conveniência, e um POST
   * direto passa por cima dele.
   */
  var baseAgora = baseDoMovimento(mov);
  var basePedida = String(p.base == null ? '' : p.base).trim();
  if (basePedida && basePedida !== baseAgora) {
    if (!BASES.some(function (b) { return b.id === basePedida; })) {
      return { ok: false, erro: 'Base desconhecida: ' + basePedida + '.' };
    }
    if (!ehAdministrador(guarda.quem)) {
      return { ok: false, erro: 'Só o administrador muda a base de um lançamento.' };
    }
    if (guarda.senhaConferida !== true) {
      return {
        ok: false, precisaSenha: true,
        erro: guarda.senhaErrada
          ? 'Senha incorreta.'
          : 'Mudar a base pede a sua senha, mesmo dentro dos ' +
            JANELA_CORRECAO_MIN + ' minutos de conserto livre: o lançamento muda de ' +
            'livro e sai do saldo no mesmo instante.'
      };
    }
    /* O PERFIL DE TESTE VENCE A COLUNA, e por isso a saída do ensaio é RECUSADA em vez
       de gravada em silêncio: `lancamentoDeTeste` responde sim se a coluna disser sim OU
       se quem lançou tiver "teste" no perfil. Gravando `Teste:false` numa linha dessas, a
       rota diria "corrigido: base" e a tela continuaria mostrando o lançamento no ensaio
       — a pior forma de não funcionar, porque ela afirma ter funcionado. */
    var marcas = marcasDaBase(basePedida);
    if (!marcas.Teste && ehPerfilTeste(mov.Perfil)) {
      return { ok: false, erro: 'Este lançamento foi feito por alguém com "teste" no ' +
        'perfil, e por isso conta como ensaio pelo AUTOR, e não pela base — mudar a ' +
        'base não o tiraria de lá. Troque "quem fez o envio" ou o perfil da pessoa.' };
    }
    patch.Teste = marcas.Teste;
    patch.Declaracao = marcas.Declaracao;
    entradas.push({
      em: iso(agora), por: String(p.usuarioId || ''), campo: 'base', motivo: motivo,
      de: nomeDaBase(baseAgora), para: nomeDaBase(basePedida),
      campoId: 'base', deCru: baseAgora, paraCru: basePedida
    });
  }

  /* ABRIR E GRAVAR SEM MUDAR NADA É UMA CONSULTA, e não uma correção. A etiqueta
     "corrigido" é uma afirmação sobre o DADO: ela diz que o número que está ali não é o
     que foi lançado. Posta em cima de um lançamento intocado, ela manda o escritório
     procurar uma diferença que não existe — e, pior, faz duvidar de um dado correto.
     Fica registrado assim mesmo: quem abriu a correção de um lançamento e por quê é
     coisa que se quer saber depois; o que muda é o nome do que aconteceu. */
  if (!entradas.length) {
    var consulta = {
      em: iso(agora), por: String(p.usuarioId || ''), campo: MARCA_CONSULTA,
      motivo: motivo, de: '', para: ''
    };
    return {
      ok: true, consulta: true, patch: {},
      historico: (mov.Historico || []).concat([consulta]), entradas: []
    };
  }
  return { ok: true, patch: patch, historico: (mov.Historico || []).concat(entradas), entradas: entradas };
}

/* ------------------------- lixeira: mandar e trazer de volta -------------------------
 *
 * As três escrevem no MESMO `historico` da correção, com a mesma forma. É isso que deixa
 * a coluna "Alterado por" ser uma só: ela lê a última entrada, sem precisar saber se o
 * que aconteceu foi uma troca de quantidade, um cancelamento ou uma exclusão.
 *
 * O motivo é opcional aqui, e obrigatório na correção, de propósito: a correção muda um
 * número que vai virar saldo, e sem o porquê ninguém reconstrói a conta depois. Exigir
 * texto para mandar à lixeira só faria escreverem "." com pressa. */

function entradaHistorico(agora, usuarioId, campo, motivo, de, para) {
  return {
    em: iso(agora || new Date()), por: String(usuarioId || ''), campo: campo,
    motivo: String(motivo || ''), de: de, para: para
  };
}

function montarExclusao(mov, p, agora) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado.' };
  if (mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento já está na lixeira.' };
  agora = agora || new Date();
  var entrada = entradaHistorico(agora, p && p.usuarioId, 'Exclusão',
    (p && p.motivo) || '', 'valendo', 'na lixeira');
  return {
    ok: true,
    patch: { ExcluidoEm: agora, ExcluidoPor: String((p && p.usuarioId) || '') },
    historico: (mov.Historico || []).concat([entrada])
  };
}

function montarRestauracao(mov, p, agora) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado.' };
  if (!mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento não está na lixeira.' };
  agora = agora || new Date();
  var entrada = entradaHistorico(agora, p && p.usuarioId, 'Restauração',
    (p && p.motivo) || '', 'na lixeira', 'valendo');
  /* `null` explícito, e não campo ausente: é o que apaga a marca no banco. Devolvido
     como `undefined`, o patch sairia sem a coluna e a linha ficaria na lixeira depois
     de a tela dizer "restaurado". */
  return {
    ok: true,
    patch: { ExcluidoEm: null, ExcluidoPor: null },
    historico: (mov.Historico || []).concat([entrada])
  };
}

function montarCancelamento(mov, p, agora) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado.' };
  if (mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento está na lixeira — restaure antes.' };
  if (mov.Cancelado) return { ok: false, erro: 'Este lançamento já está cancelado.' };
  agora = agora || new Date();
  /* O MOTIVO E' OBRIGATORIO: o cancelamento fica no historico para sempre, e um
     lancamento fora da conta sem explicacao e' justamente o que o historico existe para
     nao deixar acontecer. Mesma regra do desfazer. */
  var motivo = String((p && p.motivo) || '').trim();
  if (!motivo) return { ok: false, erro: 'Descreva o motivo do cancelamento.' };
  var entrada = entradaHistorico(agora, p && p.usuarioId, 'Cancelamento', motivo,
    'valendo', 'cancelado');
  return {
    ok: true,
    patch: {
      Cancelado: true,
      MotivoCancel: motivo + ' (' + ((p && p.usuarioId) || '') + ')'
    },
    historico: (mov.Historico || []).concat([entrada])
  };
}

/**
 * DESFAZER UM CANCELAMENTO.
 *
 * O cancelamento nao apaga nada: ele poe uma marca, e a quantidade continua inteira na
 * linha. Faltava a porta de volta — e sem ela um toque errado tirava a carga do saldo
 * para sempre, com o numero a vista e inalcancavel. Foi o que aconteceu: um clique em
 * "cancelar", ao lado de "corrigir", numa tela onde ninguem ia para cancelar nada. Os
 * dois botoes ja sairam dali; esta e' a volta para quem ja levou o tombo.
 *
 * A MESMA TRANCA DO CANCELAMENTO, e o mesmo rastro: quem desfaz escreve o motivo, e o
 * historico guarda as duas pontas. Um lancamento que sai e volta do saldo sem explicacao
 * e' pior do que um que ficou fora: o saldo muda duas vezes e ninguem sabe por que.
 *
 * DA LIXEIRA NAO SE DESCANCELA: sao duas marcas diferentes, e uma linha que esta nas
 * duas precisa sair da lixeira primeiro — senao ela voltaria a contar no saldo estando
 * excluida, que e' o estado que ninguem consegue explicar depois.
 */
function montarDescancelamento(mov, p, agora) {
  if (!mov) return { ok: false, erro: 'Movimento não encontrado.' };
  if (mov.ExcluidoEm) return { ok: false, erro: 'Este lançamento está na lixeira — restaure antes.' };
  if (!mov.Cancelado) return { ok: false, erro: 'Este lançamento não está cancelado.' };
  agora = agora || new Date();
  var motivo = String((p && p.motivo) || '').trim();
  if (!motivo) return { ok: false, erro: 'Descreva o motivo de desfazer o cancelamento.' };
  var entrada = entradaHistorico(agora, p && p.usuarioId, 'Cancelamento desfeito', motivo,
    'cancelado', 'valendo');
  /* `null` explicito, como na lixeira: devolvido ausente, o patch sairia sem a coluna e
     a linha continuaria cancelada depois de a tela dizer que voltou. */
  return {
    ok: true,
    patch: { Cancelado: false, MotivoCancel: null },
    historico: (mov.Historico || []).concat([entrada])
  };
}

/* ============================ saldos ============================ */

/** Quantidade que conta no saldo: a conferida manda; devolução aguardando não abate nada. */
function efetiva(m) {
  /* Sem a etapa de conferência, uma devolução vale desde que é lançada. Linhas antigas
     que ficaram em AGUARDANDO passam a contar também — do contrário ficariam valendo
     zero eternamente, sem nenhuma tela capaz de confirmá-las. */
  var q = (m.QtdConferida !== null && m.QtdConferida !== undefined && m.QtdConferida !== '')
    ? Number(m.QtdConferida) : Number(m.Qtd);
  return isNaN(q) ? 0 : q;
}

/**
 * Saldo por local e tipo de caixa.
 *   Cliente/Rota:   caixas em poder dele = entradas − devoluções confirmadas − perdas baixadas
 *   Galpão/Filial:  estoque físico       = ajustes + devoluções recebidas − saídas
 *
 * A CONTA EM SI NAO SEPARA TIPO NENHUM — ela tira da origem e poe no destino, e e a
 * mesma linha para todo mundo. Quem decide o que e estoque e o que e divida e quem LE
 * estes saldos, mais abaixo: `ehCasaNossa`.
 */
function saldos(movimentos) {
  var s = {};
  function add(local, tipoCx, valor) {
    if (!local) return;
    s[local] = s[local] || {};
    s[local][tipoCx] = (s[local][tipoCx] || 0) + valor;
  }
  ativos(movimentos).forEach(function (m) {
    var q = efetiva(m);
    if (m.Tipo === 'AJUSTE') { add(m.DestinoID, m.TipoCaixaID, Number(m.Qtd)); return; }
    if (m.Tipo === 'PERDA') { add(m.OrigemID, m.TipoCaixaID, -q); return; }
    add(m.OrigemID, m.TipoCaixaID, -q);
    add(m.DestinoID, m.TipoCaixaID, q);
  });
  return s;
}

/** Devoluções contadas no cliente que o galpão ainda não validou. */
function emConferencia(movimentos) {
  /* Vazio de propósito. A etapa de conferência saiu, e agora toda devolução já conta no
     saldo. Continuar listando as linhas antigas em AGUARDANDO diria que elas estão
     paradas esperando algo — enquanto já entraram na conta. Duas telas contando a mesma
     caixa de formas opostas é pior do que não ter a informação. */
  return {};
}

/**
 * Aging FIFO: idade das caixas ainda em poder de cada local.
 * A premissa é que as mais antigas são justamente as que não voltaram.
 * `prazos` = {localId: dias} para apurar `vencidas` com o prazo real de cada cliente.
 */
function aging(movimentos, prazos, hoje) {
  prazos = prazos || {};
  hoje = hoje || new Date();
  var lotes = {};   // local -> [{data, qtd}]
  var consumo = {}; // local -> quanto abater

  ativos(movimentos).slice().sort(function (a, b) {
    return a.DataRef > b.DataRef ? 1 : -1;
  }).forEach(function (m) {
    var q = efetiva(m);
    if (!q || q < 0) return;
    if (m.Tipo === 'SAIDA' || m.Tipo === 'TRANSFERENCIA' || m.Tipo === 'AJUSTE') {
      if (m.DestinoID) {
        lotes[m.DestinoID] = lotes[m.DestinoID] || [];
        lotes[m.DestinoID].push({ data: m.DataRef, qtd: q });
      }
      if (m.OrigemID) consumo[m.OrigemID] = (consumo[m.OrigemID] || 0) + q;
    } else if (m.Tipo === 'DEVOLUCAO') {
      if (m.OrigemID) consumo[m.OrigemID] = (consumo[m.OrigemID] || 0) + q;
      if (m.DestinoID) {
        lotes[m.DestinoID] = lotes[m.DestinoID] || [];
        lotes[m.DestinoID].push({ data: m.DataRef, qtd: q });
      }
    } else if (m.Tipo === 'PERDA') {
      if (m.OrigemID) consumo[m.OrigemID] = (consumo[m.OrigemID] || 0) + q;
    }
  });

  var res = {};
  Object.keys(lotes).forEach(function (local) {
    var fila = lotes[local].map(function (l) { return { data: l.data, qtd: l.qtd }; });
    var abater = consumo[local] || 0;
    for (var i = 0; i < fila.length && abater > 0; i++) {
      var usa = Math.min(fila[i].qtd, abater);
      fila[i].qtd -= usa;
      abater -= usa;
    }
    var prazo = Number(prazos[local]) || 0;
    var b = { d0_7: 0, d8_15: 0, d16_30: 0, d31: 0, maisAntiga: null, total: 0, vencidas: 0 };
    fila.forEach(function (l) {
      if (l.qtd <= 0) return;
      var dias = Math.floor((hoje - l.data) / 86400000);
      if (dias <= 7) b.d0_7 += l.qtd;
      else if (dias <= 15) b.d8_15 += l.qtd;
      else if (dias <= 30) b.d16_30 += l.qtd;
      else b.d31 += l.qtd;
      b.total += l.qtd;
      if (prazo && dias > prazo) b.vencidas += l.qtd;
      if (b.maisAntiga === null || dias > b.maisAntiga) b.maisAntiga = dias;
    });
    res[local] = b;
  });
  return res;
}

/* ============================ listagens ============================ */

function pendentes(movimentos, locais, tipos) {
  var mLocais = mapaNomes(locais), mTipos = mapaTipos(tipos);
  return ativos(movimentos)
    /* Nada fica pendente: a etapa de conferência saiu e toda devolução já conta no saldo.
       O filtro impossível fica no lugar do `return []` para a função continuar devolvendo
       linhas com a mesma forma, caso a etapa volte um dia. */
    .filter(function () { return false; })
    .map(function (m) {
      return {
        id: m.ID, dataRef: iso(m.DataRef), qtd: m.Qtd,
        origemId: m.OrigemID, origem: nome(mLocais, m.OrigemID),
        destinoId: m.DestinoID, destino: nome(mLocais, m.DestinoID),
        tipoCaixaId: m.TipoCaixaID, tipoCaixa: nome(mTipos, m.TipoCaixaID),
        romaneio: m.Romaneio, obs: m.Obs, perfil: m.Perfil,
        usuario: m.UsuarioID,
        temAssinatura: !!m.AssinaturaURL, temFoto: !!m.FotoURL
      };
    })
    .sort(function (a, b) { return a.dataRef < b.dataRef ? -1 : 1; });
}

/**
 * Estado de cada remessa: ela já voltou?
 *
 * Não há vínculo no banco entre uma devolução e a saída que a originou — a devolução diz
 * de ONDE vem, não a QUAL carga pertence. Então vale a mesma premissa do aging: dentro de
 * um mesmo local e tipo de caixa, o que volta abate as remessas MAIS ANTIGAS primeiro.
 * É a leitura natural da operação (a caixa parada há mais tempo é a que não voltou) e já
 * é a regra com que o painel calcula idade — duas contas com premissas diferentes na
 * mesma tela dariam respostas que não fecham entre si.
 *
 * Devolução ainda não conferida vale 0 em `efetiva`, então não abate nada: enquanto o
 * galpão não confere, a remessa continua "Enviada". É o mesmo critério do saldo.
 */
/* `locais` E `fornecedores` SAO OPCIONAIS, e sem eles a funcao responde como antes:
   pelo texto gravado. Quem chama de uma bancada com dois lancamentos na mao nao precisa
   montar um cadastro inteiro para medir a fila. */
function cicloDaCarga(movimentos, fornecedores, locais) {
  var lotes = {};      // local|caixa -> [{id, resta}]
  var devolvido = {};  // id da saída -> quanto já voltou
  var total = {};      // id da saída -> tamanho da remessa

  /* A BASE ENTRA NA CHAVE: sem isso uma devolução de teste quitaria uma remessa real, e
     a coluna Status passaria a mentir sobre carga que nunca voltou. Vale igual para a
     declaração — ela é o mesmo perigo com outro nome: o motorista informa que trouxe, e
     a remessa apareceria "Devolvida" sem ninguém ter contado uma caixa. */
  /* A DECLARACAO VEM ANTES DO ENSAIO na letra: uma declaracao de ensaio nunca pode
     quitar remessa nenhuma, nem a real nem a de treino. */
  function letra(m) { return baseDoMovimento(m); }

  /* ================= E O FORNECEDOR ENTRA NA CHAVE TAMBEM =================
   *
   * OS VINTE E OITO FORNECEDORES DIVIDEM UM LOCAL SO'. O cadastro tem um local chamado
   * "Fornecedor", marcado com `PedeFornecedor`, e e' para ele que toda carga de
   * fornecedor sai — quem e' quem nao esta' no `DestinoID`, esta' na coluna
   * `Fornecedor` da linha, que o servidor preenche a partir do motorista.
   *
   * SEM O NOME NA CHAVE, OS VINTE E OITO VIRAVAM UMA FILA SO'. A devolucao de um
   * fornecedor quitava a remessa MAIS ANTIGA daquele local — que podia ser de outro
   * fornecedor inteiramente. O escritorio via o que nos mandaram: uma saida de 300 CX P
   * para o Geraldo, retorno ZERO, saldo -300, e a coluna Status dizendo "Devolvida".
   * O numero e o rotulo na mesma linha, discordando um do outro, e os dois plausiveis.
   *
   * AS DUAS PONTAS GRAVAM O MESMO NOME, e e' isso que faz a chave casar: na saida o
   * fornecedor e' o destino, no retorno e' a origem, e nos dois casos o servidor
   * escreve o NOME DO CADASTRO — nao o apelido, nao o que a tela mandou.
   *
   * APARADO E EM CAIXA BAIXA, como toda chave daqui: " Geraldo " e "geraldo" sao a
   * mesma divida, e duas grafias partiriam a fila em duas — cada metade quitando a
   * outra pela metade.
   *
   * O PRECO, DITO EM VOZ ALTA: uma remessa gravada ANTES de a coluna existir tem o nome
   * vazio, e uma devolucao de hoje nao a quita mais — ela fica "Enviada". E' a direcao
   * certa do erro: "ainda nao voltou" e' uma pergunta que se vai conferir, e "voltou"
   * sem ninguem ter contado uma caixa e' uma divida que se perde. */
  function quemDeve(m) {
    /* A MESMA RESPOSTA DA VISAO DE FORNECEDORES. Com o texto cru aqui e o nome resolvido
       la', a remessa gravada "Geraldo" nunca encontrava a devolucao gravada "Geraldo
       Fonseca": a coluna Status dizia "Enviada" e a lista mostrava as duas metades em
       linhas separadas. */
    return String(fornecedorDaCarga(m, fornecedores, locais)).trim().toLowerCase();
  }
  function chaveDestino(m) {
    return String(m.DestinoID) + '|' + String(m.TipoCaixaID) + '|' + letra(m) +
           '|' + quemDeve(m);
  }
  function chaveOrigem(m) {
    return String(m.OrigemID) + '|' + String(m.TipoCaixaID) + '|' + letra(m) +
           '|' + quemDeve(m);
  }

  naoCancelados(movimentos).slice().sort(function (a, b) {
    if (a.DataRef > b.DataRef) return 1;
    if (a.DataRef < b.DataRef) return -1;
    return a.DataHora > b.DataHora ? 1 : -1;
  }).forEach(function (m) {
    var q = efetiva(m);
    if (!q) return;
    if (m.Tipo === 'SAIDA' || m.Tipo === 'TRANSFERENCIA') {
      if (!m.DestinoID) return;
      var k = chaveDestino(m);
      lotes[k] = lotes[k] || [];
      lotes[k].push({ id: m.ID, resta: q });
      total[m.ID] = q;
      devolvido[m.ID] = 0;
    } else if (m.Tipo === 'DEVOLUCAO') {
      if (!m.OrigemID) return;
      var fila = lotes[chaveOrigem(m)] || [];
      var sobra = q;
      for (var i = 0; i < fila.length && sobra > 0; i++) {
        if (fila[i].resta <= 0) continue;
        var usa = fila[i].resta < sobra ? fila[i].resta : sobra;
        fila[i].resta -= usa;
        sobra -= usa;
        devolvido[fila[i].id] += usa;
      }
      // sobra > 0 quer dizer que voltou mais do que saiu por aqui — saldo antigo, de antes
      // do sistema. Não há lote para abater e o excedente simplesmente não encontra dono.
    }
  });

  var estado = {};
  Object.keys(total).forEach(function (id) {
    var t = total[id], d = devolvido[id] || 0;
    estado[id] = { total: t, devolvido: d, cheio: d >= t, parcial: d > 0 && d < t };
  });
  return estado;
}

/** Uma coluna só no lugar de Tipo + Status: o que a linha é E em que pé está. */
/* Os rotulos de status sao um conjunto fechado, e esta e a lista que a tela oferece
   para filtrar. Escrever as opcoes no HTML faria duas listas sobre a mesma regra: elas
   divergem no primeiro rotulo novo, e o filtro passa a oferecer algo que nao existe — ou
   a esconder algo que existe. Ha teste comparando esta lista com o que `rotuloCiclo`
   e capaz de devolver, nos dois sentidos.

   A ordem e a do ciclo da caixa, e nao alfabetica: saiu, voltou em parte, voltou. */
var SITUACOES = ['Enviada', 'Transferida', 'Parcial', 'Devolvida', 'Perda', 'Ajuste', 'Compra'];

function rotuloCiclo(m, e) {
  if (m.Tipo === 'DEVOLUCAO') return 'Devolvida';
  if (m.Tipo === 'PERDA') return 'Perda';
  if (m.Tipo === 'AJUSTE') return m.Motivo === 'COMPRA' ? 'Compra' : 'Ajuste';
  if (e && e.cheio) return 'Devolvida';
  if (e && e.parcial) return 'Parcial';
  return m.Tipo === 'TRANSFERENCIA' ? 'Transferida' : 'Enviada';
}

/* `cad` SAO OS DOIS CADASTROS de gente: motoristas e fornecedores. Sem eles a lista
   ainda sai — com o texto gravado, que e' o piso —, e por isso a bancada enumera as
   chamadas: uma esquecida nao quebra nada, so' deixa aquela tela com os nomes de
   ontem, o que e' exatamente o defeito que se quer evitar. */
/* A LINHA ENXUTA: so' o que os cartoes, os graficos e a busca de Movimentos Gerais leem.
   Com os mesmos nomes da linha inteira, para as funcoes da tela nao saberem a diferenca.
   O historico e a consulta das alteracoes ficam de fora — sao o grosso do peso, e
   nenhuma conta usa. Campo que uma conta da tela passar a ler TEM de entrar aqui, senao
   ela conta zero calada; ha' teste comparando os campos lidos com esta lista. */
var CAMPOS_LEVES = ['id', 'registro', 'lote', 'dataRef', 'dataHora', 'teste', 'declaracao',
  'tipo', 'origem', 'destino', 'origemId', 'destinoId', 'rota', 'motorista', 'motoristaNome',
  'veiculo', 'tipoCaixa', 'tipoCaixaId', 'usuario', 'usuarioId', 'qtd', 'qtdEfetiva',
  'romaneio', 'situacao', 'obs', 'cancelado', 'chegada',
  'chegadaPor', 'chegadaEm'];
function movimentoLeve(m) {
  var o = {};
  CAMPOS_LEVES.forEach(function (k) { if (m[k] !== undefined) o[k] = m[k]; });
  if (m.alterado && m.alterado.por) o.alterado = { por: m.alterado.por };
  return o;
}

function listaMovimentos(movimentos, locais, tipos, usuarios, p, cad) {
  p = p || {};
  cad = cad || {};
  var mLocais = mapaNomes(locais), mTipos = mapaTipos(tipos), mUsers = mapaNomes(usuarios);
  var de = p.de ? data(p.de) : null;
  var ate = p.ate ? fimDoDia(data(p.ate)) : null;
  var limite = Number(p.limit || 400);
  /* UM relógio para a lista inteira. Lido dentro do `map`, o prazo do último item seria
     medido milissegundos depois do primeiro — irrelevante para o galpão, e suficiente
     para um teste de janela oscilar sem motivo. */
  var agoraLista = p.agora instanceof Date ? p.agora : new Date();
  // Calculado sobre TODOS os movimentos, antes do filtro e do corte: uma devolução de
  // fora da janela filtrada ainda abate a remessa dela, e ignorá-la faria uma carga já
  // devolvida aparecer como "Enviada" só porque o filtro cortou a devolução.
  var ciclo = cicloDaCarga(movimentos, cad.fornecedores, locais);

  /* 'todos' é o padrão porque o ensaio conta em tudo: esconder por omissão faria a tela
     mostrar menos do que o saldo soma. As bases pedidas vêm coladas por "|", como os
     outros filtros de várias escolhas. */
  var basesPedidas = String(p.teste == null ? '' : p.teste).split('|')
    .map(function (x) { return String(x).trim(); })
    .filter(function (x) { return !!x && x !== 'todos'; });

  /* ============ UM FILTRO PODE TRAZER VÁRIOS VALORES ============
   *
   * Vêm colados por "|", que é o mesmo separador que o Trecho já usava para as duas
   * pontas dele — lá também é uma lista, vista de outro jeito.
   *
   * VAZIO QUER DIZER "NÃO FILTRA POR ISTO", e é a única convenção segura: invertida —
   * lista vazia não casando com nada —, um campo que nasce vazio no navegador devolveria
   * a tela em branco, e quem olhasse concluiria que não há movimento nenhum.
   *
   * COMPARADO COMO TEXTO, como era antes: o id do local vem como número do banco e como
   * texto do formulário, e `===` entre os dois é falso para o mesmo local. */
  function escolhidos(v) {
    return String(v == null ? '' : v).split('|')
      .map(function (x) { return String(x).trim(); })
      .filter(function (x) { return !!x; });
  }
  function casa(v, doMovimento) {
    var l = escolhidos(v);
    return !l.length || l.indexOf(String(doMovimento)) >= 0;
  }

  /* OS CANCELADOS SAO INVISIVEIS POR PADRAO, e isso esta certo: eles nao contam em nada,
   * e deixa-los na lista de todo dia seria pedir que a pessoa os ignore uma por uma.
   *
   * MAS INVISIVEIS SEMPRE E' OUTRA COISA. Um lancamento cancelado por engano sumia de
   * TODA tela do sistema — a lista, a conciliacao, os totais, e ate' a lixeira, que e'
   * outra marca. A quantidade continuava inteira no banco, e nao havia um caminho que
   * levasse ate' ela. O desfazer que nasceu antes desta peneira era inalcancavel: ele
   * existia, correto, e nenhuma linha cancelada chegava nele.
   *
   * Tres estados, e o padrao continua sendo o de hoje: quem nao pede nada nao passa a
   * ver cancelado nenhum. */
  var comoCancelados = String(p.cancelados || '').trim();
  /* QUATRO ESTADOS, e a lixeira e' um deles. Ela e' outra marca — `ExcluidoEm` —, e
     tem tela propria em Movimentos; mas a DECLARACAO nao passa por aquela tela, para
     ninguem, nem para o administrador. Sem este caminho, uma declaracao apagada nao
     tinha onde ser encontrada em lugar nenhum do sistema. */
  var base = comoCancelados === 'so'
    ? movimentos.filter(function (m) { return !!m.Cancelado && !m.ExcluidoEm; })
    : comoCancelados === 'lixeira'
      ? movimentos.filter(function (m) { return !!m.ExcluidoEm; })
      : comoCancelados === 'incluir'
        ? movimentos.filter(function (m) { return !m.ExcluidoEm; })
        : naoCancelados(movimentos);

  return base.filter(function (m) {
    if (basesPedidas.length && basesPedidas.indexOf(baseDoMovimento(m)) < 0) return false;
    if (de && m.DataRef < de) return false;
    if (ate && m.DataRef > ate) return false;
    /* OS MESES ESCOLHIDOS (30/11/2026, a pedido): "set e nov" sem outubro. O de/ate
       cobre do primeiro ao ultimo; esta peneira tira os meses do meio que nao foram
       escolhidos. Vale na lista E no apagar — e a mesma funcao. */
    if (escolhidos(p.meses).length && m.DataRef && !casa(p.meses,
        m.DataRef.getFullYear() + '-' + ('0' + (m.DataRef.getMonth() + 1)).slice(-2))) return false;
    if (!casa(p.local, m.OrigemID) && !casa(p.local, m.DestinoID)) return false;
    // `local` casa nas duas pontas; `origem` e `destino` prendem cada uma na sua. Os dois
    // existem porque "tudo que passou por Caruaru" e "tudo que SAIU de Caruaru" são
    // perguntas diferentes, e a segunda é a que importa na hora de apagar.
    if (!casa(p.origem, m.OrigemID)) return false;
    if (!casa(p.destino, m.DestinoID)) return false;
    if (!casa(String(p.tipo || '').toUpperCase(), m.Tipo)) return false;
    // Sentido e Tipo convivem: Tipo escolhe UMA linha do razão, sentido pega o grupo.
    // "Saída" aqui traz remessa E transferência juntas, que é como o operador pensa —
    // e deixa de fora perda e ajuste, que não são viagem de caixa nenhuma.
    if (!casa(String(p.fluxo || '').toUpperCase(), sentidoDoMovimento(m.Tipo))) return false;
    if (!casa(p.caixa, m.TipoCaixaID)) return false;
    /* O status nao esta no movimento: e calculado do ciclo da carga, entao filtra-lo na
       tela nao daria — pela mesma razao do usuario, o corte de 500 linhas vem DEPOIS
       daqui, e a tela veria so os "Parcial" que couberam nas 500. */
    if (!casa(p.situacao, rotuloCiclo(m, ciclo[m.ID]))) return false;
    // Aqui e nao no navegador: o corte de 500 linhas vem DEPOIS deste filtro, entao
    // filtrar na tela mostraria so os lancamentos da pessoa que couberam nas 500.
    if (!casa(p.usuario, m.UsuarioID)) return false;
    /* O MOTORISTA e TEXTO no movimento, e nao um id: o lancamento guarda o nome porque
       repintar ou apagar um cadastro nao pode reescrever o que ja saiu do galpao. Entao
       a comparacao e de texto mesmo — e por isso ela e exata, e nao "contem": "Chico"
       nao pode trazer "Francisco Chico" junto sem ninguem ter pedido. */
    if (!casa(p.motorista, m.Motorista || '')) return false;
    /* ================= O REGISTRO E A CARGA INTEIRA =================
     *
     * O escritorio pediu: "quando precisar excluir, excluir todo o registro". Um
     * registro e' a CARGA — R000349 sao as tres linhas daquela viagem, uma por tipo de
     * caixa —, e ate aqui nao havia como peneirar por ele. Quem precisava apagar uma
     * carga tinha de achar as linhas dela no meio de centenas e apagar uma a uma, com a
     * chance de levar a de outra viagem junto.
     *
     * ENTRA NA MESMA FUNCAO QUE LISTA, e e' isso que faz o "apagar o que esta no filtro"
     * apagar exatamente o que a tela mostra. Escrito so' na tela, ele peneiraria a
     * lista e NAO o apagar — e o pior desfecho possivel para aquele botao e' apagar um
     * recorte maior do que o que esta a vista.
     *
     * COMPARADO POR INTEIRO, e nao por pedaco: "R0003" nao pode casar com dez cargas.
     * Quem digita o registro sabe qual quer, e uma busca por pedaco aqui poria dez
     * viagens na mira de um botao que apaga.
     *
     * EM CAIXA ALTA dos dois lados: o registro e' escrito com R maiusculo, e quem
     * digita "r000349" quer a mesma carga. Sem isto a tela devolveria vazio e a pessoa
     * concluiria que a carga nao existe.
     *
     * E ACEITA VARIOS, colados por "|", como todo filtro desta tela. */
    if (String(p.registro == null ? '' : p.registro).trim()) {
      var regs = escolhidos(String(p.registro).toUpperCase());
      if (regs.indexOf(String(m.Registro || '').trim().toUpperCase()) < 0) return false;
    }
    /* O TRECHO e o par de pontas SEM direcao: "Matriz -> Joao Pessoa" e "Joao Pessoa ->
       Matriz" sao a mesma perna da operacao vista dos dois lados, e e assim que o
       grafico agrupa. Vem como dois ids separados por "|", em qualquer ordem — ordenar
       os dois aqui e o que faz a ida e a volta casarem com o mesmo filtro.

       POR ID, e nao por nome: nome de local muda no cadastro, e um filtro guardado por
       nome deixaria de casar no dia seguinte a uma correcao de grafia. */
    if (p.trecho) {
      var par = String(p.trecho).split('|').map(function (x) { return String(x).trim(); }).sort();
      var deste = [String(m.OrigemID || ''), String(m.DestinoID || '')].sort();
      if (par.length !== 2 || par[0] !== deste[0] || par[1] !== deste[1]) return false;
    }
    return true;
  }).sort(function (a, b) {
    // O ensaio desce para o fim; dentro de cada grupo a data continua mandando.
    var d = (lancamentoDeTeste(a) ? 1 : 0) - (lancamentoDeTeste(b) ? 1 : 0);
    if (d) return d;
    return a.DataRef > b.DataRef ? -1 : (a.DataHora > b.DataHora ? -1 : 1);
  }).slice(0, limite).map(function (m) {
    var temConf = m.QtdConferida !== null && m.QtdConferida !== undefined && m.QtdConferida !== '';
    var nomes = nomesDaLinha(m, cad.motoristas, cad.fornecedores, locais);
    return {
      id: m.ID, dataRef: iso(m.DataRef), dataHora: iso(m.DataHora), tipo: m.Tipo,
      /* De qual remessa esta linha é. A tela de celular junta as linhas por aqui em vez
         de repetir data, rota e motorista uma vez por tipo de caixa. */
      lote: loteDo(m),
      /* O CODIGO DO ENVIO, que e o que se dita por telefone. Ele e diferente do `lote`:
         o lote e a chave tecnica que junta as linhas ('k:K1727539383-M46'), e o registro
         e o nome legivel da mesma coisa. Os dois existem porque servem a leitores
         diferentes — um e para o codigo agrupar, o outro e para gente falar. */
      registro: m.Registro || '',
      /* Até quando o autor conserta sem senha. Vazio já quer dizer "só com senha", e o
         cálculo dos dez minutos fica NUM lugar: escrito também no navegador, o dia em
         que os dois discordassem a tela ofereceria o conserto livre e o servidor
         pediria senha. */
      livreAte: livreAte(m, agoraLista),
      origem: nome(mLocais, m.OrigemID), destino: nome(mLocais, m.DestinoID),
      origemId: m.OrigemID, destinoId: m.DestinoID,
      // o nome para a tabela; o id para o seletor da correção abrir no valor certo
      tipoCaixa: nome(mTipos, m.TipoCaixaID), tipoCaixaId: m.TipoCaixaID, qtd: m.Qtd,
      /* ============ A QUANTIDADE QUE CONTA VIAJA JUNTO ============
       *
       * `qtd` E O QUE FOI DECLARADO, e e' por isso que ele fica: e' o valor que a
       * correcao edita e o que a conciliacao compara CONTRA. Mas nao e' o que conta
       * no saldo: numa devolucao conferida, quem manda e' a QUANTIDADE CONTADA —
       * e' ela que entra no estoque, no aging e no Painel de Ativos, pela regra
       * `efetiva` logo acima.
       *
       * O ESCRITORIO VIU O EFEITO: Painel de Ativos 25.367 de Retorno e Movimentos
       * Gerais 27.256, com a Saida batendo nos dois. As 1.889 de diferenca eram
       * exatamente isto — as telas somavam `qtd` cru, a declarada, enquanto todo o
       * resto do sistema ja' somava a contada. Dois numeros para "quanto voltou",
       * e nenhum deles dizia qual era.
       *
       * UMA REGUA SO, E ELA E DAQUI. As telas nao recalculam a regra — recalculada
       * no navegador, ela seria uma SEGUNDA implementacao de `efetiva`, e duas
       * implementacoes do mesmo numero divergem no primeiro caso de borda.
       *
       * E A DECLARADA CONTINUA A VISTA, na coluna Declarada e no CSV: quem precisa
       * da diferenca entre o que o motorista disse e o que chegou tem as duas, mais
       * a coluna Divergencia que ja' existia. */
      qtdEfetiva: efetiva(m),
      qtdConferida: temConf ? m.QtdConferida : '',
      divergencia: (m.Status === 'CONFIRMADO' && temConf) ? Number(m.QtdConferida) - Number(m.Qtd) : '',
      /* O ID de quem lançou vai junto com o NOME. O nome é para ler; o id é para a tela
         decidir se esta pessoa pode corrigir este lançamento. Por nome, dois homônimos
         no cadastro entregariam a um o lançamento do outro. */
      /* A MARCA DO CANCELAMENTO VIAJA JUNTO. Sem ela a tela nao tem como saber que a
         linha esta cancelada: ela desenharia "cancelar" em cima do que ja esta
         cancelado, e o botao de desfazer — que existe — nunca apareceria. */
      cancelado: !!m.Cancelado, motivoCancel: m.MotivoCancel || '',
      /* E A MARCA DA LIXEIRA JUNTO, pela mesma razao: sem ela a tela nao tem como
         distinguir uma linha apagada de uma linha viva, e oferece a porta errada —
         "desfazer o cancelamento" numa linha que esta' na lixeira leva a recusa da rota
         depois de a pessoa ja ter escrito o motivo. */
      excluidoEm: m.ExcluidoEm ? iso(m.ExcluidoEm) : '',
      status: m.Status, romaneio: m.Romaneio, usuario: nome(mUsers, m.UsuarioID),
      usuarioId: m.UsuarioID, perfil: m.Perfil,
      teste: lancamentoDeTeste(m),
      /* A DECLARAÇÃO VIAJA MARCADA. Sem isto ela chega à tela igual a um retorno de
         verdade, e a pessoa soma a coluna Qtd na mão e não entende por que o total não
         bate com o saldo. */
      declaracao: ehDeclaracao(m),
      situacao: rotuloCiclo(m, ciclo[m.ID]),
      devolvido: ciclo[m.ID] ? ciclo[m.ID].devolvido : null,
      chegada: situacaoDoEnvio(m, locais),
      chegadaPor: m.ChegadaConferidaEm ? nome(mUsers, m.ChegadaConferidaPor) : '',
      chegadaEm: m.ChegadaConferidaEm ? new Date(m.ChegadaConferidaEm).toISOString() : '',
      /* A PLACA VIAJA JUNTO com o motorista, e pelo mesmo motivo: o movimento guarda
         o TEXTO dela, e nao o id do cadastro — repintar ou apagar um veiculo nao pode
         reescrever o que ja saiu do galpao. Ela era gravada e nao chegava a tela:
         uma coluna de Veiculo nasceria vazia em todas as linhas, e a conclusao
         natural seria que ninguem preenche o campo. */
      /* OS DOIS NOMES SAEM DO CADASTRO DE HOJE, com o que esta' gravado como piso —
         ver `nomesDaLinha`. O apelido na coluna Motorista, o nome na coluna Fornecedor. */
      motorista: nomes.motorista,
      motoristaNome: m.MotoristaNome || m.Motorista || '',
      veiculo: m.Veiculo || '', rota: m.Rota || '',
      /* GRAVADO E NAO MOSTRADO e' meio dado: a coluna Fornecedor nasceria vazia em
         todas as linhas e a conclusao natural seria que ninguem preenche o campo. Foi
         o que aconteceu com a placa do veiculo, logo acima. */
      fornecedor: nomes.fornecedor,
      /* O ENDERECO DO DOCUMENTO NAO VIAJA NA LISTA — so' o SIM ou NAO de haver
         um. O arquivo mora num balde PUBLICO: quem tem o endereco abre o arquivo,
         sem senha, para sempre. Impresso na tabela, esse endereco ia para toda
         tela que listasse movimento e para o HTML que qualquer um salva.
         ENTAO A LISTA DIZ QUE EXISTE, e quem quiser o arquivo pede pela rota
         `documento`, que confere a senha das operacoes protegidas. A senha nao
         tranca o arquivo — ela tranca a ENTREGA do endereco, que e' o que
         estava solto. */
      obs: m.Obs, temAssinatura: !!m.AssinaturaURL, temFoto: !!m.FotoURL,
      historico: m.Historico || [],
      /* Quem mexeu por último, já com NOME. O id resolvido aqui e não na tela porque a
         tabela de usuários mora no servidor: a tela mostraria "u014" e o CSV também. */
      alterado: ultimaAlteracao(m, mUsers)
    };
  });
}

/**
 * Quem mexeu no lançamento por último, e quando.
 *
 * Lê o MESMO `historico` que a correção escreve — cancelar, excluir e restaurar também
 * escrevem lá, com a mesma forma. Uma segunda lista só para "quem alterou" teria de ser
 * lembrada em cada ação nova, e a primeira esquecida deixaria a coluna mentindo por
 * omissão: em branco, como se ninguém tivesse tocado.
 */
/* O HISTÓRICO É UM SÓ, e guarda duas coisas diferentes: o que MUDOU o dado e quem só
   abriu a correção e gravou sem mexer. Elas não podem ser contadas juntas — `vezes` é o
   que faz a tela dizer "corrigido", e uma consulta contada ali acusaria de alteração um
   lançamento que ninguém tocou.

   Duas listas separadas resolveriam também, e ao custo de duas verdades sobre o mesmo
   lançamento podendo divergir. Aqui a separação é na leitura, e a marca é uma só. */
function ehConsulta(u) { return String((u && u.campo) || '') === MARCA_CONSULTA; }

function ultimaAlteracao(m, mUsers) {
  var h = (m && m.Historico) || [];
  var mudancas = h.filter(function (u) { return !ehConsulta(u); });
  var consultas = h.filter(ehConsulta);
  var u = mudancas[mudancas.length - 1] || {};
  var c = consultas[consultas.length - 1] || {};
  return {
    por: mUsers ? nome(mUsers, u.por) : String(u.por || ''),
    em: u.em || '', campo: u.campo || '', motivo: u.motivo || '', vezes: mudancas.length,
    /* Quem olhou por último, e quantas vezes olharam. Serve à etiqueta "consultado" —
       que é o que fica quando ninguém mudou nada. */
    consulta: {
      por: mUsers ? nome(mUsers, c.por) : String(c.por || ''),
      em: c.em || '', motivo: c.motivo || '', vezes: consultas.length
    }
  };
}

/**
 * A LIXEIRA: o que foi excluído e ainda dá para trazer de volta.
 *
 * Sai da mesma tabela e da mesma peneira, pelo avesso — `naLixeira` é o complemento
 * exato de `ativos`. Duas consultas independentes poderiam discordar, e a discordância
 * aqui tem nome: um lançamento que não aparece em lugar nenhum, nem valendo nem na
 * lixeira, e que ninguém consegue nem usar nem restaurar.
 */
function listaLixeira(movimentos, locais, tipos, usuarios, p) {
  p = p || {};
  var mLocais = mapaNomes(locais), mTipos = mapaTipos(tipos), mUsers = mapaNomes(usuarios);
  var limite = Number(p.limit || 300);
  return naLixeira(movimentos).slice().sort(function (a, b) {
    // O mais recente primeiro: numa lixeira, procura-se o que acabou de sumir.
    return String(b.ExcluidoEm || '') > String(a.ExcluidoEm || '') ? 1 : -1;
  }).slice(0, limite).map(function (m) {
    return {
      id: m.ID, dataRef: iso(m.DataRef), dataHora: iso(m.DataHora), tipo: m.Tipo,
      origem: nome(mLocais, m.OrigemID), destino: nome(mLocais, m.DestinoID),
      tipoCaixa: nome(mTipos, m.TipoCaixaID), qtd: m.Qtd,
      usuario: nome(mUsers, m.UsuarioID), motorista: m.Motorista || '',
      veiculo: m.Veiculo || '',
      teste: lancamentoDeTeste(m), declaracao: ehDeclaracao(m), obs: m.Obs || '',
      excluidoEm: iso(m.ExcluidoEm), excluidoPor: nome(mUsers, m.ExcluidoPor)
    };
  });
}

/* ============================ painel ============================ */

/**
 * Fluxo do período por quem segura a caixa: quanto saiu para ele, quanto voltou dele e o
 * buraco entre as duas pontas.
 *
 * NÃO é o saldo do razão, e a diferença é o motivo deste painel existir. `saldos()` soma
 * desde o primeiro lançamento; aqui se olha só a janela pedida. Um cliente pode estar com
 * 300 caixas de meses atrás (saldo alto) e ter devolvido tudo o que levou neste mês
 * (fluxo zerado) — e o contrário também. São duas perguntas diferentes: "quanto ele tem
 * nosso?" e "ele está devolvendo o que leva?". Somar as duas responde nenhuma.
 *
 * A leitura é da casa para fora, que é como a operação fala: SAÍDA é o que chegou nele
 * (ele é o destino do movimento) e RETORNO é o que ele mandou de volta (ele é a origem).
 */
var DESVIO_RUIM = 40;   // acima disso a linha fica vermelha: falta mais de 40% do que saiu

/* ================= SEM INFORMACAO E UMA CATEGORIA =================
 *
 * O rotulo de quem nao tem nome, escrito UMA VEZ. Ele e' usado por tres baldes — o
 * motorista, o usuario e o tipo de caixa — e e' isso que faz as lentes do Painel
 * FECHAREM com "Todas": uma linha que cai fora de um balde some de uma aba e continua
 * na outra, e ai o mesmo periodo da dois totais e ninguem sabe qual apresentar.
 *
 * ESCRITO TRES VEZES, as tres divergiriam: a primeira renomeada deixaria a aba
 * Motoristas dizendo "sem informacao" e a de Tipos dizendo "sem nome", como se fossem
 * duas coisas diferentes.
 *
 * E O TEXTO E O MESMO QUE A OUTRA TELA JA USA no agrupamento de Movimentos Gerais, que
 * e' onde esta regra nasceu escrita. */
var SEM_INFO = 'sem informação';

/* A CHAVE DA PONTA QUE FALTA no trajeto. Ela precisa ser um id, porque o trajeto e'
   identificado por ids — por nome, uma correcao de grafia no cadastro quebraria a
   chave no dia seguinte. */
var SEM_PONTA = '::sem';

/**
 * Mesma aritmética do fluxo, mas agrupada por GENTE em vez de por local.
 *
 * Duas visões, e elas respondem coisas diferentes:
 *  - motorista: o movimento guarda o nome de quem dirigiu, então "saiu 580 pelas mãos
 *    dele e voltaram 0" é literal — ele levou e ainda não trouxe.
 *  - usuário: é quem LANÇOU. Aqui o número mede quem registrou a saída e não registrou
 *    a devolução. Cuidado ao ler como dívida: se o Fulano lança a saída e outra pessoa
 *    lança a devolução da mesma carga, o déficit fica com o Fulano. Serve para achar
 *    baixa que ninguém deu, não para cobrar pessoa.
 */
function classificaFluxo(saida, retorno, RUIM) {
  var saldo = retorno - saida;
  // Sem saída não há o que cobrar: uma devolução isolada não vira "retorno de 0%".
  var desvio = saida > 0 ? Math.round(((saida - retorno) / saida) * 100) : null;
  var situacao;
  if (!saida && !retorno) situacao = 'parado';
  else if (saldo >= 0) situacao = 'ok';
  else if (desvio !== null && desvio > RUIM) situacao = 'ruim';
  else situacao = 'atencao';
  return { saldo: saldo, desvio: desvio, situacao: situacao };
}

/* O TIPO DE UM LOCAL, pelo id. Escrito solto nos dois lugares que perguntam, ele
   divergiria no primeiro que ganhasse um `trim` ou um `toUpperCase` a mais. */
function tipoDoLocal(locais, id) {
  if (!id) return '';
  var l = (locais || []).filter(function (x) { return String(x.ID) === String(id); })[0];
  return l ? String(l.Tipo || '').toUpperCase() : '';
}

function fluxoPorPessoa(dados, desde, ate) {
  var movimentos = dados.movimentos || [];
  var usuarios = dados.usuarios || [];
  var nomesUsuarios = mapaNomes(usuarios);
  var mLocaisP = mapaNomes(dados.locais || []);
  var perfis = {};
  usuarios.forEach(function (u) { perfis[String(u.ID)] = u.Perfil || ''; });

  // chave -> { nome, extra:{}, saida, retorno }
  /* TRES BALDES, e o terceiro e o fornecedor. Ele sai do mesmo laco e da mesma funcao
     que os outros dois: a linha e' a MESMA vista de tres angulos — quem dirigiu, quem
     lancou e para quem foi. Montado num laco proprio, o dia em que a quantidade efetiva
     mudar de regra ele ficaria com a antiga, e a tela mostraria dois totais para a mesma
     carga. */
  var porMot = {}, porUsu = {}, porForn = {};
  var nomesTiposP = mapaTipos(dados.tipos || []);
  /* QUANTAS LINHAS DE DETALHE CADA PESSOA LEVA.
   * Um teto existe porque a carga desta rota cresce com o periodo escolhido, e alguem
   * vai pedir o ano inteiro um dia. Quando ele morde, a gaveta DIZ que mordeu — a conta
   * de cima continua sendo de tudo, e uma gaveta que mostra menos sem avisar faria
   * parecer que os totais estao errados. */
  var TETO_DETALHE = 300;

  /* ================= SEM NOME NAO E SEM LINHA =================
   *
   * AQUI MORAVA `if (!chave) return;`, e ele era um BURACO: todo lancamento sem
   * motorista — a saida que o gerente faz sem passar por motorista, a devolucao que
   * chega sem ninguem anotar quem trouxe — sumia da lente de Motoristas sem deixar
   * linha nenhuma. O cartao somava a tabela, a tabela nao tinha aquelas linhas, e a
   * aba Motoristas mostrava menos que "Todas" sem nada na tela dizendo quanto nem por
   * que. Medido: num cenario de 350 de saida e 70 de retorno, a lente de Motoristas
   * respondia 150 e ZERO.
   *
   * A REGRA JA ESTAVA ESCRITA NESTE PROJETO, na outra tela que agrupa: "SEM INFORMACAO
   * E UMA CATEGORIA, e nao um buraco: rota sem motorista e caso real na operacao, e
   * some-la faria o painel somar menos que o cartao." Era a mesma pergunta respondida
   * de dois jeitos em duas telas — e a do Painel era a errada.
   *
   * ENTAO ESTA FUNCAO NAO PERDE MAIS NADA, por construcao: chave vazia vira a categoria
   * do balde. Quem quer recortar recorta ANTES de chamar — e' o que o fornecedor faz,
   * logo abaixo, onde a ausencia e' o caso COMUM e um balde sem dono seria a maior
   * linha da lista. A diferenca entre os dois nao e' de gosto: "quem fez esta saida?"
   * e' pergunta operacional de verdade, e "de que fornecedor nao era esta carga?" nao
   * e' pergunta nenhuma. */
  function soma(mapa, chave, nome, q, ehSaida, extra, caixa, linha) {
    var k = String(chave == null ? '' : chave).trim();
    if (!k) { k = SEM_INFO; nome = nome || SEM_INFO; }
    if (!mapa[k]) {
      mapa[k] = { id: k, nome: nome, saida: 0, retorno: 0, n: 0, extras: {},
                  saidaTipo: {}, retornoTipo: {}, linhas: [], corte: 0,
                  /* ONDE ELE PEGOU, ONDE ELE DEIXOU E PARA QUEM.
                     A gaveta ja mostrava origem e destino lancamento a lancamento, mas
                     quem olha a lista de motoristas quer saber ANTES de abrir: "o
                     Boanerges levou 500 caixas para onde?". Abrindo uma a uma para
                     responder isso, a lista deixa de ser lista. */
                  ondeDe: {}, ondePara: {}, forn: {} };
    }
    mapa[k].n++;
    var lado = ehSaida ? 'saidaTipo' : 'retornoTipo';
    if (ehSaida) mapa[k].saida += q; else mapa[k].retorno += q;
    /* O MESMO BURACO QUE O MOTORISTA TINHA, e no detalhe por tipo: um lancamento
       cujo tipo de caixa nao resolve nome no cadastro — apagado, renomeado, ou um id
       que ficou orfao — sumia da soma por tipo e continuava no total da linha. A gaveta
       mostrava menos que o proprio cabecalho dela. */
    mapa[k][lado][caixa || SEM_INFO] = (mapa[k][lado][caixa || SEM_INFO] || 0) + q;
    if (extra) mapa[k].extras[extra] = 1;
    /* O DETALHE SAI DAQUI, do MESMO laco que soma o total — e nao de uma segunda
       passada com os mesmos filtros escritos de novo. E' o unico jeito de a gaveta nao
       poder divergir da linha: um filtro que so' uma das duas recebesse daria duas
       respostas plausiveis, e ninguem veria qual e' a certa. */
    if (linha) {
      /* OS CONJUNTOS FICAM FORA DO TETO, de proposito. O teto corta o DETALHE — trezentas
         linhas numa gaveta ninguem le —, mas a lista de lugares e de fornecedores e
         curta por natureza, e cortada ela MENTIRIA: o motorista que rodou o ano inteiro
         apareceria com os primeiros destinos dele e mais nenhum, sem nada dizendo que
         faltava. */
      if (linha.origem) mapa[k].ondeDe[linha.origem] = 1;
      if (linha.destino) mapa[k].ondePara[linha.destino] = 1;
      if (linha.fornecedor) mapa[k].forn[linha.fornecedor] = 1;
      if (mapa[k].linhas.length < TETO_DETALHE) mapa[k].linhas.push(linha);
      else mapa[k].corte++;
    }
  }

  ativos(movimentos).forEach(function (m) {
    if (desde && m.DataRef < desde) return;
    if (ate && m.DataRef > ate) return;
    var q = efetiva(m);
    if (!q) return;
    var sentido = sentidoDoMovimento(m.Tipo);
    if (!sentido) return;                             // perda e ajuste não são fluxo de ida e volta
    var ehSaida = (sentido === 'SAIDA');
    var mot = String(m.Motorista || '').trim();
    var caixa = nome(nomesTiposP, m.TipoCaixaID);
    /* A LINHA DA GAVETA: o que aconteceu, quando, entre onde e onde, de que caixa e
       quantas. Os nomes ja' resolvidos aqui, e nao os ids: a tela mostraria "L016", e
       o arquivo tambem. */
    var linha = {
      id: m.ID, registro: m.Registro || '', data: soData(m.DataRef),
      tipo: m.Tipo, sentido: ehSaida ? 'saida' : 'retorno',
      origem: nome(mLocaisP, m.OrigemID), destino: nome(mLocaisP, m.DestinoID),
      rota: String(m.Rota || '').trim(), caixa: caixa, qtd: q,
      /* APARADO, como o nome do motorista e a rota logo abaixo. Ele vira CHAVE na
         lista de fornecedores da pessoa, e com o espaco " Cipo Branco" e "Cipo
         Branco" entram como dois, lado a lado na mesma celula — a mesma pessoa duas
         vezes, e nada na tela explicando a diferenca. */
      /* O NOME RESOLVIDO NO CADASTRO, e nao o texto cru: era aqui que "Geraldo" e
         "Geraldo Fonseca" viravam duas linhas na mesma lista, uma com a saida e a outra
         com o retorno. A lista de Movimentos ja' mostrava o nome resolvido — eram duas
         leituras da mesma coluna, e a tela que SOMA usava a crua. */
      veiculo: m.Veiculo || '',
      fornecedor: fornecedorDaCarga(m, dados.fornecedores, dados.locais)
    };
    /* VAZIO PASSA, e cai na categoria: e' a saida que o gerente fez sem motorista,
       e ela precisa aparecer em algum lugar desta lista — senao a aba Motoristas soma
       menos que "Todas" e ninguem consegue dizer quanto faltou. */
    soma(porMot, mot, mot, q, ehSaida, String(m.Rota || '').trim(), caixa, linha);
    /* A MESMA LINHA nas duas visoes: e' o mesmo lancamento visto por dois angulos —
       quem dirigiu e quem lancou. Montar duas versoes dele seria duas verdades. */
    /* O MESMO para quem lancou. Hoje todo movimento tem usuario e esta linha nunca
       cai na categoria — mas ela era barrada pela MESMA guarda, e deixa-la depender de
       uma coluna nunca vir vazia e' depender de sorte. */
    soma(porUsu, m.UsuarioID, nome(nomesUsuarios, m.UsuarioID), q, ehSaida, '', caixa,
         linha);
    /* SO' QUEM TEM NOME. A maior parte das viagens nao tem fornecedor — rota para
       cliente, transferencia entre casas —, e um balde de nome vazio juntaria todas elas
       numa linha sem dono, que seria a maior da lista e nao responderia pergunta
       nenhuma.
       O `if` AQUI E PISO, e nao a guarda: quem barra a chave vazia e' o `if (!chave)` da
       propria `soma`, uma funcao acima. Ele fica porque custa nada e porque diz, no
       lugar onde se le', que a ausencia de fornecedor e' o caso COMUM — e nao um
       descuido de quem lancou.
       A CHAVE E O NOME, e nao um id: o lancamento guarda o texto, porque repintar o
       cadastro nao pode reescrever o que ja saiu do galpao. */
    /* E A PERNA INTERNA NAO ENTRA NA CONTA DELE.
     *
     * Matriz -> Filial Maceio e' transferencia entre casas NOSSAS: as caixas continuam
     * em casa, e ninguem passou a dever nada. Com o campo "Fornecedor Filial" a linha
     * agora DIZ de quem elas sao — e sem esta guarda esse registro viraria uma saida na
     * conta do fornecedor, inventando uma divida de caixas que ele nunca recebeu.
     *
     * QUANDO A FILIAL ENTREGAR A ELE, a perna cruza a fronteira da empresa e ai' sim
     * conta — e' a mesma regra que o Painel ja usa para decidir o que saiu.
     *
     * HOJE ISTO NAO MUDA NUMERO NENHUM: nenhuma perna entre duas casas nossas tem nome
     * de fornecedor, porque o unico caminho que preenchia a coluna exigia tocar o local
     * de fornecedor, que nao e' casa nossa. A guarda nasce junto com o campo que a
     * tornaria necessaria. */
    if (linha.fornecedor &&
        !(ehCasaNossa(tipoDoLocal(dados.locais, m.OrigemID)) &&
          ehCasaNossa(tipoDoLocal(dados.locais, m.DestinoID)))) {
      soma(porForn, linha.fornecedor, linha.fornecedor, q, ehSaida,
           String(m.Rota || '').trim(), caixa, linha);
    }
  });

  /* O `filter` E' PISO, e nao a guarda: quem barra o vazio e' o `if` la' na entrada, e
     e' la' que o espaco tambem e' aparado. Ele fica porque custa nada e porque o dia em
     que alguem alimentar estes conjuntos por outro caminho, um nome em branco no meio
     dos lugares se le' como dado que faltou carregar. */
  function ordenados(conj) {
    return Object.keys(conj).filter(Boolean)
      .sort(function (a, b) { return a.localeCompare(b, 'pt-BR'); });
  }

  function lista(mapa, tipo, sub) {
    return Object.keys(mapa).map(function (k) {
      var r = mapa[k];
      var c = classificaFluxo(r.saida, r.retorno, DESVIO_RUIM);
      var rotas = Object.keys(r.extras).filter(function (x) { return x; }).sort();
      /* De onde vem a marca muda com a visao: no usuario e o PERFIL que tem "teste"
         (o nome dele pode ser qualquer um), no motorista e o proprio nome, que e o que
         o movimento guarda. Ordenar so por `nome` deixava o usuario de ensaio em cima. */
      var ehTeste = sub === 'perfil' ? temTeste(perfis[r.id]) : temTeste(r.nome);
      return {
        id: r.id, nome: r.nome, tipo: tipo, teste: ehTeste,
        // A linha de baixo traz a contagem de lançamentos: dizer "Conferente" aqui
        // repetiria a coluna Perfil, que fica a dois dedos de distância.
        sub: r.n + (r.n === 1 ? ' lançamento' : ' lançamentos'),
        // A quinta coluna troca de sentido junto com a visão: nas rotas do motorista e no
        // perfil do usuário. Uma coluna "Responsável" com o proprio nome repetido seria ruído.
        responsavel: sub === 'perfil' ? (perfis[r.id] || '') : rotas.join(', '),
        /* OS MESMOS NOMES DE CAMPO DA LINHA DE TRAJETO — `origens` e `destinos` —, e nao
           nomes proprios: a celula de Origem do painel ja sabe desenhar essa lista, e
           batizando-os de outro jeito aqui seria preciso uma segunda celula que faz o
           mesmo. Duas celulas sobre a mesma coisa divergem no primeiro conserto que so
           uma receber. */
        origens: ordenados(r.ondeDe), destinos: ordenados(r.ondePara),
        fornecedores: ordenados(r.forn),
        saida: r.saida, retorno: r.retorno,
        saidaTipos: detalharTipos(r.saidaTipo), retornoTipos: detalharTipos(r.retornoTipo),
        saldo: c.saldo, desvio: c.desvio, situacao: c.situacao,
        /* MAIS RECENTE PRIMEIRO, como toda lista de lancamento do painel: quem abre a
           gaveta quer saber o que acabou de acontecer. */
        linhas: r.linhas.slice().sort(function (x, y) {
          return x.data < y.data ? 1 : x.data > y.data ? -1 : 0;
        }),
        corte: r.corte
      };
    }).sort(function (a, b) {
      return (a.teste ? 1 : 0) - (b.teste ? 1 : 0) ||
             a.saldo - b.saldo || String(a.nome).localeCompare(String(b.nome), 'pt-BR');
    });
  }

  return { motoristas: lista(porMot, 'MOTORISTA', 'rotas'),
           usuarios: lista(porUsu, 'USUARIO', 'perfil'),
           /* `rotas` como sub: a coluna de apoio do fornecedor sao as rotas por onde a
              carga dele andou, que e' a mesma pergunta que ela responde no motorista. */
           fornecedores: lista(porForn, 'FORNECEDOR', 'rotas') };
}

/**
 * Painel de Ativos: uma linha por TRAJETO.
 *
 * Antes cada linha era um LOCAL, e a Matriz aparecia com "Filial Maceió, João Pessoa"
 * juntos numa célula só. Mas "saiu da Matriz para João Pessoa" e "saiu da Matriz para a
 * Filial Maceió" são duas informações, com números próprios e cobranças próprias —
 * somadas numa linha, nenhuma das duas dá para conferir.
 *
 * O trajeto e a ida COM a volta dela: a remessa A→B e a devolucao B→A sao o mesmo caminho
 * visto nos dois sentidos, entao caem na mesma linha. E o que faz "saiu 1.690, voltou
 * 1.250, faltam 440" ser uma frase so.
 *
 * Efeito colateral bem-vindo: acabou a contagem dobrada. No modelo por local a mesma
 * remessa aparecia duas vezes — na linha da Matriz e na da rota — e por isso o galpao
 * precisava ficar fora dos totais. Um trajeto aparece uma vez, e os totais somam tudo.
 *
 * Quem tem estoque inicial (lancamento de AJUSTE) ganha uma linha propria, sem trajeto:
 * o saldo inicial e do LOCAL, nao de um caminho, e repeti-lo em cada trajeto dele
 * contaria o mesmo estoque varias vezes.
 */
function fluxoPorOrigem(dados, desde, meta, ate) {
  var movimentos = dados.movimentos || [];
  var locais = dados.locais || [];
  meta = Number(meta) || 90;

  var nomesLocais = mapaNomes(locais);
  /* A PONTA QUE FALTA TEM NOME, e o nome e' o mesmo que as outras lentes ja usam para
     "sem informacao". A CHAVE nao e' o nome: os dois pontos na frente nao sao
     digitaveis num cadastro, entao nenhum local de verdade cai nela — e' a mesma
     protecao de `::estoque`, no filtro de destino da tela. */
  nomesLocais[SEM_PONTA] = SEM_INFO;
  var nomesTipos = mapaTipos(dados.tipos || []);
  var porId = {};
  locais.forEach(function (l) { porId[String(l.ID)] = l; });

  /* chave do trajeto: sempre "quem despachou > quem recebeu". A devolucao entra pela
     chave invertida, que e a mesma viagem de volta. */
  /* A chave leva o DIA junto. Sem ele, uma remessa nova para o mesmo destino somava na
     linha do dia anterior e desaparecia como lancamento: a tabela mostrava 2.500 numa
     linha datada de 16/09, sem dizer que 810 daquilo eram do dia 17.

     Cada dia e uma linha, entao a tabela se le como extrato de verdade — que e o que a
     coluna de saldo corrido ja prometia. */
  var tr = {};
  function trajeto(de, para, dia) {
    var k = String(de) + '>' + String(para) + '|' + dia;
    if (!tr[k]) {
      tr[k] = { de: String(de), para: String(para), dia: dia, saida: 0, retorno: 0, n: 0,
                saidaTipo: {}, retornoTipo: {}, desde: null };
    }
    return tr[k];
  }

  var inicio = {};

  ativos(movimentos).forEach(function (m) {
    /* O ajuste entra ANTES do recorte de periodo, de proposito. Saldo inicial e posicao,
       nao movimento: se ele saisse da conta por ter sido lancado mes passado, a coluna
       zeraria sozinha na virada do mes e o saldo final passaria a mentir. */
    if (m.Tipo === 'AJUSTE') {
      if (m.DestinoID) {
        // tambem por dia: dois ajustes em datas diferentes sao dois lancamentos
        var kIni = String(m.DestinoID) + '|' + soData(m.DataRef);
        if (!inicio[kIni]) inicio[kIni] = { local: String(m.DestinoID), qtd: 0, n: 0,
                                            dia: m.DataRef };
        inicio[kIni].qtd += efetiva(m);
        inicio[kIni].n++;
      }
      return;
    }
    /* Sem recorte de periodo AQUI, de proposito. O saldo corrido de uma linha e o
       acumulado de tudo que veio antes dela — inclusive do que o filtro esconde. Cortando
       antes de somar, filtrar 17/09 fazia a linha abrir no saldo de 15/09 e ignorar as
       movimentacoes do dia 16: o numero da tela contradizia a operacao.
       O recorte acontece depois, na hora de escolher o que se MOSTRA. */
    var q = efetiva(m);          // devolução não confirmada vale 0, e vale a contada
    if (!q) return;

    var caixa = nome(nomesTipos, m.TipoCaixaID);
    var sentido = sentidoDoMovimento(m.Tipo);
    /* ================= A PONTA QUE FALTA NAO APAGA A LINHA =================
     *
     * AQUI MORAVA `if (!m.OrigemID || !m.DestinoID) return;`, e ele fazia duas coisas
     * ao mesmo tempo — uma certa e uma errada.
     *
     * A CERTA: tirar a PERDA, que nao e' viagem. A caixa nao foi para lugar nenhum,
     * ela deixou de existir, e um trajeto exige duas pontas. Isso agora e' dito pelo
     * `if (!sentido)` logo abaixo, que e' onde a pergunta e' feita de verdade — e e' a
     * MESMA pergunta que `fluxoPorPessoa` ja fazia.
     *
     * A ERRADA: apagar da tela toda DEVOLUCAO lancada sem uma das pontas. Ela sumia de
     * "Todas" e continuava na conta do motorista, do usuario e do estoque — porque
     * `saldos` nunca exigiu as duas pontas. O escritorio viu o efeito: cartao Voltou
     * 28.221 e a tabela de Motoristas somando 28.491, a Saida batendo nos dois. As 270
     * de diferenca eram exatamente estas linhas, e elas nao estavam em lugar nenhum da
     * tela principal — o numero da matriz vinha 270 MENOR que a realidade, calado.
     *
     * UM LANCAMENTO INCOMPLETO E UMA PENDENCIA, e nao um nao-lancamento. Escondido, ele
     * nunca e' corrigido: ninguem vai atras do que nao ve. Agora a ponta que falta vira
     * a categoria "sem informacao" — a mesma palavra do motorista sem nome e do tipo de
     * caixa sem nome —, a linha aparece em "Todas" e o total fecha com as outras
     * lentes. Quem olhar ve "Matriz Sao Vicente > sem informacao, 270 de retorno" e
     * tem o que consertar no cadastro. */
    if (!sentido) return;
    var pontaDe = String(m.OrigemID || '').trim() || SEM_PONTA;
    var pontaPara = String(m.DestinoID || '').trim() || SEM_PONTA;
    /* A remessa define a direcao do trajeto; a devolucao fecha o mesmo caminho, por isso
       entra na chave invertida. Uma devolucao sem remessa nenhuma abre um trajeto no
       sentido da ida que ela esta desfazendo. */
    var dia = soData(m.DataRef);
    var t = (sentido === 'ENTRADA') ? trajeto(pontaPara, pontaDe, dia)
                                    : trajeto(pontaDe, pontaPara, dia);
    var lado = (sentido === 'ENTRADA') ? 'retorno' : 'saida';
    t[lado] += q;
    t.n++;
    // a data do primeiro lancamento do caminho: e por ela que a lista se ordena
    if (!t.desde || m.DataRef < t.desde) t.desde = m.DataRef;
    var mapa = (sentido === 'ENTRADA') ? t.retornoTipo : t.saidaTipo;
    /* SEM `if`, pela mesma razao: a aba "Tipos de caixa" e' montada somando ESTES
       mapas, e um tipo sem nome no cadastro fazia aquela aba somar menos que "Todas" —
       duas leituras do mesmo periodo com numeros diferentes, e nenhuma das duas
       dizendo que faltava alguma coisa. */
    mapa[caixa || SEM_INFO] = (mapa[caixa || SEM_INFO] || 0) + q;
  });

  function tipoDe(id) { return (porId[String(id)] || {}).Tipo || ''; }

  var linhas = [];

  Object.keys(tr).forEach(function (k) {
    var t = tr[k];
    var c = classificaFluxo(t.saida, t.retorno, DESVIO_RUIM);
    /* O tipo da linha e o de quem RECEBEU: e ele que esta com a caixa, e e por ele que os
       chips Rotas / Filiais / Clientes separam a lista. */
    linhas.push({
      id: k, nome: nome(nomesLocais, t.para), tipo: tipoDe(t.para),
      sub: t.n + (t.n === 1 ? ' lançamento' : ' lançamentos'),
      origens: [nome(nomesLocais, t.de)],
      destinos: [nome(nomesLocais, t.para)],
      lancamentos: t.n,
      saidaTipos: detalharTipos(t.saidaTipo),
      retornoTipos: detalharTipos(t.retornoTipo),
      inicial: 0,
      data: t.desde ? iso(t.desde) : '',
      saida: t.saida, retorno: t.retorno,
      saldoFinal: t.retorno - t.saida,
      saldo: c.saldo, desvio: c.desvio, situacao: c.situacao
    });
  });

  /* As linhas de estoque inicial. Sem trajeto: o saldo inicial e do local, e espalha-lo
     pelos caminhos dele contaria o mesmo estoque uma vez por caminho. */
  Object.keys(inicio).forEach(function (k) {
    var e = inicio[k];
    if (!e.qtd) return;
    linhas.push({
      id: 'ini:' + k, nome: nome(nomesLocais, e.local), tipo: tipoDe(e.local),
      sub: e.n + (e.n === 1 ? ' lançamento' : ' lançamentos'),
      origens: [nome(nomesLocais, e.local)],
      destinos: [],
      estoqueInicial: true,
      lancamentos: e.n,
      saidaTipos: [], retornoTipos: [],
      inicial: e.qtd,
      data: iso(e.dia),
      saida: 0, retorno: 0,
      saldoFinal: e.qtd,
      saldo: 0, desvio: null, situacao: 'parado'
    });
  });

  /* A lista se le como um extrato, e num extrato quem manda e a DATA. Dentro do mesmo
     dia o estoque lancado abre, e os caminhos daquele dia vem depois — e essa a leitura
     de "o que eu tinha quando o dia comecou, e o que fiz com isso".

     O estoque vinha antes da data na comparacao, e ai TODOS os estoques subiam para o
     topo da tabela: um lancamento de saldo inicial feito no dia 17 aparecia grudado no do
     dia 15, acima das movimentacoes do dia 16, como se tivesse sido lancado antes delas.
     A ordem tambem e a ordem em que o saldo corre, entao o acumulado saia errado junto.

     O ensaio continua vindo antes de tudo na comparacao, para acabar no fim da lista.
     Data e tipo iguais caem no nome, senao a lista dança a cada carregamento. */
  linhas.sort(function (a, b) {
    return pesoTeste(a.nome) - pesoTeste(b.nome) ||
           String(a.data).localeCompare(String(b.data)) ||
           (b.estoqueInicial ? 1 : 0) - (a.estoqueInicial ? 1 : 0) ||
           String(a.nome).localeCompare(String(b.nome), 'pt-BR');
  });

  /* O saldo corre sobre TODAS as linhas, na ordem, antes de qualquer recorte: o saldo
     final de uma e o inicial da seguinte, mais o estoque lancado naquele dia.

       1.250 (inicial) − 1.690 (saida) + 1.250 (retorno) = 810
        810            −   810         +     0           =   0

     Feito aqui e nao na tela porque a tela so tem as linhas do periodo pedido, e o
     acumulado de uma linha depende do que veio ANTES dela — inclusive de fora da
     janela. */
  var acumulado = 0;
  linhas.forEach(function (l) {
    l.iniCorrido = acumulado + (l.inicial || 0);
    l.fimCorrido = l.iniCorrido - l.saida + l.retorno;
    acumulado = l.fimCorrido;
  });

  /* So agora o recorte de periodo. As linhas de fora saem da tela levando consigo apenas
     a propria visibilidade: o que elas somaram ja esta no saldo das que ficaram. */
  if (desde || ate) {
    linhas = linhas.filter(function (l) {
      var d = data(l.data);
      if (desde && d < desde) return false;
      if (ate && d > ate) return false;
      return true;
    });
  }

  var comMovimento = linhas.filter(function (l) { return l.situacao !== 'parado'; });
  var tSaida = 0, tRetorno = 0, porTipo = { ROTA: 0, FILIAL: 0, CLIENTE: 0 };
  comMovimento.forEach(function (l) {
    tSaida += l.saida; tRetorno += l.retorno;
    porTipo[l.tipo] = (porTipo[l.tipo] || 0) + 1;
  });

  /* O deficit soma por CAMINHO, e nao por linha, agora que cada dia e uma linha. Uma
     remessa no dia 16 e a devolucao dela no dia 18 sao duas linhas: somando os negativos
     linha a linha, o dia da remessa entraria inteiro no deficit e o dia da devolucao nao
     abateria nada — "caixas que sairam e nao voltaram" contaria o que ja voltou. */
  var porCaminho = {};
  comMovimento.forEach(function (l) {
    var k = l.id.split('|')[0];
    porCaminho[k] = (porCaminho[k] || 0) + l.saldo;
  });
  var deficit = 0;
  Object.keys(porCaminho).forEach(function (k) {
    if (porCaminho[k] < 0) deficit += -porCaminho[k];
  });

  return {
    meta: meta,
    linhas: linhas,
    totais: {
      linhas: comMovimento.length,
      porTipo: porTipo,
      saida: tSaida, retorno: tRetorno,
      saldo: tRetorno - tSaida,
      deficit: deficit,
      taxaRetorno: tSaida > 0 ? Math.round((tRetorno / tSaida) * 1000) / 10 : null,
      foraDaMeta: comMovimento.filter(function (l) {
        return l.desvio !== null && (100 - l.desvio) < meta;
      }).length
    }
  };
}
function painel(dados, hoje, p) {
  hoje = hoje || new Date();
  p = p || {};
  var locais = dados.locais, tipos = dados.tipos, movimentos = dados.movimentos;
  var sal = saldos(movimentos);
  var prazoPadrao = Number(dados.config.diasPrazoPadrao) || 7;
  var prazos = {};
  locais.forEach(function (l) { prazos[l.ID] = Number(l.DiasPrazo) || prazoPadrao; });
  var ag = aging(movimentos, prazos, hoje);
  var emConf = emConferencia(movimentos);

  /* Os KPIs do topo seguem sempre o mes corrente — sao os numeros do mural. O periodo
     escolhido na tela vale para o Painel de Ativos, que e onde se responde "quanto saiu e
     voltou neste intervalo". Misturar os dois faria o mural mudar de sentido sem aviso. */
  var ini = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  /* SEM ESCOLHA, NAO HA' CORTE — nem no inicio nem no fim.
   *
   * O padrao era "do dia 1 do mes ate' agora", e no dia 1 a janela tinha algumas horas:
   * todo primeiro do mes o Painel de Ativos abria zerado para a operacao inteira, com o
   * estoque cheio no cartao de cima dizendo que havia movimento. Quem olhava concluia,
   * com razao, que a tela tinha quebrado — e a frase "ainda nao ha lancamento neste mes"
   * era verdadeira e inutil ao mesmo tempo.
   *
   * Quem quer um recorte escolhe um. Quem nao escolheu nada nao pediu para esconder
   * nada. */
  var fluxoIni = p.de ? data(p.de) : null;
  var fluxoFim = p.ate ? fimDoDia(data(p.ate)) : null;
  var perdasMes = 0, saidasMes = 0, devolucoesMes = 0, divergenciaMes = 0;
  ativos(movimentos).forEach(function (m) {
    if (m.DataRef < ini) return;
    if (m.Tipo === 'PERDA') perdasMes += Number(m.Qtd);
    if (m.Tipo === 'SAIDA') saidasMes += Number(m.Qtd);
    if (m.Tipo === 'DEVOLUCAO' && m.Status === 'CONFIRMADO') {
      var temConf = m.QtdConferida !== null && m.QtdConferida !== undefined && m.QtdConferida !== '';
      devolucoesMes += Number(temConf ? m.QtdConferida : m.Qtd);
      if (temConf && Number(m.QtdConferida) !== Number(m.Qtd)) {
        divergenciaMes += Number(m.QtdConferida) - Number(m.Qtd);
      }
    }
  });

  var nomes = mapaNomes(locais);
  /* SO' CLIENTE. Esta lista responde "quem esta com a nossa caixa", e alimenta o aging,
     as vencidas e o KPI de caixas em poder de terceiros — tudo que existe para COBRAR.
     Com a filial dentro, o sistema cobrava a propria empresa, e o estoque que esta la
     aparecia como divida em vez de aparecer no total. */
  var lista = locais.filter(function (l) {
    return l.Tipo === 'CLIENTE';
  }).map(function (l) {
    var porTipo = sal[l.ID] || {};
    var total = 0;
    Object.keys(porTipo).forEach(function (t) { total += porTipo[t]; });
    var a = ag[l.ID] || { d0_7: 0, d8_15: 0, d16_30: 0, d31: 0, maisAntiga: null, vencidas: 0 };
    return {
      id: l.ID, nome: l.Nome, tipo: l.Tipo, responsavel: l.Responsavel, telefone: l.Telefone,
      limite: Number(l.LimiteCaixas) || 0, prazo: prazos[l.ID] || prazoPadrao,
      rotaId: l.RotaId || '', rota: l.RotaId ? nome(nomes, l.RotaId) : '',
      saldo: total, porTipo: porTipo,
      emConferencia: emConf[l.ID] || 0,
      aging: a,
      vencidas: Number(a.vencidas) || 0,
      acimaLimite: (Number(l.LimiteCaixas) > 0 && total > Number(l.LimiteCaixas))
    };
  }).sort(function (a, b) {
    return pesoTeste(a.nome) - pesoTeste(b.nome) || b.saldo - a.saldo;
  });

  /* AS DUAS CASAS. Era so' GALPAO, e o cartao do painel somava uma lista vazia e
     mostrava um zero limpo — numero que parece resposta e nao e'. O rodape dele ja dizia
     "nos galpoes e unidades"; agora a conta faz o que o texto prometia. */
  var galpoes = locais.filter(function (l) { return ehCasaNossa(l.Tipo); }).map(function (l) {
    var porTipo = sal[l.ID] || {};
    var total = 0;
    Object.keys(porTipo).forEach(function (t) { total += porTipo[t]; });
    return { id: l.ID, nome: l.Nome, saldo: total, porTipo: porTipo };
  }).sort(function (a, b) {
    return pesoTeste(a.nome) - pesoTeste(b.nome) ||
           pesoMatriz(a.nome) - pesoMatriz(b.nome) ||
           String(a.nome).localeCompare(String(b.nome), 'pt-BR');
  });

  // Cada rota traz duas contas separadas: o que está no caminhão dela (saldo) e o que está
  // com os clientes que ela atende (saldoClientes). Somar os dois esconderia onde a caixa está.
  var mUsuarios = mapaNomes(dados.usuarios || []);
  var rotas = locais.filter(function (l) { return l.Tipo === 'ROTA'; }).map(function (l) {
    var porTipo = sal[l.ID] || {};
    var total = 0;
    Object.keys(porTipo).forEach(function (t) { total += porTipo[t]; });
    var a = ag[l.ID] || { d0_7: 0, d8_15: 0, d16_30: 0, d31: 0, maisAntiga: null, vencidas: 0 };
    var meus = lista.filter(function (c) { return String(c.rotaId) === String(l.ID); });
    return {
      id: l.ID, nome: l.Nome,
      motoristaId: l.MotoristaId || '',
      motorista: l.MotoristaId ? nome(mUsuarios, l.MotoristaId) : '',
      saldo: total, porTipo: porTipo, aging: a,
      clientes: meus.length,
      saldoClientes: meus.reduce(function (t2, c) { return t2 + c.saldo; }, 0),
      vencidasClientes: meus.reduce(function (t2, c) { return t2 + Math.max(0, c.vencidas); }, 0),
      emConferencia: emConf[l.ID] || 0
    };
  }).sort(function (a, b) {
    return pesoTeste(a.nome) - pesoTeste(b.nome) ||
           (b.saldo + b.saldoClientes) - (a.saldo + a.saldoClientes);
  });

  var emPoderTerceiros = 0;
  lista.forEach(function (l) { emPoderTerceiros += l.saldo; });
  var emRota = rotas.reduce(function (t, r) { return t + r.saldo; }, 0);

  return {
    kpis: {
      emPoderTerceiros: emPoderTerceiros,
      emRota: emRota,
      clientesComSaldo: lista.filter(function (l) { return l.saldo > 0; }).length,
      vencidas: lista.reduce(function (s, l) { return s + Math.max(0, l.vencidas); }, 0),
      aguardandoConferencia: pendentes(movimentos, locais, tipos).length,
      perdasMes: perdasMes,
      saidasMes: saidasMes, devolucoesMes: devolucoesMes,
      divergenciaMes: divergenciaMes,
      taxaRetorno: saidasMes > 0 ? Math.round((devolucoesMes / saidasMes) * 1000) / 10 : null
    },
    locais: lista, rotas: rotas, galpoes: galpoes, tipos: tipos,
    // Mesma janela dos KPIs (do dia 1 do mês): se o painel mostrasse uma taxa de retorno
    // do mês e a tabela outra de outro período, as duas na mesma tela, quem lê escolheria
    // uma ao acaso. A meta sai da config e cai em 90 quando ninguém a definiu.
    /* VAZIO QUER DIZER "NAO CORTEI", e e' assim que a tela escreve o rotulo do cartao:
       inventar aqui o dia 1 do mes faria a legenda prometer um recorte que nao houve. */
    periodo: { de: fluxoIni ? soData(fluxoIni) : '', ate: fluxoFim ? soData(fluxoFim) : '' },
    fluxo: fluxoPorOrigem(dados, fluxoIni, Number(dados.config.metaRetorno) || 90, fluxoFim),
    fluxoPessoas: fluxoPorPessoa(dados, fluxoIni, fluxoFim)
  };
}

/* ============================ extrato ============================ */

function descricao(m, mLocais, localId) {
  var outro = String(m.OrigemID) === localId ? m.DestinoID : m.OrigemID;
  var nomeOutro = nome(mLocais, outro);
  switch (m.Tipo) {
    case 'SAIDA':
      return String(m.DestinoID) === localId
        ? 'Remessa de caixas — saiu de ' + nomeOutro : 'Remessa enviada para ' + nomeOutro;
    case 'DEVOLUCAO':
      return String(m.OrigemID) === localId
        ? 'Devolução de caixas para ' + nomeOutro : 'Devolução recebida de ' + nomeOutro;
    case 'TRANSFERENCIA':
      return String(m.DestinoID) === localId
        ? 'Transferência recebida de ' + nomeOutro : 'Transferência enviada para ' + nomeOutro;
    case 'PERDA': return 'Baixa de caixas (perda)' + (m.Obs ? ' — ' + m.Obs : '');
    case 'AJUSTE': return (m.Motivo === 'COMPRA' ? 'Compra de caixas' : 'Ajuste de saldo') + (m.Obs ? ' — ' + m.Obs : '');
    default: return m.Tipo;
  }
}

function extrato(dados, localId, de, ate, hoje) {
  hoje = hoje || new Date();
  localId = String(localId || '');
  var local = dados.locais.filter(function (l) { return String(l.ID) === localId; })[0];
  if (!local) return { ok: false, erro: 'Local não encontrado.' };

  var mTipos = mapaTipos(dados.tipos), mLocais = mapaNomes(dados.locais), mUsers = mapaNomes(dados.usuarios);
  var dDe = de ? data(de) : null;
  var dAte = ate ? fimDoDia(data(ate)) : null;

  var todos = ativos(dados.movimentos).filter(function (m) {
    return String(m.OrigemID) === localId || String(m.DestinoID) === localId;
  }).sort(function (a, b) {
    return a.DataRef > b.DataRef ? 1 : (a.DataHora > b.DataHora ? 1 : -1);
  });

  var saldo = 0, saldoInicial = 0, linhas = [];
  todos.forEach(function (m) {
    var q = efetiva(m);
    var sinal = 0;
    if (m.Tipo === 'AJUSTE') sinal = String(m.DestinoID) === localId ? 1 : 0;
    else if (m.Tipo === 'PERDA') sinal = String(m.OrigemID) === localId ? -1 : 0;
    else sinal = String(m.DestinoID) === localId ? 1 : -1;
    var delta = sinal * (m.Tipo === 'AJUSTE' ? Number(m.Qtd) : q);
    // (a conferência saiu: devolução lançada já mexe no extrato)
    saldo += delta;
    if (dDe && m.DataRef < dDe) { saldoInicial = saldo; return; }
    if (dAte && m.DataRef > dAte) return;
    var temConf = m.QtdConferida !== null && m.QtdConferida !== undefined && m.QtdConferida !== '';
    linhas.push({
      id: m.ID, data: iso(m.DataRef), tipo: m.Tipo,
      descricao: descricao(m, mLocais, localId),
      tipoCaixa: nome(mTipos, m.TipoCaixaID),
      entrada: delta > 0 ? delta : '', saida: delta < 0 ? -delta : '',
      declarada: m.Qtd, conferida: temConf ? m.QtdConferida : '',
      divergencia: (m.Tipo === 'DEVOLUCAO' && temConf && Number(m.QtdConferida) !== Number(m.Qtd))
        ? Number(m.QtdConferida) - Number(m.Qtd) : '',
      status: m.Status, romaneio: m.Romaneio, usuario: nome(mUsers, m.UsuarioID),
      obs: m.Obs, temAssinatura: !!m.AssinaturaURL, temFoto: !!m.FotoURL, saldo: saldo
    });
  });

  var ag = aging(dados.movimentos, {}, hoje)[localId] ||
    { d0_7: 0, d8_15: 0, d16_30: 0, d31: 0, maisAntiga: null, total: 0 };
  var porTipo = saldos(dados.movimentos)[localId] || {};

  return {
    ok: true,
    local: {
      id: local.ID, nome: local.Nome, tipo: local.Tipo, responsavel: local.Responsavel,
      telefone: local.Telefone, limite: Number(local.LimiteCaixas) || 0,
      prazo: Number(local.DiasPrazo) || Number(dados.config.diasPrazoPadrao) || 7
    },
    saldoInicial: saldoInicial, saldo: saldo,
    porTipo: Object.keys(porTipo).map(function (t) {
      return { tipo: nome(mTipos, t), qtd: porTipo[t] };
    }),
    emConferencia: emConferencia(dados.movimentos)[localId] || 0,
    aging: ag, linhas: linhas
  };
}

function extratoToken(dados, token, de, ate, hoje) {
  token = String(token || '').trim();
  if (!token) return { ok: false, erro: 'Link inválido.' };
  var local = dados.locais.filter(function (l) { return String(l.Token || '').trim() === token; })[0];
  if (!local) return { ok: false, erro: 'Link inválido ou revogado.' };
  var r = extrato(dados, local.ID, de, ate, hoje);
  if (r.ok) {
    r.somenteLeitura = true;
    r.empresa = dados.config.empresa || 'Qdelícia Frutas';
  }
  return r;
}

/* ============================ público ============================ */

/**
 * Lista da equipe para a tela de cadastros. Devolve o que o formulário precisa reexibir —
 * apagar telefone e e-mail só porque não vieram na resposta seria pior do que não listar.
 * PIN e hash de senha NUNCA saem daqui, em hipótese alguma.
 */
/* QUEM TEM HISTORICO NAO PODE SER EXCLUIDO, e a TELA precisa saber disso ANTES do
 * clique.
 *
 * A rota `excluir` ja' decidia certo: com lancamento no historico ou rota sob
 * responsabilidade, ela DESATIVA em vez de apagar — apagar deixaria lancamento orfao,
 * e o nome de quem lancou sumiria do romaneio ja' emitido. O que faltava era contar
 * isso para quem olha: a tela oferecia "excluir", a pessoa clicava, e a linha continuava
 * ali. A explicacao existia, num `toast` que some em segundos — e quem clicou em quatro
 * linhas seguidas viu quatro avisos passarem e quatro linhas ficarem.
 *
 * E' A MESMA REGRA DO RESTO DO PROJETO: a tela oferece o que a gravacao aceita. Aqui ela
 * oferecia o que a gravacao recusa, e a recusa era silenciosa por desenho.
 *
 * OS DOIS MOTIVOS VIAJAM SEPARADOS porque a frase muda: "tem lancamentos" e "responde
 * por 2 rotas" levam a pessoa a lugares diferentes para resolver. */
function marcarHistorico(usuarios, movimentos, locais) {
  var comLancamento = {}, comRota = {};
  (movimentos || []).forEach(function (m) {
    if (m.UsuarioID) comLancamento[String(m.UsuarioID)] = true;
    if (m.ConferidoPor) comLancamento[String(m.ConferidoPor)] = true;
  });
  (locais || []).forEach(function (x) {
    if (x.MotoristaId) comRota[String(x.MotoristaId)] = (comRota[String(x.MotoristaId)] || 0) + 1;
  });
  return (usuarios || []).map(function (u) {
    var fora = {};
    Object.keys(u).forEach(function (k) { fora[k] = u[k]; });
    fora.TemLancamentos = comLancamento[String(u.ID)] === true;
    fora.RotasSob = comRota[String(u.ID)] || 0;
    return fora;
  });
}

function usuariosPublicos(usuarios) {
  return usuarios.map(function (u) {
    return {
      ID: u.ID, Nome: u.Nome, Perfil: normalizarPerfil(u.Perfil),
      /* A RESPOSTA JA MASTIGADA, e nao a lista de perfis para a tela repetir. Escrita
         nos dois lugares, ela divergiria no primeiro papel que entrasse so' num — e o
         sintoma seria a aba aparecendo para quem o servidor recusa, ou sumindo para
         quem ele aceita. */
      ConfereChegada: podeConferirChegada(u),
      LocalPadrao: u.LocalPadrao, Telefone: u.Telefone || '',
      Email: u.Email || '', Usuario: u.Usuario || '',
      Ativo: u.Ativo !== false, TemSenha: !!u.SenhaHash,
      /* A foto vem junto: é ela que o painel mostra no lugar das iniciais, e sem ela
         aqui a tela cairia nas letras para todo mundo sem dizer por quê. */
      Foto: u.Foto || '',
      // Se existe PIN, nao qual e: a coluna Senha do painel precisa distinguir
      // "ainda nao trocou" de "nao tem essa credencial".
      TemPin: !!String(u.PIN == null ? '' : u.PIN).trim(),
      // Nao e segredo, e o admin precisa saber quem ainda nao trocou.
      PinProvisorio: u.PinProvisorio === true, SenhaProvisoria: u.SenhaProvisoria === true,
      AcessoPainel: podeVerPainel(u),
      /* O painel restrito volta junto. Esquecido aqui, o formulario abriria sempre em
         "ve os lancamentos de todos" e a gravacao seguinte apagaria a restricao — e a
         renovacao da sessao a tiraria de quem ja a tinha, calada. */
      SoProprios: u.SoProprios === true,
      /* Vai para o painel: e por ele que o escritorio reapresenta o tutorial a alguem. */
      ViuTutorial: u.ViuTutorial === true,
      /* SE JA VIU A APRESENTACAO. Volta pela mesma razao das outras: a tela abre o
         cadastro, salva, e o que nao voltou na leitura vira `undefined` no registro —
         a pessoa veria as boas-vindas de novo a cada vez que alguem a editasse. */
      /* A BASE VOLTA JUNTO, pela mesma razao do `SoProprios` acima — e a suite pegou
         este exatamente como pegou aquele. Esquecida aqui, o formulario abriria sempre
         em "Base Producao", e a gravacao seguinte passaria a pessoa de ensaio para
         producao sem ninguem ter tocado no campo. No meio de uma validacao, isso
         mandaria lancamento de teste para o saldo real sem deixar rastro. */
      Teste: u.Teste === true,
      /* A OUTRA BASE VOLTA PELA MESMA RAZAO, e o risco aqui e o espelho do de cima:
         esquecida, o formulario abriria com a Base Producao desmarcada e a gravacao
         seguinte tiraria da producao quem estava nela. */
      BaseProducao: u.BaseProducao === true,
      BaseDeclaracao: u.BaseDeclaracao === true,
      BaseTesteDeclaracao: u.BaseTesteDeclaracao === true,
      VerLancamentos: u.VerLancamentos !== false,
      /* VOLTA NA LEITURA porque o formulario a GRAVA: faltando aqui, o cadastro abriria
         com ela no padrao e a gravacao seguinte apagaria o que estava salvo — sem erro
         em lugar nenhum. */
      PodeCorrigir: u.PodeCorrigir !== false,
      PodeCancelar: u.PodeCancelar === true,
      /* VOLTA NA LEITURA porque o formulario a GRAVA — faltando aqui, o cadastro abriria
         desmarcado e o salvar seguinte apagaria o que o admin concedeu, calado. */
      Acoes: acoesDe(u),
      /* VOLTA NA LEITURA porque a renovacao da sessao do painel e' montada daqui:
         faltando, o celular nunca receberia a ordem que o computador gravou. */
      Preferencias: preferenciasDe(u),
      UsuariosVistos: usuariosVistosDe(u),
      /* As SEIS listas de permissão voltam para o painel. Esquecer uma aqui não dá
         erro nenhum: o formulário abre com ela desmarcada e a gravação seguinte escreve
         vazio por cima do que estava salvo. Foi o que aconteceu com TiposCaixa e
         Motoristas — por isso o teste de simetria logo abaixo desta função. */
      Saidas: Array.isArray(u.Saidas) ? u.Saidas : [],
      Destinos: Array.isArray(u.Destinos) ? u.Destinos : [],
      Retornos: Array.isArray(u.Retornos) ? u.Retornos : [],
      /* POR QUE ESTA PESSOA NAO PODE SER EXCLUIDA. Vem do `marcarHistorico`, e so' tem
         valor quando a rota o chamou — nas outras ele fica `false`/`0`, que e' o que a
         tela entende como "nao sei de nada que impeca". */
      /* O CARIMBO DA CREDENCIAL VOLTA NO CADASTRO, e nao so' na sessao: quem compara no
         PAINEL le' a `equipe`, nao o `meuAcesso`. Sem ele aqui, a tranca existia e nunca
         fechava daquele lado — e foi a bancada da rota que achou, porque o carimbo nao
         esta' na conta derivada que cobre as outras colunas. */
      CredencialEm: u.CredencialEm || '',
      TemLancamentos: u.TemLancamentos === true,
      RotasSob: Number(u.RotasSob) || 0,
      TiposCaixa: Array.isArray(u.TiposCaixa) ? u.TiposCaixa : [],
      Motoristas: Array.isArray(u.Motoristas) ? u.Motoristas : [],
      Veiculos: Array.isArray(u.Veiculos) ? u.Veiculos : [],
      Fornecedores: Array.isArray(u.Fornecedores) ? u.Fornecedores : [],
      Operacoes: Array.isArray(u.Operacoes) ? u.Operacoes : [],
      Ajustes: Array.isArray(u.Ajustes) ? u.Ajustes : [],
      Unidades: Array.isArray(u.Unidades) ? u.Unidades : [],
      AlterarEm: Array.isArray(u.AlterarEm) ? u.AlterarEm : [],
      Abas: Array.isArray(u.Abas) ? u.Abas : []
    };
  });
}

module.exports = {
  recorteTipos: recorteTipos,
  perfilUsaFilial: perfilUsaFilial, filialGemea: filialGemea,
  trocarRotaPelaFilial: trocarRotaPelaFilial,
  loginUnico: loginUnico,
  VAZIA_LIBERA: VAZIA_LIBERA, podeItem: podeItem, peneirarPor: peneirarPor,
  localDoAjuste: localDoAjuste, podeAjustarEm: podeAjustarEm,
  TIPOS_MOV: TIPOS_MOV, PERFIS: PERFIS, TIPOS_LOCAL: TIPOS_LOCAL,
  rotuloTipo: rotuloTipo, mapaTipos: mapaTipos,
  comoChamar: comoChamar, nomeESobrenome: nomeESobrenome,
  linhasDoRegistro: linhasDoRegistro,
  barraUnidade: barraUnidade,
  placa: placa,
  motoristasPublicos: motoristasPublicos,
  sentidoDaRota: sentidoDaRota, atendeNoSentido: atendeNoSentido,
  SENTIDOS_ROTA: SENTIDOS_ROTA, veiculosPublicos: veiculosPublicos,
  cnhVencida: cnhVencida,
  data: data, fimDoDia: fimDoDia, iso: iso, soData: soData,
  mapaNomes: mapaNomes, nome: nome, ativos: ativos, naoCancelados: naoCancelados,
  naLixeira: naLixeira, listaLixeira: listaLixeira, ultimaAlteracao: ultimaAlteracao,
  loteDo: loteDo,
  montarExclusao: montarExclusao, montarRestauracao: montarRestauracao,
  montarCancelamento: montarCancelamento,
  ehPerfilTeste: ehPerfilTeste, temTeste: temTeste, pesoTeste: pesoTeste, pesoMatriz: pesoMatriz,
  lancamentoDeTeste: lancamentoDeTeste, recorteTeste: recorteTeste,
  ehDeclaracao: ehDeclaracao, baseDoMovimento: baseDoMovimento,
  BASES: BASES, nomeDaBase: nomeDaBase,
  marcarHistorico: marcarHistorico,
  basesDoUsuario: basesDoUsuario, basesEfetivas: basesEfetivas,
  recorteBases: recorteBases, baseEscolhida: baseEscolhida,
  veDeclaracao: veDeclaracao, recorteDeclaracao: recorteDeclaracao,
  ABAS_DE_CONFERENCIA: ABAS_DE_CONFERENCIA, veConferencia: veConferencia,
  ehContagem: ehContagem, semContagem: semContagem,
  semDeclaracao: semDeclaracao, MUNDOS: MUNDOS, recorteMundos: recorteMundos,
  mundosPedidos: mundosPedidos,
  PERFIS_DECLARACAO: PERFIS_DECLARACAO,
  podeAlterarDeclaracao: podeAlterarDeclaracao, barraDeclaracao: barraDeclaracao,
  podeCancelarLancamento: podeCancelarLancamento, barraCancelamento: barraCancelamento,
  ACOES_LANCAMENTO: ACOES_LANCAMENTO, acoesDe: acoesDe, podeAcao: podeAcao, barraAcao: barraAcao,
  senhaDoUsuario: senhaDoUsuario, acharUsuario: acharUsuario,
  recorteProprios: recorteProprios, recorteLocais: recorteLocais,
  recorteLancamentos: recorteLancamentos, usuariosVistosDe: usuariosVistosDe,
  idsVisiveis: idsVisiveis, NINGUEM: NINGUEM, ativo: ativo, novoId: novoId,
  ehReenvioDuplicado: ehReenvioDuplicado, movimentoLeve: movimentoLeve, CAMPOS_LEVES: CAMPOS_LEVES, novoToken: novoToken,
  acharPorIdentificador: acharPorIdentificador, loginPorSenha: loginPorSenha,
  meuAcesso: meuAcesso,
  fluxoPorOrigem: fluxoPorOrigem, fluxoPorPessoa: fluxoPorPessoa,
  cicloDaCarga: cicloDaCarga, rotuloCiclo: rotuloCiclo,
  podeConferirChegada: podeConferirChegada,
  ehEnvioDeFilial: ehEnvioDeFilial, barraRetorno: barraRetorno, situacaoDoEnvio: situacaoDoEnvio,
  enviosCancelados: enviosCancelados, enviosACaminho: enviosACaminho, RECEBIMENTO_DESDE: RECEBIMENTO_DESDE,
  LOCAL_APURAR: LOCAL_APURAR, contagemPorTipo: contagemPorTipo, montarFaltas: montarFaltas, faltasAbertas: faltasAbertas,
  montarDesfecho: montarDesfecho, escondeEnvio: escondeEnvio, semEnviosAConferir: semEnviosAConferir,
  inicioDasConferencias: inicioDasConferencias,
  ehMatriz: ehMatriz,
  podeDecidirDiferenca: podeDecidirDiferenca,
  diferencasPendentes: diferencasPendentes,
  montarDecisaoDiferenca: montarDecisaoDiferenca,
  aConferirNaChegada: aConferirNaChegada,
  montarConferenciaChegada: montarConferenciaChegada,
  loginPorPin: loginPorPin, sessaoDe: sessaoDe,
  preferenciasDe: preferenciasDe, juntarArranjo: juntarArranjo, CHAVE_ARRANJO: CHAVE_ARRANJO,
  montarMovimento: montarMovimento, placaAceitavel: placaAceitavel,
  fornecedorDoMovimento: fornecedorDoMovimento,
  ehMotoristaFornecedor: ehMotoristaFornecedor,
  pontasQuePedemFornecedor: pontasQuePedemFornecedor,
  conferirFornecedor: conferirFornecedor, acharFornecedor: acharFornecedor,
  nomesDaLinha: nomesDaLinha, montarConferencia: montarConferencia,
  fornecedorDaCarga: fornecedorDaCarga, pontaDeFornecedor: pontaDeFornecedor,
  pontaDeFilial: pontaDeFilial, tipoDoLocal: tipoDoLocal,
  montarCorrecao: montarCorrecao, CORRIGIVEIS: CORRIGIVEIS,
  montarRestauro: montarRestauro, podeRestaurar: podeRestaurar,
  corrigeLancamento: corrigeLancamento, fotoDePerfil: fotoDePerfil,
  marcasDaBase: marcasDaBase, nomeDaBase: nomeDaBase,
  ehAdministrador: ehAdministrador,
  montarDescancelamento: montarDescancelamento,
  JANELA_CORRECAO_MIN: JANELA_CORRECAO_MIN, diaDaOperacao: diaDaOperacao,
  livreAte: livreAte, correcaoLivre: correcaoLivre,
  efetiva: efetiva, saldos: saldos, emConferencia: emConferencia, aging: aging,
  pendentes: pendentes, listaMovimentos: listaMovimentos, painel: painel,
  descricao: descricao, extrato: extrato, extratoToken: extratoToken,
  usuariosPublicos: usuariosPublicos, podeVerPainel: podeVerPainel, podeConferir: podeConferir,
  normalizarPerfil: normalizarPerfil, perfisConhecidos: perfisConhecidos,
  locaisPermitidos: locaisPermitidos, motoristasDaRota: motoristasDaRota,
  ehVolante: ehVolante,
  OPERACOES: OPERACOES, operacaoDoTipo: operacaoDoTipo, podeOperacao: podeOperacao,
  ABAS: ABAS, podeAba: podeAba,
  SITUACOES: SITUACOES, rotuloCiclo: rotuloCiclo, motivoDoAjuste: motivoDoAjuste,
  INCOMUM: INCOMUM, contarHistorico: contarHistorico, avisosIncomuns: avisosIncomuns,
  avisosDuplicidade: avisosDuplicidade, avisosDevolucao: avisosDevolucao, pendentesDevolucao: pendentesDevolucao,
  trajetoDaMatriz: trajetoDaMatriz,
  podeRevisarDuplicados: podeRevisarDuplicados, suspeitosDuplicidade: suspeitosDuplicidade, chaveDuplicado: chaveDuplicado, cicloFornecedores: cicloFornecedores, acertoDeCaixas: acertoDeCaixas,
  cargasIncomuns: cargasIncomuns
};
