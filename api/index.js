/**
 * Qdelícia Frutas — Controle de Caixas
 * Função na Vercel: o mesmo contrato de 16 rotas que o Apps Script servia.
 *
 * O front continua falando com uma URL só (`API_URL` no config.js) e mandando `acao`.
 * A diferença é que agora a chave do banco fica aqui, no servidor, e não na página.
 *
 * Variáveis de ambiente necessárias (painel da Vercel > Settings > Environment Variables):
 *   SUPABASE_URL          https://xxxxx.supabase.co
 *   SUPABASE_SERVICE_KEY  a service_role (NUNCA a anon, e nunca no repositório)
 */
'use strict';

var L = require('./_logica');
var db = require('./_supabase');
var alerta = require('./_alerta');
var senha = require('./_senha');
var MIGRACOES = require('./_migracoes');

var TABELA = { Locais: 'locais', TiposCaixa: 'tipos_caixa', Usuarios: 'usuarios', Motoristas: 'motoristas',
               LocaisPadrao: 'locais_padrao', Veiculos: 'veiculos',
               Fornecedores: 'fornecedores' };
/* `V` de veículo. O prefixo é o que separa os ids de cadastros diferentes num sistema em
   que tudo é texto — `D001` é motorista, `V001` é carro, e nenhum id vira o do outro. */
/* `F` de fornecedor, e nenhum outro cadastro usa essa letra. */
var PREFIXO = { Locais: 'L', TiposCaixa: 'T', Usuarios: 'U', Motoristas: 'D', LocaisPadrao: 'P',
                Veiculos: 'V', Fornecedores: 'F' };
var MAPA = { Locais: db.LOCAL, TiposCaixa: db.TIPO, Usuarios: db.USUARIO, Motoristas: db.MOTORISTA,
             LocaisPadrao: db.LOCAL_PADRAO, Veiculos: db.VEICULO,
             Fornecedores: db.FORNECEDOR };
var COLECAO = { Locais: 'locais', TiposCaixa: 'tipos', Usuarios: 'usuarios', Motoristas: 'motoristas',
                LocaisPadrao: 'locaisPadrao', Veiculos: 'veiculos',
                Fornecedores: 'fornecedores' };

/* ============================ migrações ============================ */

// Uma vez por instância morna basta: o que já foi aplicado não volta a ser.
var migracoesOk = false;

/**
 * Aplica o que falta, em ordem. O DDL sai daqui, não do PostgREST, através da função
 * `aplicar_migracao` que o bootstrap cria — é ela que tem permissão para mexer na
 * estrutura. O `sql` vem sempre de `_migracoes.js`; nada que chega pela API entra aqui.
 */
async function garantirMigracoes() {
  if (migracoesOk) return null;
  var jaAplicadas;
  try {
    jaAplicadas = await db.selectAll('migracoes');
  } catch (e) {
    // Sem a tabela de registro, o bootstrap ainda não rodou. Segue a vida: o app
    // funciona com o que o banco já tem, e avisa quando faltar coluna de verdade.
    migracoesOk = true;
    return null;
  }

  var feitas = {};
  (jaAplicadas || []).forEach(function (m) { feitas[m.id] = true; });
  var pendentes = MIGRACOES.filter(function (m) { return !feitas[m.id]; });
  if (!pendentes.length) { migracoesOk = true; return null; }

  for (var i = 0; i < pendentes.length; i++) {
    var m = pendentes[i];
    try {
      await db.rpc('aplicar_migracao', { id_migracao: m.id, sql_migracao: m.sql });
      console.log('[caixas] migração aplicada:', m.id, '—', m.nota);
    } catch (e) {
      console.error('[caixas] migração falhou:', m.id, e && e.message);
      // Para na primeira falha: aplicar as seguintes por cima de um banco meio migrado
      // é como o estrago vira difícil de desfazer.
      return 'Falha ao atualizar o banco na migração ' + m.id + '. Veja o log da Vercel.';
    }
  }
  migracoesOk = true;
  return null;
}

function corpo(req) {
  var b = req.body;
  if (!b) return {};
  if (typeof b === 'string') { try { return JSON.parse(b); } catch (e) { return {}; } }
  return b;
}

/* ============================ GET ============================ */

async function rotaGet(p) {
  var acao = String(p.acao || 'ping');

  if (acao === 'ping') {
    // Responde sem tocar no banco: serve para saber se a função está de pé.
    return { ok: true, versao: 3, motor: 'supabase', empresa: 'Qdelícia Frutas' };
  }

  var d = await db.carregarTudo();

  switch (acao) {
    case 'dados':
      // A lista de usuários saiu daqui de propósito: era carregada na tela de login e expunha
      // o nome de todo mundo para quem só abrisse o endereço. Quem precisa dela pede `equipe`.
      /* OS FORNECEDORES VAO INTEIROS, e podem: o cadastro tem nome e nada mais —
         sem telefone, sem documento —, justamente porque viaja por esta rota, que e
         publica. O que a tela de lancamento precisa e so o nome. */
      return { ok: true, locais: semApurar(d.locais), tipos: d.tipos, config: configPublica(d.config),
               /* O SINAL, E NAO O SEGREDO: um sim ou nao sobre a senha ter sido
                  trocada. `configPublica` tira toda chave que parece segredo, e e' por
                  isso que a resposta vem por fora dela — pela config, ou a senha
                  vazaria junto, ou a tela nao teria como avisar que a de fabrica
                  continua valendo. */
               senhaOperacoesTrocada: senhaDeOperacoesTrocada(d.config),
               /* A LISTA DAS OPERACOES VAI DAQUI, e a tela nao a reescreve. Copiada la',
                  uma operacao nova apareceria no servidor e nao no formulario — ou pior,
                  apareceria no formulario com uma chave que `salvarConfig` nao aceita. O
                  que viaja e' nome, explicacao e um SIM OU NAO por operacao; o hash fica. */
               operacoesComSenha: operacoesComSenha(d.config),
               motoristas: L.motoristasPublicos(d.motoristas),
               veiculos: L.veiculosPublicos(d.veiculos),
               fornecedores: d.fornecedores };
    case 'equipe':
      // Aqui vai o cadastro completo, com documento — é a tela do escritório.
      /* MARCADOS ANTES DE SAIR: quem tem lancamento no historico ou rota sob
         responsabilidade nao pode ser excluido, e a tela precisa saber disso ANTES do
         clique — senao ela oferece o que a rota recusa. */
      return { ok: true,
               usuarios: L.usuariosPublicos(
                 L.marcarHistorico(d.usuarios, d.movimentos, d.locais)),
               motoristas: d.motoristas,
               veiculos: d.veiculos,
               locaisPadrao: d.locaisPadrao, pedidosSenha: d.pedidosSenha,
               perfis: L.perfisConhecidos(d.usuarios),
               /* OS PERFIS QUE PODEM MEXER NUMA DECLARACAO, mandados prontos. A tela
                  precisa deles para nao oferecer o que a rota recusa — e escritos la
                  tambem, um dia as duas listas divergiriam e o botao apareceria para
                  quem leva uma recusa depois de escrever o motivo. */
               perfisDeclaracao: L.PERFIS_DECLARACAO,
               /* AS ACOES QUE O ADMIN CONCEDE, a mesma lista que as rotas conferem. O
                  formulario desenha a partir dela: escrita la' tambem, uma acao nova
                  apareceria numa e nao na outra. */
               acoesLancamento: L.ACOES_LANCAMENTO,
               // A MESMA lista que a gravacao usa para recusar. Escrever as opcoes na tela
               // faria duas listas sobre a mesma regra, e elas divergem no primeiro nome novo.
               operacoes: L.OPERACOES, abas: L.ABAS, situacoes: L.SITUACOES };
    case 'meuAcesso':
      // A sessao de UMA pessoa, relida do cadastro. E o que faz a permissao mudada valer
      // sem ela sair e entrar. Devolve estritamente menos que a `equipe`: nada de e-mail,
      // telefone, documento ou senha.
      /* A LISTA DE QUEM MEXE NUMA DECLARACAO vai junto: o app de campo precisa dela
         para nao oferecer o conserto que a rota recusa. E a MESMA lista da recusa. */
      return { ok: true, usuario: L.meuAcesso(d.usuarios, p.id),
               perfisDeclaracao: L.PERFIS_DECLARACAO };
    case 'painel':
      /* Os dois recortes se somam, e nesta ordem nao importa: um estreita por ensaio, o
         outro por quem lancou. O segundo sai do CADASTRO de quem pergunta — ver
         `idsVisiveis`. O pedido nao opina sobre o que quem o mandou pode ver. */
      /* E UM TERCEIRO: o LIVRO sai do cadastro de quem pergunta. `recorteTeste` logo
         ao lado peneira pelo que a tela PEDIU; este peneira pelo que ela PODE.
         E UM QUARTO, dentro de `recorteLancamentos`: POR ONDE A CARGA PASSOU. O gerente
         da filial ve' so' o que toca a filial dele — ver `recorteLocais`. */
      return { ok: true, painel: L.painel(
                 L.recorteBases(
                   L.recorteLancamentos(L.recorteTipos(L.recorteTeste(d, p.teste), p.tipos),
                     d.usuarios, p.quem),
                   L.acharUsuario(d.usuarios, p.quem)),
                 null, { de: p.de, ate: p.ate }) };
    /* O SALDO DE UM LUGAR, e mais nada. Ele fica FORA do recorte por pessoa, e isto e
       uma excecao pensada, nao um esquecimento:
         · ele nao e a lista de lancamentos de ninguem — e quantas caixas estao naquele
           lugar AGORA, somadas de todo mundo que mexeu nelas;
         · dele sai o aviso "voce contou mais do que o saldo", no app de campo. Recortado
           por pessoa, o saldo viria menor que a realidade e o aviso dispararia em toda
           devolucao legitima — e um alarme que toca sem motivo e um alarme que se
           aprende a ignorar.
       DEVOLVE SO OS SALDOS: nada de KPIs, de fluxo ou de quem lancou o que. O app de
       campo precisa do numero do lugar; o resto do painel continua atras do recorte. */
    /* O QUE CHEGOU NESTA CASA E NINGUEM CONTOU.
       ROTA PROPRIA, e nao um filtro de `movimentos`: a resposta aqui e' a CARGA — o
       registro inteiro, com as linhas dentro —, e nao a lista de linhas que aquela
       rota devolve. Por parametro, as duas telas dividiriam uma funcao que responde
       duas perguntas, e a primeira a mudar levaria a outra junto.
       PASSA PELO MESMO RECORTE das outras listagens: quem so' ve' a unidade dele nao
       passa a contar a carga da unidade do vizinho por esta porta. */
    /* FALHA FECHADA: quem nao confere nao recebe fila nenhuma. A tela esconder o botao
       e' conveniencia, e um GET direto passa por cima dela.
       LISTA VAZIA, e nao recusa: esta rota tambem e' chamada quando a tela abre sozinha,
       e um erro ali apareceria como falha do sistema para quem simplesmente nao tem a
       funcao. */
    case 'aCaminho':
      var aviso = L.enviosACaminho(d.movimentos, d.locais, d.usuarios,
                    L.acharUsuario(d.usuarios, p.quem));
      /* O aviso vai a todos da Matriz; o botão só a quem tem a carga na fila de Entrada
         (mesmos recortes de `aConferir`), senão ele abriria uma tela vazia. */
      var fila = {};
      L.aConferirNaChegada(
        L.recorteBases(L.recorteLancamentos(d, d.usuarios, p.quem),
                       L.acharUsuario(d.usuarios, p.quem)).movimentos,
        d.locais, d.tipos, d.usuarios, {}).forEach(function (c) { fila[c.registro] = true; });
      aviso.forEach(function (c) { c.naFila = !!fila[c.registro]; });
      return { ok: true, cargas: aviso };
    case 'aConferir':
      if (!L.podeConferirChegada(L.acharUsuario(d.usuarios, p.quem))) {
        return { ok: true, cargas: [] };
      }
      /* O LIVRO DO CADASTRO VALE AQUI TAMBEM. Esta rota lia so' `recorteLancamentos`, e
         o escritorio viu o efeito: entrou com o cadastro marcado em Base Teste Producao
         e Base Teste Declaracao — sem lancamento nenhum — e a fila de Entrada ofereceu
         55 cargas da Producao para conferir. Conferida uma delas, a contagem seria
         gravada num livro que aquela pessoa nem le'. */
      var inicio = L.inicioDasConferencias(d.movimentos, d.locais);
      /* Quem decide vê todas as diferenças; os outros veem as das casas deles, sem botão. */
      var quemVe = L.acharUsuario(d.usuarios, p.quem);
      var decide = L.podeDecidirDiferenca(quemVe, d.locais);
      var casas = ((quemVe && quemVe.Saidas) || []).map(String);
      var perde = L.podeAcao(quemVe, 'darPerda');
      var cargas = L.aConferirNaChegada(
        L.recorteBases(
          L.recorteLancamentos(d, d.usuarios, p.quem),
          L.acharUsuario(d.usuarios, p.quem)).movimentos,
        d.locais, d.tipos, d.usuarios,
        Object.assign({}, p, { inicio: inicio }));
      /* Sem a marca "ver o enviado", o número nem viaja para o aparelho. */
      var escondidas = {};
      d.movimentos.forEach(function (m) {
        if (L.escondeEnvio(m, quemVe, d.locais)) escondidas[String(m.ID)] = true;
      });
      cargas.forEach(function (c) {
        if (!c.linhas.some(function (l) { return escondidas[String(l.id)]; })) return;
        c.declarado = 0;
        c.linhas.forEach(function (l) { l.declarado = 0; });
      });
      return { ok: true,
               podeAchar: decide || perde,
               podePerder: perde,
               faltas: L.faltasAbertas(L.recorteBases(d, quemVe).movimentos, d.locais, d.tipos, d.usuarios)
                 .filter(function (f) { return decide || perde || casas.indexOf(f.origemId) >= 0; }),
               podeDecidir: decide,
               diferencas: L.diferencasPendentes(
                 L.recorteBases(d, quemVe).movimentos, d.locais, d.tipos, d.usuarios)
                 .filter(function (c) { return decide || casas.indexOf(c.destinoId) >= 0; }),
               conferencias: Object.keys(inicio).map(function (id) {
                 return { local: id, desde: inicio[id] };
               }),
               cargas: cargas,
               canceladas: L.enviosCancelados(
                 L.recorteBases(
                   L.recorteLancamentos(d, d.usuarios, p.quem),
                   L.acharUsuario(d.usuarios, p.quem)).movimentos,
                 d.locais, d.usuarios) };
    /* Falha fechada: sem a marca, lista vazia. Calculado sobre o livro dela INTEIRO (o par pode
       ter sido lançado por quem ela não vê), recortado pelas unidades que ela vê. */
    case 'suspeitos':
      var euDup = L.acharUsuario(d.usuarios, p.quem);
      if (!L.podeRevisarDuplicados(euDup)) return { ok: true, pode: false, pares: [] };
      return { ok: true, pode: true, pares: suspeitosDe(d, euDup) };
    case 'saldoLocais':
      var dSaldo = L.recorteTeste(d, p.teste);
      var p2 = L.painel(dSaldo, null, { de: p.de, ate: p.ate });
      return { ok: true, painel: { locais: p2.locais, rotas: p2.rotas, galpoes: p2.galpoes,
               pendentes: L.pendentesDevolucao(d.locais, dSaldo.movimentos),
               trajeto: L.trajetoDaMatriz(d.locais, dSaldo.movimentos) } };
    case 'pendentes':
      /* PENDENTES TAMBEM E LANCAMENTO. Ela ficou de fora do recorte desde que nasceu,
         e por sorte nenhuma tela a chama hoje — mas uma rota que devolve movimento sem
         peneira e uma porta aberta esperando a primeira tela que a use. */
      return { ok: true, movimentos: L.pendentes(
                 L.recorteBases(
                   L.recorteLancamentos(d, d.usuarios, p.quem),
                   L.acharUsuario(d.usuarios, p.quem)).movimentos,
                 d.locais, d.tipos) };
    case 'movimentos':
      /* O MESMO recorte das outras rotas, e nao o filtro `usuario` — que agora seria
         apertado demais: a permissao pode citar varios usuarios, e `usuario` prende num
         so. O filtro continua existindo para a escolha manual da tela.
         ESTA ROTA NAO MANDAVA RECORTE NENHUM ate aqui, porque quem o mandava era a tela
         — e esta tela esquecia. Era por ela que um motorista habilitado a ver apenas os
         proprios lancamentos via a operacao inteira. */
      /* DOIS RECORTES, e a ordem nao importa: um estreita por QUEM LANCOU, o outro tira
         a declaracao de quem nao pode ve-la. O segundo e a contagem cega — ver
         `veDeclaracao`. */
      /* E A DECLARACAO NAO PASSA POR AQUI, para NINGUEM — nem para o administrador.
         Ela nao e movimento de caixa, e nesta lista entrava nos cartoes de Saida,
         Retorno e Saldo: a mesma carga contada duas vezes, uma pelo conferente e outra
         pela fala do motorista. A porta dela e a rota `conciliacao`, e e uma so. */
      /* TRES RECORTES: quem lancou, se ve' declaracao, e em QUE LIVROS ela esta'. O
         terceiro nasceu depois dos outros dois, e a falta dele era visivel na tela: quem
         tem so' a Base Teste Producao marcada recebia as linhas da Producao e as lia na
         tabela, nos cartoes e no saldo. */
      var mov = baseDeMovimentos(d, p.quem);
      /* OS DOIS CADASTROS DE GENTE VAO JUNTO: a lista mostra o APELIDO de quem
         dirigiu e o NOME do fornecedor como o cadastro os diz HOJE, com o texto
         gravado na linha como piso. Sem eles aqui, esta tela fica com os nomes de
         ontem e as outras com os de hoje. */
      /* A LISTA TEM TETO, OS NUMEROS NAO. A tabela recebe no maximo `limit` linhas (o
         celular nao aguenta desenhar milhares), mas os cartoes, os graficos e o CSV
         precisam de TODAS as do filtro: com o teto de 500, um periodo de tres dias ja'
         somava so' as 500 mais recentes, e a tela mostrava totais menores que a
         realidade sem avisar nada (06/11/2026).
         `total` diz quantas o filtro casou; `resumo` (se pedido) traz todas, enxutas —
         so' os campos que os cartoes, os graficos e a busca leem, para a resposta
         caber no limite de tamanho do servidor. `offset` deixa o CSV buscar em paginas. */
      var todosMov = L.listaMovimentos(
        L.semEnviosAConferir(mov, L.acharUsuario(d.usuarios, p.quem), d.locais).movimentos, d.locais, d.tipos, d.usuarios,
        Object.assign({}, p, { limit: 1e9 }),
        { motoristas: d.motoristas, fornecedores: d.fornecedores });
      var limMov = Number(p.limit || 400), offMov = Math.max(0, Number(p.offset || 0));
      var respMov = { ok: true, movimentos: todosMov.slice(offMov, offMov + limMov),
                      total: todosMov.length };
      if (p.resumo) respMov.resumo = todosMov.map(L.movimentoLeve);
      return respMov;
    /* OS LANCAMENTOS DE QUEM ESTA PERGUNTANDO — a lista do app de campo.
       E uma rota propria e nao um parametro de `movimentos`: por parametro, quem
       chamasse a de Movimentos pedindo "com as minhas" teria trazido declaracao para
       dentro daquela tela, que e de onde ela foi tirada. Aqui a excecao e do DONO, pelo
       id de quem lancou — a declaracao de outra pessoa nao passa por esta porta. */
    case 'meusLancamentos':
      /* AS DUAS PENEIRAS NAO SE EMPILHAM AQUI, e a ordem era o erro: `recorteDeclaracao`
         tira TODA declaracao de quem nao tem a aba — inclusive a que a propria pessoa
         mandou —, entao a excecao do dono nunca chegava a ser consultada. Quem tem a
         aba ja podia ver; quem nao tem ve so a propria. */
      /* ESTA ROTA ESTAVA FORA DO RECORTE POR UNIDADE, e o nome dela foi o que me
         enganou: ela nao e' "so' os meus" — honra `UsuariosVistos` como as outras,
         e e' por ela que a tela Lancamentos do app de campo le'. O gerente de Maceio
         continuava vendo Natal, Caruaru e Recife ali.
         O QUE ELA PROTEGIA continua protegido, e num lugar melhor: o que a PROPRIA
         pessoa lancou passa sempre, dentro de `recorteLocais`. */
      var baseMeus = L.recorteBases(
        L.recorteLancamentos(d, d.usuarios, p.quem),
        L.acharUsuario(d.usuarios, p.quem));
      var dMeus = L.veDeclaracao(L.acharUsuario(d.usuarios, p.quem))
        ? baseMeus
        : L.semDeclaracao(baseMeus, p.quem);
      /* TETO COM TOTAL: a lista vem cortada em `limit`, e o `total` diz quantas o filtro
         casou — a tela avisa quando mostra so' uma parte, em vez de somar calada. */
      var minhasLinhas = L.listaMovimentos(
        L.semEnviosAConferir(dMeus, L.acharUsuario(d.usuarios, p.quem), d.locais).movimentos, d.locais, d.tipos, d.usuarios,
        semLimite(p), { motoristas: d.motoristas, fornecedores: d.fornecedores });
      /* O botão "cancelar a carga" só aparece onde o servidor vai aceitar. */
      if (!L.barraCancelamento(d.usuarios, p.quem)) {
        var porLinha = {};
        d.movimentos.forEach(function (m) { porLinha[String(m.ID)] = m; });
        minhasLinhas.forEach(function (x) {
          var m = porLinha[String(x.id)];
          x.podeCorrigirAqui = !!m && !L.barraUnidade(d, m, p.quem);
          x.podeCancelarAqui = !!m && !m.Cancelado &&
            !L.barraDeclaracao(m, d.usuarios, p.quem) && !L.barraUnidade(d, m, p.quem);
        });
      }
      return comTeto(minhasLinhas, p, 400);
    /* A PORTA UNICA DA DECLARACAO — a tela Motorista/Conferente, e nada mais.
       Ela traz os DOIS lados do par: a declaracao do motorista e a contagem do
       conferente, que vivem em livros diferentes. Pedindo so o livro de declaracao,
       metade de cada par faltaria e a tabela inteira diria "So declaracao".
       FALHA FECHADA: quem nao tem a aba nao recebe nada. A contagem cega nao pode
       depender de a tela lembrar de nao perguntar. */
    /* LANÇAMENTO INCOMUM (07/12/2026, a pedido) — ver `L.avisosIncomuns`.
       `avaliarLancamento` é a pergunta do app de campo ANTES de gravar: a régua é o
       histórico da operação inteira (o caminho é raro ou não é, de quem quer que seja),
       e a resposta só diz nomes de locais e do motorista que a própria tela mandou.
       A rota gêmea vira filial ANTES de avaliar, como na gravação: senão "João Pessoa"
       (rota) pareceria caminho novo toda vez, sendo que vai gravar como a filial.
       `incomuns` é a revisão do escritório: as cargas dos últimos 30 dias que a pessoa
       PODE ver (o mesmo recorte de Movimentos), medidas contra a operação inteira. */
    case 'avaliarLancamento':
      var cand = { tipo: p.tipo, origemId: p.origemId, destinoId: p.destinoId };
      L.trocarRotaPelaFilial(cand, (L.acharUsuario(d.usuarios, p.quem) || {}).Perfil || p.perfil, d.locais);
      cand.motorista = p.motorista;
      var itensCand = [];
      try { itensCand = JSON.parse(p.itens || '[]'); } catch (e) { /* sem itens, sem aviso de saldo */ }
      var devol = L.avisosDevolucao(d, { tipo: cand.tipo, origemId: cand.origemId, destinoId: cand.destinoId,
        itens: Array.isArray(itensCand) ? itensCand : [] }, L.recorteTeste(d, p.teste).movimentos);
      /* A CARGA REPETIDA vem primeiro: é o aviso que, ignorado, já erra o saldo. */
      return { ok: true, avisos: devol.concat(L.avisosDuplicidade(d.movimentos, cand, d.locais))
                 .concat(L.avisosIncomuns(L.contarHistorico(d.movimentos), cand, d.locais)) };
    /* O CICLO COM OS FORNECEDORES da unidade de quem pergunta — ver `L.cicloFornecedores`.
       As unidades saem do CADASTRO, e nunca do pedido. Sem unidade marcada, nada. */
    case 'ciclosFornecedor':
      var euCF = L.acharUsuario(d.usuarios, p.quem) || {};
      var unCF = Array.isArray(euCF.Unidades) ? euCF.Unidades : [];
      return { ok: true, fornecedores: unCF.length ? L.cicloFornecedores(d.movimentos, d.locais, unCF, d.tipos) : [] };
    /* O ACERTO DE CAIXAS — ver `L.acertoDeCaixas`. Quem tem filial marcada vê só as dela e
       não vê os fornecedores, que são conta da Matriz. As unidades saem do CADASTRO. */
    case 'acerto':
      var euAc = L.acharUsuario(d.usuarios, p.quem);
      if (!euAc) return { ok: false, erro: 'Entre de novo para ver o acerto.' };
      var unAc = (Array.isArray(euAc.Unidades) ? euAc.Unidades : []).map(String);
      var naMatriz = d.locais.some(function (l) {
        return unAc.indexOf(String(l.ID)) >= 0 && (l.Tipo === 'GALPAO' || /^matriz/i.test(l.Nome || ''));
      });
      return { ok: true, acerto: L.acertoDeCaixas(d.movimentos, d.locais, d.tipos,
        { ate: p.ate, periodo: p.periodo, prazo: p.prazo, unidades: unAc.length && !naMatriz ? unAc : null }) };
    case 'incomuns':
      return { ok: true, cargas: L.cargasIncomuns(baseDeMovimentos(d, p.quem).movimentos,
                 d.movimentos, d.locais, d.usuarios, null, Number(p.dias) || 30) };
    case 'conciliacao':
      var euConc = L.acharUsuario(d.usuarios, p.quem);
      if (!L.veDeclaracao(euConc)) return { ok: true, movimentos: [] };
      /* A BASE E OBRIGATORIA, e a rota RECUSA em vez de devolver tudo.
         Devolver tudo por omissao e dar permissao por esquecimento: hoje sao dois
         mundos, e no dia em que houver um terceiro quem nunca mexeu no filtro passaria
         a ler o terceiro tambem, sem ninguem ter decidido isso.
         RECUSA E NAO LISTA VAZIA: vazio se le como "nao houve", e quem abrisse a tela
         concluiria que o motorista nao declarou nada. */
      var quaisMundos = L.mundosPedidos(p.mundo);
      if (!quaisMundos.length) {
        return { ok: false, erro: 'Escolha a base a comparar: ' +
                 L.MUNDOS.map(function (m) { return m.nome; }).join(' ou ') + '.' };
      }
      /* AQUI O LIVRO DO CADASTRO NAO ENTRA, E E DE PROPOSITO — tentei e as bancadas
         reprovaram, com razao. O par desta tela MORA EM DOIS LIVROS: o motorista declara
         num e o conferente conta no outro, e e' comparando os dois que ela existe.
         Peneirada pelo cadastro, quem conta na Producao perderia a declaracao do lado
         de la' e a tabela inteira diria "So declaracao" — que e' como se le' uma carga
         que chegou e ninguem conferiu.
         QUEM PENEIRA AQUI SAO OUTROS DOIS: `recorteMundos`, logo abaixo, pelo par que a
         tela pediu, e `veDeclaracao`, acima, pelo direito de ver declaracao. O livro do
         cadastro vale em todas as outras rotas; esta e' a excecao, e esta' escrita. */
      var dConc = L.recorteLancamentos(d, d.usuarios, p.quem);
      var linhasConc = L.listaMovimentos(
                 L.recorteMundos(dConc.movimentos, quaisMundos),
                 d.locais, d.tipos, d.usuarios, semLimite(p),
                 { motoristas: d.motoristas, fornecedores: d.fornecedores });
      /* E A SEGUNDA PENEIRA, pela OUTRA pergunta. O porteiro acima pergunta se esta
         pessoa ve declaracao, e as duas abas de conciliacao respondem sim. Quem tem so'
         a de lancamento passa por ele — e ate aqui recebia a contagem do conferente no
         pacote, com a tela escondendo o numero que a rede tinha acabado de entregar.
         ULTIMO PASSO DA ROTA, e nao dentro de `listaMovimentos`: ali ela valeria para
         todas as rotas, e a de Movimentos nao tem esta pergunta — ela ja' nao recebe
         declaracao nenhuma. */
      return comTeto(L.veConferencia(euConc)
                 ? linhasConc
                 : L.semContagem(linhasConc, d.usuarios), p, 400);
    /* A lixeira entende o MESMO `so` que `movimentos`, e pela mesma razão: ela é o
       avesso daquela lista, e uma peneira que valesse só de um lado transformaria a
       tela que restaura num jeito de ver o que a tela que lista esconde. A tela manda
       aqui o mesmo `so` que manda no "Apagar o que está no filtro": quem não pôde apagar
       um lançamento não o encontra aqui para restaurar. */
    /* AS FALHAS DE GRAVACAO ainda nao resolvidas — a faixa vermelha do painel. So' para
       quem e' ADMIN: o registro guarda o que a pessoa tentou lancar. */
    /* SE O E-MAIL ESTA' LIGADO — so' sim ou nao, nunca a chave nem o endereco. Existe
       porque "o codigo nao chegou" tem tres causas que de fora parecem iguais (sem
       chave, Resend recusando, e-mail errado no cadastro), e sem isto a unica forma de
       separar era abrir o painel da Vercel. */
    case 'estadoEmail':
      return { ok: true, ligado: alerta.emailLigado(), microsoft: alerta.graphOk(),
               chave: !!process.env.RESEND_API_KEY, alerta: !!process.env.ALERTA_EMAIL,
               remetenteProprio: !!process.env.ALERTA_REMETENTE };
    case 'falhas':
      var euF = L.acharUsuario(d.usuarios, p.quem);
      if (!euF || !L.ehAdministrador(euF)) return { ok: true, falhas: [] };
      var todasF = [];
      try { todasF = await db.selectAll('falhas_gravacao', 'em.desc'); } catch (e) { todasF = []; }
      var abertas = todasF.filter(function (f) { return f.resolvido !== true; });
      return { ok: true, total: abertas.length, falhas: abertas.slice(0, 50) };
    case 'lixeira':
      /* E O LIVRO TAMBEM, pela razao que o comentario acima ja' diz: ela e' o avesso da
         lista de Movimentos, e um recorte que valesse so' de um lado transformaria a
         tela que restaura num jeito de ver o que a tela que lista esconde. */
      return comTeto(L.listaLixeira(
                 L.recorteDeclaracao(
                   L.recorteBases(
                     L.recorteLancamentos(d, d.usuarios, p.quem),
                     L.acharUsuario(d.usuarios, p.quem)),
                   L.acharUsuario(d.usuarios, p.quem)).movimentos,
                 d.locais, d.tipos, d.usuarios, semLimite(p)), p, 300);
    case 'extrato':
      /* O EXTRATO E O DOCUMENTO DE FORA — o que se manda ao cliente. Somando livros que
         quem o gerou nem le', ele vira um papel com um numero que ninguem na empresa
         consegue conferir de volta. */
      return L.extrato(
        L.semEnviosAConferir(L.recorteDeclaracao(
          L.recorteBases(L.recorteLancamentos(d, d.usuarios, p.quem),
                         L.acharUsuario(d.usuarios, p.quem)),
          L.acharUsuario(d.usuarios, p.quem)), L.acharUsuario(d.usuarios, p.quem), d.locais),
        p.local, p.de, p.ate);
    case 'extratoToken':
      return L.extratoToken(d, p.t, p.de, p.ate);
    default:
      return { ok: false, erro: 'Ação desconhecida: ' + acao };
  }
}

/* ================= A BASE DA TELA DE MOVIMENTOS =================
 *
 * QUATRO RECORTES, E ELES NAO SAO FILTRO: filtro e' o que a pessoa escolhe na tela,
 * recorte e' o que ela nao pode ver. Quem lancou (`recorteLancamentos`), em que livro
 * esta' (`recorteBases`), se ve' declaracao (`recorteDeclaracao`) e, por fim,
 * `semDeclaracao` — que tira TODA declaracao desta lista, para ninguem, nem para o
 * administrador: declaracao nao e' movimento de caixa, e aqui ela contava a mesma carga
 * duas vezes.
 *
 * POR QUE VIROU FUNCAO: o `limparMovimentos` copiava com cuidado a lista de FILTROS —
 * ha ate' um comentario la' dizendo "todo filtro que a lista entende tem de vir para
 * ca" — e nao copiava recorte NENHUM. O escritorio viu o efeito: a tela mostrava 47
 * lancamentos do periodo e o servidor achava 353, porque contava as declaracoes e o que
 * estava fora da unidade e da base de quem pediu. A unica coisa que impedia o apagar de
 * levar as 306 linhas que ninguem viu era a conferencia do numero esperado — que e' uma
 * rede de seguranca, e nao a regra.
 *
 * NAO BASTAVA ACRESCENTAR OS QUATRO LA: duas listas de recortes divergem no dia em que
 * o quinto nascer, exatamente como estas duas divergiram. Agora a pergunta "o que esta
 * pessoa ve' em Movimentos" tem UMA resposta. */
function baseDeMovimentos(d, quem, opcoes) {
  var eu = L.acharUsuario(d.usuarios, quem);
  var base = L.recorteDeclaracao(
    L.recorteBases(L.recorteLancamentos(d, d.usuarios, quem), eu), eu);
  /* A DECLARACAO SO ENTRA SE PEDIREM, E SO PARA QUEM JA A VE.
   *
   * O ESCRITORIO APAGOU O PERIODO INTEIRO E DUAS LINHAS FICARAM NA TELA: eram
   * declaracoes, e este botao deixou de alcanca-las no dia em que ele passou a ler a
   * mesma base da tela. Estava certo nao alcanca-las por acidente — e' preciso poder
   * alcanca-las de proposito.
   *
   * O PEDIDO DIZ A INTENCAO, E O CADASTRO DIZ O DIREITO: `comDeclaracao` e' o que a
   * pessoa clicou, e `veDeclaracao` e' se ela pode. Se fosse so' o pedido, a contagem
   * cega cairia por um campo no corpo do POST, sem nenhuma tela precisar estar errada.
   *
   * E ESTA SEGUNDA PERGUNTA E REDUNDANTE — dito aqui porque descobri sabotando. Quem nao
   * ve' declaracao ja' perdeu as suas em `recorteDeclaracao`, duas linhas acima: quando
   * o `if` abaixo e' alcancado, `base` nao tem declaracao nenhuma para devolver. Tirar
   * esta linha nao abre buraco.
   * ELA FICA ASSIM MESMO, e por duas razoes. A primeira e' que `recorteDeclaracao` pode
   * mudar de lugar nesta cadeia — ela ja' mudou — e esta linha e' a que diz, aqui, que a
   * inclusao depende do direito. A segunda e' que ela responde a pergunta que o nome da
   * opcao faz: quem le' `comDeclaracao` precisa ver, na mesma linha, que nao basta
   * pedir. Uma tranca a mais numa porta que guarda a contagem cega e' barata.
   *
   * E A ROTA DE MOVIMENTOS NUNCA PASSA ESTA OPCAO: a declaracao nao e' movimento de
   * caixa, e la' ela contava a mesma carga duas vezes. */
  if (opcoes && opcoes.comDeclaracao && L.veDeclaracao(eu)) return base;
  return L.semDeclaracao(base);
}

/* ============================ POST ============================ */

async function rotaPost(p) {
  var acao = String(p.acao || '');
  if (!acao) return { ok: false, erro: 'Informe a ação.' };

  if (acao === 'login') {
    var d0 = await db.carregarTudo();
    /* UMA PORTA SO: a tela manda `segredo`, e o servidor descobre se é senha ou PIN.
       Os campos antigos (`senha`, `pin`) continuam aceitos — há telas em cache e
       fila offline que ainda os mandam, e recusá-las tirava gente do ar no deploy. */
    var quem = p.identificador || p.nome || p.usuarioId;
    if (p.segredo !== undefined) return L.loginUnico(d0.usuarios, quem, p.segredo, senha.conferir);
    if (p.senha) return L.loginPorSenha(d0.usuarios, quem, p.senha, senha.conferir);
    return L.loginPorPin(d0.usuarios, quem, p.pin);
  }

  if (acao === 'definirSenha') return await definirSenha(p);
  if (acao === 'definirPin') return await definirPin(p);
  if (acao === 'pedirSenha') return await pedirSenha(p);
  if (acao === 'pedirCodigo') return await pedirCodigo(p);
  if (acao === 'redefinirComCodigo') return await redefinirComCodigo(p);
  if (acao === 'resolverPedidoSenha') return await resolverPedidoSenha(p);

  if (acao === 'movimento') return await gravarMovimento(p);
  if (acao === 'conferir') return await conferir(p);
  if (acao === 'conferirChegada') return await conferirChegada(p);
  if (acao === 'decidirDiferenca') return await decidirDiferenca(p);
  if (acao === 'resolverFalta') return await resolverFalta(p);
  if (acao === 'documento') return await documento(p);
  if (acao === 'backup') return await backup(p);
  if (acao === 'cancelar') return await cancelar(p);
  if (acao === 'cancelarRegistro') return await cancelarRegistro(p);
  if (acao === 'liberarDuplicado') return await liberarDuplicado(p);
  if (acao === 'descancelar') return await descancelar(p);
  if (acao === 'corrigir') return await corrigir(p);
  if (acao === 'restaurarCorrecao') return await restaurarCorrecao(p);
  if (acao === 'corrigirRegistro') return await corrigirRegistro(p);
  if (acao === 'salvarLocal') return await salvarRegistro('Locais', p);
  if (acao === 'salvarTipo') return await salvarRegistro('TiposCaixa', p);
  if (acao === 'salvarMotorista') return await salvarRegistro('Motoristas', p);
  if (acao === 'salvarVeiculo') return await salvarRegistro('Veiculos', p);
  if (acao === 'salvarFornecedor') return await salvarRegistro('Fornecedores', p);
  if (acao === 'salvarLocalPadrao') return await salvarRegistro('LocaisPadrao', p);
  if (acao === 'salvarUsuario') return await salvarUsuario(p);
  if (acao === 'salvarUnidades') return await salvarUnidades(p);
  if (acao === 'salvarConfig') return await salvarConfig(p);
  if (acao === 'excluir') return await excluir(p.aba, p.id, p);
  if (acao === 'excluirMovimento') return await excluirMovimento(p);
  if (acao === 'restaurarMovimento') return await restaurarMovimento(p);
  if (acao === 'limparMovimentos') return await limparMovimentos(p);
  if (acao === 'baseUsuarios') return await baseUsuarios(p);
  if (acao === 'viuTutorial') return await viuTutorial(p);
  if (acao === 'resolverFalha') return await resolverFalha(p);
  if (acao === 'testarAlerta') return await testarAlerta(p);
  if (acao === 'chaveAcesso') return await chaveAcesso(p);
  if (acao === 'enviarAcessoEmail') return await enviarAcessoEmail(p);
  if (acao === 'salvarArranjo') return await salvarArranjo(p);
  if (acao === 'minhaFoto') return await minhaFoto(p);

  return { ok: false, erro: 'Ação desconhecida: ' + acao };
}

async function gravarMovimento(p) {
  var d = await db.carregarTudo();

  var existentes = {};
  d.movimentos.forEach(function (m) { if (m.ClientKey) existentes[String(m.ClientKey)] = m.ID; });

  var agora = new Date();
  var selo = 'm' + agora.getTime() + '-' + Math.random().toString(36).slice(2, 8);
  var assinaturaUrl = p.assinatura ? await db.subirArquivo('canhoto-' + selo + '.png', p.assinatura, 'image/png') : '';
  var fotoUrl = p.foto ? await db.subirArquivo('foto-' + selo + '.jpg', p.foto, 'image/jpeg') : '';

  /* Teste é o perfil com "teste" no nome, lido do CADASTRO aqui no servidor e não do
     payload: o celular manda o perfil junto, e um pedido adulterado classificaria errado.
     Hoje isso só muda o lado do filtro — o lançamento conta de qualquer jeito. */
  var quem = d.usuarios.filter(function (u) { return String(u.ID) === String(p.usuarioId || ''); })[0];

  /* A permissao e recusada AQUI, e nao so escondendo a aba no celular. Esconder o botao
     e conveniencia; quem manda um POST direto passa por cima dela. E o cadastro que
     decide, lido do servidor — o payload nao opina sobre o que quem o mandou pode fazer. */
  /* EM QUE BASE ESTE LANCAMENTO ENTRA. Decidido antes de qualquer outra coisa porque,
     sem resposta, nao ha lancamento: ver `baseEscolhida`. */
  var base = L.baseEscolhida(quem, p);
  if (!base) {
    return { ok: false, erro: 'Escolha a base deste lançamento: você lança em mais de ' +
      'uma, e o sistema não escolhe por você — uma baixa o estoque e a outra não.' };
  }

  /* GERENTE E CONFERENTE LANÇAM NA FILIAL, nunca na rota de mesmo nome (03/12/2026):
     ver `trocarRotaPelaFilial`. Aqui, e não só no seletor do celular, porque há tela em
     cache e fila offline mandando a rota. O perfil vem do CADASTRO, não do pedido. */
  L.trocarRotaPelaFilial(p, quem && quem.Perfil, d.locais);

  /* Retorno de filial com envio dela esperando conferência: ver `L.barraRetorno`. Reenvio da
     fila (chave já gravada) passa, senão o que já entrou voltaria como erro. */
  var reenvio = !!p.clientKey && Object.keys(existentes).some(function (k) {
    return k.indexOf(String(p.clientKey)) === 0; });
  if (base === 'producao' && !p.teste && !reenvio) {
    var travado = L.barraRetorno(p, d.movimentos, d.locais, quem, agora);
    if (travado) return travado;
  }

  var op = L.operacaoDoTipo(p.tipo);
  if (quem && !L.podeOperacao(quem, op)) {
    return { ok: false, erro: 'Este usuário não está habilitado a lançar ' +
      (op === 'RETORNO' ? 'retorno' : 'saída') + '.' };
  }

  /* AJUSTE e PERDA nao passam pela lista de operacoes — nascem no escritorio, e governa-las
     por ela trancaria o administrador fora do proprio ajuste. Quem manda nelas e a lista de
     LOCAIS: ter a aba Ajustes abre a porta, e esta lista diz em que saldo a pessoa mexe.

     Recusado AQUI, e nao so filtrando o seletor da tela: filtrar e conveniencia, e um POST
     direto passa por cima dela. */
  /* O FORNECEDOR E RECUSADO AQUI, e nao so escondendo o campo na tela. Esconder e
     conveniencia; quem manda um POST direto passa por cima dela — e passaria gravando
     uma carga de fornecedor sem dizer de quem, que e a linha que ninguem consegue
     cobrar depois. A lista tambem e fechada contra o CADASTRO: nome livre vira grafia
     diferente do mesmo fornecedor, e o extrato parte um em dois. */
  /* O FORNECEDOR E' O MOTORISTA. A regra confere que quem dirigiu esta' cadastrado como
     motorista do tipo Fornecedor, e o NOME da coluna e' derivado dele logo abaixo — a
     tela nao manda mais esse campo, e um POST direto que mandasse seria ignorado. */
  var faltaForn = L.conferirFornecedor(p, d.locais, d.fornecedores);
  if (faltaForn) return { ok: false, erro: faltaForn };
  /* DERIVADO, E NAO RECEBIDO: com uma fonte so', a coluna Fornecedor nunca discorda da
     coluna Motorista da mesma linha. Vai pelo `ctx` do construtor, que NAO le' o
     pedido — assim um POST montado a mao nao tem onde injetar outro nome. */
  var fornDaLinha = L.fornecedorDoMovimento(p, d.locais, d.fornecedores);

  /* A PLACA, DESDE QUE PODE SER DIGITADA. A tela ja' recusa o que nao e' placa; aqui
     e' a guarda que nao se contorna — e' esta rota que grava a coluna. */
  if (!L.placaAceitavel(p.veiculo)) {
    return { ok: false, erro: 'Placa inválida: ' + String(p.veiculo) +
      '. Use o formato ABC1234 ou ABC1D23.' };
  }

  var localAj = L.localDoAjuste(p.tipo, p);
  if (quem && localAj && !L.podeAjustarEm(quem, localAj)) {
    var nomeLocal = (d.locais || []).filter(function (l) {
      return String(l.ID) === String(localAj);
    })[0];
    return { ok: false, erro: 'Este usuário não está habilitado a lançar ajuste em ' +
      ((nomeLocal && nomeLocal.Nome) || 'neste local') + '.' };
  }

  /* O PROXIMO ID PARTE DO BANCO, e nao so' da lista lida. A lista ja' veio incompleta
     uma vez (o corte de mil linhas do Supabase, 04/11/2026) e o id calculado dela ja'
     existia; o banco recusou e o lancamento se perdeu. Uma linha-sentinela com o maior id
     gravado faz o `novoId` comecar depois dele, seja qual for o tamanho da lista. */
  var movsBase = d.movimentos;
  try {
    var maiorGravado = db.maiorId ? await db.maiorId('movimentos') : '';
    if (maiorGravado) movsBase = d.movimentos.concat([{ ID: maiorGravado }]);
  } catch (e) { /* sem a pergunta, segue com a lista — e a trava do insert abaixo segura */ }

  var r = L.montarMovimento(p, {
    movimentos: movsBase,
    agora: agora,
    fornecedor: fornDaLinha,
    /* A BASE VEM DO CADASTRO, e nao mais do nome do perfil. Perfil e cargo; base e
       onde a pessoa lanca. Enquanto as duas coisas moravam no mesmo campo, cadastrar
       alguem como "Conferente" durante a validacao exigia escrever "Conferente de
       teste" — e depois lembrar de limpar, em todos, no dia da virada.
       SO A COLUNA DECIDE, e o perfil nao entra mais nesta conta. Eu tinha deixado o
       perfil como piso "para as contas antigas" — e isso era guarda morta e mentirosa ao
       mesmo tempo. Morta porque a migracao copia a regra do perfil para a coluna, entao
       nao ha conta antiga descoberta. Mentirosa porque quem tivesse "Conferente de
       teste" escrito no cargo ficaria preso no ensaio mesmo com a Base marcada como
       Producao no formulario: a tela diria uma coisa e o lancamento faria outra, sem
       nada a que culpar.
       Medido antes de tirar: perfil "Conferente de teste" com Base Producao carimbava
       Base Teste.
       O PERFIL GRAVADO NO MOVIMENTO continua valendo — `lancamentoDeTeste` le o `Perfil`
       da LINHA, que e historia e nao cadastro, e cobre os movimentos anteriores a coluna
       `teste` existir em `movimentos`. Sao duas perguntas diferentes com o mesmo nome. */
    /* O PISO, E NAO A BASE. Quem so tem Base Teste nao consegue mandar nada para a
       producao — nem por engano, nem por pedido adulterado. Quem tem AS DUAS nao tem
       piso nenhum: o carimbo vem do `teste` do payload, que e o seletor da tela de
       lancamento. E quem so tem Producao continua podendo marcar um lancamento avulso
       como ensaio, que e o caso do ajuste feito no escritorio. */
    /* AS DUAS COLUNAS SAEM DO LIVRO ESCOLHIDO, e a escolha ja foi conferida contra o
       cadastro. Sao duas perguntas — conta no estoque? e ensaio? —, e os quatro livros
       sao as quatro respostas possiveis.
       O `|| p.teste` que sobrou dentro de `montarLancamento` continua valendo e e de
       proposito: e por ele que o escritorio marca um AJUSTE como ensaio sem precisar
       estar numa base de ensaio — subir para o ensaio e a direcao inofensiva. */
    teste: base === 'teste' || base === 'testeDecl',
    declaracao: base === 'declaracao' || base === 'testeDecl',
    clientKeysExistentes: existentes,
    assinaturaUrl: assinaturaUrl,
    fotoUrl: fotoUrl
  });
  if (!r.ok) return r;

  var criados = r.jaExistiam.slice();
  if (r.linhas.length) {
    try {
      var gravadas = await db.insert('movimentos', r.linhas.map(db.MOV.para));
      (gravadas || []).forEach(function (g) {
        criados.push({ id: g.id, tipoCaixaId: g.tipo_caixa_id, qtd: Number(g.qtd) });
      });
    } catch (e) {
      /* 23505 = violacao de UNIQUE — mas SO' a do `client_key` e' a fila reenviando o que
         ja' entrou. A da CHAVE PRIMARIA (`movimentos_pkey`) e' id repetido: o lancamento
         NAO foi gravado. Tratar as duas como sucesso foi o que fez lancamentos sumirem
         calados a partir de 04/11/2026 — a tela dizia "gravado" e o banco tinha recusado.
         Agora so' a duplicata de verdade vira sucesso; qualquer outra recusa volta como
         ERRO, e a fila do celular segura o lancamento e tenta de novo. */
      if (L.ehReenvioDuplicado(e.corpo, e.status)) {
        return { ok: true, criados: criados, status: r.status, duplicado: true };
      }
      throw e;
    }
  }
  return { ok: true, criados: criados, status: r.status,
           registro: (r.linhas[0] && r.linhas[0].Registro) || '' };
}

/**
 * Registra que alguém não consegue entrar. A resposta é sempre a mesma, exista o
 * identificador ou não: dizer "esse e-mail não existe" entrega quem trabalha aqui a
 * quem estiver testando endereços.
 */
/* ================= RECUPERAR A SENHA PELO E-MAIL (28/11/2026) =================
 * Duas rotas publicas — quem esqueceu a senha nao esta' logado. Por isso cada decisao
 * aqui e' sobre o que um ESTRANHO consegue fazer com elas:
 *   - a resposta do pedido e' sempre a mesma: nao conta se o usuario existe nem se tem
 *     e-mail;
 *   - pedir codigo NAO muda a senha: a antiga vale ate' o codigo ser usado. Senao,
 *     saber o usuario de alguem bastaria para tranca'-lo fora;
 *   - o codigo vale 30 minutos, uma vez, e aguenta 5 tentativas erradas; pedir outro
 *     anula o anterior; no maximo 3 por hora por pessoa;
 *   - o banco guarda so' o hash do codigo.
 * Sem e-mail no cadastro, ou com o e-mail recusado (o Resend, sem dominio verificado,
 * so' entrega ao dono da conta), o pedido cai no caminho antigo: `pedidos_senha`, que o
 * admin ve' em Cadastros e resolve pelo WhatsApp. */
var CODIGO_MIN = 30, CODIGO_TENTATIVAS = 5, CODIGO_POR_HORA = 3;
function hashCodigo(id, codigo) {
  return require('crypto').createHash('sha256').update(String(id) + ':' + String(codigo)).digest('hex');
}
async function pedidoAoEscritorio(ident) {
  var d = await db.carregarTudo();
  var jaTem = (d.pedidosSenha || []).some(function (x) {
    return String(x.identificador).toLowerCase() === ident.toLowerCase();
  });
  if (!jaTem) {
    await db.insert('pedidos_senha', [{
      id: 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      identificador: ident.slice(0, 120)
    }]);
  }
}
async function pedirCodigo(p, agora) {
  agora = agora || new Date();
  var ident = String(p.identificador || '').trim();
  if (!ident) return { ok: false, erro: 'Escreva seu usuário ou e-mail.' };
  var d = await db.carregarTudo();
  var u = L.acharPorIdentificador(d.usuarios, ident);
  var email = u ? String(u.Email || '').trim() : '';
  if (!u || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    if (u) await pedidoAoEscritorio(ident);       // existe e nao tem e-mail: o escritorio resolve
    return { ok: true };
  }
  var codigos = (await db.selectAll('codigos_senha')) || [];
  var deles = codigos.filter(function (c) { return String(c.usuario_id) === String(u.ID); });
  var umaHora = agora.getTime() - 3600 * 1000;
  /* SO' CONTA O QUE SAIU (`enviado`). Codigo cujo e-mail falhou nao gasta a cota: senao,
     quem tentou enquanto o e-mail estava desligado ficaria uma hora trancado depois de ele
     ser ligado. */
  if (deles.filter(function (c) {
        return new Date(c.criado_em).getTime() > umaHora && c.enviado !== false;
      }).length >= CODIGO_POR_HORA) {
    return { ok: true };                          // calado: e' o freio, e o freio nao se anuncia
  }
  for (var i = 0; i < deles.length; i++) {        // o novo anula os anteriores
    if (!deles[i].usado) await db.update('codigos_senha', deles[i].id, { usado: true });
  }
  var codigo = String(require('crypto').randomInt(0, 1000000));
  while (codigo.length < 6) codigo = '0' + codigo;
  var id = 'C' + agora.getTime().toString(36) + require('crypto').randomBytes(4).toString('hex');
  await db.insert('codigos_senha', [{
    id: id, usuario_id: u.ID, codigo_hash: hashCodigo(id, codigo),
    expira_em: new Date(agora.getTime() + CODIGO_MIN * 60000).toISOString(),
    usado: false, tentativas: 0, criado_em: agora.toISOString()
  }]);
  var r = await alerta.enviarEmail('Seu código para redefinir a senha — Controle de Caixas',
    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#111">' +
    '<p>Olá, ' + String(u.Nome || '').split(' ')[0].replace(/[<>&"]/g, '') + '.</p>' +
    '<p>Seu código para criar uma senha nova no Controle de Caixas:</p>' +
    '<p style="font-size:32px;letter-spacing:6px;font-weight:bold;margin:10px 0">' + codigo + '</p>' +
    '<p>Ele vale ' + CODIGO_MIN + ' minutos e só uma vez. Se não foi você que pediu, ignore ' +
    'este e-mail: a sua senha atual continua valendo.</p></div>', email);
  if (!r || !r.enviado) {
    await db.update('codigos_senha', id, { usado: true, enviado: false });   // morto, e fora da cota
    await pedidoAoEscritorio(ident);
    /* O MOTIVO VAI PARA A FAIXA DO ADMIN: sem ele, "nao chegou" nao diz se falta a chave
       ou se o Resend recusou o endereco. Sem o codigo e sem o endereco, so' o motivo. */
    try {
      await db.insert('falhas_gravacao', [{ acao: 'pedirCodigo', usuario_id: String(u.ID),
        erro: 'E-mail do código de senha não saiu: ' + String((r && r.motivo) || 'sem motivo'),
        payload: { identificador: ident.slice(0, 120) } }]);
    } catch (e) { /* registrar e' melhor que nada, mas nao pode derrubar a resposta */ }
  }
  return { ok: true };
}
async function redefinirComCodigo(p, agora) {
  agora = agora || new Date();
  var ERRO = 'Código inválido ou vencido. Peça outro.';
  var d = await db.carregarTudo();
  var u = L.acharPorIdentificador(d.usuarios, String(p.identificador || '').trim());
  if (!u) return { ok: false, erro: ERRO };
  var codigos = ((await db.selectAll('codigos_senha')) || []).filter(function (c) {
    return String(c.usuario_id) === String(u.ID) && !c.usado &&
           new Date(c.expira_em).getTime() > agora.getTime();
  }).sort(function (a, b) { return String(b.criado_em).localeCompare(String(a.criado_em)); });
  var c = codigos[0];
  if (!c) return { ok: false, erro: ERRO };
  var dado = String(p.codigo || '').trim();
  var certo = require('crypto').timingSafeEqual(Buffer.from(hashCodigo(c.id, dado)), Buffer.from(String(c.codigo_hash)));
  if (!certo) {
    var t = (Number(c.tentativas) || 0) + 1;
    await db.update('codigos_senha', c.id, { tentativas: t, usado: t >= CODIGO_TENTATIVAS });
    return { ok: false, erro: t >= CODIGO_TENTATIVAS ? 'Código errado muitas vezes. Peça outro.' : ERRO };
  }
  var novoPin = String(p.novoPin || '').trim();
  var novaSenha = String(p.novaSenha || '');
  if (!novoPin && !novaSenha) return { ok: false, erro: 'Escreva a senha nova.' };
  if (novoPin && !/^\d{6}$/.test(novoPin)) return { ok: false, erro: 'A senha do app tem 6 números.' };
  var patch = {}, avisos = [];
  if (novoPin) { patch.pin = novoPin; patch.pin_provisorio = false; }
  if (novaSenha) {
    if (!L.podeVerPainel(u)) {
      avisos.push('A senha do painel não foi gravada: você não tem acesso ao painel.');
    } else {
      try { patch.senha_hash = senha.gerar(novaSenha); }
      catch (e) { return { ok: false, erro: e.message }; }
      patch.senha_provisoria = false;
    }
  }
  if (!Object.keys(patch).length) return { ok: false, erro: avisos[0] || 'Nada para salvar.' };
  /* O carimbo derruba quem estiver logado com a senha velha: se alguem a descobriu e por
     isso a pessoa trocou, a sessao dele nao pode continuar aberta. */
  patch.credencial_em = agora.toISOString();
  await db.update('usuarios', u.ID, patch);
  await db.update('codigos_senha', c.id, { usado: true });
  return { ok: true, aviso: avisos.length ? 'Senha do app salva. ' + avisos[0] : '' };
}

async function pedirSenha(p) {
  var ident = String(p.identificador || '').trim();
  if (!ident) return { ok: false, erro: 'Informe seu e-mail ou usuário.' };

  var d = await db.carregarTudo();
  var jaTem = (d.pedidosSenha || []).some(function (x) {
    return String(x.identificador).toLowerCase() === ident.toLowerCase();
  });
  if (!jaTem) {
    await db.insert('pedidos_senha', [{
      id: 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      identificador: ident.slice(0, 120)
    }]);
  }
  return { ok: true };
}

async function resolverPedidoSenha(p) {
  await db.update('pedidos_senha', String(p.id || ''), { atendido: true });
  return { ok: true };
}

/**
 * Troca da própria senha. Exige a senha atual; quem ainda não tem uma prova quem é pelo PIN.
 * Sem isso, qualquer um definiria a senha do administrador — e não há sessão no servidor
 * para impedir (ver CLAUDE.md).
 */
async function definirSenha(p) {
  var d = await db.carregarTudo();
  var u = L.acharPorIdentificador(d.usuarios, p.identificador || p.usuarioId);
  if (!u) return { ok: false, erro: 'Usuário ou senha incorretos.' };

  var autorizado = u.SenhaHash
    ? senha.conferir(p.senhaAtual, u.SenhaHash)
    : (String(u.PIN || '').trim() !== '' && String(u.PIN).trim() === String(p.pin || '').trim());
  if (!autorizado) {
    return { ok: false, erro: u.SenhaHash ? 'Senha atual incorreta.' : 'Senha do app de campo incorreta.' };
  }

  var hash;
  try { hash = senha.gerar(p.novaSenha); }
  catch (e) { return { ok: false, erro: e.message }; }

  // A pessoa escolheu a dela: a marca de provisoria cai.
  await db.update('usuarios', u.ID, { senha_hash: hash, senha_provisoria: false });
  return { ok: true };
}

/**
 * Troca do PIN do app de campo pela propria pessoa, provando o PIN atual.
 * E o par de `definirSenha`, que cuida da senha do painel.
 */
async function definirPin(p) {
  var d = await db.carregarTudo();
  var u = L.acharPorIdentificador(d.usuarios, p.identificador || p.usuarioId);
  // Mesma mensagem para usuario inexistente e senha errada: dizer qual dos dois
  // entregaria quem trabalha aqui para quem estivesse adivinhando.
  var ERRO = 'Nome ou senha incorretos.';
  if (!u) return { ok: false, erro: ERRO };

  var atual = String(u.PIN || '').trim();
  if (!atual || atual !== String(p.pinAtual || '').trim()) return { ok: false, erro: ERRO };

  var novo = String(p.novoPin || '').trim();
  if (!/^\d{6}$/.test(novo)) return { ok: false, erro: 'A senha tem 6 números.' };
  if (novo === atual) return { ok: false, erro: 'A senha nova tem de ser diferente da atual.' };

  await db.update('usuarios', u.ID, { pin: novo, pin_provisorio: false });
  return { ok: true };
}

async function corrigir(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  var barra = L.barraDeclaracao(mov, d.usuarios, p.usuarioId);
  if (barra) return barra;
  /* A MARCA DO CADASTRO antes da senha: sem ela, a senha nao abre. */
  var semMarca = L.barraAcao(d.usuarios, p.usuarioId, 'corrigir');
  if (semMarca) return semMarca;
  var foraDaqui = mov && L.barraUnidade(d, mov, p.usuarioId);
  if (foraDaqui) return foraDaqui;
  /* Um mapa por tipo de campo: a origem se lê na lista de locais, a caixa na de tipos.
     Com um mapa só, "origem: de L001 para L016" ia para o histórico como id cru. */
  /* A SENHA só é conferida quando faz falta — o `scrypt` custa uns 50ms, e cobrá-los de
     quem está dentro dos dez minutos seria pagar pelo caso que não acontece. */
  var agora = new Date();
  var livre = L.correcaoLivre(mov, p.usuarioId, agora);
  var mandou = p.senha !== undefined && p.senha !== null && String(p.senha) !== '';
  /* DUAS RESPOSTAS DIFERENTES, e juntas numa so' elas se confundiam. `senhaOk` quer
     dizer "pode corrigir" — e dentro dos dez minutos isso e' verdade SEM senha
     nenhuma. `conferida` quer dizer "alguem digitou a senha certa", que e' o que a
     troca de BASE exige mesmo dentro da janela livre. Com uma variavel so', mudar o
     livro de um lancamento recem-feito passaria sem senha. */
  var conferida = mandou && L.senhaDoUsuario(d.usuarios, p.usuarioId, p.senha, senha.conferir);
  var senhaOk = livre || conferida;

  var r = L.montarCorrecao(mov, p, agora, {
    usuarios: L.mapaNomes(d.usuarios || []),
    locais: L.mapaNomes(d.locais || []),
    tipos: L.mapaTipos(d.tipos || [])
  }, { senhaOk: senhaOk, senhaConferida: conferida, senhaErrada: mandou && !conferida,
       /* O CADASTRO de quem pediu, para a rota conferir a permissao de corrigir: a
          tela esconder o botao e' conveniencia, e um POST direto passa por cima. */
       quem: L.acharUsuario(d.usuarios, p.usuarioId) });
  if (!r.ok) return r;
  /* E o RESULTADO também: ninguém leva um lançamento para a conta de outra unidade. */
  var paraFora = L.barraUnidade(d, Object.assign({}, mov, r.patch), p.usuarioId);
  if (paraFora) return paraFora;
  var patch = db.MOV.para(r.patch);
  patch.historico = r.historico;
  await db.update('movimentos', mov.ID, patch);
  /* `consulta` viaja de volta para a tela dizer o que aconteceu de verdade: "Corrigido:
     quantidade" depois de uma gravação que não mudou nada seria a mesma mentira da
     etiqueta, dita em outro lugar. */
  return { ok: true, alterou: r.entradas, consulta: !!r.consulta };
}

/**
 * DESFAZER A ÚLTIMA CORREÇÃO.
 *
 * PELA MESMA PORTA DA CORREÇÃO, e com as mesmas trancas: a barreira da declaração, a
 * janela de conserto livre e, passada ela, a senha do escritório. Restaurar muda o dado
 * exatamente como corrigir muda — uma porta mais barata para o mesmo estrago seria a
 * porta que todo mundo passaria a usar.
 *
 * E ELE DEIXA RASTRO. O restauro entra no histórico como qualquer outra mudança: um
 * desfazer silencioso transformaria o histórico num lugar onde se apaga o que incomoda.
 */
async function restaurarCorrecao(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  var barra = L.barraDeclaracao(mov, d.usuarios, p.usuarioId);
  if (barra) return barra;
  /* A MARCA DO CADASTRO antes da senha: sem ela, a senha nao abre. */
  var semMarca = L.barraAcao(d.usuarios, p.usuarioId, 'restaurar');
  if (semMarca) return semMarca;
  var foraDaqui = mov && L.barraUnidade(d, mov, p.usuarioId);
  if (foraDaqui) return foraDaqui;

  var agora = new Date();
  var livre = L.correcaoLivre(mov, p.usuarioId, agora);
  var mandou = p.senha !== undefined && p.senha !== null && String(p.senha) !== '';
  var senhaOk = livre || (mandou && L.senhaDoUsuario(d.usuarios, p.usuarioId, p.senha, senha.conferir));

  var r = L.montarRestauro(mov, p, agora, {
    usuarios: L.mapaNomes(d.usuarios || []),
    locais: L.mapaNomes(d.locais || []),
    tipos: L.mapaTipos(d.tipos || [])
  }, { senhaOk: senhaOk, senhaErrada: mandou && !senhaOk,
       quem: L.acharUsuario(d.usuarios, p.usuarioId) });
  if (!r.ok) return r;
  var paraFora = L.barraUnidade(d, Object.assign({}, mov, r.patch), p.usuarioId);
  if (paraFora) return paraFora;
  var patch = db.MOV.para(r.patch);
  patch.historico = r.historico;
  await db.update('movimentos', mov.ID, patch);
  return { ok: true, alterou: r.entradas };
}

/**
 * A CORREÇÃO DA CARGA INTEIRA.
 *
 * O lançamento nasce de uma vez — quatro tipos de caixa num toque em Enviar — e vira
 * quatro linhas. Corrigi-las uma a uma é abrir quatro formulários, digitar o mesmo
 * motivo e a mesma senha quatro vezes, e basta desistir no terceiro para a carga ficar
 * metade corrigida.
 *
 * TUDO OU NADA. As correcões são TODAS montadas antes de qualquer gravação: se uma linha
 * for recusada — senha, declaração, linha na lixeira —, nada é gravado. Gravando o que
 * dá e avisando "3 de 4", a carga ficaria num estado que ninguém pediu e que só a
 * conferência do mês encontraria.
 *
 * A LINHA TEM DE PERTENCER AO REGISTRO. O pedido traz quantidade por id; um id de fora
 * seria uma correção em outra carga entrando de carona nesta, com o motivo desta.
 */
async function corrigirRegistro(p) {
  var d = await db.carregarTudo();
  var linhas = L.linhasDoRegistro(d.movimentos, p.registro);
  if (!linhas.length) {
    return { ok: false, erro: 'Não achei linhas ativas neste registro. ' +
      'Lançamento cancelado ou na lixeira não se corrige em bloco.' };
  }

  /* A DECLARAÇÃO É CONFERIDA LINHA A LINHA, e não uma vez pela primeira: uma carga pode
     ter linha comum e declaração, e a tranca vale para cada uma. */
  for (var b = 0; b < linhas.length; b++) {
    var barra = L.barraDeclaracao(linhas[b], d.usuarios, p.usuarioId) ||
                L.barraUnidade(d, linhas[b], p.usuarioId);
    if (barra) return barra;
  }
  /* A MARCA DO CADASTRO antes da senha: sem ela, a senha nao abre. */
  var semMarca = L.barraAcao(d.usuarios, p.usuarioId, 'corrigirCarga');
  if (semMarca) return semMarca;

  var porId = {};
  (Array.isArray(p.itens) ? p.itens : []).forEach(function (i) {
    porId[String(i.id)] = i;
  });
  var daCarga = {};
  linhas.forEach(function (m) { daCarga[String(m.ID)] = true; });
  var forasteiro = Object.keys(porId).filter(function (id) { return !daCarga[id]; })[0];
  if (forasteiro) {
    return { ok: false, erro: 'A linha ' + forasteiro + ' não é deste registro.' };
  }

  var agora = new Date();
  var mandou = p.senha !== undefined && p.senha !== null && String(p.senha) !== '';
  /* A SENHA É CONFERIDA UMA VEZ SÓ, e não por linha: o `scrypt` custa uns 50ms e a
     resposta seria a mesma quatro vezes. A JANELA LIVRE continua sendo por linha —
     `montarCorrecao` a decide —, porque é a linha que tem autor e hora. */
  var senhaOk = mandou && L.senhaDoUsuario(d.usuarios, p.usuarioId, p.senha, senha.conferir);
  var nomes = {
    usuarios: L.mapaNomes(d.usuarios || []),
    locais: L.mapaNomes(d.locais || []),
    tipos: L.mapaTipos(d.tipos || [])
  };

  /* O CADASTRO DE QUEM PEDIU, lido UMA vez: o laco roda por linha, e buscar o mesmo
     cadastro a cada volta seria a mesma resposta paga quatro vezes. */
  var quemPediu = L.acharUsuario(d.usuarios, p.usuarioId);
  var prontos = [], alterou = [], mexeu = 0;
  for (var k = 0; k < linhas.length; k++) {
    var mov = linhas[k];
    var meu = porId[String(mov.ID)] || {};
    /* OS COMPARTILHADOS VALEM PARA TODAS; a quantidade é de cada uma. Mandar a
       quantidade junto dos compartilhados poria o mesmo número nas quatro linhas — que
       é exatamente o erro que esta tela existe para evitar. */
    var pedido = {
      motivo: p.motivo, usuarioId: p.usuarioId,
      /* A BASE E' DA CARGA, e nao da linha: metade de um retorno na producao e metade
         no ensaio e' exatamente o estado que esta tela existe para nao produzir.
         SEM ESTA LINHA o seletor existiria na tela da carga e nao chegaria ao servidor —
         gravaria tudo menos a base, e diria que gravou. */
      base: p.base,
      DataRef: p.DataRef, OrigemID: p.OrigemID, DestinoID: p.DestinoID,
      Motorista: p.Motorista, MotoristaNome: p.MotoristaNome,
      Veiculo: p.Veiculo, Romaneio: p.Romaneio, Obs: p.Obs, UsuarioID: p.UsuarioID,
      Qtd: meu.Qtd, QtdConferida: meu.QtdConferida
    };
    var livre = L.correcaoLivre(mov, p.usuarioId, agora);
    var r = L.montarCorrecao(mov, pedido, agora, nomes,
      { senhaOk: livre || senhaOk, senhaConferida: senhaOk,
        senhaErrada: mandou && !senhaOk,
        /* A MESMA PERMISSAO DA LINHA UNICA. Esquecida aqui, quem nao pode corrigir uma
           linha corrigiria QUATRO de uma vez pela porta da carga — e a porta larga seria
           a que todo mundo passaria a usar. */
        quem: quemPediu, acao: 'corrigirCarga' });
    if (!r.ok) return r;
    var paraFora = L.barraUnidade(d, Object.assign({}, mov, r.patch), p.usuarioId);
    if (paraFora) return paraFora;
    prontos.push({ id: mov.ID, r: r });
    if (!r.consulta) mexeu++;
    r.entradas.forEach(function (e) {
      if (alterou.indexOf(e.campo) < 0) alterou.push(e.campo);
    });
  }

  for (var g = 0; g < prontos.length; g++) {
    var patch = db.MOV.para(prontos[g].r.patch);
    patch.historico = prontos[g].r.historico;
    await db.update('movimentos', prontos[g].id, patch);
  }
  return { ok: true, linhas: prontos.length, alterou: alterou, consulta: mexeu === 0 };
}

async function conferir(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  /* Rota antiga que mexe na quantidade: a mesma trava por unidade. */
  var foraDaqui = mov && L.barraUnidade(d, mov, p.usuarioId);
  if (foraDaqui) return foraDaqui;
  var r = L.montarConferencia(mov, p);
  if (!r.ok) return r;
  await db.update('movimentos', mov.ID, db.MOV.para(r.patch));
  return { ok: true, divergencia: r.divergencia, declarada: r.declarada, conferida: r.conferida };
}

/* O DOCUMENTO DE UM LANCAMENTO: o canhoto assinado e a foto da carga.
 *
 * O QUE ESTA ROTA PROTEGE, dito sem exagero: o arquivo mora num balde PUBLICO do
 * armazenamento. Quem tiver o endereco abre o arquivo, sem senha, para sempre. Esta
 * rota NAO TRANCA O ARQUIVO — ela tranca a ENTREGA do endereco.
 *
 * E ERA O ENDERECO QUE ESTAVA SOLTO: o Extrato imprimia `<a href>` na tabela, para todo
 * mundo que abrisse a tela e para qualquer um que salvasse o HTML. Agora a lista diz
 * apenas que HA um documento, e o endereco sai por aqui, uma vez, para quem digitou a
 * senha.
 *
 * DUAS GUARDAS, e nao uma: a senha das operacoes protegidas, e o MESMO recorte das
 * listagens. Sem o recorte, um id adivinhado entregaria o canhoto de uma unidade que
 * aquela pessoa nao pode nem ver na tabela.
 *
 * O ENDERECO, E NAO OS BYTES: devolver o arquivo faria esta rota carregar cada foto na
 * memoria do servidor para repassa-la, e o navegador ja sabe buscar um endereco. */
/* ================= O BACKUP (03/12/2026, a pedido) =================
 *
 * O plano gratuito do Supabase NAO tem backup automatico. Esta rota entrega as tabelas
 * cruas, como o banco as guarda, para a tela montar UM arquivo e baixar no computador.
 *
 * POR PAGINA, E NAO TUDO DE UMA VEZ: a resposta de uma funcao da Vercel tem teto de
 * ~4,5 MB, e `movimentos` passa disso em poucos meses. A tela pede tabela por tabela,
 * pagina por pagina, e junta.
 *
 * DUAS GUARDAS EM CADA PAGINA, e nao so' na primeira: a marca `backup` no cadastro e a
 * senha da operacao. Conferir so' na primeira deixaria as seguintes abertas para quem
 * soubesse montar o pedido — e este arquivo e' a empresa inteira.
 *
 * NAO CARREGA TUDO para conferir quem pede: le so' usuarios e config. O backup ja' e' a
 * maior leitura que o app faz; somar o `carregarTudo` a cada pagina dobraria a conta.
 *
 * FICA DE FORA `codigos_senha`: codigos de 30 minutos, que nao servem para nada depois. */
var TABELAS_BACKUP = [
  ['usuarios', 'id'], ['locais', 'id'], ['tipos_caixa', 'id'], ['motoristas', 'nome'],
  ['veiculos', 'placa'], ['fornecedores', 'nome'], ['locais_padrao', 'nome'],
  ['config', 'chave'], ['movimentos', 'id'], ['pedidos_senha', 'id'],
  ['falhas_gravacao', 'id'], ['migracoes', 'id']
];
async function backup(p) {
  var usuarios = (await db.selectAll('usuarios', 'id')).map(db.USUARIO.de);
  var config = {};
  (await db.selectAll('config', 'chave')).forEach(function (r) { config[r.chave] = r.valor; });
  var semMarca = L.barraAcao(usuarios, p.usuarioId || p.quem, 'backup');
  if (semMarca) return semMarca;
  if (!conferirSenhaDe('backup', p.senha, config)) {
    return { ok: false, erro: 'Senha incorreta.' };
  }
  if (!p.tabela) {
    return { ok: true, tabelas: TABELAS_BACKUP.map(function (t) { return t[0]; }),
             pagina: db.PAGINA };
  }
  var t = TABELAS_BACKUP.filter(function (x) { return x[0] === String(p.tabela); })[0];
  if (!t) return { ok: false, erro: 'Tabela fora do backup: ' + p.tabela };
  var de = Math.max(0, parseInt(p.de, 10) || 0);
  var linhas = await db.selectPagina(t[0], t[1], de);
  return { ok: true, tabela: t[0], de: de, linhas: linhas, fim: linhas.length < db.PAGINA };
}

async function documento(p) {
  var d = await db.carregarTudo();
  /* A MARCA DO CADASTRO antes da senha: sem ela, a senha nao abre. */
  var semMarca = L.barraAcao(d.usuarios, p.usuarioId || p.quem, 'documento');
  if (semMarca) return semMarca;
  if (!conferirSenhaDe('documento', p.senha, d.config)) {
    return { ok: false, erro: 'Senha incorreta.' };
  }
  /* O MESMO RECORTE DAS LISTAGENS, e nao uma busca solta em `d.movimentos`: quem so' ve'
     a propria unidade nao baixa o canhoto da unidade do vizinho por um id adivinhado. */
  /* O LIVRO VALE PARA O DOCUMENTO TAMBEM. Sem ele, um id adivinhado entregava o
     endereco do canhoto de uma carga de um livro que esta pessoa nem le' — e o arquivo
     mora num balde publico: entregue o endereco, ele abre sem senha para sempre. */
  /* O MESMO PAR DE NOMES, e aqui a falha era mais silenciosa ainda: `recorteLancamentos`
     falha FECHADA — sem saber quem pergunta, ela devolve a lista de NINGUEM. A rota
     respondia "lancamento nao encontrado" para um id que existe, e nada no sistema
     dizia que o problema era o nome do campo. */
  var quemDoc = p.usuarioId || p.quem;
  var visiveis = L.recorteBases(
    L.recorteLancamentos(d, d.usuarios, quemDoc),
    L.acharUsuario(d.usuarios, quemDoc)).movimentos;
  var mov = visiveis.filter(function (m) {
    return String(m.ID) === String(p.id || '');
  })[0];
  if (!mov) return { ok: false, erro: 'Lan\u00e7amento n\u00e3o encontrado.' };
  var qual = String(p.qual || 'foto') === 'assinatura' ? 'assinatura' : 'foto';
  var url = qual === 'assinatura' ? mov.AssinaturaURL : mov.FotoURL;
  if (!url) {
    return { ok: false, erro: 'Este lan\u00e7amento n\u00e3o tem ' +
             (qual === 'assinatura' ? 'canhoto' : 'foto') + '.' };
  }
  return { ok: true, url: url, qual: qual, id: mov.ID,
           registro: mov.Registro || '' };
}

/* A CONTAGEM DA CHEGADA, DA CARGA INTEIRA.
 *
 * UMA CHAMADA PARA A CARGA, e nao uma por linha: quem esta' na doca conta a viagem
 * inteira de uma vez, e quatro chamadas deixariam a carga meio contada se a terceira
 * falhasse — metade com o numero novo, metade com o velho.
 *
 * O MONTADOR RECUSA TUDO OU ACEITA TUDO, e so' depois disso alguma coisa e' gravada.
 * Montar e gravar no mesmo laco faria o erro da ultima linha chegar depois de as
 * primeiras ja terem ido para o banco. */
async function conferirChegada(p) {
  var d = await db.carregarTudo();
  /* AQUI A RECUSA E EXPLICITA, e nao uma lista vazia: esta rota REESCREVE o numero que
     vira estoque, e quem a chamou sem poder precisa saber que nao passou. Calada, a
     tela diria "conferida" sobre uma carga que ninguem mexeu. */
  /* `usuarioId` PRIMEIRO, e `quem` como segunda leitura. OS DOIS NOMES EXISTEM e cada
     um pertence a um lado: `Q.lendo` acrescenta `quem` nas leituras, e `Q.enviar` nao
     acrescenta nada — quem grava manda `usuarioId` escrito no proprio pedido.
     ESTA ROTA LIA SO `quem`, E NUNCA FUNCIONOU PARA NINGUEM. A tela mandava `usuarioId`,
     a rota procurava `quem`, `acharUsuario` devolvia nada, e a resposta era "seu perfil
     nao confere chegada de carga" — dita ao ADMINISTRADOR, que confere. O defeito ficou
     escondido porque a LISTA e' um GET e funcionava: a tela abria cheia, e so' quem
     clicasse em "Confirmar contagem" descobria. */
  var euConf = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  if (!L.podeConferirChegada(euConf)) {
    return { ok: false, erro: 'Seu perfil n\u00e3o confere chegada de carga. ' +
                              'Fale com o escrit\u00f3rio.' };
  }
  var contagens = Array.isArray(p.contagens) ? p.contagens : [];
  var movs = d.movimentos, novas = [];
  if (Array.isArray(p.porTipo)) {
    var t = L.contagemPorTipo(movs, p.ids, p.porTipo,
      { locais: d.locais, movimentosBase: await comMaiorId(movs) });
    if (!t.ok) return t;
    var tipos = d.tipos.map(function (x) { return String(x.ID); });
    if (t.novas.some(function (n) { return tipos.indexOf(n.TipoCaixaID) < 0; })) {
      return { ok: false, erro: 'Tipo de caixa desconhecido.' };
    }
    contagens = t.contagens; novas = t.novas; movs = movs.concat(novas);
  }
  if (!contagens.length) return { ok: false, erro: 'Informe o que foi contado.' };
  var r = L.montarConferenciaChegada(movs, contagens,
                                     Object.assign({}, p, { locais: d.locais }));
  if (!r.ok) return r;
  /* A linha do tipo que a filial não informou entra já conferida. */
  var porIdNova = {};
  novas.forEach(function (n) { porIdNova[n.ID] = n; });
  if (novas.length) {
    await db.insert('movimentos', r.patches.filter(function (x) { return porIdNova[x.id]; })
      .map(function (x) { return db.MOV.para(Object.assign({}, porIdNova[x.id], x.patch)); }));
  }
  for (var i = 0; i < r.patches.length; i++) {
    if (porIdNova[r.patches[i].id]) continue;
    await db.update('movimentos', r.patches[i].id, db.MOV.para(r.patches[i].patch));
  }
  /* A falta (ou sobra) do envio de filial vira linha própria: ver `L.montarFaltas`. Vem depois
     da contagem; se falhar, o erro volta e nada se esconde. */
  var f = L.montarFaltas(movs, r.patches, { locais: d.locais, obs: p.obs,
    usuarioId: euConf.ID, movimentosBase: (await comMaiorId(d.movimentos)).concat(novas) });
  if (f.novas.length) await db.insert('movimentos', f.novas.map(db.MOV.para));
  for (var k = 0; k < f.acertos.length; k++) {
    await db.update('movimentos', f.acertos[k].id, db.MOV.para(f.acertos[k].patch));
  }
  return { ok: true, declarado: r.declarado, conferido: r.conferido, falta: f.falta, sobra: f.sobra,
           divergencia: r.divergencia, linhas: r.patches.length, pendente: r.pendente };
}

/* O local das faltas é do sistema: não se cadastra, não se marca, não se escolhe. */
function semApurar(locais) {
  return (locais || []).filter(function (l) { return l.Tipo !== L.LOCAL_APURAR; });
}

async function comMaiorId(movs) {
  try {
    var maior = db.maiorId ? await db.maiorId('movimentos') : '';
    return maior ? movs.concat([{ ID: maior }]) : movs;
  } catch (e) { return movs; }
}

/* Encerra uma falta a apurar. Perda é marca do cadastro; achada e sobra também aceitam quem
   decide diferença pela Matriz. */
async function resolverFalta(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  var perde = L.podeAcao(eu, 'darPerda');
  if (p.desfecho === 'perda' ? !perde : !(perde || L.podeDecidirDiferenca(eu, d.locais))) {
    return { ok: false, semPermissao: true,
      erro: 'Você não tem permissão para encerrar esta falta. Quem libera é o administrador, no seu cadastro.' };
  }
  /* Quem contou não dá a própria falta por achada: seria esconder a apuração que abriu. */
  var alvo = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  if (!perde && alvo && String(alvo.ChegadaConferidaPor || '') === String(eu.ID)) {
    return { ok: false, erro: 'Quem contou a carga não encerra a própria falta. Outra pessoa da Matriz confirma.' };
  }
  var r = L.montarDesfecho(d.movimentos, { id: p.id, desfecho: p.desfecho, obs: p.obs,
    usuarioId: eu.ID, movimentosBase: await comMaiorId(d.movimentos) });
  if (!r.ok) return r;
  await db.insert('movimentos', [db.MOV.para(r.linha)]);
  await db.update('movimentos', String(p.id), db.MOV.para(r.patch));
  return { ok: true };
}

/* A Matriz aceita ou recusa a diferença de uma carga. Tudo ou nada, como na contagem. */
async function decidirDiferenca(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  if (!L.podeDecidirDiferenca(eu, d.locais)) {
    return { ok: false, erro: 'Só a Matriz decide diferença de contagem. Fale com o escritório.' };
  }
  var r = L.montarDecisaoDiferenca(d.movimentos, Array.isArray(p.ids) ? p.ids : [],
    { aceitar: p.aceitar, obs: p.obs, usuarioId: eu.ID,
      admin: String(eu.Perfil || '').trim().toUpperCase() === 'ADMIN' });
  if (!r.ok) return r;
  for (var i = 0; i < r.patches.length; i++) {
    await db.update('movimentos', r.patches[i].id, db.MOV.para(r.patches[i].patch));
  }
  return { ok: true, aceita: r.aceita, linhas: r.patches.length };
}

/* Apaga TODOS os lançamentos. Existe para zerar a base de testes antes de a operação
   começar de verdade.

   `esperado` é obrigatório e tem de bater com o que está no banco AGORA. Serve para duas
   coisas. A primeira é operacional: entre abrir a tela e confirmar, alguém no campo pode
   ter lançado — sem a conferência, esses lançamentos novos iriam junto sem ninguém ver.
   A segunda é que esta API não tem autorização nenhuma; exigir o número certo não é
   segurança, mas tira do caminho o POST às cegas, que é o engano mais provável. */
/**
 * A BASE DE VARIAS PESSOAS DE UMA VEZ.
 *
 * Quem vai cadastrar trinta pessoas para uma validacao precisa marcar as trinta — uma a
 * uma sao trinta formularios abertos e fechados, e basta esquecer de um para o
 * lancamento dele entrar no saldo real sem ninguem perceber.
 *
 * TODOS OS IDS TEM DE EXISTIR, e a funcao nao grava nada se um nao existir. Gravando o
 * que da e devolvendo "18 de 20", ninguem saberia QUAIS dois ficaram de fora — e a
 * resposta seria procurar um por um na tabela.
 */
/* A MARCA DE JA TER VISTO O TUTORIAL, e nada mais.
 *
 * Rota propria, e nao `salvarUsuario`: aquele grava o registro INTEIRO, e chamado daqui
 * apagaria tudo o que o tutorial nao conhece — perfil, abas, senha. E esta marca e a
 * unica coisa que a PROPRIA pessoa muda no cadastro dela; todo o resto e do escritorio.
 * Rota separada e o que mantem essa fronteira visivel. */
/**
 * A FOTO DE PERFIL, TROCADA PELA PRÓPRIA PESSOA.
 *
 * PORTA ESTREITA de propósito: `salvarUsuario` aceita o cadastro inteiro, e usá-la para
 * isto ensinaria a tela a mandar perfil, abas e permissões num pedido que só deveria
 * trocar um retrato. Aqui só a foto passa — e mesmo ela é conferida, porque quem manda
 * para esta rota não é só a nossa tela.
 */
async function minhaFoto(p) {
  var id = String(p.usuarioId || '');
  if (!id) return { ok: false, erro: 'Sem usuario.' };
  var d = await db.carregarTudo();
  var u = (d.usuarios || []).filter(function (x) { return String(x.ID) === id; })[0];
  if (!u) return { ok: false, erro: 'Cadastro nao encontrado.' };
  var r = L.fotoDePerfil(p.foto);
  if (!r.ok) return r;
  await db.update('usuarios', id, { foto: r.foto });
  return { ok: true, foto: r.foto };
}

async function viuTutorial(p) {
  var id = String(p.usuarioId || '');
  if (!id) return { ok: false, erro: 'Sem usuario.' };
  var d = await db.carregarTudo();
  var u = (d.usuarios || []).filter(function (x) { return String(x.ID) === id; })[0];
  if (!u) return { ok: false, erro: 'Cadastro nao encontrado.' };
  /* Ja marcado nao vai ao banco: a tela chama isto ao sair do tutorial, e sair dele de
     novo no mesmo dia nao precisa de uma escrita. */
  if (u.ViuTutorial === true) return { ok: true, jaEstava: true };
  /* O `patch` vai direto para o banco, entao usa o NOME DA COLUNA — que continua sendo
     `viu_boas_vindas`, de quando a marca era de outra tela. Um `viuTutorial` aqui seria
     uma coluna que nao existe, e o PATCH voltaria sem erro visivel, sem gravar nada. */
  await db.update('usuarios', id, { viu_boas_vindas: true });
  return { ok: true };
}

/* O ARRANJO DA TELA — ordem de colunas, filtros, cartoes e graficos — guardado na
   PESSOA, e nao no navegador. Guardado so' no navegador, o que o admin arrumava no
   computador nao chegava ao celular dele. A largura NAO vem: ela depende do tamanho da
   tela, e a do computador espremeria o celular.
   Recebe varias chaves de uma vez (`valores`), porque a primeira visita depois do
   deploy sobe tudo o que o navegador ja' tinha num pedido so'. `null` apaga a chave. */
/* ================= TODA LISTA COM TETO DIZ O TOTAL =================
 * O mesmo defeito de 06/11 em Movimentos Gerais morava em mais tres telas: a lista vinha
 * cortada no servidor (2.000, 2.000, 300) e a tela nao tinha como saber que havia mais.
 * Agora a lista e' montada inteira, cortada AQUI, e a resposta leva `total`. */
function semLimite(p) {
  var c = {};
  Object.keys(p || {}).forEach(function (k) { c[k] = p[k]; });
  c.limit = 1e9;
  return c;
}
function comTeto(lista, p, padrao) {
  var lim = Number((p && p.limit) || padrao);
  return { ok: true, movimentos: lista.slice(0, lim), total: lista.length };
}

/* O admin marca a falha como resolvida — o lancamento foi refeito, ou era teste. Nao
   apaga: a falha continua na tabela, so' sai da faixa. */
async function resolverFalha(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  if (!eu || !L.ehAdministrador(eu)) return { ok: false, erro: 'Só o administrador resolve falhas.' };
  var id = String(p.id || '');
  if (!id) return { ok: false, erro: 'Qual falha?' };
  await db.update('falhas_gravacao', id, { resolvido: true, resolvido_por: String(eu.ID),
                                           resolvido_em: new Date().toISOString() });
  return { ok: true };
}

/* O TESTE DO ALERTA: manda um e-mail de verdade, sem gravar nada e sem passar pelo
   freio de um por minuto — e devolve o motivo cru quando nao sai, porque o motivo
   ("sem RESEND_API_KEY", "Resend 403: ...") e' o que diz o que falta configurar. */
/* A CHAVE DE ACESSO PELO WHATSAPP (28/11/2026, a pedido).
 * Este app nao manda e-mail, e o e-mail nao e' obrigatorio no cadastro: o caminho de
 * quem perdeu a senha era o admin escrever uma nova a mao. Agora o servidor SORTEIA uma
 * senha de 6 numeros e a grava como PROVISORIA — pelo mesmo `salvarUsuario` do
 * formulario, para valerem as mesmas regras (marca provisoria, carimbo que derruba a
 * sessao aberta, tutorial de volta). A tela monta a mensagem e abre o WhatsApp do
 * admin; quem envia e' ele, do celular dele, sem API paga.
 * E' A SENHA DO APP DE CAMPO, e so' ela: a do painel continua no formulario. Trocar as
 * duas com a mesma chave obrigaria a pessoa a passar por duas trocas no primeiro acesso.
 * Nao abre buraco novo: `salvarUsuario` ja' aceita PIN de qualquer origem (a API nao tem
 * autorizacao — ver CLAUDE.md). */
async function chaveAcesso(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  if (!eu || !L.ehAdministrador(eu)) return { ok: false, erro: 'Só o administrador gera a chave de acesso.' };
  var alvo = d.usuarios.filter(function (u) { return String(u.ID) === String(p.id || ''); })[0];
  if (!alvo) return { ok: false, erro: 'Usuário não encontrado.' };
  if (!L.ativo(alvo.Ativo)) return { ok: false, erro: alvo.Nome + ' está desativado. Reative antes de mandar a chave.' };
  if (!String(alvo.Usuario || '').trim()) {
    return { ok: false, erro: alvo.Nome + ' não tem usuário cadastrado — sem ele a chave não serve para entrar.' };
  }
  var chave = String(require('crypto').randomInt(0, 1000000));
  while (chave.length < 6) chave = '0' + chave;
  var r = await salvarUsuario({ registro: { ID: alvo.ID, PIN: chave } });
  if (!r || r.ok === false) return r || { ok: false, erro: 'Não consegui gravar a chave.' };
  return { ok: true, chave: chave, nome: alvo.Nome || '', usuario: alvo.Usuario || '',
           telefone: alvo.Telefone || '' };
}

/* "ENVIAR E-MAIL AGORA" da janela de acesso (29/11/2026, no molde do Manual Digital).
 * So' o ADMIN, e so' para alguem do cadastro: a rota nao e' um carteiro generico — sem
 * o `id` de um usuario de verdade ela recusa. O texto e' o que o admin editou na tela,
 * escapado e com as quebras de linha preservadas. */
var ultimoAcessoEmail = 0;
async function enviarAcessoEmail(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  if (!eu || !L.ehAdministrador(eu)) return { ok: false, erro: 'Só o administrador envia o acesso.' };
  var alvo = d.usuarios.filter(function (u) { return String(u.ID) === String(p.id || ''); })[0];
  if (!alvo) return { ok: false, erro: 'Usuário não encontrado.' };
  var para = String(p.para || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(para)) return { ok: false, erro: 'E-mail inválido.' };
  if (Date.now() - ultimoAcessoEmail < 5000) return { ok: false, erro: 'Espere alguns segundos e tente de novo.' };
  ultimoAcessoEmail = Date.now();
  var texto = String(p.texto || '').slice(0, 4000);
  var assunto = String(p.assunto || 'Seu acesso ao Controle de Caixas — Qdelícia Frutas').slice(0, 200);
  var html = '<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#16171A;white-space:pre-line">' +
    texto.replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }) + '</div>';
  var r = await alerta.enviarEmail(assunto, html, para);
  if (!r.enviado) return { ok: false, erro: 'O e-mail não saiu: ' + r.motivo };
  return { ok: true, aviso: 'E-mail enviado para ' + para + '.' };
}

async function testarAlerta(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId || p.quem);
  if (!eu || !L.ehAdministrador(eu)) return { ok: false, erro: 'Só o administrador testa o alerta.' };
  var r = await alerta.enviarEmail('Teste do alerta — Controle de Caixas',
    '<div style="font-family:Arial,sans-serif;font-size:14px">' +
    '<h2 style="margin:0 0 8px">O alerta está funcionando</h2>' +
    '<p>Este é um teste pedido no painel. Quando o banco recusar um lançamento, ' +
    'chega um e-mail parecido com este, com o que a pessoa tentou lançar.</p></div>');
  return { ok: true, enviado: !!r.enviado, motivo: r.motivo || '' };
}

async function salvarArranjo(p) {
  var id = String(p.usuarioId || '');
  if (!id) return { ok: false, erro: 'Sem usuario.' };
  var d = await db.carregarTudo();
  var u = (d.usuarios || []).filter(function (x) { return String(x.ID) === id; })[0];
  if (!u) return { ok: false, erro: 'Cadastro nao encontrado.' };
  var r = L.juntarArranjo(L.preferenciasDe(u), p.valores);
  if (!r.ok) return r;
  await db.update('usuarios', id, { preferencias: r.preferencias });
  return { ok: true, preferencias: r.preferencias };
}

async function baseUsuarios(p) {
  var ids = Array.isArray(p.ids) ? p.ids.map(String) : [];
  if (!ids.length) return { ok: false, erro: 'Nenhum usuário selecionado.' };
  /* Teto alto, mas teto: esta funcao faz uma ida ao banco por pessoa, e o tempo de uma
     chamada sem servidor e contado. Com uma lista absurda, e melhor recusar do que
     estourar no meio e deixar metade marcada. */
  if (ids.length > 300) {
    return { ok: false, erro: 'São ' + ids.length + ' de uma vez. Faça em partes de 300.' };
  }
  /* A VIRADA EM BLOCO PASSA A FALAR EM LIVRO, e nao em tres booleanos soltos: `base`
     diz qual dos quatro, e a rota poe a pessoa NELE, tirando-a dos outros. E o gesto do
     dia da virada — a equipe inteira sai do ensaio junto —, e com quatro livros um botao
     por livro e o unico jeito que nao vira combinatoria.
     O FORMATO ANTIGO CONTINUA ENTENDIDO: quem chama com `teste`/`producao`, que e o que
     as telas mandavam ate ontem, continua sendo lido do mesmo jeito. */
  var teste = p.teste === true || String(p.teste) === 'true';
  var producao = p.producao === undefined
    ? !teste
    : (p.producao === true || String(p.producao) === 'true');
  var declaracao = p.declaracao === true || String(p.declaracao) === 'true';
  var testeDecl = false;
  var pedida = String(p.base || '').trim();
  if (pedida) {
    if (!L.BASES.some(function (b) { return b.id === pedida; })) {
      return { ok: false, erro: 'Base desconhecida: ' + pedida };
    }
    producao = pedida === 'reais';
    teste = pedida === 'teste';
    declaracao = pedida === 'declaracao';
    testeDecl = pedida === 'testeDecl';
  }
  if (!teste && !producao && !declaracao && !testeDecl) {
    return { ok: false, erro: 'Escolha ao menos uma base para o lote.' };
  }


  var d = await db.carregarTudo();
  var porId = {};
  (d.usuarios || []).forEach(function (u) { porId[String(u.ID)] = u; });
  var faltam = ids.filter(function (id) { return !porId[id]; });
  if (faltam.length) {
    return { ok: false, erro: faltam.length + ' cadastro(s) não existem mais. ' +
                              'Atualize a tela. Nada foi mudado.' };
  }

  /* SO GRAVA QUEM MUDA. Regravar quem ja estava na base escolhida seria uma ida ao banco
     por nada, e o numero devolvido diria "25 alterados" quando um so mudou. */
  var mexer = ids.filter(function (id) {
    return (porId[id].Teste === true) !== teste ||
           (porId[id].BaseProducao === true) !== producao ||
           (porId[id].BaseDeclaracao === true) !== declaracao ||
           (porId[id].BaseTesteDeclaracao === true) !== testeDecl;
  });
  for (var i = 0; i < mexer.length; i++) {
    await db.update('usuarios', mexer[i],
      { teste: teste, base_producao: producao, base_declaracao: declaracao,
        base_teste_declaracao: testeDecl });
  }
  return { ok: true, mudados: mexer.length, jaEstavam: ids.length - mexer.length,
           base: pedida || (teste && producao ? 'as duas'
                          : (declaracao ? 'declaracao' : (teste ? 'teste' : 'producao'))) };
}

async function limparMovimentos(p) {
  var d = await db.carregarTudo();
  /* CONTAR E APAGAR PELA MESMA PORTA, e esta e' a licao do defeito de hoje: a tela
     contava por `movimentos` e apagava por aqui, e as duas contas divergiram em 306
     linhas sem ninguem notar. Dois caminhos para a mesma pergunta divergem; um so', nao.
     CONTAR NAO PEDE SENHA, porque nao muda nada e nao revela linha nenhuma — devolve um
     NUMERO, ja' recortado pelo que esta pessoa pode ver. */
  var contando = p.contar === true || String(p.contar) === 'true';
  /* A MARCA DO CADASTRO, so' para APAGAR. Contar continua livre pelo mesmo motivo de
     nao pedir senha: nao muda nada e devolve um numero ja' recortado pelo que a pessoa
     ve' — e o botao nem aparece para quem nao tem a marca. */
  if (!contando) {
    var semMarca = L.barraAcao(d.usuarios, p.usuarioId, 'apagarFiltro');
    if (semMarca) return semMarca;
  }
  /* A SENHA VEM ANTES DA CONTA, e nao depois: este botao leva centenas de linhas de uma
     vez, e conferir o numero esperado de um recorte que a pessoa nao pode apagar e'
     trabalho a toa. O `esperado` continua, e ele responde outra pergunta — se a lista
     mudou entre abrir a tela e confirmar. */
  if (!contando && !conferirSenhaDe('apagarFiltro', p.senha, d.config)) {
    return { ok: false, erro: 'Senha incorreta.', senhaErrada: true };
  }

  /* Os ids saem da MESMA função que monta a lista da tela. Reescrever o filtro aqui era o
     caminho curto para apagar coisa diferente da que a pessoa viu — bastava um critério
     interpretado de outro jeito nos dois lugares. O limite alto porque aqui não se pagina:
     o que casa com o filtro tem de sair inteiro. */
  /* Todo filtro que a lista entende tem de vir para ca. Um campo esquecido aqui nao da
     erro: a tela mostra cinco linhas, o servidor acha quinhentas, e a unica defesa que
     sobra e a conferencia do numero. Ha teste que compara as duas listas. */
  var filtro = {
    local: p.local, origem: p.origem, destino: p.destino,
    tipo: p.tipo, fluxo: p.fluxo, caixa: p.caixa, usuario: p.usuario, teste: p.teste,
    situacao: p.situacao, motorista: p.motorista, trecho: p.trecho,
    /* O REGISTRO VIAJA JUNTO, e ele e' justamente o motivo de este filtro existir: o
       pedido foi "quando precisar excluir, excluir todo o registro". Esquecido aqui, a
       tela mostraria as tres linhas de uma carga e o apagar levaria as quinhentas do
       periodo — o recorte maior do que o que esta a vista. */
    registro: p.registro,
    /* O RECORTE DE CANCELADOS VIAJA JUNTO, como todos os outros: a tela pode estar
       mostrando SO' os cancelados, e sem este campo o apagar leria a lista sem eles —
       apagando um conjunto diferente do que esta a vista, que e' o pior desfecho
       possivel para um botao com este nome. */
    cancelados: p.cancelados,
    de: p.de, ate: p.ate,
    /* Os meses escolhidos viajam junto, pela mesma razao dos outros: sem eles o apagar
       levaria tambem os meses do meio que a tela nao mostra. */
    meses: p.meses, limit: 100000
  };
  /* AQUI SO' OS IDS INTERESSAM, mas os cadastros vao junto do mesmo jeito: uma
     chamada que passa menos que as outras e' a que diverge no dia em que alguem
     acrescentar algo ao que a lista devolve. */
  /* E A BASE E A MESMA DA TELA, e nao `d.movimentos` cru. Era aqui o buraco: o filtro
     vinha copiado campo a campo com cuidado, e os quatro RECORTES nao vinham nenhum —
     a conta do servidor incluia declaracao, outra unidade e outra base. O botao se
     chama "apagar o que esta no filtro", e o filtro mora numa tela que ja' recortou.
     QUEM PEDE VEM POR `usuarioId`, que e' o que esta tela manda; `quem` fica como
     segunda leitura porque e' o nome que as rotas de leitura usam, e uma chamada que
     mandasse so' esse nome cairia no recorte de "ninguem" e apagaria nada. */
  var quemPede = p.usuarioId || p.quem;
  var comDecl = p.comDeclaracao === true || String(p.comDeclaracao) === 'true';
  var base = baseDeMovimentos(d, quemPede, { comDeclaracao: comDecl });
  var ids = L.listaMovimentos(base.movimentos, d.locais, d.tipos, d.usuarios, filtro,
                              { motoristas: d.motoristas, fornecedores: d.fornecedores })
    .map(function (m) { return m.id; });

  /* A filial não apaga em lote o que não é da unidade dela (ver `L.barraUnidade`). */
  if (!contando) {
    var noFiltro = {};
    ids.forEach(function (id) { noFiltro[String(id)] = true; });
    var alheio = d.movimentos.filter(function (m) { return noFiltro[String(m.ID)]; })
      .map(function (m) { return L.barraUnidade(d, m, quemPede); }).filter(Boolean)[0];
    if (alheio) return alheio;
  }

  /* A CONTA SAI AQUI, do mesmo `ids` que seria apagado logo abaixo. Contada antes do
     filtro ou por outra funcao, ela voltaria a ser uma segunda resposta para a mesma
     pergunta — que e' o defeito que esta rota acabou de ter.
     E ELA DIZ SE A DECLARACAO ENTROU, porque o pedido pode ter sido recusado pela
     permissao sem nenhum erro: respondida so' com o numero, a tela ofereceria a caixa
     marcada e apagaria sem as declaracoes, calada. */
  if (contando) {
    /* E QUANTAS DECLARACOES O FILTRO ALCANCA, para a tela poder DIZER que elas existem.
     *
     * O ESCRITORIO APAGOU TUDO TRES VEZES e as mesmas duas linhas continuaram na tela.
     * O caminho existia — uma caixa "incluir as declaracoes" —, mas ela mora dentro da
     * gaveta de filtros, fechada, ao lado do botao. Um caminho que a pessoa nao acha e'
     * um caminho que nao existe, e a tela respondia "nenhum lancamento casa com este
     * filtro" enquanto duas linhas casavam.
     *
     * A CONTA E A DIFERENCA ENTRE AS DUAS BASES, e nao uma peneira por marca: entre
     * incluir e nao incluir a declaracao, a unica coisa que muda e' a declaracao. Uma
     * segunda maneira de responder "isto e' declaracao?" divergiria da primeira no dia
     * em que uma das duas mudasse.
     *
     * E SO PARA QUEM PODE VE-LAS: o numero de declaracoes de um periodo ja' e' parte do
     * que a contagem cega esconde. Quem nao as ve' recebe zero, e a tela nao diz nada.
     * ESTE `podeVer` TAMBEM E REDUNDANTE — medido, nao deduzido: para quem nao tem o
     * direito, `recorteDeclaracao` ja' zerou as declaracoes nas DUAS bases, e a
     * diferenca sai zero sozinha. E' a terceira tranca na mesma porta, e fica pela
     * mesma razao das outras duas: ela e' a linha que diz, aqui, que este numero nao
     * sai para qualquer um. A contagem cega e' barata de guardar e cara de perder. */
    /* O CAMPO RESPONDE "QUANTAS FICAM DE FORA", e o nome diz isso. Nomeado so'
       `declaracoes`, ele era a DIFERENCA entre as duas bases — e a diferenca e' a mesma
       nos dois sentidos: com a caixa marcada ele continuava dizendo 1, e a confirmacao
       mandaria somar duas vezes a mesma declaracao. Pedidas, nenhuma fica de fora, e a
       resposta e' zero. */
    var podeVer = L.veDeclaracao(L.acharUsuario(d.usuarios, quemPede));
    var deFora = 0;
    if (podeVer && !comDecl) {
      var comTudo = baseDeMovimentos(d, quemPede, { comDeclaracao: true });
      deFora = L.listaMovimentos(comTudo.movimentos, d.locais, d.tipos, d.usuarios,
                                 filtro, { motoristas: d.motoristas,
                                           fornecedores: d.fornecedores }).length -
               ids.length;
    }
    return { ok: true, quantos: ids.length, declaracoesDeFora: deFora,
             comDeclaracao: comDecl && podeVer };
  }

  if (!ids.length) return { ok: false, erro: 'Nenhum lançamento casa com este filtro.' };

  var esperado = Number(p.esperado);
  if (!(esperado > 0) || esperado !== ids.length) {
    return {
      ok: false,
      erro: 'A lista mudou desde que a tela abriu: agora são ' + ids.length +
            ' lançamentos. Atualize e confirme de novo.'
    };
  }

  /* VAI PARA A LIXEIRA, e não some. Este botão leva centenas de lançamentos de uma vez, e
     era o que menos podia ser definitivo: errar o filtro aqui custava um dia inteiro de
     galpão, sem nada a fazer depois.

     Em bloco e com a MESMA marca para todos — não a entrada de histórico que a exclusão
     de uma linha escreve. Ela é por linha, e escrevê-la aqui seria ou centenas de idas ao
     banco numa função com tempo contado, ou o mesmo histórico copiado por cima de todos,
     apagando o que cada lançamento já tinha. Quem apagou e quando ficam nas duas colunas
     da lixeira, que é onde essa pergunta é feita. */
  var marca = db.MOV.para({ ExcluidoEm: new Date(), ExcluidoPor: String(p.usuarioId || '') });
  for (var i = 0; i < ids.length; i += 100) {
    await db.atualizarVarios('movimentos', ids.slice(i, i + 100), marca);
  }
  return { ok: true, apagados: ids.length };
}

/* MANDA PARA A LIXEIRA. Antes esta função apagava a linha, e o aviso da tela dizia a
   verdade: não tinha volta. Tinha volta nenhuma também para quem escrevia o nome certo
   da caixa por engano, que é justamente o engano que a confirmação escrita não pega.

   Diferente de `cancelar`, que deixa o lançamento à vista com o motivo: o cancelado
   continua na lista e no CSV, dizendo que existiu e não vale. O excluído sai de vista —
   mas sai do banco nunca, e por isso `restaurarMovimento` consegue trazê-lo de volta. */
async function excluirMovimento(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  /* A BARREIRA DA DECLARACAO VEM PRIMEIRO, e a senha depois. Sao perguntas diferentes:
     a barreira diz QUEM PODE encostar numa declaracao, e a senha so' CONFIRMA o gesto de
     quem pode. Invertidas, alguem sem direito nenhum receberia "Senha incorreta" — uma
     resposta que convida a procurar a senha, em vez de dizer que aquela porta nao e'
     dele. */
  var barra = L.barraDeclaracao(mov, d.usuarios, p.usuarioId);
  if (barra) return barra;
  /* A MARCA DO CADASTRO antes da senha: sem ela, a senha nao abre. */
  var semMarca = L.barraAcao(d.usuarios, p.usuarioId, 'excluir');
  if (semMarca) return semMarca;
  var barraU = L.barraUnidade(d, mov, p.usuarioId);
  if (barraU) return barraU;
  /* ATE AQUI NAO PEDIA SENHA NENHUMA. Ele manda para a LIXEIRA, e foi por isso que
     nasceu aberto: nada se perde, e restaurar e' uma porta ao lado. Mas o escritorio
     pediu as senhas separadas, e uma linha que some da tabela some do olho de quem
     confere — a volta existe, e ninguem a procura se nao souber que a linha saiu. */
  if (!conferirSenhaDe('excluir', p.senha, d.config)) {
    return { ok: false, erro: 'Senha incorreta.', senhaErrada: true };
  }
  var r = L.montarExclusao(mov, p, new Date());
  if (!r.ok) return r;
  var patch = db.MOV.para(r.patch);
  patch.historico = r.historico;
  await db.update('movimentos', mov.ID, patch);
  return { ok: true, excluido: true };
}

/* TRAZ DE VOLTA. O lançamento volta exatamente como estava: nada do que ele tinha foi
   perdido, porque nada foi apagado — só a marca da lixeira some. */
async function restaurarMovimento(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  var barra = L.barraDeclaracao(mov, d.usuarios, p.usuarioId);
  if (barra) return barra;
  /* TIRAR DA LIXEIRA E' A VOLTA DO EXCLUIR, e anda com a mesma marca: quem nao manda
     para a lixeira tambem nao tira de la' — senao devolveria ao saldo o que o admin
     decidiu tirar. */
  var semMarca = L.barraAcao(d.usuarios, p.usuarioId, 'excluir');
  if (semMarca) return semMarca;
  var barraU = L.barraUnidade(d, mov, p.usuarioId);
  if (barraU) return barraU;
  var r = L.montarRestauracao(mov, p, new Date());
  if (!r.ok) return r;
  var patch = db.MOV.para(r.patch);
  patch.historico = r.historico;
  await db.update('movimentos', mov.ID, patch);
  return { ok: true, restaurado: true };
}

/**
 * DESFAZER UM CANCELAMENTO — a porta de volta que faltava.
 *
 * Cancelar nunca apagou nada: a quantidade continua inteira na linha, só marcada como
 * fora do saldo. Sem esta rota, um toque errado tirava a carga da conta para sempre,
 * com o número à vista e inalcançável.
 */
async function descancelar(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  var barra = L.barraDeclaracao(mov, d.usuarios, p.usuarioId);
  if (barra) return barra;
  /* E SO' QUEM O ADMIN LIBEROU (o Admin sempre), lido do cadastro. A declaracao vem
     antes porque a recusa dela e' a mais especifica; as duas valem juntas. */
  var barraC = L.barraCancelamento(d.usuarios, p.usuarioId);
  if (barraC) return barraC;
  var barraU = L.barraUnidade(d, mov, p.usuarioId);
  if (barraU) return barraU;
  var r = L.montarDescancelamento(mov, p, new Date());
  if (!r.ok) return r;
  var patch = db.MOV.para(r.patch);
  patch.historico = r.historico;
  await db.update('movimentos', mov.ID, patch);
  return { ok: true, descancelado: true };
}

function suspeitosDe(d, eu) {
  var admin = String((eu || {}).Perfil || '').trim().toUpperCase() === 'ADMIN';
  var casas = (admin ? [] : (eu.Unidades || [])).map(String);
  return L.suspeitosDuplicidade(Object.assign({}, d, { movimentos: L.recorteBases(d, eu).movimentos }), d.config)
    .filter(function (x) {
      return !casas.length || casas.indexOf(x.a.origemId) >= 0 || casas.indexOf(x.a.destinoId) >= 0;
    });
}

/* "Não é duplicado": fica gravado quem liberou e quando. Quem lançou não libera o próprio. */
async function liberarDuplicado(p) {
  var d = await db.carregarTudo();
  var eu = L.acharUsuario(d.usuarios, p.usuarioId);
  if (!L.podeRevisarDuplicados(eu)) return { ok: false, erro: 'Seu cadastro não revisa duplicados.' };
  var par = suspeitosDe(d, eu).filter(function (x) { return x.chave === String(p.chave || ''); })[0];
  if (!par) return { ok: false, erro: 'Este aviso já não existe. Atualize a tela.' };
  var admin = String(eu.Perfil || '').trim().toUpperCase() === 'ADMIN';
  if (!admin && (par.a.quemId === String(eu.ID) || par.b.quemId === String(eu.ID))) {
    return { ok: false, erro: 'Você lançou um dos dois. Peça a outra pessoa para liberar.' };
  }
  await db.salvarConfig(par.chave, JSON.stringify({ por: String(eu.ID), em: new Date().toISOString() }));
  return { ok: true };
}

async function cancelar(p) {
  var d = await db.carregarTudo();
  var mov = d.movimentos.filter(function (m) { return String(m.ID) === String(p.id || ''); })[0];
  var barra = L.barraDeclaracao(mov, d.usuarios, p.usuarioId);
  if (barra) return barra;
  /* E SO' QUEM O ADMIN LIBEROU (o Admin sempre), lido do cadastro. A declaracao vem
     antes porque a recusa dela e' a mais especifica; as duas valem juntas. */
  var barraC = L.barraCancelamento(d.usuarios, p.usuarioId);
  if (barraC) return barraC;
  var barraU = L.barraUnidade(d, mov, p.usuarioId);
  if (barraU) return barraU;
  var r = L.montarCancelamento(mov, p, new Date());
  if (!r.ok) return r;
  var patch = db.MOV.para(r.patch);
  patch.historico = r.historico;
  await db.update('movimentos', mov.ID, patch);
  return { ok: true };
}

/* A carga inteira (28/12/2026, a pedido): confere TODAS as linhas antes de gravar a primeira. */
async function cancelarRegistro(p) {
  var d = await db.carregarTudo();
  var linhas = L.linhasDoRegistro(d.movimentos, p.registro);
  if (!linhas.length) return { ok: false, erro: 'Não há nada para cancelar neste registro.' };
  var barraC = L.barraCancelamento(d.usuarios, p.usuarioId);
  if (barraC) return barraC;
  var prontas = [];
  for (var i = 0; i < linhas.length; i++) {
    var barra = L.barraDeclaracao(linhas[i], d.usuarios, p.usuarioId) ||
                L.barraUnidade(d, linhas[i], p.usuarioId);
    if (barra) return barra;
    var r = L.montarCancelamento(linhas[i], p, new Date());
    if (!r.ok) return r;
    prontas.push({ id: linhas[i].ID, r: r });
  }
  for (var j = 0; j < prontas.length; j++) {
    var patch = db.MOV.para(prontas[j].r.patch);
    patch.historico = prontas[j].r.historico;
    await db.update('movimentos', prontas[j].id, patch);
  }
  return { ok: true, canceladas: prontas.length };
}

/** A senha chega em texto do formulário e só existe em memória: o que vai ao banco é o hash. */
async function salvarUsuario(p) {
  var dados = p.registro;
  if (typeof dados === 'string') { try { dados = JSON.parse(dados); } catch (e) { dados = null; } }
  if (!dados) return { ok: false, erro: 'Nada para salvar.' };

  // As marcas de provisorio nunca vem do navegador: quem as levanta e este codigo,
  // quando o proprio admin define a credencial.
  delete dados.PinProvisorio;
  delete dados.SenhaProvisoria;
  /* O ARRANJO DA TELA tambem nao vem por aqui: ele tem rota propria, `salvarArranjo`.
     O formulario de usuario carrega o registro de quando foi aberto, e salvar dali
     gravaria por cima a ordem que a pessoa arrastou enquanto ele estava aberto. */
  delete dados.Preferencias;

  // A senha do app de campo tem 6 numeros exatos. A regra fica aqui porque a API
  // aceita `salvarUsuario` de qualquer origem: validar so na tela seria enfeite.
  // Vale para DEFINIR — nunca para entrar. Quem ja tem senha de 4 digitos continua
  // entrando com ela; barrar no login trancaria a equipe inteira para fora do
  // galpao de uma vez.
  if (dados.PIN !== undefined && String(dados.PIN).trim() !== '') {
    var pinNovo = String(dados.PIN).trim();
    if (!/^\d{6}$/.test(pinNovo)) {
      return { ok: false, erro: 'A senha do app de campo tem 6 números.' };
    }
    dados.PIN = pinNovo;
    // Senha que o admin escolheu e provisoria por definicao: serve para o primeiro
    // acesso, e a pessoa troca por uma dela ao entrar.
    dados.PinProvisorio = true;
    dados.CredencialEm = new Date().toISOString();
  }

  delete dados.SenhaHash;                       // nunca aceite hash vindo do navegador
  var nova = String(dados.Senha || '').trim();
  delete dados.Senha;
  if (nova) {
    try { dados.SenhaHash = senha.gerar(nova); }
    catch (e) { return { ok: false, erro: e.message }; }
    dados.SenhaProvisoria = true;               // mesma razao do PIN acima
    /* E O CARIMBO, que e' o que tira a pessoa de dentro. Ele mora nos DOIS caminhos —
       PIN e senha — porque redefinir qualquer um dos dois e' o mesmo gesto: o escritorio
       cortando o acesso de alguem que ainda esta' com a sessao aberta.
       SO' AQUI, e nao em `definirSenha`: la' quem troca e' a propria pessoa, e expulsa-la
       da sessao que ela acabou de usar para trocar seria castigar o gesto certo. */
    dados.CredencialEm = new Date().toISOString();
  }

  /* SENHA RESETADA, TUTORIAL DE VOLTA.
   *
   * Quem tem a credencial redefinida por OUTRA pessoa quase nunca e' quem estava usando
   * o sistema ontem: e' gente nova, ou gente que voltou depois de um tempo, ou alguem
   * que perdeu o acesso e esta recomecando. Nos tres casos o caminho do primeiro acesso
   * e o que faz falta, e ele ja existe — so' nao disparava, porque a marca de "ja viu"
   * fica para sempre.
   *
   * A MARCA DO RESET E' A PROVISORIEDADE, e nao o ato de gravar: `PinProvisorio` e
   * `SenhaProvisoria` sao postos logo acima, e so' quando a credencial vem DE FORA. Quem
   * troca a propria senha por uma dela nao esta recomecando nada, e mandar essa pessoa
   * ao tutorial seria castigar quem fez o certo.
   *
   * `ViuTutorial` e nao `viu_tutorial`: a coluna se chama `viu_boas_vindas`, de quando a
   * marca era de outra tela, e a traducao mora no mapeador. Escrito aqui com o nome da
   * coluna errado, o PATCH voltaria sem erro visivel e sem gravar nada. */
  if (dados.PinProvisorio === true || dados.SenhaProvisoria === true) {
    dados.ViuTutorial = false;
  }

  /* NINGUEM FICA SEM BASE NENHUMA. Desmarcadas as duas, a pessoa continuaria
     lancando — e o lancamento cairia na producao, que e o que o codigo faz quando nao
     ha piso de ensaio. Ou seja: desmarcar tudo teria o efeito de MARCAR Producao, que e
     o contrario do que quem desmarcou quis dizer. Recusado aqui, e nao so na tela: esta
     rota aceita pedido de qualquer origem. */
  /* AO MENOS UM LIVRO. A lista sai de `L.BASES`, a mesma que nomeia os quatro: escrita
     aqui, a quinta base nasceria fora desta conferencia e alguem ficaria sem base
     nenhuma sem a rota reclamar. */
  var mexeuEmBase = L.BASES.some(function (b) { return dados[b.campo] !== undefined; });
  var temAlguma = L.BASES.some(function (b) {
    return dados[b.campo] === true || String(dados[b.campo]) === 'true';
  });
  if (mexeuEmBase && !temAlguma) {
    return { ok: false, erro: 'Escolha ao menos uma base para esta pessoa.' };
  }
  /* AS TRES CONVIVEM, a pedido do escritorio: producao e declaracao sao lidas em
     relatorios separados, e a mesma pessoa pode escrever nos dois livros. O preco e que
     ela passa a ESCOLHER a base a cada lancamento, no app de campo — e escolher errado
     manda para o estoque uma contagem que era so informacao, ou tira da conta um retorno
     de verdade. Por isso o seletor fica a vista e a frase da confirmacao diz a base
     sempre que ela nao e a producao. */

  if (dados.Perfil !== undefined) {
    dados.Perfil = L.normalizarPerfil(dados.Perfil);
    if (!dados.Perfil) return { ok: false, erro: 'Informe o perfil.' };
    // Aceita as duas caixas: a grafia é escolha de quem cadastra, e normalizarPerfil()
    // já padronizou. Barrar minúscula aqui seria ditar estilo, não validar.
    if (!/^[A-Za-zÀ-ÿ0-9 .-]+$/.test(dados.Perfil)) {
      return { ok: false, erro: 'Perfil aceita só letras, números, espaço, ponto e hífen.' };
    }
  }

  /* A FOTO SOBE PARA O BALDE, e a tabela guarda só o endereço.
     Três casos, e os três precisam ser distinguidos aqui:
       · começa com "data:" — é imagem nova, sobe e vira URL;
       · vazio — é a pessoa TIRANDO a foto, e o vazio tem de chegar ao banco;
       · qualquer outra coisa — é o endereço que já estava lá, e regravá-lo é o normal
         de um formulário que manda o registro inteiro. Subir de novo a cada Salvar
         encheria o balde de cópias do mesmo rosto.

     E o que sobe é conferido: um `data:` que não seja imagem é recusado em vez de virar
     um arquivo com extensão de foto e conteúdo de outra coisa. */
  if (typeof dados.Foto === 'string' && dados.Foto.slice(0, 5) === 'data:') {
    if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(dados.Foto)) {
      return { ok: false, erro: 'A foto precisa ser uma imagem PNG, JPG ou WEBP.' };
    }
    /* O TETO É DO SERVIDOR. A tela já reduz antes de mandar, mas a tela não é a
       fronteira: esta rota aceita pedido de qualquer origem. 1,5 MB em base64 são uns
       1,1 MB de imagem — muito mais do que um retrato de 320px precisa. */
    if (dados.Foto.length > 1500000) {
      return { ok: false, erro: 'A foto ficou grande demais. Envie uma imagem menor.' };
    }
    var selo = 'u' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    var url = await db.subirArquivo('foto-usuario-' + selo + '.jpg', dados.Foto, 'image/jpeg');
    /* Falhou o envio, a gravação PARA. Seguir gravando o resto deixaria a pessoa com o
       cadastro salvo, a foto perdida e nenhum aviso de que ela se perdeu. */
    if (!url) return { ok: false, erro: 'Não consegui guardar a foto. Tente de novo.' };
    dados.Foto = url;
  }

  var d = await db.carregarTudo();

  /* `__EU__` quer dizer "ela mesma" na lista de quem ela ve os lancamentos. O formulario
     manda esse marcador porque o usuario NOVO ainda nao tem id na hora de salvar.

     Trocado AQUI, e nao na tela: e o unico ponto que conhece o id final nos dois casos —
     o que ja existe e o que acabou de nascer. Na tela, o usuario novo ficaria com uma
     lista citando um id que ninguem atribuiu ainda. */
  if (Array.isArray(dados.UsuariosVistos) && dados.UsuariosVistos.indexOf('__EU__') >= 0) {
    var meuId = dados.ID || L.novoId('U', d.usuarios);
    /* NAO escrever `dados.ID` aqui: com ele, o usuario novo era tratado como edicao e a
       gravacao recusava com "Registro nao encontrado". `salvarRegistro` chega ao mesmo id. */
    dados.UsuariosVistos = dados.UsuariosVistos.map(function (x) {
      return x === '__EU__' ? String(meuId) : x;
    });
  }

  /* Tirar o acesso ao painel leva junto a senha do painel. Hash que fica no banco sem
     ninguem poder usar nao e so sujeira: `acharPorIdentificador` casa tambem pelo NOME e
     `loginPorSenha` nao olha acesso ao painel, entao a senha velha continuaria
     autenticando na API. O painel barra na tela — e a tela nao e a fronteira.

     ADMIN fica de fora: para ele o acesso vem do perfil, nao desta chave. O perfil pode
     nao ter vindo no pedido, entao vale o que ja esta gravado. */
  if (dados.AcessoPainel !== undefined && !L.ativo(dados.AcessoPainel)) {
    var jaGravado = dados.ID
      ? d.usuarios.filter(function (u) { return String(u.ID) === String(dados.ID); })[0]
      : null;
    var perfilFinal = dados.Perfil !== undefined ? dados.Perfil : (jaGravado ? jaGravado.Perfil : '');
    if (String(perfilFinal).toUpperCase() !== 'ADMIN') {
      dados.SenhaHash = '';
      dados.SenhaProvisoria = false;
    }
  }

  if (dados.ID && dados.Ativo !== undefined && !L.ativo(dados.Ativo) && ultimoAdmin(d.usuarios, dados.ID)) {
    return { ok: false, erro: 'Este é o último administrador ativo. Promova outro antes de desativá-lo.' };
  }

  if (dados.Email || dados.Usuario) {
    var conflito = d.usuarios.filter(function (u) {
      if (String(u.ID) === String(dados.ID || '')) return false;
      function igual(a, b) { return a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase(); }
      return igual(u.Email, dados.Email) || igual(u.Usuario, dados.Usuario);
    })[0];
    if (conflito) return { ok: false, erro: 'Já existe usuário com esse e-mail ou login: ' + conflito.Nome };
  }

  return await salvarRegistro('Usuarios', { registro: dados });
}

/* A janela "Definir unidades" grava dezenas de uma vez. Um a um, cada registro relia o banco
   inteiro; aqui lê uma vez só e mexe apenas no campo Unidades. */
var ABAS_COM_UNIDADE = { Locais: 1, Motoristas: 1, Veiculos: 1, Fornecedores: 1 };
async function salvarUnidades(p) {
  if (!ABAS_COM_UNIDADE[p.aba]) return { ok: false, erro: 'Cadastro inválido.' };
  var itens = p.itens;
  if (typeof itens === 'string') { try { itens = JSON.parse(itens); } catch (e) { itens = null; } }
  if (!Array.isArray(itens) || !itens.length) return { ok: false, erro: 'Nada para salvar.' };

  var d = await db.carregarTudo();
  var existe = {};
  d[COLECAO[p.aba]].forEach(function (x) { existe[String(x.ID)] = true; });
  var perdido = itens.filter(function (i) { return !i || !existe[String(i.ID)] || !Array.isArray(i.Unidades); })[0];
  if (perdido !== undefined) return { ok: false, erro: 'Registro inválido ou não encontrado. Recarregue a tela.' };

  for (var n = 0; n < itens.length; n += 10) {
    await Promise.all(itens.slice(n, n + 10).map(function (i) {
      return db.update(TABELA[p.aba], i.ID, MAPA[p.aba].para({ Unidades: i.Unidades }));
    }));
  }
  return { ok: true, gravados: itens.length };
}

async function salvarRegistro(aba, p) {
  if (!TABELA[aba]) return { ok: false, erro: 'Cadastro inválido.' };
  var dados = p.registro;
  if (typeof dados === 'string') { try { dados = JSON.parse(dados); } catch (e) { dados = null; } }
  if (!dados) return { ok: false, erro: 'Nada para salvar.' };

  var d = await db.carregarTudo();
  var colecao = d[COLECAO[aba]];

  /* Código de cliente não se repete: dois cadastros com o mesmo código partiriam o saldo. */
  if (aba === 'Locais' && dados.Codigo) {
    var repetido = colecao.filter(function (x) {
      return String(x.Codigo || '') === String(dados.Codigo) && String(x.ID) !== String(dados.ID || '');
    })[0];
    if (repetido) return { ok: false, erro: 'O código ' + dados.Codigo + ' já é de ' + repetido.Nome + '.' };
  }

  /* Placa repetida é erro de quem preenche, não recusa do banco: sem isto o índice único
     estourava, a tela dizia "NÃO GRAVADO" e o administrador recebia alarme. */
  if (aba === 'Veiculos' && dados.Placa) {
    var placa = db.placaLimpa(dados.Placa);
    var dono = colecao.filter(function (x) {
      return db.placaLimpa(x.Placa) === placa && String(x.ID) !== String(dados.ID || '');
    })[0];
    if (dono) return { ok: false, erro: 'A placa ' + placa + ' já está cadastrada' +
      (dono.Modelo ? ' (' + dono.Modelo + ')' : '') +
      (dono.Ativo === false ? ', desativada: reative em vez de criar outra.' : '.') };
  }

  if (dados.ID) {
    var atual = colecao.filter(function (x) { return String(x.ID) === String(dados.ID); })[0];
    if (!atual) return { ok: false, erro: 'Registro não encontrado: ' + dados.ID };
    var patch = MAPA[aba].para(dados);
    delete patch.id;
    await db.update(TABELA[aba], dados.ID, patch);
    return { ok: true, id: dados.ID, atualizado: true };
  }

  dados.ID = L.novoId(PREFIXO[aba], colecao);
  if (aba === 'Locais' && !dados.Token) {
    var usados = {};
    d.locais.forEach(function (l) { usados[l.Token] = true; });
    do { dados.Token = L.novoToken(); } while (usados[dados.Token]);
  }
  if (dados.Ativo === undefined) dados.Ativo = true;
  await db.insert(TABELA[aba], [MAPA[aba].para(dados)]);
  return { ok: true, id: dados.ID, criado: true };
}

/**
 * Sem autorização no servidor, o painel só se recupera por SQL se ficar sem admin.
 * Por isso o último ADMIN ativo não pode ser desativado nem excluído — nem por ele mesmo.
 */
function ultimoAdmin(usuarios, id) {
  var alvo = usuarios.filter(function (u) { return String(u.ID) === String(id); })[0];
  if (!alvo || String(alvo.Perfil).toUpperCase() !== 'ADMIN' || alvo.Ativo === false) return false;
  var outros = usuarios.filter(function (u) {
    return String(u.ID) !== String(id) && String(u.Perfil).toUpperCase() === 'ADMIN' && u.Ativo !== false;
  });
  return outros.length === 0;
}

/** Só chaves conhecidas: `config` alimenta a tela, não é depósito de qualquer coisa. */
/* AS SEIS CHAVES NOVAS SAO DA APARENCIA POR SUPERFICIE. `tema` e `fundo` continuam
   sendo a COR dos botoes e a do fundo — os nomes ficaram porque estao gravados no banco,
   e renomear coluna e' apagar e recriar dado para trocar uma palavra. O que entrou foi a
   cor das duas superficies que nao tinham nenhuma e a INTENSIDADE das quatro. */
/* E AS QUATRO ULTIMAS SAO A COR DO TEXTO de cada bloco, a pedido. Vazio quer dizer
   "automatica", que e' a conta de contraste que o sistema ja' fazia sozinho. */
/* ================= UMA SENHA POR OPERACAO =================
 *
 * Era UMA senha para tudo o que reescreve lancamento. O escritorio pediu separadas: quem
 * corrige um numero errado nao e' necessariamente quem apaga um cadastro de gente, e com
 * uma senha so' conceder a primeira e' conceder as duas.
 *
 * A LISTA E FECHADA e mora aqui, num lugar so': o formulario do cadastro, a gravacao e
 * cada porta leem daqui. Tres copias divergem no dia em que uma operacao nova entrar
 * numa so'.
 *
 * TRES SAO NOVAS — excluir lancamento, apagar o que esta no filtro e excluir cadastro.
 * As tres nao pediam senha nenhuma ate aqui, e e' justamente a terceira que o escritorio
 * apontou: apagar o usuario e' o gesto com menos volta de todos.
 *
 * E A GERAL E O DEGRAU, e nao uma quarta senha. Enquanto a especifica nao for cadastrada,
 * vale a geral; enquanto a geral nao for cadastrada, vale a de fabrica. Sem o degrau, o
 * deploy desta mudanca trancaria as sete portas de uma vez, porque nenhuma senha
 * especifica existe ainda — e o escritorio descobriria isso tentando corrigir um
 * lancamento. */
var SENHAS_OPERACAO = [
  /* Corrigir, corrigir a carga e desfazer correção saíram daqui (28/12/2026, a pedido):
     pedem a senha de entrada de quem está corrigindo (`L.senhaDoUsuario`). */
  { id: 'excluir', nome: 'Excluir lan\u00e7amento', chave: 'senhaExcluir',
    diz: 'mandar um lan\u00e7amento para a lixeira' },
  { id: 'apagarFiltro', nome: 'Apagar o que est\u00e1 no filtro',
    chave: 'senhaApagarFiltro', diz: 'leva centenas de linhas de uma vez' },
  { id: 'excluirCadastro', nome: 'Excluir cadastro',
    chave: 'senhaExcluirCadastro',
    diz: 'usu\u00e1rio, local, ve\u00edculo, motorista, fornecedor ou tipo de caixa' },
  { id: 'documento', nome: 'Baixar canhoto ou foto', chave: 'senhaDocumento',
    diz: 'entrega o endere\u00e7o do arquivo, que abre sem senha depois' },
  { id: 'backup', nome: 'Baixar backup', chave: 'senhaBackup',
    diz: 'o arquivo com todos os dados, inclusive nomes, telefones e o hash das senhas' }
];

function senhaDaOperacao(id) {
  return SENHAS_OPERACAO.filter(function (s) { return s.id === String(id || ''); })[0];
}

/* O DEGRAU, numa funcao so'. Escrito em cada porta, bastaria uma esquecer de descer para
   a geral e aquela operacao ficaria trancada sem ninguem entender por que. */
function conferirSenhaDe(idOperacao, digitada, config) {
  var op = senhaDaOperacao(idOperacao);
  var propria = op ? (config || {})[op.chave] : null;
  if (senha.temHash(propria)) return senha.conferir(digitada, propria);
  return conferirSenhaCorrecao(digitada, config);
}

/* QUAIS JA TEM SENHA PROPRIA — um sim ou nao por operacao, e nunca o hash. A tela
   precisa disto para dizer quais ainda andam na geral, e a rota `dados` e' publica. */
function senhasDefinidas(config) {
  var fora = {};
  SENHAS_OPERACAO.forEach(function (s) {
    fora[s.id] = senha.temHash((config || {})[s.chave]);
  });
  return fora;
}

/* O MESMO SIM OU NAO, com o nome e a explicacao junto — e' o que a tela desenha. */
function operacoesComSenha(config) {
  var tem = senhasDefinidas(config);
  return SENHAS_OPERACAO.map(function (s) {
    return { id: s.id, nome: s.nome, diz: s.diz, propria: tem[s.id] };
  });
}

/* UMA OPERACAO PODE VOLTAR PARA A SENHA GERAL, e por isso o vazio e' aceito nas chaves
   dela. Sem esta porta, uma senha especifica cadastrada por engano so' poderia ser
   TROCADA por outra, nunca desfeita — e quem administra ficaria com uma operacao presa
   a uma senha que talvez ninguem lembre.
   E `senhaCorrecao` FICA DE FORA de proposito: limpar a geral nao volta para outra
   senha, volta para a DE FABRICA, que esta' escrita no codigo. Essa e' a unica que nao
   tem como ser desfeita. */
function chaveDeOperacaoLimpavel(chave) {
  return SENHAS_OPERACAO.some(function (s) { return s.chave === chave; });
}

/* AS CHAVES DAS SENHAS POR OPERACAO entram DERIVADAS da lista, e nao escritas de novo:
   escritas aqui a mao, uma operacao nova nasceria sem poder ser gravada, e o erro seria
   "Configuracao desconhecida" numa tela que acabou de oferecer o campo. */
var CHAVES_CONFIG = ['empresa', 'diasPrazoPadrao', 'motoristas', 'senhaCorrecao',
                     'tema', 'fundo', 'vozNarracao',
                     'topoCor', 'topoInt', 'topoTinta',
                     'fundoInt', 'fundoTinta',
                     'botaoInt', 'botaoTinta',
                     'usuarioCor', 'usuarioInt', 'usuarioTinta']
  .concat(SENHAS_OPERACAO.map(function (s) { return s.chave; }));

/* A APARÊNCIA É DA EMPRESA, e não de cada navegador: uma cor só em todas as telas do
   galpão, a pedido. Por isso ela mora aqui, na config, e não no armazenamento local —
   de lá ela valeria só no aparelho em que alguém clicou.

   OS VALORES SÃO CONFERIDOS AQUI TAMBÉM, e não só na tela. Um nome que o CSS não conhece
   não pinta nada: a página fica sem cor de marca nenhuma e ninguém entende por quê. E
   quem manda para esta rota não é só a nossa tela — é qualquer um, porque a API não tem
   autorização. Recusar o nome errado é mais barato que descobrir a tela apagada. */
var VALORES_APARENCIA = { tema: ['verde', 'roxo', 'ambar', 'gelo'],
                          fundo: ['azul', 'petroleo', 'cinza', 'roxo', 'gelo'],
                          /* VAZIO E' UM VALOR, e e' o padrao das duas: quer dizer "segue
                             o que ja' seguia" — a faixa continua no verde de sempre e a
                             caixa do usuario continua com o campo. Fora da lista, nao
                             haveria como VOLTAR ao padrao depois de escolher uma cor. */
                          topoCor: ['', 'marca', 'verde', 'roxo', 'ambar', 'azul',
                                    'petroleo', 'cinza', 'gelo'],
                          usuarioCor: ['', 'marca', 'verde', 'roxo', 'ambar', 'azul',
                                       'petroleo', 'cinza', 'gelo'] };

/* AS CORES DE TEXTO. Lista propria, e nao a mesma das superficies: "segue a marca" nao
   quer dizer nada para um texto, e "clara" e "escura" nao sao cor de fundo de nada.
   VAZIO E' "AUTOMATICA", e e' o padrao: e' a conta de contraste que o sistema ja' fazia
   sozinho. Fora da lista, nao haveria como voltar a ela depois de escolher uma cor.
   AS QUATRO SAO A MESMA LISTA, entao ela e' escrita UMA VEZ e as quatro apontam para
   ela: quatro copias divergem no primeiro acerto que so' uma recebe. */
var TINTAS_VALIDAS = ['', 'automatica', 'clara', 'escura', 'verde', 'roxo', 'ambar',
                      'azul', 'petroleo', 'cinza'];
['topoTinta', 'fundoTinta', 'botaoTinta', 'usuarioTinta'].forEach(function (k) {
  VALORES_APARENCIA[k] = TINTAS_VALIDAS;
});

/* AS QUATRO INTENSIDADES, com teto e chao. Elas nao sao lista de nomes: sao numero, e o
   que se confere e' a FAIXA. Sem teto, um `topoInt=100000` passaria pela rota, chegaria
   a todas as telas e saturaria a faixa em cores que nunca foram medidas — e a volta
   seria pelo banco, porque a tela nem mostraria o valor. */
var CHAVES_INTENSIDADE = ['topoInt', 'fundoInt', 'botaoInt', 'usuarioInt'];
var INT_MIN = 60, INT_MAX = 140;

/* A SENHA DO CONSERTO FORA DE PRAZO. Enquanto ninguém cadastrar outra, vale esta — é a
   que foi combinada, e está aqui em vez de no banco para o sistema funcionar num banco
   recém-criado. Trocada pela tela, vai para `config` em HASH, e daí em diante é a
   cadastrada que vale. */
var SENHA_CORRECAO_PADRAO = '123456';


/* `digitada`, e não `senha`: o módulo de hash se chama `senha` neste arquivo, e um
   parâmetro com esse nome o encobre — `senha.temHash` passa a procurar o método num
   texto. Foi assim que este código estourou na primeira vez. */
function conferirSenhaCorrecao(digitada, config) {
  var guardado = (config || {}).senhaCorrecao;
  /* O hash é conferido em tempo constante pelo `_senha.js`. A senha de fábrica não tem
     hash para comparar, então vai no `===` mesmo: ela é pública neste arquivo, e não há
     o que um ataque de tempo descubra sobre ela. */
  if (senha.temHash(guardado)) return senha.conferir(digitada, guardado);
  return String(digitada == null ? '' : digitada) === SENHA_CORRECAO_PADRAO;
}

/* NADA QUE PAREÇA SEGREDO SAI NA ROTA `dados`, que é pública e sem autorização nenhuma.
   A peneira é pelo NOME e não por uma lista: chave de segredo criada amanhã sai por
   omissão, em vez de vazar até alguém lembrar de acrescentá-la aqui. */
/* A SENHA DAS OPERACOES PROTEGIDAS JA FOI TROCADA?
 *
 * UM SIM OU NAO, e nunca a senha nem o hash dela. A tela precisa saber isto por uma
 * razao so': enquanto ninguem trocar, vale a senha de fabrica — que esta' escrita neste
 * arquivo, em texto, e e' publica para quem abrir o repositorio. Quem administra tem de
 * VER isso na tela, e nao descobrir lendo codigo.
 *
 * E A RESPOSTA E DERIVADA DO HASH, e nao de uma marca propria: uma marca a parte
 * divergiria do estado real no dia em que a senha fosse gravada por outro caminho — e a
 * tela diria "trocada" com a de fabrica ainda valendo, que e' a mentira mais cara que
 * esta tela poderia contar. */
function senhaDeOperacoesTrocada(config) {
  return senha.temHash((config || {}).senhaCorrecao);
}

function configPublica(config) {
  var fora = {};
  Object.keys(config || {}).forEach(function (k) {
    if (/senha|token|chave|secret|^dup:/i.test(k)) return;
    fora[k] = config[k];
  });
  return fora;
}

async function salvarConfig(p) {
  var chave = String(p.chave || '').trim();
  if (CHAVES_CONFIG.indexOf(chave) < 0) return { ok: false, erro: 'Configuração desconhecida: ' + chave };
  var valor = p.valor;
  var permitidos = VALORES_APARENCIA[chave];
  if (permitidos && permitidos.indexOf(String(valor == null ? '' : valor)) < 0) {
    return { ok: false, erro: 'Não conheço "' + String(valor) + '". Os valores de ' +
                              chave + ' são: ' + permitidos.join(', ') + '.' };
  }
  if (CHAVES_INTENSIDADE.indexOf(chave) >= 0) {
    var n = Math.round(Number(valor));
    if (!isFinite(n) || n < INT_MIN || n > INT_MAX) {
      return { ok: false, erro: 'A intensidade vai de ' + INT_MIN + ' a ' + INT_MAX +
                                '%, e veio "' + String(valor) + '".' };
    }
    valor = String(n);
  }
  /* A VOZ E' UM NOME LIVRE — ela vem do aparelho de quem escolheu, e cada sistema chama
     a sua de um jeito. Sem lista de valores para conferir, o que resta e' o TAMANHO:
     esta rota nao tem autorizacao nenhuma, e um campo de texto livre sem teto e' um
     convite a encher a tabela de config. */
  if (chave === 'vozNarracao') {
    valor = String(valor == null ? '' : valor).trim().slice(0, 120);
  }

  /* Senha vai ao banco em HASH, como a de qualquer pessoa. Em texto, quem abre a tabela
     `config` lê a senha que destranca a correção de qualquer lançamento. */
  if (/senha/i.test(chave)) {
    var nova = String(valor == null ? '' : valor);
    /* VAZIO NUMA CHAVE DE OPERACAO E' O PEDIDO DE VOLTAR PARA A GERAL, e nao uma senha
       curta. Sem este desvio, o vazio cairia na guarda do tamanho logo abaixo e a
       resposta seria "precisa de pelo menos 6 caracteres" para quem nao estava
       cadastrando senha nenhuma. */
    if (!nova && chaveDeOperacaoLimpavel(chave)) {
      await db.salvarConfig(chave, '');
      return { ok: true, limpou: true };
    }
    /* A GUARDA E REDUNDANTE, e fica. `senha.gerar` ja estoura com menos de seis — o que
       esta linha acrescenta e' a FRASE: sem ela, quem troca a senha recebe "Falha no
       servidor" no lugar de "precisa de pelo menos 6 caracteres", e nao tem como saber
       o que fazer. Ha bancada medindo a MENSAGEM, e nao so' a recusa. */
    if (nova.length < 6) return { ok: false, erro: 'A senha precisa de pelo menos 6 caracteres.' };
    valor = senha.gerar(nova);
  }
  await db.salvarConfig(chave, valor);
  return { ok: true };
}

async function excluir(aba, id, p) {
  if (!TABELA[aba]) return { ok: false, erro: 'Cadastro inválido.' };
  var d = await db.carregarTudo();
  /* ESTE E O GESTO COM MENOS VOLTA DE TODOS, e era o unico sem senha: apagar um usuario
     nao vai para lixeira nenhuma. Foi ele que o escritorio apontou. */
  var quemExclui = (p || {}).usuarioId;
  var semMarca = L.barraAcao(d.usuarios, quemExclui, 'excluirCadastro');
  if (semMarca) return semMarca;
  if (!conferirSenhaDe('excluirCadastro', (p || {}).senha, d.config)) {
    return { ok: false, erro: 'Senha incorreta.', senhaErrada: true };
  }
  var colecao = d[COLECAO[aba]];
  var alvo = colecao.filter(function (x) { return String(x.ID) === String(id || ''); })[0];
  if (!alvo) return { ok: false, erro: 'Registro não encontrado.' };

  // Local com movimento não some — vira inativo, senão o histórico fica órfão.
  if (aba === 'Locais') {
    var temMov = d.movimentos.some(function (m) {
      return String(m.OrigemID) === String(id) || String(m.DestinoID) === String(id);
    });
    if (temMov) {
      await db.update('locais', id, { ativo: false });
      return { ok: true, inativado: true, aviso: 'Local tem movimentos — foi inativado em vez de excluído.' };
    }
    // Rota com cliente apontando para ela: apagar quebraria a chave estrangeira e o
    // usuário veria um erro do banco. Inativar mantém o vínculo legível.
    var atende = d.locais.filter(function (l) { return String(l.RotaId) === String(id); });
    if (atende.length) {
      await db.update('locais', id, { ativo: false });
      return {
        ok: true, inativado: true,
        aviso: 'Rota atende ' + atende.length + (atende.length > 1 ? ' pontos' : ' ponto') +
               ' — foi inativada em vez de excluída. Troque a rota deles para poder apagar.'
      };
    }
  }
  // Usuário aparece em cada movimento que lançou e em cada conferência que fez, e uma
  // rota pode apontar para ele. Apagar quebraria a chave estrangeira e, pior, tiraria o
  // nome de quem contou — que é o que dá peso à divergência.
  // Local padrão em uso continua: a coluna do usuário guarda o id, e apagar deixaria
  // a linha apontando para o vazio.
  if (aba === 'LocaisPadrao') {
    var usando = d.usuarios.filter(function (u) { return String(u.LocalPadrao) === String(id); });
    if (usando.length) {
      return {
        ok: false,
        erro: 'Está em uso por ' + usando.length + (usando.length > 1 ? ' usuários' : ' usuário') +
              '. Troque o local deles antes de excluir.'
      };
    }
  }

  if (aba === 'Usuarios') {
    if (ultimoAdmin(d.usuarios, id)) {
      return { ok: false, erro: 'Este é o último administrador ativo. Promova outro antes de excluí-lo.' };
    }
    var lancou = d.movimentos.some(function (m) {
      return String(m.UsuarioID) === String(id) || String(m.ConferidoPor) === String(id);
    });
    var rotas = d.locais.filter(function (l) { return String(l.MotoristaId) === String(id); });
    if (lancou || rotas.length) {
      await db.update('usuarios', id, { ativo: false });
      return {
        ok: true, inativado: true,
        aviso: lancou
          ? 'Usuário tem lançamentos no histórico — foi desativado em vez de excluído.'
          : 'Usuário responde por ' + rotas.length + (rotas.length > 1 ? ' rotas' : ' rota') +
            ' — foi desativado em vez de excluído.'
      };
    }
  }
  await db.remover(TABELA[aba], id);
  return { ok: true, excluido: true };
}

/* ============================ handler ============================ */

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') { res.status(204).end(); return; }

  if (!db.configurado()) {
    res.status(500).json({
      ok: false,
      erro: 'Backend sem configuração: defina SUPABASE_URL e SUPABASE_SERVICE_KEY na Vercel.'
    });
    return;
  }

  var pedido = null;
  try {
    if (req.method === 'POST') pedido = corpo(req);
    var falha = await garantirMigracoes();
    if (falha) {
      if (req.method === 'POST') throw new Error('Migração pendente: ' + falha);
      res.status(200).json({ ok: false, erro: falha }); return;
    }

    var r = req.method === 'POST'
      ? await rotaPost(pedido)
      : await rotaGet(req.query || {});
    res.status(200).json(r);
  } catch (e) {
    // O detalhe vai para o log da Vercel; para a tela, uma frase que ajuda sem expor o banco.
    console.error('[caixas]', e && e.stack ? e.stack : e);
    /* GRAVACAO QUE FALHOU NAO PASSA CALADA (06/11/2026). Toda escrita que estoura aqui
       e' uma gravacao que NAO aconteceu: ela fica registrada em `falhas_gravacao` (com
       o que a pessoa tentou mandar, sem senha nem foto), vira e-mail para o
       administrador, e a resposta diz `naoGravado` — e' essa marca que faz o celular
       guardar o lancamento na fila e reenviar, em vez de a pessoa achar que foi. */
    if (req.method === 'POST') {
      try { await alerta.falhaDeGravacao(db, pedido || {}, e); } catch (e3) { /* nunca derruba */ }
      res.status(200).json({ ok: false, naoGravado: true,
        erro: 'NÃO GRAVADO — ' + mensagemDeErro(e) + ' O administrador foi avisado.' });
      return;
    }
    res.status(200).json({ ok: false, erro: mensagemDeErro(e) });
  }
};

/**
 * Coluna ou tabela que falta quase sempre é migração pendente, não defeito de código.
 * Dizer isso na tela poupa muito tempo — o log da Vercel não está à mão de quem opera.
 * Os códigos são do Postgres: 42703 = coluna inexistente, 42P01 = tabela inexistente.
 */
function mensagemDeErro(e) {
  var corpo = String((e && e.corpo) || (e && e.message) || '');
  // PGRST204/205 sao do PostgREST (coluna ou tabela fora do cache do schema) e aparecem na
  // ESCRITA; 42703/42P01 vem do Postgres direto. Tratar so os do Postgres deixava o caso mais
  // comum -- migracao pendente ao salvar -- caindo na mensagem generica.
  if (corpo.indexOf('42703') >= 0 || corpo.indexOf('42P01') >= 0 ||
      corpo.indexOf('PGRST204') >= 0 || corpo.indexOf('PGRST205') >= 0) {
    var col = (corpo.match(/column ["']?([a-z_.]+)["']? does not exist/i) ||
               corpo.match(/find the '([^']+)' column/i) || [])[1];
    return 'O banco está desatualizado' + (col ? ' (falta a coluna ' + col + ')' : '') +
      '. Rode as migrações da pasta supabase/ no SQL Editor.';
  }
  if (corpo.indexOf('23505') >= 0) return 'Já existe um registro com esse valor.';
  if (corpo.indexOf('23503') >= 0) return 'Registro ligado a outro que não existe mais.';
  return 'Falha no servidor ao processar a solicitação.';
}
