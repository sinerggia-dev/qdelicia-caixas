/* Qdelícia Frutas — Controle de Caixas | núcleo compartilhado (API, sessão, fila offline, utilitários) */
(function () {
  'use strict';

  var API = (typeof API_URL !== 'undefined' && API_URL) ? API_URL : '';
  var KEY_FILA = 'qdc_fila';
  var KEY_SESSAO = 'qdc_sessao';
  var KEY_CACHE = 'qdc_cache_';

  /* ---------------- API ---------------- */

  function semApi() {
    return !API || API.indexOf('COLE_AQUI') >= 0;
  }

  /**
   * A API é servida na mesma origem do site (/api na Vercel), então é fetch simples:
   * sem JSONP e sem preflight. O tempo limite continua em 30s — no celular em rua ruim,
   * pendurar a tela é pior do que avisar que falhou, porque a fila offline segura o dado.
   */
  function comLimite(url, opcoes) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var o = opcoes || {};
    if (ctrl) o.signal = ctrl.signal;
    var estourou = false;
    var timer = setTimeout(function () { estourou = true; if (ctrl) ctrl.abort(); }, 30000);
    return fetch(url, o).then(function (r) {
      clearTimeout(timer);
      return r.text().then(function (t) {
        try { return JSON.parse(t); } catch (e) { throw new Error('Resposta inesperada do servidor.'); }
      });
    }).catch(function (e) {
      clearTimeout(timer);
      if (estourou) throw new Error('Tempo esgotado ao consultar o servidor.');
      if (e && e.message && e.message.indexOf('Resposta inesperada') === 0) throw e;
      throw new Error('Falha de rede ao consultar o servidor.');
    });
  }

  function get(params) {
    if (semApi()) return Promise.reject(new Error('Endereço da API não configurado em config.js.'));
    var q = Object.keys(params)
      .filter(function (k) { return params[k] !== undefined && params[k] !== null && params[k] !== ''; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); })
      .join('&');
    return comLimite(API + '?' + q + '&_=' + Date.now(), { method: 'GET' });
  }

  function post(payload) {
    if (semApi()) return Promise.reject(new Error('Endereço da API não configurado em config.js.'));
    return comLimite(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  /* ---------------- fila offline ---------------- */

  function fila() { try { return JSON.parse(localStorage.getItem(KEY_FILA) || '[]'); } catch (e) { return []; } }
  function salvarFila(f) { localStorage.setItem(KEY_FILA, JSON.stringify(f)); atualizarBadge(); }

  /**
   * Guarda o lançamento para reenvio. Se a cota do navegador estourar (fotos/canhotos pesam),
   * salva de novo sem as imagens — perder a foto é ruim, perder a contagem é pior.
   */
  function enfileirar(payload) {
    var f = fila();
    f.push({ payload: payload, criadoEm: new Date().toISOString(), tentativas: 0 });
    try {
      salvarFila(f);
    } catch (e) {
      var leve = f.map(function (i) {
        var p = {};
        Object.keys(i.payload).forEach(function (k) { if (k !== 'foto' && k !== 'assinatura') p[k] = i.payload[k]; });
        return { payload: p, criadoEm: i.criadoEm, tentativas: i.tentativas };
      });
      try {
        salvarFila(leve);
        toast('Memória do celular cheia: os lançamentos foram guardados sem as fotos.', 'erro');
      } catch (e2) {
        toast('Não foi possível guardar o lançamento offline. Anote no papel!', 'erro');
      }
    }
  }

  /** Envia agora; se falhar (offline), guarda na fila e devolve {offline:true}. */
  function enviar(payload) {
    if (!payload.clientKey) payload.clientKey = chave();
    if (!navigator.onLine) { enfileirar(payload); return Promise.resolve({ ok: true, offline: true }); }
    return post(payload).then(function (r) {
      /* O SERVIDOR NAO GRAVOU (o banco recusou). Nao e' erro de preenchimento — a pessoa
         nao tem o que corrigir. O lancamento vai para a FILA deste aparelho, e a fila
         reenvia sozinha; a tela diz com todas as letras que NAO gravou. Antes, isto virava
         um toast de cinco segundos e o lancamento so' existia na tela — bastava a pessoa
         sair da pagina para perde-lo. (06/11/2026) */
      if (r && r.ok === false && r.naoGravado) {
        enfileirar(payload);
        return { ok: true, offline: true, naoGravado: true, aviso: r.erro };
      }
      if (!r || r.ok === false) throw new Error((r && r.erro) || 'Erro no servidor.');
      return r;
    }).catch(function (err) {
      // Erro de rede -> guarda para reenviar. Erro de validação do servidor -> propaga.
      if (/rede|network|failed to fetch|tempo|inesperada/i.test(err.message)) {
        enfileirar(payload);
        return { ok: true, offline: true, aviso: err.message };
      }
      throw err;
    });
  }

  function sincronizar() {
    var f = fila();
    if (!f.length || !navigator.onLine) return Promise.resolve(0);
    var enviados = 0;
    return f.reduce(function (p, item) {
      return p.then(function () {
        return post(item.payload).then(function (r) {
          if (r && r.ok !== false) { item._ok = true; enviados++; }
          else { item.tentativas++; item._erro = r && r.erro; }
        }).catch(function () { item.tentativas++; });
      });
    }, Promise.resolve()).then(function () {
      salvarFila(f.filter(function (i) { return !i._ok; }));
      return enviados;
    });
  }

/**
   * O estado da rede, escrito nos TRES lugares que o mostram.
   *
   * Uma conta so: o chip da lateral, o ponto no circulo da barra de app e o aviso ao
   * lado dele. Tres contas sobre a mesma coisa discordam no primeiro ajuste, e a que
   * discordar mente em silencio — alguem veria ponto verde com lancamento preso na fila.
   *
   * O AVISO da barra de app so aparece quando ha o que avisar. Um chip dizendo "Online"
   * o tempo todo vira ruido, e ruido constante e o que faz ninguem reparar no dia em que
   * ele muda. O ponto verde ja diz que esta tudo bem.
   */
  function atualizarBadge() {
    var n = fila().length;
    var estado, texto;
    if (!navigator.onLine) {
      estado = 'off';
      texto = n ? '⚠ Offline · ' + n + ' na fila' : '⚠ Offline';
    } else if (n) {
      estado = 'alerta';
      texto = '↻ ' + n + ' para enviar';
    } else {
      estado = '';
      texto = '● Online';
    }

    var el = document.getElementById('chipRede');
    if (el) {
      el.className = estado ? 'chip ' + estado : 'chip';
      el.textContent = texto;
    }
    var ponto = document.getElementById('pontoRede');
    if (ponto) ponto.className = estado ? 'ponto ' + estado : 'ponto';
    var aviso = document.getElementById('avisoRede');
    if (aviso) {
      aviso.hidden = !estado;
      aviso.className = estado ? 'chip ' + estado : 'chip';
      aviso.textContent = texto;
    }
  }

  function chave() {
    return 'K' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /* ---------------- sessão ---------------- */

  function sessao() { try { return JSON.parse(localStorage.getItem(KEY_SESSAO) || 'null'); } catch (e) { return null; } }

  /**
   * TODO PEDIDO DE LEITURA PASSA POR AQUI.
   *
   * Ele acrescenta `quem` — o id de quem está logado —, e é com isso que o servidor
   * descobre, NO CADASTRO, de quem esta pessoa pode ver lançamentos. A tela não manda
   * mais o recorte: mandava, e a tela de Movimentos esquecia de mandar. O efeito era um
   * motorista habilitado a ver apenas os próprios lançamentos lendo a operação inteira.
   *
   * EXISTE PARA QUE ESQUECER SEJA DIFÍCIL. Enquanto cada tela montava o próprio recorte,
   * a quinta tela nasceu sem ele e ninguém notou — cinco estavam certas. Aqui há um
   * lugar só: uma leitura nova que não passe por esta função pede sem identidade, e sem
   * identidade o servidor não devolve lançamento nenhum.
   *
   * SEM SESSÃO, `quem` VAI VAZIO — e o servidor responde com lista vazia, que é o que se
   * quer: quem ainda não entrou não vê o que os outros lançaram.
   */
  function lendo(pedido) {
    var p = pedido || {};
    var s = sessao();
    p.quem = (s && s.id) || '';
    return p;
  }
  /**
   * Grava a sessão.
   *
   * `via` — se a pessoa autenticou com PIN ou com senha — SOBREVIVE aqui, e isso não é
   * detalhe: ela é propriedade da SESSÃO, não do cadastro. O servidor só a sabe no
   * login; `meuAcesso` devolve o registro atualizado e não tem como saber por onde a
   * pessoa entrou. Como a renovação chama `entrar()` com esse registro, sem esta linha
   * o `via` sumia segundos depois de entrar — e um login por PIN passava a abrir o
   * painel, que é exatamente o que a porta única não pode fazer. Medido no navegador.
   */
  function entrar(u) {
    var novo = {};
    Object.keys(u || {}).forEach(function (k) { novo[k] = u[k]; });
    if (novo.via === undefined) {
      var antes = sessao();
      if (antes && antes.via !== undefined) novo.via = antes.via;
    }
    localStorage.setItem(KEY_SESSAO, JSON.stringify(novo));
  }
  function sair() { localStorage.removeItem(KEY_SESSAO); location.reload(); }
  /* Compara sem caixa: o perfil é escrito por gente, e a grafia gravada é a que a pessoa
     escolheu — quem decide permissão não pode depender disso. */
  /** Um parametro da URL, lido A MAO.
   *
   * NAO E `URLSearchParams`, e a razao e o modo de falhar. Este app e ES5 do comeco ao
   * fim, de proposito: ele abre em aparelho velho de galpao, em navegador de escritorio
   * que ninguem atualiza, e — no caso do extrato — no telefone de um cliente que a
   * gente nao escolhe. Uma API que o navegador nao conhece nao "deixa de funcionar":
   * ela ESTOURA, e tudo o que vem depois naquele script deixa de existir. A tela nao
   * quebra, porque o HTML ja esta pronto; ela so para de responder dali para baixo.
   *
   * MEDIDO DUAS VEZES. No painel, um `URLSearchParams` no alto do arquivo deixou, em
   * UMA maquina so, o botao de recolher o menu desenhado e sem efeito — o erro
   * acontecia trezentas linhas antes de ele ser ligado. No extrato do cliente o preco
   * seria pior: a pagina inteira em branco, e do outro lado alguem que so recebeu um
   * link e nao tem a quem perguntar.
   *
   * O NOME TEM DE VIR DEPOIS DE `?` OU `&`: sem isso, `abas=x` responderia por `aba`.
   */
  function paramUrl(nome, busca) {
    var onde = busca === undefined ? (location.search || '') : String(busca);
    var achado = new RegExp('[?&]' + nome + '=([^&#]*)').exec(onde);
    return achado ? decodeURIComponent(achado[1].replace(/\+/g, ' ')) : '';
  }

  function ehAdmin() { var s = sessao(); return !!s && String(s.perfil).toUpperCase() === 'ADMIN'; }

  /* ================= A CREDENCIAL FOI REDEFINIDA? ENTÃO A SESSÃO ACABOU ===============
   *
   * Redefinir a senha de alguém NÃO tirava essa pessoa de dentro: ela continuava
   * lançando com a sessão aberta, e a senha nova só valia no próximo login. Quem
   * redefine uma senha quase sempre quer o contrário — alguém saiu da empresa, perdeu o
   * aparelho, ou o acesso vazou. Era uma tranca que só trancava a porta da frente,
   * com a pessoa já dentro de casa.
   *
   * A CONTA MORA NO NÚCLEO porque as DUAS telas renovam a sessão, cada uma do seu jeito:
   * o app de campo pergunta ao servidor (`meuAcesso`), o painel lê o cadastro que já
   * carregou. Escrita duas vezes, uma delas esqueceria — e a porta ficaria aberta
   * justamente num dos dois lados.
   *
   * VAZIO É "NÃO SEI", E NÃO "NUNCA". Sessão aberta antes de a coluna existir não tem
   * carimbo guardado: expulsá-la seria deslogar a equipe inteira no instante do deploy,
   * que é apagão e não ajuste. Da próxima entrada em diante a conta passa a valer.
   *
   * E A COMPARAÇÃO É DE DESIGUALDADE, e não "o novo é mais recente": relógio de servidor
   * que anda para trás, fuso trocado numa migração, carimbo reescrito — em qualquer
   * desses casos o que importa é que ELE MUDOU desde que a pessoa entrou. */
  function credencialTrocada(antiga, nova) {
    var a = antiga && antiga.credencialEm ? String(antiga.credencialEm) : '';
    var b = nova && nova.credencialEm ? String(nova.credencialEm) : '';
    if (!a || !b) return false;
    return a !== b;
  }

  /* ================= OS QUATRO LIVROS, E OS DESTA PESSOA =================
   *
   * A lista mora AQUI, no nucleo, e nao em cada tela: o app de campo tinha a dele e o
   * painel escrevia as opcoes a mao dentro do HTML, cinco vezes. Foi assim que o filtro
   * "Lancamentos" do painel passou a oferecer a Base Producao para quem esta' marcado
   * so' na Base Teste — a tela nao perguntava nada a ninguem, as opcoes estavam
   * escritas ali.
   *
   * OS IDS NAO SAO OS NOMES: `teste` continua sendo o id do ensaio de producao porque e'
   * o que esta' gravado em milhares de linhas. A ordem e' a de quanto cada livro pesa na
   * operacao, e e' a mesma do cadastro, do filtro e da coluna da tabela. */
  var LIVROS = [
    { id: 'reais',      nome: 'Base Produção',         campo: 'baseProducao' },
    { id: 'teste',      nome: 'Base Teste Produção',   campo: 'baseTeste' },
    { id: 'declaracao', nome: 'Base Declaração',       campo: 'baseDeclaracao' },
    { id: 'testeDecl',  nome: 'Base Teste Declaração', campo: 'baseTesteDeclaracao' }
  ];
  function nomeDoLivro(id) {
    var b = LIVROS.filter(function (l) { return l.id === String(id); })[0];
    return b ? b.nome : '';
  }
  /* AS BASES DESTA PESSOA. Sem nenhuma marcada vale Producao — e' a MESMA resposta que
     o servidor da' na hora de gravar (`basesEfetivas`), e separadas as duas a pessoa
     lancaria num livro e leria outro. */
  function basesDaSessao() {
    var s = sessao() || {};
    var tem = LIVROS.filter(function (l) { return s[l.campo] === true; })
                    .map(function (l) { return l.id; });
    return tem.length ? tem : ['reais'];
  }
  /* GALPAO continua aqui de propósito: virou CONFERENTE no banco, mas a sessão guardada
     no celular só troca no próximo login, e até lá o conferente perderia a aba. */
  function podeConferir() {
    var s = sessao();
    return !!s && ['ADMIN', 'CONFERENTE', 'GALPAO'].indexOf(String(s.perfil).toUpperCase()) >= 0;
  }

  /* ---------------- cache local dos cadastros ---------------- */


  /* ================= A APARÊNCIA DO SISTEMA =================
   *
   * Dois eixos: a COR DA MARCA (verde, rosa, roxo) e o FUNDO (azul, cinza, preto). A
   * escolha é da EMPRESA — uma cor só em todas as telas —, então ela mora na
   * configuração, no servidor, e não no aparelho de quem clicou.
   *
   * O ARMAZENAMENTO LOCAL GUARDA UMA CÓPIA, e é só isso que ele é. Serve para a tela
   * nascer na cor certa antes de a rede responder; a verdade chega com os dados e
   * sobrescreve a cópia. Tratá-lo como fonte faria o galpão ficar com a cor de um mês
   * atrás até alguém limpar o navegador.
   *
   * QUEM CONFERE OS NOMES SÃO TRÊS: este arquivo, o script de partida no <head> e o
   * servidor. Não é repetição por descuido — são três portas diferentes, e a única que
   * eu controlo nas três é a lista. Um nome que o CSS não conhece não pinta NADA: a tela
   * fica sem cor de marca e a causa está num lugar que ninguém pensa em abrir. */
  var TEMAS = ['verde', 'roxo', 'ambar', 'gelo'];
  var FUNDOS = ['azul', 'petroleo', 'cinza', 'roxo', 'gelo'];
  var TEMA_PADRAO = 'roxo', FUNDO_PADRAO = 'azul';

  function guardarLocal(chave, valor) {
    try { localStorage.setItem(chave, valor); } catch (e) {}
  }

  function aplicarTema(nome, guardar) {
    if (TEMAS.indexOf(nome) < 0) nome = TEMA_PADRAO;
    document.documentElement.setAttribute('data-tema', nome);
    if (guardar !== false) guardarLocal('qdc_tema', nome);
    return nome;
  }

  function aplicarFundo(nome, guardar) {
    if (FUNDOS.indexOf(nome) < 0) nome = FUNDO_PADRAO;
    document.documentElement.setAttribute('data-fundo', nome);
    if (guardar !== false) guardarLocal('qdc_fundo', nome);
    ajustarEsquemaNativo();
    return nome;
  }

  function temaAtual() {
    return document.documentElement.getAttribute('data-tema') || TEMA_PADRAO;
  }
  function fundoAtual() {
    return document.documentElement.getAttribute('data-fundo') || FUNDO_PADRAO;
  }

  /* ================= AS QUATRO SUPERFÍCIES DA APARÊNCIA =================
   *
   * Eram dois eixos — a cor da marca e o fundo —, e cada um pintava um punhado de
   * lugares ao mesmo tempo. A pedido, a escolha passou a ser por SUPERFÍCIE: a faixa do
   * topo, o fundo da tela, os botões e a caixa do usuário, cada uma com a sua cor e a
   * sua intensidade.
   *
   * A INTENSIDADE MEXE NA SATURAÇÃO **E** NA LUZ, e por um tempo mexeu só na saturação:
   * a escala de fundo deste projeto foi MEDIDA contra o texto — os comentários da folha
   * registram os contrastes um por um —, e quem manda no contraste é a LUZ. Um controle
   * que clareasse o fundo derrubaria a legibilidade de tudo o que está em cima dele sem
   * mudar uma linha de texto, e o sintoma seria "a tela ficou estranha", meses depois.
   * Só que mexer só na saturação não mexia em nada: numa escala quase neutra não há
   * saturação para esticar. A luz entrou, e com ela a obrigação de RECALCULAR A TINTA a
   * cada passo — é o que `ajustarTinta` faz, e o que a bancada mede em toda combinação.
   *
   * O VALOR MEDIDO É O 100%. A intensidade não inventa uma cor nova: ela pega o token
   * que a folha já define — aquele que alguém mediu — e o satura ou dessatura a partir
   * dali. Em 100% a tela sai IDÊNTICA à de antes, e é por isso que ligar isto não mudou
   * a cara de ninguém.
   *
   * SÓ O QUE SAI DO PADRÃO É ESCRITO. Grupo em 100% e sem cor própria não gera variável
   * nenhuma, e a folha continua mandando. Escrever tudo sempre faria a folha deixar de
   * ser a fonte da verdade sem que nada dissesse isso. */

  var INT_MIN = 60, INT_MAX = 140, INT_PADRAO = 100;

  /* OS TOKENS DE CADA SUPERFÍCIE. É a lista que diz o que cada grupo PINTA — e ela é a
     única: a tela de Aparência, o aplicador e a bancada leem daqui. Escrita em cada um,
     a superfície nova entraria numa e ficaria faltando na outra. */
  /* AS QUATRO FORCAS DE TINTA que acompanham o fundo. Lista propria, e nao dentro da
     superficie: elas nao sao o que o grupo PINTA — sao o que precisa ser recalculado
     quando ele muda. Postas junto dos tokens, a intensidade as saturaria como se fossem
     fundo, e a hierarquia das quatro viraria quatro cinzas iguais. */
  /* ERAM QUATRO. `--txt-fraco` saiu: ele era definido nas cinco escalas, repintado a
     cada arrasto do cursor e medido pela bancada em toda combinacao — e NENHUMA regra
     da folha o lia. */
  var TINTAS_DO_FUNDO = ['--txt', '--txt2', '--txt3'];

  /* CADA SUPERFÍCIE DIZ TRÊS COISAS, e não mais só uma:
   *   `tokens`  o que ela PINTA;
   *   `sobre`   o token cuja cor a tinta dela precisa vencer — é contra ele que o
   *             contraste é medido, e não contra o fundo da página;
   *   `tintas`  os tokens de TEXTO que ela manda.
   * As três listas moram juntas de propósito: o aplicador, a tela de Aparência e a
   * bancada leem daqui. Enquanto `tintas` era uma lista escrita à parte dentro do
   * aplicador, acrescentar uma superfície significava lembrar de dois lugares. */
  var SUPERFICIES = [
    /* O `sobre` DA FAIXA DO TOPO E' O FUNDO DA PAGINA, e nao a cor dela. A faixa e' um
       degrade de 4% a 35% de alfa por cima do `--bg`: o titulo nao pousa sobre a cor da
       faixa, pousa sobre o chao com um veu colorido em cima. Medindo contra `--c-topo`,
       a conta responderia por uma cor que quase nao esta' ali — e um titulo preto sobre
       um fundo escuro passaria na prova e sumiria na tela. */
    { id: 'topo', nome: 'Faixa do topo', cor: 'topoCor', intensidade: 'topoInt',
      tinta: 'topoTinta', tokens: ['--c-topo'], sobre: '--bg',
      tintas: ['--c-topo-tinta', '--c-topo-tinta3'] },
    { id: 'fundo', nome: 'Fundo da tela', cor: 'fundo', intensidade: 'fundoInt',
      tinta: 'fundoTinta',
      /* A ESCALA INTEIRA, e não só o chão: o cartão, o degrau seguinte, o campo e a
         lateral foram pintados como uma família, e dessaturar um deles sozinho faria o
         cartão flutuar numa cor que não é a do chão em que ele está. */
      tokens: ['--bg', '--surface', '--surface-2', '--campo',
               '--marinho', '--marinho-esc', '--marinho-claro'],
      sobre: '--bg', tintas: TINTAS_DO_FUNDO },
    { id: 'botao', nome: 'Botões', cor: 'tema', intensidade: 'botaoInt',
      tinta: 'botaoTinta',
      /* DOIS TOKENS, e nao quatro. `--marca-roxo` e `--marca-verde` eram lidos por uma
         peca so' — a faixa de duas cores sob a logo da tela de entrada —, e ela saiu a
         pedido. Desde entao o grupo dos botoes repintava dois tokens que ninguem lia. */
      tokens: ['--brand', '--brand-hover'],
      sobre: '--brand', tintas: ['--sobre-brand'] },
    { id: 'usuario', nome: 'Caixa do usuário', cor: 'usuarioCor',
      intensidade: 'usuarioInt', tinta: 'usuarioTinta', tokens: ['--c-usuario'],
      sobre: '--c-usuario',
      tintas: ['--c-usuario-tinta', '--c-usuario-tinta2', '--c-usuario-tinta3'] }
  ];

  /* AS CORES DE TEXTO QUE CADA BLOCO OFERECE, a pedido.
   *
   * `automatica` É O PADRÃO E CONTINUA SENDO A CONTA: vazio quer dizer "deixa o sistema
   * resolver", que é o que já acontecia — branco ou quase-preto no topo, nos botões e na
   * caixa do usuário; e, no fundo, as quatro forças de texto medidas da folha.
   *
   * ESCOLHER UMA COR NÃO DESLIGA A CONTA DE CONTRASTE. A cor escolhida é o PONTO DE
   * PARTIDA: ela é empurrada em luz até alcançar o contraste necessário sobre aquela
   * superfície, e só então é escrita. Sem isso, um verde sobre o verde do topo seria
   * uma escolha de dois cliques que deixa um texto ilegível no galpão — e quem escolheu
   * não teria como saber. O matiz é respeitado; a legibilidade não é negociada.
   *
   * CLARA E ESCURA VÊM PRIMEIRO porque são as duas respostas que quase sempre servem, e
   * o quase-preto é o da paleta, não preto puro: ele foi escolhido para combinar com o
   * resto do sistema. */
  var TINTAS_LIVRES = {
    automatica: '',
    clara:      '#ffffff',
    escura:     '#0d1b2a',
    verde:      '#35d6a0',
    roxo:       '#a46ce7',
    ambar:      '#ef7b2f',
    azul:       '#5b9ef0',
    petroleo:   '#2c9b9f',
    cinza:      '#8d939c'
  };

  /* AS CORES QUE AS SUPERFÍCIES NOVAS OFERECEM. As duas antigas continuam com as listas
     delas — `TEMAS` para os botões e `FUNDOS` para o fundo —, porque aquelas não são
     cores soltas: cada uma é uma escala medida. */
  var CORES_LIVRES = {
    marca:     '',          /* vazio = segue a cor dos botões, que é como era antes */
    verde:     '#35d6a0',
    roxo:      '#a46ce7',
    ambar:     '#ef7b2f',
    azul:      '#5b9ef0',
    petroleo:  '#2c9b9f',
    cinza:     '#8d939c',
    gelo:      '#dce8f5'
  };

  function limitarIntensidade(v) {
    var n = Math.round(Number(v));
    if (!isFinite(n)) return INT_PADRAO;
    return Math.max(INT_MIN, Math.min(INT_MAX, n));
  }

  /* ---------- a conta da cor ----------
   * Hexadecimal para HSL e de volta. Só hexadecimal: é a forma em que a folha escreve
   * todos os tokens de cor, e uma função que aceitasse `rgb()` e nomes de cor estaria
   * resolvendo um caso que este projeto não tem. O que não for hexadecimal volta como
   * veio — melhor deixar a cor como está do que trocá-la por preto. */
  function hexParaHsl(hex) {
    var s = String(hex == null ? '' : hex).trim();
    if (s.charAt(0) !== '#') return null;
    if (s.length === 4) {
      s = '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) +
                s.charAt(3) + s.charAt(3);
    }
    if (s.length !== 7 || !/^#[0-9a-fA-F]{6}$/.test(s)) return null;
    var r = parseInt(s.slice(1, 3), 16) / 255;
    var g = parseInt(s.slice(3, 5), 16) / 255;
    var b = parseInt(s.slice(5, 7), 16) / 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var l = (max + min) / 2, h = 0, sat = 0;
    if (max !== min) {
      var d = max - min;
      sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = h / 6;
    }
    return { h: h, s: sat, l: l };
  }

  function hslParaHex(c) {
    function canal(p, q, t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    var r, g, b;
    if (c.s === 0) { r = g = b = c.l; }
    else {
      var q = c.l < 0.5 ? c.l * (1 + c.s) : c.l + c.s - c.l * c.s;
      var p = 2 * c.l - q;
      r = canal(p, q, c.h + 1 / 3);
      g = canal(p, q, c.h);
      b = canal(p, q, c.h - 1 / 3);
    }
    function doisDigitos(v) {
      var n = Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16);
      return n.length === 1 ? '0' + n : n;
    }
    return '#' + doisDigitos(r) + doisDigitos(g) + doisDigitos(b);
  }

  /* O HEXADECIMAL EM TRES NUMEROS, para quem precisa de alfa. Devolve vazio para o que
     nao for hexadecimal: melhor a folha manter a tripla que ela ja' tinha do que receber
     "NaN,NaN,NaN" e a faixa nascer sem cor nenhuma. */
  function hexParaTripla(hex) {
    var s = String(hex == null ? '' : hex).trim();
    if (s.length === 4 && s.charAt(0) === '#') {
      s = '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) +
                s.charAt(3) + s.charAt(3);
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(s)) return '';
    return parseInt(s.slice(1, 3), 16) + ',' + parseInt(s.slice(3, 5), 16) + ',' +
           parseInt(s.slice(5, 7), 16);
  }

  /* A SATURAÇÃO **E** A LUZ, e a luz foi o conserto.
   *
   * Mexer só na saturação era seguro e praticamente INVISÍVEL: numa cor quase neutra não
   * há saturação para esticar. Medido no branco gelo, que é o que estava escolhido na
   * tela: de 60% a 140% a cor ia de `#f0f2f5` a `#ecf2f9` — três dígitos de diferença
   * que ninguém enxerga. Um controle que não faz nada é pior do que controle nenhum:
   * quem arrasta conclui que o sistema está quebrado.
   *
   * ENTÃO A LUZ ENTRA, e com ela volta o perigo que a versão anterior evitava: quem
   * manda no contraste é a luz. A resposta não é não mexer — é mexer E RECALCULAR A
   * TINTA. É o que `ajustarTinta` faz logo abaixo, e o que a bancada mede em toda cor,
   * em toda intensidade.
   *
   * ================= O CONSERTO DE AGORA, e por que o anterior não bastou ===========
   *
   * A REGRA ERA "MAIS INTENSO É MAIS ELE MESMO": o escuro escurecia, o claro clareava,
   * com um passo fixo e um teto em 0,985. Parecia simétrica e não era — porque AS
   * ESCALAS DESTE PROJETO MORAM NAS PONTAS. O branco gelo tem o `--bg` em luz 0,951 e o
   * `--surface` em 1,0: acima deles não há nada. "Mais claro que branco" é um pedido sem
   * resposta, e o passo fixo batia no teto antes do meio do curso.
   *
   * O QUE SE VIA NA TELA, e foi o que relataram: do 100% para cima o fundo parava de
   * mudar, e o cartão — que é branco — ANDAVA PARA TRÁS, virando `#fbfbfb` quando a
   * intensidade SUBIA, porque o teto de 0,985 puxava o branco puro para baixo. Um
   * controle que não anda é ruim; um que anda ao contrário faz quem usa duvidar do que
   * está vendo.
   *
   * ENTÃO O RUMO É UM SÓ: mais intensidade é mais COR — mais saturada e mais funda;
   * menos intensidade é mais LAVADA, na direção do branco. Os botões já se comportavam
   * assim (a cor deles é escura em todo tema), e foi para eles que apontaram dizendo que
   * ali funcionava. A palavra passa a querer dizer a mesma coisa nos quatro grupos.
   *
   * E O PASSO ENCOLHE PERTO DA PONTA, em vez de ser cortado por um teto. O limitador é
   * `folga / (folga + |passo|)`: com espaço de sobra ele quase não tira nada do passo, e
   * quando a folga acaba ele o reduz na mesma proporção. Nunca chega a 0 nem a 1, então
   * o matiz nunca se perde, e — o que importa — NUNCA EMPATA DOIS ENTALHES VIZINHOS nem
   * inverte o sentido no meio do curso. Medido em todos os tokens das cinco escalas e
   * dos quatro temas: zero inversões, e o único lugar em que dois entalhes dão a mesma
   * cor é o `--surface` do gelo abaixo de 100%, que é branco puro — e acima do branco
   * não há para onde ir.
   *
   * O PASSO É 0,35 E NÃO 0,18, e o número é medido: o limitador come parte dele, e com
   * 0,18 cinco tokens do gelo andavam menos de 0,10 de luz de ponta a ponta — pouco
   * demais para se ver num fundo. Com 0,35, o menor curso de todos passa de 0,10 e o
   * mais escuro do 140% ainda guarda o matiz (`#010c0d`, e não preto). */
  var PASSO_LUZ = 0.35;
  function corComIntensidade(hex, intensidade) {
    var c = hexParaHsl(hex);
    if (!c) return hex;
    var k = limitarIntensidade(intensidade) / 100;
    c.s = Math.max(0, Math.min(1, c.s * k));
    /* `if (bruto)` NÃO É ZELO: em 100% o passo é zero, e a conta da folga seria 0/0 —
       `NaN` na luz, e `hslParaHex` devolvendo algo que `hexParaHsl` não lê de volta. O
       100% tem de sair IDÊNTICO ao valor medido, e sair é não fazer conta nenhuma. */
    var bruto = (k - 1) * PASSO_LUZ;
    if (bruto) {
      var folga = bruto > 0 ? c.l : (1 - c.l);
      c.l = c.l - bruto * folga / (folga + Math.abs(bruto));
    }
    return hslParaHex(c);
  }

  /* A TINTA SEGUE O FUNDO, e guarda o contraste que ela TINHA.
   *
   * As três forças de tinta deste projeto — `--txt`, `--txt2` e `--txt3` — não são três
   * cinzas quaisquer: cada uma foi medida contra o fundo dela, e a
   * distância entre elas é o que faz um rótulo pesar menos que um número sem sumir. Se o
   * fundo anda e a tinta fica, essa hierarquia inteira se desfaz — e o primeiro a sumir
   * é o mais fraco, que é o que ninguém vai notar que sumiu.
   *
   * ENTÃO O ALVO NÃO É 4,5:1: é o contraste que AQUELA tinta tinha em 100%. A tinta é
   * empurrada na direção que aumenta o contraste até reencontrá-lo. Assim o fundo muda e
   * a leitura continua a mesma — inclusive a diferença entre as quatro.
   *
   * A BUSCA VARRE A ESCALA INTEIRA, e não empurra para um lado só. Ela empurrava: para
   * CIMA se o fundo era escuro, para baixo se era claro, parando no primeiro tom que
   * alcançasse o alvo. Isso tem dois buracos, e os dois apareceram quando a cor do texto
   * passou a ser escolhida à mão:
   *
   *   · QUEM JÁ PASSA NÃO ANDAVA. Branco sobre o azul escuro já dá 13,38:1, então as
   *     QUATRO forças voltavam branco — a hierarquia inteira virava uma cor só, e some a
   *     diferença entre um número e o rótulo dele. Era o caso mais fácil de acontecer:
   *     basta escolher "clara" num fundo escuro.
   *   · QUEM NÃO ALCANÇA PARA O LADO ERRADO desistia. Branco sobre o verde do botão dá
   *     3,12:1, e "mais claro que branco" não existe — a função devolvia o branco
   *     ilegível e o piso de 4,5:1 que esta tela promete ficava por escrever.
   *
   * ENTÃO ELA PROCURA O TOM MAIS PRÓXIMO DO ALVO QUE AINDA O ALCANÇA, nos dois sentidos.
   * "Mais próximo" é o que preserva a hierarquia — cada uma das quatro reencontra o
   * contraste DELA, em vez de todas irem para o extremo —, e "nos dois sentidos" é o que
   * garante o piso quando o lado natural está sem espaço.
   *
   * SEM NENHUM QUE ALCANCE, vai o de MAIOR contraste: é o melhor que aquela cor pode
   * fazer sobre aquele fundo, e devolver o pedido intacto seria devolver texto ilegível.
   *
   * 101 PASSOS, de 1% — fino o bastante para não dar salto visível, e barato o bastante
   * para rodar nas quatro tintas a cada arrasto do cursor. */
  function ajustarTinta(tinta, fundo, alvo) {
    var c = hexParaHsl(tinta);
    if (!c || !hexParaHsl(fundo)) return tinta;
    /* O LADO DA ESCALA EM QUE A COR ESCOLHIDA JA' ESTA' e' preferido, e isto e' o que
       respeita a intencao: quem escolhe "clara" quer texto claro. Sem a preferencia, a
       busca pegava o tom mais perto do alvo — que num fundo medio costuma ser o do lado
       ESCURO —, e "clara" devolvia cinza-chumbo. Quando o lado escolhido nao alcanca o
       piso (branco sobre o verde do botao da' 3,12:1, e nao ha nada mais claro que
       branco), o outro lado entra: e' a mesma decisao que `tintaSobre` toma sozinha no
       caso automatico, e preferir ilegivel seria preferir nada. */
    var acima = c.l >= 0.5;
    var melhor = null, sobra = Infinity;
    var ladoCerto = null, sobraLado = Infinity;
    var maior = null, maiorC = -1;
    for (var i = 0; i <= 100; i++) {
      var l = i / 100;
      var cand = hslParaHex({ h: c.h, s: c.s, l: l });
      var k = contraste(cand, fundo);
      if (k > maiorC) { maiorC = k; maior = cand; }
      if (k < alvo) continue;
      if (k - alvo < sobra) { sobra = k - alvo; melhor = cand; }
      if ((l >= 0.5) === acima && k - alvo < sobraLado) {
        sobraLado = k - alvo; ladoCerto = cand;
      }
    }
    return ladoCerto || melhor || maior;
  }

  /* A TINTA QUE VAI EM CIMA sai da luminância da cor, e não de uma tabela por tema. Era
     por tabela: cada tema trazia o seu `--sobre-brand` escrito à mão, e funcionava
     enquanto as cores eram quatro. Com cor livre e intensidade, a primeira combinação
     que ninguém previu nasceria com texto branco sobre fundo claro — e quem escolheu não
     teria como saber que acabou de deixar um botão ilegível no galpão. */
  function luminancia(hex) {
    var c = hexParaHsl(hex);
    if (!c) return 1;
    var s = String(hex).trim();
    if (s.length === 4) {
      s = '#' + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2) +
                s.charAt(3) + s.charAt(3);
    }
    function canal(v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * canal(parseInt(s.slice(1, 3), 16)) +
           0.7152 * canal(parseInt(s.slice(3, 5), 16)) +
           0.0722 * canal(parseInt(s.slice(5, 7), 16));
  }

  function contraste(a, b) {
    var la = luminancia(a), lb = luminancia(b);
    var claro = Math.max(la, lb), escuro = Math.min(la, lb);
    return (claro + 0.05) / (escuro + 0.05);
  }

  /* BRANCO OU QUASE-PRETO, o que tiver mais contraste. Não há terceira opção: um cinza
     médio perderia dos dois em cima de qualquer cor. */
  var PISO_TINTA = 4.5;
  function tintaSobre(hex) {
    var claro = contraste(hex, '#ffffff');
    var macio = contraste(hex, '#0d1b2a');
    if (claro >= macio) return claro >= PISO_TINTA ? '#ffffff' : '#000000';
    /* O QUASE-PRETO DA PALETA E' O PREFERIDO enquanto ele PASSA: ele foi escolhido para
       combinar com o resto, e trocar por preto puro onde não faz falta endureceria a
       tela inteira. Onde ele não alcança os 4,5:1 — e há cor em que não alcança, o
       petróleo a 60% dá 4,14 —, o preto puro entra, porque nenhum tom mais claro que ele
       chegaria lá. Medido, e não suposto: há uma bancada que varre cada cor em cada
       intensidade do controle. */
    return macio >= PISO_TINTA ? '#0d1b2a' : '#000000';
  }

  /* O ESTADO DAS QUATRO SUPERFÍCIES. Espelhado no armazenamento local pela mesma razão
     do tema e do fundo: a tela abre com a última escolha conhecida em vez de piscar na
     cor de fábrica e trocar quando o servidor responde. */
  var APARENCIA = { topoCor: '', topoInt: INT_PADRAO, topoTinta: '',
                    fundoInt: INT_PADRAO, fundoTinta: '',
                    botaoInt: INT_PADRAO, botaoTinta: '',
                    usuarioCor: '', usuarioInt: INT_PADRAO, usuarioTinta: '' };

  (function () {
    try {
      var g = localStorage.getItem('qdc_aparencia');
      if (g) {
        var o = JSON.parse(g) || {};
        Object.keys(APARENCIA).forEach(function (k) {
          if (o[k] !== undefined) APARENCIA[k] = o[k];
        });
      }
    } catch (e) {}
  })();

  function aparenciaAtual() {
    var fora = {};
    Object.keys(APARENCIA).forEach(function (k) { fora[k] = APARENCIA[k]; });
    return fora;
  }

  /* TUDO O QUE FOI ESCRITO SAI ANTES. É a linha que impede o defeito mais sorrateiro
     daqui: o 100% de cada token é o valor que a FOLHA define, e ele é lido com
     `getComputedStyle`. Com um override anterior ainda no lugar, a leitura devolveria a
     cor JÁ saturada — e cada visita à tela saturaria de novo em cima da anterior. Em
     três aberturas a cor estaria irreconhecível, e nada na tela diria por quê. */
  /* A LISTA DO QUE SAI E' A MESMA DO QUE ENTRA, e por isso ela e' DERIVADA das
     superficies. Era escrita a' mao aqui embaixo, e uma tinta nova so' seria apagada se
     alguem lembrasse de vir ate' este bloco — e o que nao se apaga acumula, que e'
     justamente o defeito que esta funcao existe para evitar.
     `--c-topo-rgb` FICA ESCRITO: ele nao e' cor de superficie nem tinta, e' a MESMA cor
     da faixa em outra forma (`rgba()` nao aceita hexadecimal dentro). Nao ha lista de
     onde deriva-lo. */
  function limparSuperficies(raiz) {
    SUPERFICIES.forEach(function (s) {
      s.tokens.concat(s.tintas).forEach(function (t) { raiz.style.removeProperty(t); });
    });
    raiz.style.removeProperty('--c-topo-rgb');
  }

  /* A COR BASE DE UMA SUPERFÍCIE: a escolhida, quando há; senão, a que a folha já traz.
     É isso que faz "segue a marca" não ser um caso especial — é simplesmente não
     escolher, e aí o valor medido manda. */
  /* A COR QUE A FOLHA DA' PARA UM TOKEN, atravessando UM `var()`.
   *
   * `--c-usuario` nasce como `var(--campo)` — ela SEGUE o fundo enquanto ninguem escolher
   * outra coisa. E `getComputedStyle` devolve propriedade personalizada como ela foi
   * ESCRITA: a leitura volta com o texto `var(--campo)`, e nao com a cor. Sem atravessar,
   * a intensidade da caixa do usuario nao fazia nada — `corComIntensidade` recebia um
   * texto que nao e' hexadecimal e devolvia o mesmo texto, sem erro nenhum.
   *
   * UM NIVEL SO', de proposito: e' o que o projeto tem, e uma cadeia de `var()` dentro de
   * `var()` seria um problema inventado aqui para ser resolvido aqui. */
  function corLida(lidos, token) {
    var v = String(lidos.getPropertyValue(token) || '').trim();
    var m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v);
    if (m) v = String(lidos.getPropertyValue(m[1]) || '').trim();
    return v;
  }

  function baseDaSuperficie(s, raiz, lido) {
    var escolhida = CORES_LIVRES[String(APARENCIA[s.cor] || '')];
    if (s.id === 'topo' || s.id === 'usuario') {
      if (escolhida) return escolhida;
    }
    return lido;
  }

  /* OS CONTROLES QUE O NAVEGADOR DESENHA — o ícone do calendário, a lista de um
   * <select>, a barra de rolagem — SEGUEM O CAMPO EM QUE ESTÃO, MEDIDO.
   *
   * Era só a folha: `color-scheme:light` no fundo claro, `dark` nos outros. Bastava
   * enquanto os fundos eram cinco escalas fixas; com cor e intensidade livres, um fundo
   * pode clarear ou escurecer sem trocar de nome, e o ícone ficaria da cor do campo.
   * Pior: um `color-scheme` errado não dá erro nenhum — o calendário continua lá, só
   * que invisível, e quem não sabe que ele existe não o procura.
   *
   * MEDE `--campo`, e não `--bg`: o ícone mora DENTRO do campo, e é contra ele que tem
   * de aparecer. CLARO OU ESCURO pelo maior contraste com preto ou com branco — a
   * mesma pergunta que o navegador responde ao escolher a cor do ícone. */
  function ajustarEsquemaNativo() {
    if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') return '';
    var raiz = document.documentElement;
    raiz.style.removeProperty('color-scheme');
    var campo = corLida(getComputedStyle(raiz), '--campo');
    if (!campo || campo.charAt(0) !== '#') return '';
    var esquema = contraste(campo, '#000000') >= contraste(campo, '#ffffff') ? 'light' : 'dark';
    raiz.style.setProperty('color-scheme', esquema);
    return esquema;
  }

  function aplicarSuperficies(guardar) {
    if (typeof document === 'undefined') return aparenciaAtual();
    var raiz = document.documentElement;
    /* QUEM MEXEU, para a volta nao escrever o que ninguem pediu. A tripla da faixa e as
       tintas que vao em cima das cores eram escritas SEMPRE, e com tudo no padrao a
       folha deixava de ser o 100% para elas tres — foi a bancada do aplicador que
       achou, rodando com tudo em 100% e encontrando duas variaveis escritas. */
    var mexeu = {};
    limparSuperficies(raiz);

    /* AS TINTAS DE TODOS OS BLOCOS SAO LIDAS ANTES DE QUALQUER COISA, com o contraste
       que cada uma TINHA contra a superficie em que ela cai.
       ERA SO' O FUNDO, e a leitura morava DENTRO do laco das cores: so' acontecia quando
       a intensidade do fundo mudava. Com a COR DO TEXTO escolhida e o fundo parado nao
       havia leitura nenhuma, logo nao havia alvo, e as forcas de um bloco virariam todas
       a mesma cor — some a diferenca entre um numero e o rotulo dele.
       E TEM DE SER AQUI, depois de `limparSuperficies` e antes de tudo: lida depois, a
       referencia ja' seria a nova, e a conta mediria a distancia dela para ela mesma. */
    var lidoAntes = getComputedStyle(raiz);
    var alvos = {};
    SUPERFICIES.forEach(function (s) {
      var sobreAntes = corLida(lidoAntes, s.sobre);
      alvos[s.id] = s.tintas.map(function (t) {
        var cor = corLida(lidoAntes, t);
        return { token: t, cor: cor, alvo: contraste(cor, sobreAntes) };
      });
    });

    SUPERFICIES.forEach(function (s) {
      /* A LEITURA E' REFEITA A CADA SUPERFICIE, e a ordem da lista passa a importar: a
         caixa do usuario nasce seguindo `--campo`, que e' do FUNDO. Lida uma vez so', no
         comeco, ela pegaria o campo de ANTES da intensidade do fundo — e com o fundo a
         120% e a caixa a 100% a caixa ficaria num tom que nao e' o de nenhum dos dois.
         Por isso o fundo vem antes dela na lista. */
      var lidos = getComputedStyle(raiz);
      var intensidade = limitarIntensidade(APARENCIA[s.intensidade]);
      var escolhida = CORES_LIVRES[String(APARENCIA[s.cor] || '')];
      var trocaCor = (s.id === 'topo' || s.id === 'usuario') && !!escolhida;
      /* NADA A FAZER é o caso mais comum, e ele não escreve nada: a folha continua
         sendo a fonte da verdade para quem não mexeu em nada. */
      if (intensidade === INT_PADRAO && !trocaCor) return;
      mexeu[s.id] = true;
      s.tokens.forEach(function (t) {
        var base = trocaCor ? escolhida : corLida(lidos, t);
        if (!base) return;
        raiz.style.setProperty(t, corComIntensidade(base, intensidade));
      });
    });

    /* A TINTA DEPOIS DAS CORES, e lida de novo: ela tem de sair da cor que ficou
       valendo, e não da que estava lá antes. Calculada junto, ela responderia pelo valor
       anterior — e o botão sairia com a tinta da cor que acabou de ser trocada. */
    var agora = getComputedStyle(raiz);
    /* A TRIPLA ANDA COLADA NA COR. Os gradientes da faixa precisam de ALFA, e `rgba()`
       nao aceita hexadecimal dentro — por isso a mesma cor viaja em duas formas. Escrita
       noutro lugar, ela seria a cor de ANTES enquanto o hexadecimal ja' era o novo, e a
       faixa sairia com dois verdes diferentes no mesmo gradiente. */
    if (mexeu.topo) {
      var tri = hexParaTripla(corLida(agora, '--c-topo'));
      if (tri) raiz.style.setProperty('--c-topo-rgb', tri);
    }

    /* ---- A COR DO TEXTO DE CADA BLOCO ----
     *
     * O VALOR MEDIDO FICA enquanto ninguém mexe no grupo: as tintas de fábrica foram
     * escolhidas à mão, e trocá-las por um cálculo mudaria a tela de quem não pediu
     * nada. Recalculadas só quando a cor do bloco mudou, ou quando alguém ESCOLHEU uma
     * cor de texto para ele.
     *
     * A LISTA DE PARES SAIU DAQUI: ela repetia, escrita à mão, o que cada superfície já
     * sabe dizer (`sobre` e `tintas`). Com ela, acrescentar um bloco significava lembrar
     * de dois lugares, e o bloco novo nasceria pintado e sem texto.
     *
     * A COR ESCOLHIDA É O PONTO DE PARTIDA, E NÃO A PALAVRA FINAL. Ela é empurrada em
     * luz até alcançar o contraste necessário, e só então escrita: o matiz é respeitado,
     * a legibilidade não é negociada. Um verde sobre o verde do topo seria uma escolha
     * de dois cliques que deixa texto ilegível no galpão — e quem escolheu não teria
     * como saber. */
    SUPERFICIES.forEach(function (s) {
      var escolhidaTinta = TINTAS_LIVRES[String(APARENCIA[s.tinta] || '')];
      if (!mexeu[s.id] && !escolhidaTinta) return;
      var sobre = corLida(agora, s.sobre);
      if (!sobre || sobre.charAt(0) !== '#') return;
      /* CADA FORÇA GUARDA O ALVO QUE TINHA, e é isso que faz a hierarquia sobreviver:
         a cor escolhida entra como MATIZ, e a luz dela é ajustada até reencontrar o
         contraste daquela força em particular. Com um alvo só para todas, escolher uma
         cor achataria o bloco e o rótulo pesaria igual ao número.
         É O MESMO CAMINHO PARA OS QUATRO BLOCOS. Eram dois — um para o fundo, com alvo
         próprio, e outro para os outros três, que jogavam todas as tintas do bloco na
         mesma cor. O segundo caminho era o que não tinha o que dizer sobre hierarquia,
         e os blocos do topo e da caixa do usuário têm três forças cada um. */
      (alvos[s.id] || []).forEach(function (x) {
        if (!x.cor) return;
        raiz.style.setProperty(x.token,
          ajustarTinta(escolhidaTinta || x.cor, sobre, x.alvo));
      });
    });

    /* DEPOIS DE TUDO PINTADO: a intensidade do fundo acabou de mexer em `--campo`. */
    ajustarEsquemaNativo();
    if (guardar !== false) {
      try { localStorage.setItem('qdc_aparencia', JSON.stringify(APARENCIA)); } catch (e) {}
    }
    return aparenciaAtual();
  }

  /* MUDAR UMA SUPERFÍCIE é escrever no estado e reaplicar TODAS. Aplicar só a que mudou
     parece mais barato e está errado: a limpeza que evita o acúmulo tira as quatro, e
     reaplicar uma deixaria as outras três sem override até a próxima visita. */
  function mudarSuperficie(mudanca, guardar) {
    mudanca = mudanca || {};
    Object.keys(APARENCIA).forEach(function (k) {
      if (mudanca[k] === undefined || mudanca[k] === null) return;
      APARENCIA[k] = /Int$/.test(k) ? limitarIntensidade(mudanca[k])
                                    : String(mudanca[k]);
    });
    return aplicarSuperficies(guardar);
  }

  /* O QUE VEIO DO SERVIDOR MANDA. Chamada a cada carga e a cada atualização dos dados:
     trocada a cor no escritório, a máquina do galpão acompanha sem ninguém ir até lá.
     Config sem as chaves — banco novo, ou ninguém escolheu ainda — cai no padrão, e não
     deixa a tela com o que estivesse guardado antes. */
  /* A VOZ DA NARRACAO E' DA EMPRESA, pela mesma razao do tema e do fundo: uma escolha
     so' para todas as telas do galpao. Ela vem da config e e' deixada no armazenamento
     do dominio, porque quem a LE e' o tutorial — uma pagina solta, que roda sem rede e
     sem cadastro de proposito, e que ja le' a sessao por este mesmo caminho.
     GUARDADA PELO NOME, e nao por um numero: a lista de vozes muda de ordem entre
     aparelhos, e o indice 2 de uma maquina e' outra voz na maquina do lado. */
  function guardarVozNarracao(nome) {
    try {
      if (nome) localStorage.setItem('qdc_voz', String(nome));
      else localStorage.removeItem('qdc_voz');
    } catch (e) {}
  }

  function aplicarAparencia(config) {
    var c = config || {};
    aplicarTema(c.tema);
    aplicarFundo(c.fundo);
    guardarVozNarracao(c.vozNarracao);
    /* DEPOIS DOS DOIS, e a ordem é a regra inteira: a intensidade satura o valor que a
       FOLHA define para cada token, e quem decide esse valor é o `data-tema`/`data-fundo`
       que as duas linhas acima acabaram de escrever. Chamado antes, este leria a cor do
       tema ANTERIOR e saturaria a cor errada — e a tela abriria num tom que ninguém
       escolheu. */
    mudarSuperficie(c);
  }

  /* OUTRA ABA TROCOU: esta acompanha sem F5. Sem isto, quem deixa o painel aberto numa
     aba e os Ajustes noutra fica com duas cores na mesma máquina, e a segunda parece
     não ter salvado. O `false` é o que impede o eco — guardando de novo, as duas abas
     ficariam avisando uma à outra em círculo. */
  window.addEventListener('storage', function (e) {
    if (e.key === 'qdc_tema' && e.newValue) aplicarTema(e.newValue, false);
    if (e.key === 'qdc_fundo' && e.newValue) aplicarFundo(e.newValue, false);
    if (e.key === 'qdc_aparencia' && e.newValue) {
      try { mudarSuperficie(JSON.parse(e.newValue), false); } catch (err) {}
    }
  });


  function cache(nome, valor) {
    if (valor === undefined) {
      try { return JSON.parse(localStorage.getItem(KEY_CACHE + nome) || 'null'); } catch (e) { return null; }
    }
    localStorage.setItem(KEY_CACHE + nome, JSON.stringify(valor));
    return valor;
  }

  /** Cadastros: usa cache imediatamente e atualiza em segundo plano. */
  function carregarDados() {
    var local = cache('dados');
    /* AQUI, e não em cada tela. `carregarDados` é por onde TODA página recebe a
       configuração — o app de campo, o painel e o extrato. Aplicado em cada uma, seria
       uma cópia por tela, e a que esquecesse ficaria na cor velha.
       O cache local entra junto: ele é a partida da PRÓXIMA abertura. */
    if (local && local.config) aplicarAparencia(local.config);
    var promessa = get({ acao: 'dados' }).then(function (r) {
      if (r && r.ok) { cache('dados', r); aplicarAparencia(r.config); return r; }
      throw new Error((r && r.erro) || 'Falha ao carregar cadastros.');
    });
    if (local) { promessa.catch(function () { }); return Promise.resolve(local).then(function (d) { promessa.then(function (n) { window.dispatchEvent(new CustomEvent('dadosAtualizados', { detail: n })); }).catch(function () { }); return d; }); }
    return promessa;
  }

  /* ---------------- utilitários ---------------- */

  /**
   * Ativo chega como booleano do Postgres, mas o histórico da planilha usava 'SIM'/'NAO'.
   * Sem este helper, `String(false) !== 'NAO'` deixava passar tudo como ativo.
   */
  function ativo(v) {
    if (v === false || v === 0) return false;
    var s = String(v === undefined || v === null ? '' : v).trim().toUpperCase();
    return !(s === 'NAO' || s === 'NÃO' || s === 'FALSE' || s === 'N' || s === '0');
  }

  /**
   * Ordem de leitura dos locais: galpão, filial, rota, cliente, fornecedor — e alfabética dentro de
   * cada grupo. O banco entrega por id, e id é ordem de cadastro: bastou nascer um galpão
   * novo para ele cair no fim da lista, longe dos outros galpões. Quem lê a tela procura
   * por tipo, não por quando a linha foi criada.
   *
   * Devolve um array novo: ordenar no lugar mexeria no cache compartilhado.
   */
  var ORDEM_TIPO = { GALPAO: 0, FILIAL: 1, ROTA: 2, CLIENTE: 3, FORNECEDOR: 4 };
  /* "teste" no nome afunda para o fim, antes de qualquer outro critério. A cópia da
     regra do servidor vive aqui de propósito: app.js não importa nada, e a alternativa
     seria uma chamada a mais só para ordenar uma lista. */
  function temTeste(v) { return /teste/i.test(String(v == null ? '' : v)); }
  function pesoTeste(v) { return temTeste(v) ? 1 : 0; }
  /* A matriz abre a lista, a pedido: é de onde a carga sai quase sempre, e ficava em
     quarto por acaso do alfabeto ("Filial ..." vem antes de "Matriz ..."). O peso do
     ensaio continua mandando mais: uma "Matriz Teste" segue no fim. */
  function pesoMatriz(v) { return /matriz/i.test(String(v == null ? '' : v)) ? 0 : 1; }

  /* A ROTA QUE TEM FILIAL COM O MESMO NOME SOME PARA TODOS (03/12/2026).
     Cópia da regra de `filialGemea`/`perfilUsaFilial` em api/_logica.js — o celular não
     carrega aquele arquivo, e o teste_api compara as duas. O servidor troca a rota pela
     filial de qualquer jeito; aqui é para a pessoa não ver duas opções da mesma praça. */
  function chaveDeNomeLocal(s) {
    var v = String(s == null ? '' : s);
    if (v.normalize) v = v.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return v.toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function semRotaGemea(lista, perfil) {
    /* TODOS OS PERFIS, como no servidor (PERFIS_QUE_USAM_A_FILIAL = null). O `perfil`
       continua no contrato para o dia em que voltar a ser restrito. */
    var filiais = {};
    (lista || []).forEach(function (l) {
      if (String(l.Tipo).toUpperCase() === 'FILIAL' && ativo(l.Ativo))
        filiais[chaveDeNomeLocal(l.Nome)] = 1;
    });
    return (lista || []).filter(function (l) {
      return !(String(l.Tipo).toUpperCase() === 'ROTA' &&
               filiais[chaveDeNomeLocal('Filial ' + l.Nome)]);
    });
  }

  function ordenarLocais(lista) {
    function peso(l) {
      var t = ORDEM_TIPO[String(l.Tipo).toUpperCase()];
      return t === undefined ? 9 : t;
    }
    return (lista || []).slice().sort(function (a, b) {
      return pesoTeste(a.Nome) - pesoTeste(b.Nome) ||
             pesoMatriz(a.Nome) - pesoMatriz(b.Nome) ||
             peso(a) - peso(b) ||
             String(a.Nome).localeCompare(String(b.Nome), 'pt-BR');
    });
  }

  /** Lista qualquer com campo Nome: ensaio no fim, alfabética dentro de cada grupo. */
  /* COMO ESTA PESSOA E CHAMADA NA OPERACAO — a mesma regra que o servidor usa, e o
     mesmo motivo de ela existir: no galpao o motorista e 'Isaque', e e assim que quem
     lanca o procura numa lista de treze nomes; no cadastro, na CNH e no relatorio ele e
     'Isaque <sobrenome>'.
     SEM APELIDO E O NOME INTEIRO, e nao vazio — a maioria nao vai ter apelido, e uma
     lista com linhas em branco e pior do que uma lista com nomes longos. */
  /* ================= EM QUE SENTIDO O MOTORISTA ATENDE ESTA ROTA =================
   *
   * `Rotas` diz QUAIS rotas. Isto responde, para uma delas, se ele faz a saida, a
   * entrada ou as duas.
   *
   * AUSENTE QUER DIZER AMBAS, e e' por isso que ninguem perde nada: a rota marcada
   * sempre valeu para os dois sentidos, e quem nunca abrir este campo continua
   * exatamente como estava.
   *
   * SO' O TIPO FORNECEDOR tem sentido por rota. Para os outros, um sentido gravado por
   * engano — numa troca de tipo, por exemplo — nao pode passar a esconder o motorista
   * de metade da operacao sem ninguem ter pedido.
   *
   * A MESMA REGRA ESTA' NO SERVIDOR (`_logica.js`), e as duas tem de concordar: esta
   * monta a lista do celular, e a de la' responde por quem pergunta pela API. */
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
    /* SEM SENTIDO PERGUNTADO, nao ha o que filtrar: responder "nao" ali esconderia o
       motorista de uma tela que nem pergunta isso. */
    if (s !== 'saida' && s !== 'entrada') return true;
    var dele = sentidoDaRota(motorista, rotaId);
    return dele === 'ambas' || dele === s;
  }

  /* ================= A PLACA =================
   *
   * UMA FORMA SO', e e' esta: sem traco, sem espaco, maiuscula. E' a mesma conta que o
   * servidor faz ao gravar (`placa()` no `_logica.js`) e a mesma do indice unico do
   * banco — se a tela limpasse de um jeito e o banco de outro, "kks-1330" e "KKS1330"
   * entrariam como dois carros que a tela mostra iguais.
   *
   * DOIS FORMATOS VALEM: o antigo, ABC1234, e o Mercosul, ABC1D23. Aceitar qualquer
   * texto faria a coluna Veiculo virar campo livre — "caminhao do ze" numa planilha de
   * placas —, e quem fosse procurar por placa nao acharia nada.
   *
   * VAZIO NAO E' INVALIDO: ha lancamento sem veiculo, e quem decide se o campo e'
   * obrigatorio e' o formulario, nao esta funcao. */
  var PLACA_RE = /^[A-Z]{3}[0-9][0-9A-Z][0-9]{2}$/;

  function placaLimpa(v) {
    return String(v == null ? '' : v).replace(/[-\s]/g, '').trim().toUpperCase();
  }

  function placaValida(v) {
    var p = placaLimpa(v);
    return !p || PLACA_RE.test(p);
  }

  function comoChamar(m) {
    var ap = String((m && m.Apelido) || '').trim();
    return ap || String((m && m.Nome) || '').trim();
  }

  /* NOME E SOBRENOME, para onde o espaco e curto: a saudacao e o rodape.
     O PRIMEIRO E O ULTIMO, e nao os dois primeiros — 'Jose Carlos da Silva Urbano' pelos
     dois primeiros vira 'Jose Carlos', que e como ninguem o chama.
     UM NOME SO CONTINUA SENDO ELE MESMO: a regra nao inventa sobrenome. */
  function nomeESobrenome(nome) {
    var p = String(nome || '').trim().split(/\s+/).filter(function (x) { return x !== ''; });
    if (p.length < 2) return p[0] || '';
    return p[0] + ' ' + p[p.length - 1];
  }

  /**
   * O FILTRO RAPIDO DO DIA, ligado a um par de campos de data.
   *
   * "O que foi lancado hoje" e a pergunta que quem esta no patio faz mais vezes, e
   * responde-la custava mexer nos dois campos num teclado de celular: duas roletas,
   * quatro toques, e o risco de deixar um deles no mes errado.
   *
   * ELE VOLTA SOZINHO. Um botao que so' vai obriga a digitar as duas datas a mao para
   * desfazer UM toque — que e' exatamente o custo que ele veio tirar.
   *
   * O DIA E' O DA OPERACAO, e nao o do aparelho: e' o mesmo dia que o servidor usa para
   * carimbar o lancamento. Num celular com o fuso errado — e no galpao isso acontece —
   * "hoje" pelo aparelho nao acha o que a pessoa acabou de lancar.
   *
   * AQUI, E NAO EM CADA TELA. Ele nasceu dentro do `index.html` e a segunda tela que
   * precisou dele — a conciliacao, no painel — teria copiado as vinte linhas: duas
   * copias divergem no primeiro ajuste que so' uma receber, e a terceira tela nasceria
   * com a versao que estivesse mais a mao.
   */
  /* O BOTAO ESTA LIGADO? A resposta sai dos CAMPOS, e nao de uma lembranca guardada.
     Guardada, ela mente na primeira vez que a pessoa mexe nas datas a mao: o botao fica
     marcado sobre um periodo que ja nao e' hoje, e o unico jeito de desmarca-lo e'
     toca-lo — o que muda as datas de novo.
     Esta metade veio da versao de Movimentos, que ja fazia certo. */
  function ehHoje(idDe, idAte) {
    var de = document.getElementById(idDe), ate = document.getElementById(idAte);
    if (!de || !ate) return false;
    var h = hojeOperacao();
    return de.value === h && ate.value === h;
  }

  function marcarBotaoHoje(idBotao, idDe, idAte) {
    var b = document.getElementById(idBotao);
    if (b) b.setAttribute('aria-pressed', ehHoje(idDe, idAte) ? 'true' : 'false');
  }

  /**
   * O FILTRO RAPIDO DO DIA, ligado a um par de campos de data.
   *
   * "O que foi lancado hoje" e a pergunta que quem esta no patio faz mais vezes, e
   * responde-la custava mexer nos dois campos num teclado de celular: duas roletas,
   * quatro toques, e o risco de deixar um deles no mes errado.
   *
   * ELE VOLTA SOZINHO. Um botao que so' vai obriga a digitar as duas datas a mao para
   * desfazer UM toque — que e' exatamente o custo que ele veio tirar. Volta para o
   * periodo que estava ANTES; sem um anterior — a tela abriu ja' em hoje —, volta para o
   * padrao que a tela passar.
   *
   * O DIA E' O DA OPERACAO, e nao o do aparelho: e' o mesmo dia que o servidor usa para
   * carimbar o lancamento. Num celular com o fuso errado — e no galpao isso acontece —
   * "hoje" pelo aparelho nao acha o que a pessoa acabou de lancar.
   *
   * AQUI, E NAO EM CADA TELA. Havia DUAS implementacoes disto quando a terceira tela foi
   * pedida: a de Movimentos lia o estado dos campos (certo) e voltava sempre ao padrao; a
   * do app de campo lembrava o periodo anterior (certo) e guardava o estado numa
   * variavel, que mentia assim que alguem mexesse nas datas a mao. Cada uma tinha metade
   * da razao, e nenhuma sabia da outra.
   */
  function ligarBotaoHoje(idBotao, idDe, idAte, aoMudar, padrao) {
    var b = document.getElementById(idBotao);
    if (!b) return;
    var antes = null;
    b.addEventListener('click', function () {
      var de = document.getElementById(idDe), ate = document.getElementById(idAte);
      if (!de || !ate) return;
      if (ehHoje(idDe, idAte)) {
        if (antes) { de.value = antes[0]; ate.value = antes[1]; antes = null; }
        else if (padrao) padrao();
      } else {
        antes = [de.value, ate.value];
        de.value = hojeOperacao(); ate.value = hojeOperacao();
      }
      marcarBotaoHoje(idBotao, idDe, idAte);
      if (aoMudar) aoMudar();
    });
    marcarBotaoHoje(idBotao, idDe, idAte);
  }

  function ordenarPorNome(lista) {
    return (lista || []).slice().sort(function (a, b) {
      return pesoTeste(a.Nome) - pesoTeste(b.Nome) ||
             String(a.Nome || '').localeCompare(String(b.Nome || ''), 'pt-BR');
    });
  }

  /* ---------------- confirmação dentro da página ---------------- */

  /**
   * O `confirm()` do navegador nasce colado na barra de endereço, com o domínio no título
   * e longe de onde a pessoa clicou. Estes dois o substituem sem mexer em quem chama:
   * devolvem `true` enquanto falta confirmar e, no "sim", re-disparam o clique do botão.
   */
  function marcado(botao) {
    if (botao.dataset.confirmado === '1') { delete botao.dataset.confirmado; return true; }
    return false;
  }
  function refazer(botao) { botao.dataset.confirmado = '1'; botao.click(); }

  /** Pergunta na própria linha da lista, onde o dedo estava. */
  function precisaConfirmar(botao, texto) {
    if (marcado(botao)) return false;
    var celula = botao.parentNode;
    if (celula.querySelector('.confirmando')) return true;

    // Os botões originais só somem enquanto a pergunta existe: recriá-los perderia
    // os eventos já ligados neles.
    var antes = Array.prototype.slice.call(celula.children);
    antes.forEach(function (el) { el.style.display = 'none'; });

    var box = document.createElement('span');
    box.className = 'confirmando';
    var msg = document.createElement('span');
    msg.textContent = texto;
    var sim = document.createElement('button');
    sim.className = 'mini perigo'; sim.textContent = 'sim';
    var nao = document.createElement('button');
    nao.className = 'mini'; nao.textContent = 'não';
    box.appendChild(msg); box.appendChild(sim); box.appendChild(nao);

    function fechar() {
      if (box.parentNode) box.parentNode.removeChild(box);
      antes.forEach(function (el) { el.style.display = ''; });
    }
    nao.addEventListener('click', fechar);
    sim.addEventListener('click', function () { fechar(); refazer(botao); });
    celula.appendChild(box);
    nao.focus();
    return true;
  }

  /** Caixa sobre o conteúdo, para formulário — ali não existe "a linha". */
  /* LANÇAMENTO INCOMUM, perguntado ANTES da confirmação (07/12/2026, a pedido).
   * O servidor diz se o caminho ou o motorista + local nunca aconteceu nos últimos 60
   * dias (`avaliarLancamento`); a resposta entra na MESMA caixa de confirmação, que passa
   * a dizer "Registrar mesmo assim". É alerta: confirmar grava como sempre.
   * Devolve { esperar: true } enquanto pergunta — o chamador sai, e a resposta clica o
   * botão de novo. A resposta fica presa ao que foi perguntado (tipo, pontas, motorista):
   * mudou um campo, pergunta de novo.
   * SEM REDE, OU DEMORANDO MAIS DE 3,5s, SEGUE SEM AVISO. O app é usado no galpão, às
   * vezes sem sinal, e um alerta não pode segurar o lançamento que a fila guardaria. */
  function avisoIncomum(botao, c) {
    var itens = c.itens ? JSON.stringify(c.itens) : '';
    var sig = [c.tipo, c.origemId, c.destinoId, c.motorista, itens].join('|');
    if (botao._incSig === sig) {
      if (botao._incPronto) return { esperar: false, avisos: botao._incAvisos || [] };
      return { esperar: true };
    }
    botao._incSig = sig; botao._incPronto = false; botao._incAvisos = [];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      botao._incPronto = true; return { esperar: false, avisos: [] };
    }
    var feito = false;
    function fim(av) {
      if (feito || botao._incSig !== sig) return;
      feito = true; botao._incPronto = true; botao._incAvisos = av || [];
      botao.click();
    }
    setTimeout(function () { fim([]); }, 3500);
    get(lendo({ acao: 'avaliarLancamento', tipo: c.tipo, origemId: c.origemId,
                destinoId: c.destinoId, motorista: c.motorista || '', itens: itens }))
      .then(function (r) { fim(r && r.ok ? r.avisos : []); }, function () { fim([]); });
    return { esperar: true };
  }
  /* A frase que vai junto da confirmação, e o rótulo do botão. */
  function textoIncomum(avisos) {
    if (!avisos || !avisos.length) return '';
    var dup = avisos.some(function (a) { return a.tipo === 'duplicada'; });
    var soSaldo = avisos.every(function (a) { return a.tipo === 'saldo'; });
    return (dup ? ' ⚠ PODE SER CARGA REPETIDA: ' : soSaldo ? ' ⚠ CONFIRA A QUANTIDADE: ' : ' ⚠ LANÇAMENTO INCOMUM: ') +
      avisos.map(function (a) { return a.texto; }).join(' ') +
      (dup || soSaldo ? '' : ' Confira a origem, o destino e o motorista.');
  }

  /* A JANELA DO APP NO LUGAR DO prompt()/confirm() DO NAVEGADOR (29/12/2026, a pedido:
   * a caixa preta, com o endereço no título). Devolve uma promessa: null se desistiu, ou
   * { texto, opcao }. `o`: titulo, texto, opcoes [{id, rotulo, sim}] (a primeira já vem
   * marcada), campo {rotulo, valor, falta}, sim, nao, perigo. */
  function perguntar(o) {
    return new Promise(function (resolve) {
      var antes = document.activeElement;
      function no(tag, classe, texto) {
        var el = document.createElement(tag);
        if (classe) el.className = classe;
        if (texto) el.textContent = texto;
        return el;
      }
      var fundo = no('div', 'confirma-fundo pergunta-fundo');
      var cx = no('div', 'confirma-caixa pergunta');
      cx.setAttribute('role', 'dialog'); cx.setAttribute('aria-modal', 'true');
      cx.setAttribute('aria-label', o.titulo);
      cx.appendChild(no('h3', '', o.titulo));
      if (o.texto) cx.appendChild(no('p', '', o.texto));
      var escolhida = o.opcoes && o.opcoes.length ? o.opcoes[0].id : '';
      var sim = no('button', 'btn' + (o.perigo ? ' perigo' : ''), o.sim || 'Confirmar');
      var nao = no('button', 'btn neutro', o.nao || 'Voltar');
      sim.type = nao.type = 'button';
      (o.opcoes || []).forEach(function (op, i) {
        var rot = no('label', 'pergunta-opcao');
        var r = no('input'); r.type = 'radio'; r.name = 'pergunta-opcao'; r.value = op.id;
        r.checked = !i;
        r.addEventListener('change', function () {
          escolhida = op.id;
          if (op.sim) sim.textContent = op.sim;
        });
        rot.appendChild(r); rot.appendChild(no('span', '', op.rotulo));
        cx.appendChild(rot);
        if (!i && op.sim) sim.textContent = op.sim;
      });
      var campo = null, erro = null;
      if (o.campo) {
        var l = no('label', 'pergunta-rotulo', o.campo.rotulo);
        campo = no('input'); campo.type = 'text'; campo.value = o.campo.valor || '';
        campo.autocomplete = 'off';
        l.appendChild(campo); cx.appendChild(l);
        erro = no('p', 'pergunta-erro'); erro.hidden = true; cx.appendChild(erro);
      }
      var linha = no('div', 'linha-btn');
      linha.appendChild(sim); linha.appendChild(nao); cx.appendChild(linha);
      fundo.appendChild(cx);

      function fim(r) {
        document.removeEventListener('keydown', tecla, true);
        if (fundo.parentNode) fundo.parentNode.removeChild(fundo);
        if (antes && antes.focus) antes.focus();
        resolve(r);
      }
      function confirmar() {
        var v = campo ? String(campo.value).trim() : '';
        if (campo && !v) {
          erro.textContent = o.campo.falta || 'Preencha este campo.'; erro.hidden = false;
          campo.focus(); return;
        }
        fim({ texto: v, opcao: escolhida });
      }
      /* NA CAPTURA: o Esc desta janela não pode fechar também o que está por baixo. */
      function tecla(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fim(null); }
        else if (e.key === 'Enter' && e.target === campo) { e.preventDefault(); confirmar(); }
      }
      document.addEventListener('keydown', tecla, true);
      sim.addEventListener('click', confirmar);
      nao.addEventListener('click', function () { fim(null); });
      document.body.appendChild(fundo);
      (campo || sim).focus();
    });
  }

  function precisaConfirmarCaixa(botao, texto, rotuloSim, aoDesistir) {
    if (marcado(botao)) return false;

    var fundo = document.createElement('div');
    fundo.className = 'confirma-fundo';
    var cx = document.createElement('div');
    cx.className = 'confirma-caixa';
    var p = document.createElement('p');
    p.textContent = texto;
    var linha = document.createElement('div');
    linha.className = 'linha-btn';
    var sim = document.createElement('button');
    sim.className = 'btn'; sim.textContent = rotuloSim || 'Confirmar';
    var nao = document.createElement('button');
    nao.className = 'btn neutro'; nao.textContent = 'Cancelar';
    linha.appendChild(sim); linha.appendChild(nao);
    cx.appendChild(p); cx.appendChild(linha);
    fundo.appendChild(cx);

    function fechar() { if (fundo.parentNode) fundo.parentNode.removeChild(fundo); }
    function desistir() { fechar(); if (aoDesistir) aoDesistir(); }
    nao.addEventListener('click', desistir);
    fundo.addEventListener('click', function (e) { if (e.target === fundo) desistir(); });
    document.addEventListener('keydown', function esc(e) {
      if (e.key === 'Escape') { desistir(); document.removeEventListener('keydown', esc); }
    });
    sim.addEventListener('click', function () { fechar(); refazer(botao); });
    document.body.appendChild(fundo);
    sim.focus();
    return true;
  }

  function num(n) { return (Number(n) || 0).toLocaleString('pt-BR'); }
  /* O NUMERO COM CASA DECIMAL, e o arredondamento ANTES do texto.
   *
   * `90 - 63.2` da' `26.799999999999997` em qualquer JavaScript, e foi isso que apareceu
   * no cartao da Taxa de Retorno: "faltam 26.799999999999997 pontos". Nao e' defeito de
   * conta — e' como ponto flutuante binario guarda um decimal —, e por isso o conserto
   * nao e' na subtracao: e' aqui, na hora de virar texto. Qualquer outra subtracao de
   * numeros com virgula faria o mesmo, e agora todas passam por um lugar so'.
   *
   * E O SEPARADOR E' A VIRGULA, que e' como se escreve numero no Brasil. A taxa saia
   * com PONTO — `63.2%` — porque era um `Number` concatenado direto numa string, sem
   * passar por formatacao nenhuma. Duas notacoes no mesmo cartao, uma em cada linha.
   *
   * SEM ZERO A' TOA: 90 sai "90", e nao "90,0". O minimo e' zero casa e o maximo e' o
   * que se pede — quem le' "faltam 27 pontos" nao ganha nada com a virgula zero. */
  function dec(n, casas) {
    /* QUEM ARREDONDA E' O `toLocaleString`, e por isso nao ha um `Math.round` aqui.
       Havia: `Math.round(n * 10) / 10` antes da formatacao. A bancada mostrou que tirar
       aquela linha nao mudava uma unica saida — `maximumFractionDigits` ja' arredonda,
       e e' ele que decide. Linha que nenhuma prova consegue derrubar e' linha que mente
       sobre quem faz o trabalho. */
    var c = casas === undefined ? 1 : casas;
    return (Number(n) || 0).toLocaleString('pt-BR',
      { minimumFractionDigits: 0, maximumFractionDigits: c });
  }
  function dataBR(iso) {
    if (!iso) return '';
    var d = String(iso).slice(0, 10).split('-');
    return d.length === 3 ? d[2] + '/' + d[1] + '/' + d[0] : String(iso);
  }
  /* O CARIMBO de quando o lançamento foi gravado, na hora de quem está olhando.
   *
   * `dataBR` não serve aqui, e a diferença não é detalhe: ela recorta os dez primeiros
   * caracteres do texto, o que está certo para a data de referência — que é uma data
   * seca, sem hora nenhuma — e errado para o carimbo, que tem hora e fuso.
   *
   * O SERVIDOR RODA EM UTC, e o carimbo chega dele SEM MARCA DE FUSO: "2026-09-17T23:30:00"
   * é 23:30 em Londres, ou seja 20:30 no galpão. Entregue cru ao `new Date`, o navegador
   * lê esse texto como hora LOCAL e mostra 23:30 — três horas adiante, e na véspera
   * virando o dia. Marcar o texto como UTC antes de converter é o que põe a coluna Hora
   * na hora em que a pessoa de fato lançou.
   *
   * Carimbo que JÁ traz fuso (termina em Z, ou +03:00) passa intocado: marcá-lo de novo
   * seria trocar o fuso certo por outro.
   */
  function comoUTC(carimbo) {
    var t = String(carimbo || '');
    return /(Z|[+-]\d{2}:?\d{2})$/.test(t) ? t : t + 'Z';
  }
  function horaBR(carimbo) {
    var d = carimbo ? new Date(comoUTC(carimbo)) : null;
    if (!d || isNaN(d.getTime())) return '';
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function dataDoCarimboBR(carimbo) {
    var d = carimbo ? new Date(comoUTC(carimbo)) : null;
    if (!d || isNaN(d.getTime())) return '';
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
  }
  function dataHoraBR(carimbo) {
    var dt = dataDoCarimboBR(carimbo);
    return dt ? dt + ' ' + horaBR(carimbo) : '';
  }
  function hoje() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* O FUSO DA OPERAÇÃO. Um só, e aqui: o servidor tem o dele em `FUSO_OPERACAO_H`, e
     dois lugares com o mesmo número acabam divergindo no dia em que um deles mudar. */
  var FUSO_OPERACAO = 'America/Recife';

  /* O DIA DE HOJE NO GALPÃO, e não no computador de quem olha.
     `hoje()` acima devolve a data da máquina, que é o certo para preencher um campo que
     a pessoa vai conferir. Já um ATALHO de período ("últimos 7 dias") decide sozinho o
     que vai ser somado: com o relógio em outro fuso — gerente em viagem, servidor em
     UTC — ele mudaria de significado sem ninguém perceber. Este devolve o mesmo dia que
     o servidor usa para decidir se um lançamento é "de hoje".

     `formatToParts` em vez do truque de formatar com um locale que sai em ISO: o truque
     depende do separador do locale, e isso não é contrato de lugar nenhum. */
  /* O DIA DA OPERACAO DE UM INSTANTE QUALQUER, e `hojeOperacao()` virou o caso de
     hoje. Os dois saem da MESMA conta de propósito: perguntar "que dia é hoje no
     galpão" por um caminho e "de que dia é este carimbo" por outro é como os dois
     divergem — e divergem exatamente na virada do dia, que é quando a resposta
     importa. Quem compara um carimbo com hoje precisa dos dois na mesma régua. */
  function diaOperacao(quando) {
    var d = (quando instanceof Date) ? quando : new Date(comoUTC(quando));
    if (isNaN(d.getTime())) return '';
    /* SEM `Intl`, o dia da MÁQUINA — e está dito que não é o mesmo contrato. Devolver
       vazio seria pior: o cartão somaria zero para sempre num navegador velho, sem
       nada na tela dizendo que a conta não pôde ser feita. */
    if (!window.Intl || !Intl.DateTimeFormat) return diaLocal(d);
    var p = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: FUSO_OPERACAO,
      year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
    return p.year && p.month && p.day ? p.year + '-' + p.month + '-' + p.day : diaLocal(d);
  }
  function diaLocal(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function hojeOperacao() { return diaOperacao(new Date()); }
  /* ================= RELÓGIO E TEMPO DA UNIDADE =================
   *
   * AQUI, E NÃO NO PAINEL. Nasceu dentro do `admin.html`, e por isso só existia nas sete
   * páginas do escritório: quem estava no galpão, com o app de campo, não via hora nem
   * tempo nenhum — e é justamente quem está no pátio que precisa saber se vai chover.
   *
   * A HORA É A DA OPERAÇÃO. Quem confere de outro estado — ou de casa, com o relógio do
   * computador em outro fuso — precisa ler a hora do galpão: é ela que decide se um
   * lançamento é "de hoje", e é por ela que a janela de dez minutos da correção conta.
   * O mesmo fuso que o servidor usa em `FUSO_OPERACAO_H`.
   *
   * O TEMPO NÃO É ENFEITE: caixa de papelão em pátio molhado é perda, e chuva na rota é
   * atraso de retorno. Fica ao lado da hora porque as duas respondem "como está lá
   * agora". Vem da Open-Meteo, que não pede chave nem cadastro, e o que sai daqui é a
   * coordenada do galpão — nada de pessoa nenhuma.
   *
   * SEM VALOR DE MENTIRA. Se a consulta não voltar, o grau fica apagado em "--°" e a
   * hora continua: um número inventado no lugar do que não carregou é pior que o campo
   * vazio, porque ninguém desconfia dele. */
  var UNIDADE = {
    /* Trocar aqui se a operação passar a ser de outra unidade. Um lugar só, e agora
       vale para os DOIS apps. O fuso vem do `FUSO_OPERACAO` acima: é o MESMO que decide
       o dia da operação nos atalhos de período e na janela de correção — dois relógios
       diferentes na mesma tela discordariam sobre que dia é hoje. */
    nome: 'Recife', lat: -8.0632, lon: -34.8926, fuso: FUSO_OPERACAO
  };

  /* A MARCAÇÃO SAI DAQUI TAMBÉM, e não de cada HTML. Ela é pura estrutura, sem uma
     palavra que mude de página, e nasce `hidden` — sem o JS ela não aparece de qualquer
     jeito, então copiá-la nos dois arquivos só criaria duas cópias para divergirem. */
  var TEMPO_HTML =
    /* A CONTA DENTRO DA PÍLULA, e não numa moldura ao lado. Duas caixas arredondadas
       encostadas no mesmo canto viram duas bordas competindo; aqui a conta, o tempo e a
       hora se separam pela MESMA divisória que já separava tempo de hora.

       SÓ NO COMPUTADOR — o CSS cuida disso. No celular a barra do app já tem a foto e a
       saudação numa linha própria, e repetir as duas na faixa seria dizer duas vezes a
       mesma coisa num espaço que não sobra.

       O risco do arranjo é assumido: sem borda própria a conta deixa de parecer botão.
       Por isso ela ganha fundo ao passar o mouse e mantém o cursor de clique. */
    '<button class="tempo__conta" id="tempoConta" type="button">' +
      '<span class="avatar" id="avatarTempo" aria-hidden="true">—</span>' +
      '<span class="tempo__quem">' +
        '<span class="tempo__ola" id="tempoOla">Olá,</span>' +
        '<b class="tempo__nome" id="tempoNome">—</b>' +
      '</span>' +
    '</button>' +
    /* ATUALIZAR A PAGINA, ao lado de quem esta logado.
       AQUI, E NAO EM CADA TELA: a pilula nasce deste arquivo e serve o painel e o app de
       campo — escrito nos dois HTML, seriam duas copias para divergirem, e a terceira
       tela nasceria sem ele.
       ELE FICA MESMO NO CELULAR, ao contrario da conta ao lado: a conta e' repetida na
       barra do app, entao la ela some; o atualizar nao tem outro lugar, e e' justamente
       no galpao — com a rede oscilando — que ele faz falta.
       ICONE SO', sem palavra: a pilula divide ~380px com o tempo e a hora, e "Atualizar"
       escrito por extenso empurraria a cidade para fora. O nome vai no `title` e no
       `aria-label`, que e' o que o leitor de tela anuncia. */
    '<button class="tempo__rec" id="tempoRec" type="button" ' +
            'title="Atualizar a p\u00e1gina" aria-label="Atualizar a p\u00e1gina">' +
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
           'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M21 12a9 9 0 1 1-2.64-6.36"></path>' +
        '<polyline points="21 3 21 9 15 9"></polyline></svg>' +
    '</button>' +
    '<span class="tempo__div tempo__div--conta" aria-hidden="true"></span>' +
    '<div class="tempo__t" id="tempoT">' +
      '<span class="tempo__ico" id="tempoIco" aria-hidden="true"></span>' +
      '<span class="tempo__c">' +
        '<span class="tempo__g" id="tempoGrau">--°</span>' +
        '<span class="tempo__loc">' +
          /* A CONDIÇÃO SAIU DA LINHA, a pedido, e ficou só no balão.
             Ela esteve aqui com um argumento que continua valendo — um desenho de 28px
             não distingue "garoa" de "chuva forte", e essa diferença muda a decisão de
             quem carrega caminhão. O que pesou contra foi a largura: com grau,
             condição e local na mesma linha, o local — que diz de ONDE é o tempo —
             era o primeiro a cortar. Entre perder a palavra e perder a cidade, a
             cidade fica: tempo certo da cidade errada é pior que tempo vago da certa.
             A palavra continua no `title`, e a tabela de intensidades continua inteira. */
          '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
               'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
            '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z"></path>' +
            '<circle cx="12" cy="10" r="2.6"></circle></svg>' +
          '<span id="tempoLocal"></span>' +
        '</span>' +
      '</span>' +
    '</div>' +
    '<span class="tempo__div" aria-hidden="true"></span>' +
    '<div class="tempo__d">' +
      '<span class="tempo__data" id="tempoData"></span>' +
      '<time class="tempo__hora" id="tempoHora"></time>' +
    '</div>' +
    /* A MARCA DE QUEM FEZ, NA PONTA DA FAIXA.
     *
     * Ela morava no pe' da lateral do painel, abaixo do nome de quem entrou — um lugar
     * que so' existe no painel, e que no trilho recolhido e na tela baixa ela era a
     * primeira a perder. Aqui ela fica na faixa que serve as DUAS telas, no canto que
     * nao disputa espaco com nada: depois da hora acaba a linha.
     *
     * SEM O ARQUIVO, SOME INTEIRA — e nao vira o quadradinho de imagem quebrada. E' o
     * mesmo `onerror` do retrato de quem entrou, e pelo mesmo motivo: icone de imagem
     * que nao carregou parece defeito do sistema.
     *
     * `aria-hidden`: quem usa leitor de tela ja ouviu o nome do sistema no alto, e a
     * assinatura de quem o fez nao e' informacao da operacao. */
    '<span class="tempo__div tempo__div--marca" aria-hidden="true"></span>' +
    '<span class="tempo__marca" aria-hidden="true">' +
      /* O RISQUINHO SAI JUNTO: sozinho, ele viraria um traco solto no fim da linha,
         separando a hora de nada. `previousElementSibling` e nao `previousSibling`
         porque o segundo pega no de texto quando houver um, e `remove` nele estoura —
         e um erro aqui impediria a propria marca quebrada de sair. */
      '<img src="marca-rodape.png" alt="" width="738" height="655" ' +
           'onerror="var p=this.parentNode,d=p.previousElementSibling;' +
                    'if(d)d.remove();p.remove()">' +
    '</span>';

  /* ================= A SAUDAÇÃO PELO HORÁRIO =================
   *
   * "Bom dia" no lugar de "Olá". Custa o mesmo espaço e diz uma coisa a mais: que a
   * tela sabe que horas são. Num app que fica aberto o dia inteiro, é também o sinal
   * mais discreto de que ele não congelou às 8h da manhã.
   *
   * 05:00–11:59 bom dia · 12:00–17:59 boa tarde · 18:00–04:59 boa noite.
   *
   * A HORA SAI DO FUSO DA OPERAÇÃO, e não do relógio do aparelho. Celular de galpão
   * com o fuso errado — ou gerente conferindo de outro estado — veria "bom dia" às
   * 22h, e a saudação errada é pior que nenhuma: ela anuncia que o relógio da tela
   * não vale nada, e é o mesmo relógio que decide o dia do lançamento. */
  function saudacaoDe(h) {
    if (h >= 5 && h < 12) return 'Bom dia,';
    if (h >= 12 && h < 18) return 'Boa tarde,';
    return 'Boa noite,';
  }
  function horaDaOperacao() {
    if (!window.Intl || !Intl.DateTimeFormat) return new Date().getHours();
    try {
      var t = new Intl.DateTimeFormat('pt-BR', {
        timeZone: FUSO_OPERACAO, hour: '2-digit', hour12: false
      }).format(new Date());
      var h = parseInt(t, 10);
      /* meia-noite vem como "24" em alguns navegadores, e `24 >= 18` daria "boa noite"
         por acidente certo pelo motivo errado — às 00h30 ele já erraria a virada. */
      return h === 24 ? 0 : h;
    } catch (e) { return new Date().getHours(); }
  }
  function pintarSaudacao() {
    /* OS DOIS LUGARES: a barra do app no celular e a pílula no computador. Um só
       elemento por vez estaria certo hoje — `.topo` e a pílula nunca aparecem juntos —,
       mas escrever num id fixo era o que deixaria a saudação congelada no outro no dia
       em que os dois convivessem. */
    var alvos = [document.getElementById('olaSaudacao'),
                 document.querySelector('.tempo .tempo__ola')].filter(Boolean);
    if (!alvos.length) return;
    var t = saudacaoDe(horaDaOperacao());
    /* só toca no DOM quando muda: escrever o mesmo texto a cada minuto é trabalho que
       não muda nada e ainda atrapalha quem estiver com o texto selecionado. */
    alvos.forEach(function (el) { if (el.textContent !== t) el.textContent = t; });
  }
  /* VIRA SOZINHA, no minuto cheio. Quem deixa o painel aberto a tarde toda vê "Boa
     tarde" virar "Boa noite" às 18h sem recarregar. Reagenda em vez de `setInterval`
     pela mesma razão do relógio: intervalo fixo acumula atraso, e depois de horas
     aberto a virada chegaria minutos depois da hora. */
  function agendarSaudacao() {
    var a = new Date();
    setTimeout(function () { pintarSaudacao(); agendarSaudacao(); },
      (60 - a.getSeconds()) * 1000 - a.getMilliseconds());
  }

  /* Preenche a conta da pílula a partir da sessão. Chamada pelos DOIS lados porque a
     ordem não é garantida: a faixa se monta no arranque e o `quemEsta` roda quando a
     sessão carrega, e qualquer um dos dois pode chegar primeiro. Chamar nos dois é mais
     barato que um sinal entre eles, e não tem estado para desencontrar. */
  function pintarContaTopo() {
    /* AS PEÇAS SAEM DA FAIXA, e não de uma busca global por id — a mesma razão do
       resto da faixa: o app de campo já teve dois elementos com o mesmo id e a busca
       global entregou o errado. */
    var faixa = document.querySelector('.tempo');
    var cx = faixa && faixa.querySelector('.tempo__conta');
    if (!cx || !faixa) return;
    var s = sessao() || {};
    var nome = s.nome || '';
    /* NOME E SOBRENOME, e não só o primeiro.
       Ele mostrava "Natanael" enquanto o rodapé da lateral mostrava "Natanael Silva" —
       duas caixas na mesma tela dizendo nomes diferentes da MESMA pessoa, e a de cima
       parecendo um segundo cadastro. O argumento antigo era a largura: a pílula divide
       ~180px com o tempo e o relógio. Ele continua de pé, e é o `max-width:170px` com
       reticências que responde por ele — cortar o sobrenome é melhor do que fingir que
       ele não existe. Abaixo de 1180px o nome sai inteiro da pílula, e aí a barra do
       celular é quem o mostra. */
    var curto = nomeESobrenome(nome) || '—';
    faixa.querySelector('.tempo__nome').textContent = curto;
    pintarCirculo(faixa.querySelector('.tempo__conta .avatar'), nome, s.foto);
    cx.title = nome + (s.perfil ? ' · ' + s.perfil : '');
    cx.setAttribute('aria-label', 'Conta de ' + nome + (s.perfil ? ' · ' + s.perfil : ''));
    /* A CHAVE ÚNICA: sem nome, a conta e a divisória dela não aparecem. "Olá, —" na
       moldura do tempo é pior que a pílula sem a conta. */
    faixa.classList.toggle('tem-conta', !!nome);
    pintarSaudacao();
  }

  /* O CAMINHÃO, com a carga à vista: quanto mais cheio, mais do que saiu já voltou.
     Os quadrados vazios são a diferença — é o mesmo número do cartão, desenhado.

     Nasceu no `admin.html` e mudou para cá quando o app de campo precisou do mesmo
     desenho na estrada da linha do título: dois caminhões divergem na primeira
     mexida. A cor sai de `currentColor`, e o `--cor` de quem o contém — assim o
     mesmo desenho serve de verde na saída e de azul no retorno, herdando o
     significado que o sistema inteiro já dá às duas cores. */
  function caminhao(cheios){
    var cx = '';
    for (var i = 0; i < 4; i++){
      cx += '<rect x="'+(4+i*7)+'" y="6" width="6" height="8" rx="1" fill="'+
        (i < cheios ? 'currentColor' : 'none')+'" stroke="currentColor" stroke-opacity="'+
        (i < cheios ? '1' : '.35')+'" stroke-width=".9"/>';
    }
    return '<svg class="caminhao" viewBox="0 0 58 24" fill="none" aria-hidden="true" '+
      'style="color:var(--cor)">'+
      '<rect x="1.5" y="2.5" width="32" height="14" rx="2" stroke="currentColor" stroke-width="1.4"/>'+cx+
      '<path d="M33.5 7.5h8l5 5v4h-13z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'+
      '<circle cx="11" cy="19" r="3.4" stroke="currentColor" stroke-width="1.4"/>'+
      '<circle cx="26" cy="19" r="3.4" stroke="currentColor" stroke-width="1.4"/>'+
      '<circle cx="42" cy="19" r="3.4" stroke="currentColor" stroke-width="1.4"/>'+
      '<path d="M1.5 16.5h32M33.5 16.5h13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'+
      /* O escapamento fica na traseira (x≈1): a fumaça sobe e fica para trás. Três
         baforadas defasadas, dentro do próprio SVG — assim andam junto com o caminhão
         sem um segundo elemento para manter no lugar. */
      '<circle class="fumaca" cx="1" cy="13" r="1.7"/>'+
      '<circle class="fumaca fumaca--2" cx="1" cy="13" r="1.7"/>'+
      '<circle class="fumaca fumaca--3" cx="1" cy="13" r="1.7"/></svg>';
  }


  /* ================= O LOCAL DE VERDADE, PELO GPS =================
   *
   * "Recife" é o município do meio de uma região metropolitana, e o galpão pode estar
   * em São Lourenço da Mata, Jaboatão, Paulista ou Cabo. Medido nos dois pontos daqui:
   * a mesma consulta devolve "Recife" para a Ilha do Leite e "São Lourenço da Mata"
   * para um ponto a 20km — ou seja, com o GPS o rótulo passa a dizer o lugar de
   * verdade, e o grau passa a ser lido NA COORDENADA de quem está olhando.
   *
   * NÃO PEDE NADA SOZINHO. Se o navegador já tem a permissão concedida, usa; se não, o
   * nome do local vira um BOTÃO e quem quiser toca. Janela de GPS na cara de quem só
   * abriu a tela é o tipo de coisa que faz a pessoa fechar e não voltar.
   *
   * O RELÓGIO NÃO SEGUE O GPS. A hora continua sendo a da OPERAÇÃO: é ela que decide
   * se um lançamento é "de hoje" e é por ela que a janela de dez minutos da correção
   * conta. O GPS move só o TEMPO, que responde outra pergunta — "como está AQUI agora".
   * Por isso `UNIDADE.fuso` não é tocado em lugar nenhum daqui.
   *
   * E É POR ISSO QUE É OFERTA, não padrão: o gerente que abre o painel de casa no
   * domingo veria o tempo DA CASA DELE, não o do galpão, e tomaria decisão de carga
   * com a chuva errada. A coordenada fixa da unidade continua sendo o começo de toda
   * sessão; o GPS é de quem está no lugar e sabe que está.
   *
   * A COORDENADA vai para o serviço de tempo e para o de nome, e mais nada: não é
   * gravada, não entra em movimento nenhum e não passa pelo servidor do sistema. */
  var GPS_LIGADO = true;

  function ondeEstou() {
    return new Promise(function (ok, erro) {
      if (!navigator.geolocation) return erro('navegador sem GPS');
      navigator.geolocation.getCurrentPosition(
        function (p) {
          ok({ lat: +p.coords.latitude.toFixed(4),
               lon: +p.coords.longitude.toFixed(4),
               prec: Math.round(p.coords.accuracy || 0) });
        },
        function (e) { erro((e && e.message) || 'permissão negada'); },
        /* 15min de `maximumAge`: quem está no galpão não se moveu entre duas trocas de
           aba, e reaproveitar a leitura poupa o rádio do aparelho. */
        { enableHighAccuracy: true, timeout: 9000, maximumAge: 15 * 60 * 1000 }
      );
    });
  }

  /* DUAS FONTES DE NOME, as duas medidas daqui antes de entrarem:
   *
   * 1. BigDataCloud — responde com `Access-Control-Allow-Origin: *`, não pede chave e
   *    distingue município de município: devolveu "São Lourenço da Mata" no ponto onde
   *    uma consulta mais grossa diria só "Recife".
   * 2. wttr.in — o `nearest_area` da MESMA resposta que já buscamos para o tempo. Mais
   *    grosso, mas não acrescenta domínio nenhum e já está provado que atende o
   *    navegador, porque é de lá que o grau vem quando a Open-Meteo falha.
   *
   * O NOMINATIM FICOU DE FORA de propósito. Ele seria a reserva óbvia — é o do
   * OpenStreetMap —, e daqui ele até responde. Mas com cabeçalho `Origin`, que é o que
   * todo navegador manda, ele devolve 403: recusa página. Uma reserva que nunca pode
   * ser exercitada é pior que reserva nenhuma, porque parece que existe. */
  function nomeDoLugar(lat, lon) {
    return fetch('https://api.bigdatacloud.net/data/reverse-geocode-client' +
                 '?latitude=' + lat + '&longitude=' + lon + '&localityLanguage=pt',
                 { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
      .then(function (d) {
        /* `locality` é o menor nome que o serviço conhece — o bairro ou o município —,
           e é o que a pessoa reconhece como "onde eu estou". `city` e a região são os
           degraus acima, para quando o menor não vem. */
        return d.locality || d.city || d.principalSubdivision ||
               Promise.reject('sem nome');
      })
      .catch(function () {
        return fetch('https://wttr.in/' + lat + ',' + lon + '?format=j1',
                     { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
          .then(function (d) {
            var a = (d && d.nearest_area && d.nearest_area[0]) || {};
            var n = ((a.areaName || [])[0] || {}).value;
            return n || Promise.reject('sem nome');
          });
      });
  }

  function relogioETempo() {
    /* NO CABEÇALHO DA PÁGINA, que é um só para o app inteiro e fica FORA do
       `.corpo-pagina` que troca de conteúdo. Por isso a faixa aparece em todos os
       módulos sem precisar ser montada de novo a cada troca de aba. */
    var cab = document.querySelector('.cab-pagina');
    if (!cab || cab.querySelector('.tempo')) return null;

    var caixa = document.createElement('div');
    caixa.className = 'tempo';
    caixa.id = 'tempo';
    caixa.hidden = true;
    caixa.innerHTML = TEMPO_HTML;
    cab.appendChild(caixa);

    /* As referências saem da PRÓPRIA caixa, e não de `document.getElementById`: o app
       de campo já teve dois elementos com o mesmo id (`marcaNome`, na barra e na
       gaveta), e a busca global entregou o errado. */
    var elT = caixa.querySelector('.tempo__t');
    var elIco = caixa.querySelector('.tempo__ico');
    var elGrau = caixa.querySelector('.tempo__g');
    var elData = caixa.querySelector('.tempo__data');
    var elHora = caixa.querySelector('.tempo__hora');
    caixa.querySelector('#tempoLocal').textContent = UNIDADE.nome;
    caixa.hidden = false;

    function bater() {
      var agora = new Date();
      elData.textContent = agora.toLocaleDateString('pt-BR',
        { weekday: 'short', day: 'numeric', month: 'short', timeZone: UNIDADE.fuso });
      elHora.textContent = agora.toLocaleTimeString('pt-BR',
        { hour: '2-digit', minute: '2-digit', timeZone: UNIDADE.fuso });
      elHora.dateTime = agora.toISOString();
    }
    bater();

    /* SEM SEGUNDOS, e batendo na virada do MINUTO. Os segundos serviam de sinal de que
       o app estava vivo; hoje quem dá esse sinal é a luz que desce pela barra, e um
       temporizador por segundo num aparelho de galpão é trabalho que ninguém pediu. E
       nada no sistema precisa deles: a janela da correção conta dez MINUTOS.

       REAGENDA a cada volta, em vez de `setInterval` fixo: intervalo acumula atraso e a
       virada chega segundos depois da hora. E PARA com a aba escondida, acertando
       quando ela volta — painel de galpão fica aberto o dia inteiro. */
    var tique;
    function agendar() {
      clearTimeout(tique);
      var a = new Date();
      tique = setTimeout(function () { bater(); agendar(); },
        (60 - a.getSeconds()) * 1000 - a.getMilliseconds());
    }
    agendar();
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) clearTimeout(tique);
      else { bater(); agendar(); }
    });

    /* ---- os desenhos ---- */
    var C = { sol: '#e8a33d', nuvem: '#c3d3e6', chuva: '#8ab8f5', neve: '#e8eef5' };
    function svg(miolo) {
      return '<svg width="28" height="28" viewBox="0 0 32 32" fill="none" ' +
        'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + miolo + '</svg>';
    }
    var raios = '';
    for (var i = 0; i < 8; i++) {
      var a = i * Math.PI / 4;
      raios += '<line x1="' + (11 + Math.cos(a) * 7.2).toFixed(1) +
               '" y1="' + (12 + Math.sin(a) * 7.2).toFixed(1) +
               '" x2="' + (11 + Math.cos(a) * 9.4).toFixed(1) +
               '" y2="' + (12 + Math.sin(a) * 9.4).toFixed(1) +
               '" stroke="' + C.sol + '"/>';
    }
    var SOL = '<circle cx="11" cy="12" r="5" stroke="' + C.sol + '" fill="' + C.sol +
      '" fill-opacity=".22"/>' + raios;

    /* ---- estrelas da noite ----
       Quatro pontas em curva, e não um polígono de dez lados: em 3px de tela a
       diferença não aparece e o caminho fica quatro vezes menor. Ficam na parte de
       cima, fora de onde a nuvem entra — senão em "noite entre nuvens" elas
       apareceriam POR CIMA dela. Cintilam fora de compasso: piscando juntas leriam
       como alarme. */
    function estrela(x, y, r, classe) {
      return '<path class="estrela ' + classe + '" d="M' + x + ' ' + (y - r) +
        'Q' + x + ' ' + y + ' ' + (x + r) + ' ' + y +
        'Q' + x + ' ' + y + ' ' + x + ' ' + (y + r) +
        'Q' + x + ' ' + y + ' ' + (x - r) + ' ' + y +
        'Q' + x + ' ' + y + ' ' + x + ' ' + (y - r) +
        'Z" fill="' + C.neve + '" stroke="none"/>';
    }
    var ESTRELAS = estrela(25, 6, 2.1, 'e1') + estrela(6.5, 8.5, 1.5, 'e2') +
                   estrela(28, 13.5, 1.2, 'e3');
    var LUA = ESTRELAS +
      '<path d="M20 17.5A8 8 0 0 1 11.5 9a7 7 0 1 0 8.5 8.5z" stroke="' + C.nuvem +
      '" fill="' + C.nuvem + '" fill-opacity=".18"/>';
    var NUVEM = '<path d="M10.5 25h12a5 5 0 0 0 .4-10 7 7 0 0 0-13.2 2A4.2 4.2 0 0 0 10.5 25z" ' +
      'stroke="' + C.nuvem + '" fill="' + C.nuvem + '" fill-opacity=".14"/>';
    var NUVEM2 = '<path d="M6 21h9a4 4 0 0 0 .3-8 5.6 5.6 0 0 0-10.5 1.5A3.4 3.4 0 0 0 6 21z" ' +
      'stroke="' + C.nuvem + '" stroke-opacity=".6" fill="none"/>';
    var GOTAS = '<path d="M12 27l-1.4 3M17 27l-1.4 3M22 27l-1.4 3" stroke="' + C.chuva + '"/>';
    var GOTAS2 = '<path d="M14.5 27l-1.4 3.4M19.5 27l-1.4 3.4" stroke="' + C.chuva + '"/>';
    var GAROA = '<path d="M13 27l-.8 2M18 27l-.8 2M23 27l-.8 2" stroke="' + C.chuva +
      '" stroke-opacity=".75"/>';
    var RAIO = '<path d="M17 25l-3.5 5h3l-2 4.5" stroke="' + C.sol + '"/>';
    var FLOCO = '<path d="M12 28.5h1M16.5 28.5h1M21 28.5h1" stroke="' + C.neve + '"/>';
    var NEVOA = '<path d="M7 14h18M5 19h22M8 24h16" stroke="' + C.nuvem + '"/>';

    /* ================= OS CÓDIGOS DA OMM =================
     * [família do desenho, palavra de dia, palavra de noite].
     *
     * OS GRAUS DE INTENSIDADE VIRAM PALAVRAS DIFERENTES de propósito. A tabela antiga
     * devolvia "chuva" para tudo entre 51 e 82 — garoa, chuva forte e pancada na mesma
     * palavra. Quem vai decidir se carrega o caminhão agora precisa da diferença, e o
     * desenho de 28px não a dá.
     *
     * Código desconhecido cai em "nublado", que é a resposta mais inofensiva: não
     * promete sol nem assusta com tempestade. */
    var TEMPO = {
      0:  ['limpo',      'céu limpo',              'noite limpa'],
      1:  ['poucas',     'sol com poucas nuvens',  'noite com poucas nuvens'],
      2:  ['parcial',    'sol entre nuvens',       'noite entre nuvens'],
      3:  ['nublado',    'nublado',                'nublado'],
      45: ['nevoa',      'neblina',                'neblina'],
      48: ['nevoa',      'neblina gelada',         'neblina gelada'],
      51: ['garoa',      'garoa fraca',            'garoa fraca'],
      53: ['garoa',      'garoa',                  'garoa'],
      55: ['garoa',      'garoa forte',            'garoa forte'],
      56: ['garoa',      'garoa congelante',       'garoa congelante'],
      57: ['garoa',      'garoa congelante',       'garoa congelante'],
      61: ['chuva',      'chuva fraca',            'chuva fraca'],
      63: ['chuva',      'chuva',                  'chuva'],
      65: ['chuvaforte', 'chuva forte',            'chuva forte'],
      66: ['chuva',      'chuva congelante',       'chuva congelante'],
      67: ['chuvaforte', 'chuva congelante forte', 'chuva congelante forte'],
      71: ['neve',       'neve fraca',             'neve fraca'],
      73: ['neve',       'neve',                   'neve'],
      75: ['neve',       'neve forte',             'neve forte'],
      77: ['neve',       'grãos de neve',          'grãos de neve'],
      80: ['pancada',    'pancadas de chuva',      'pancadas de chuva'],
      81: ['pancada',    'pancadas de chuva',      'pancadas de chuva'],
      82: ['chuvaforte', 'pancadas fortes',        'pancadas fortes'],
      85: ['neve',       'pancadas de neve',       'pancadas de neve'],
      86: ['neve',       'pancadas de neve',       'pancadas de neve'],
      95: ['tempestade', 'tempestade',             'tempestade'],
      96: ['tempestade', 'tempestade com granizo', 'tempestade com granizo'],
      99: ['tempestade', 'tempestade com granizo', 'tempestade com granizo']
    };

    function desenho(cod, dia) {
      var t = TEMPO[cod] || TEMPO[3];
      var f = t[0], texto = dia ? t[1] : t[2], astro = dia ? SOL : LUA, m;
      if (f === 'limpo') m = astro;
      else if (f === 'poucas' || f === 'parcial') m = astro + NUVEM;
      else if (f === 'nublado') m = NUVEM + NUVEM2;
      else if (f === 'nevoa') m = NEVOA;
      else if (f === 'garoa') m = NUVEM + GAROA;
      else if (f === 'chuva') m = NUVEM + GOTAS;
      else if (f === 'chuvaforte') m = NUVEM + GOTAS + GOTAS2;
      else if (f === 'pancada') m = astro + NUVEM + GOTAS;
      else if (f === 'neve') m = NUVEM + FLOCO;
      else if (f === 'tempestade') m = NUVEM + RAIO + GOTAS;
      else m = NUVEM;
      return [m, texto];
    }

    /* É DIA OU É NOITE, quando a fonte não diz.
       A Open-Meteo manda `is_day`; o wttr.in não manda. Antes disso o código assumia
       DIA quando o campo faltava — e a faixa mostrava sol às 22h. 6h às 17h59 no fuso
       da operação: não é o nascer do sol exato, mas erra por minutos duas vezes por
       ano, em vez de errar por doze horas todo dia. */
    function ehDia() {
      try {
        var t = new Intl.DateTimeFormat('pt-BR', {
          timeZone: UNIDADE.fuso, hour: '2-digit', hour12: false
        }).format(new Date());
        var h = parseInt(t, 10); if (h === 24) h = 0;
        return h >= 6 && h < 18;
      } catch (e) {
        var g = new Date().getHours();
        return g >= 6 && g < 18;
      }
    }

    var ultima = null;
    function pintar(grau, cod, dia, fonte) {
      var d = desenho(cod, dia);
      elIco.innerHTML = svg(d[0]);
      elGrau.textContent = grau + '°';
      elT.classList.remove('tempo--sem');
      ultima = new Date();
      caixa.title = d[1] + ' em ' + UNIDADE.nome + ' · ' + grau + '°C · ' + fonte +
        ' · lido às ' + ultima.toLocaleTimeString('pt-BR',
          { hour: '2-digit', minute: '2-digit', timeZone: UNIDADE.fuso });
    }

    /* Nasce apagado e com "--°": o campo existe e ainda não carregou, que é diferente
       de não existir. */
    elIco.innerHTML = svg(NUVEM);
    elT.classList.add('tempo--sem');
    caixa.title = 'Consultando o tempo em ' + UNIDADE.nome + '…';

    /* ================= DUAS FONTES, EM CADEIA =================
     *
     * A faixa deixa de depender de um serviço só. A ordem é tentada de cima para
     * baixo, a primeira que responder direito ganha, e a VENCEDORA vai para a frente
     * da fila da próxima vez — não faz sentido insistir numa que acabou de cair.
     *
     * Cada fonte traduz a resposta dela para o MESMO formato, `{grau, cod, dia}`, com
     * `cod` sempre em WMO: é o que os desenhos e a tabela de palavras entendem. Fonte
     * com vocabulário próprio traz a sua conversão junto.
     *
     * MEDIDO, e não suposto: as duas respondem com `Access-Control-Allow-Origin: *`,
     * então funcionam do navegador. E, consultadas no mesmo minuto para Recife, as
     * duas concordaram — WMO 2 e WWO 116, que é o mesmo "sol entre nuvens". Uma fonte
     * de reserva que discordasse da principal seria pior que nenhuma.
     *
     * NÃO há terceira. A que o modelo sugeria exige chave de cadastro, e código que
     * não pode rodar não pode ser conferido — entra no dia em que houver chave. */
    var WWO_WMO = {
      113:0, 116:2, 119:3, 122:3, 143:45, 248:45, 260:45,
      176:80, 263:51, 266:53, 281:56, 284:57,
      293:61, 296:61, 299:63, 302:63, 305:65, 308:65, 311:66, 314:67,
      353:80, 356:81, 359:82,
      179:71, 182:66, 185:56, 227:73, 230:75, 317:71, 320:73,
      323:71, 326:71, 329:73, 332:73, 335:75, 338:75, 350:77,
      362:85, 365:86, 368:85, 371:86, 374:85, 377:86,
      200:95, 386:95, 389:96, 392:95, 395:96
    };

    var FONTES = [
      { nome: 'Open-Meteo',
        url: function () {
          return 'https://api.open-meteo.com/v1/forecast?latitude=' + UNIDADE.lat +
            '&longitude=' + UNIDADE.lon + '&current=temperature_2m,weather_code,is_day' +
            '&timezone=' + encodeURIComponent(UNIDADE.fuso);
        },
        ler: function (d) {
          var c = (d && d.current) || (d && d.current_weather) || null;
          if (!c) return null;
          var t = c.temperature_2m != null ? c.temperature_2m : c.temperature;
          var cod = c.weather_code != null ? c.weather_code : c.weathercode;
          if (t == null || cod == null) return null;
          return { grau: Math.round(t), cod: +cod,
                   dia: c.is_day == null ? null : !!c.is_day };
        } },
      { nome: 'wttr.in',
        url: function () {
          return 'https://wttr.in/' + UNIDADE.lat + ',' + UNIDADE.lon + '?format=j1';
        },
        ler: function (d) {
          var c = d && d.current_condition && d.current_condition[0];
          if (!c || c.temp_C == null) return null;
          var w = parseInt(c.weatherCode, 10);
          return { grau: Math.round(+c.temp_C),
                   cod: WWO_WMO[w] != null ? WWO_WMO[w] : 3,
                   dia: null };   /* não manda dia/noite: quem decide é o relógio */
        } }
    ];
    var ordemFontes = FONTES.slice();

    function pedirA(f) {
      /* CORTA EM 8 SEGUNDOS. Sem isso, uma rede de galpão que aceita a conexão e não
         responde deixa a promessa pendurada para sempre — e, com a cadeia, seguraria
         também a fonte seguinte, que é justamente a saída. */
      var corta = window.AbortController ? new AbortController() : null;
      if (corta) setTimeout(function () { corta.abort(); }, 8000);
      var opc = { cache: 'no-store' };
      if (corta) opc.signal = corta.signal;
      return fetch(f.url(), opc)
        .then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); })
        .then(function (j) {
          var v = f.ler(j);
          if (!v || v.grau == null || isNaN(v.grau)) return Promise.reject('sem os campos');
          v.fonte = f.nome;
          return v;
        });
    }

    function tentarTodas(i) {
      i = i || 0;
      if (i >= ordemFontes.length) return Promise.reject('nenhuma fonte respondeu');
      return pedirA(ordemFontes[i]).catch(function () { return tentarTodas(i + 1); });
    }

    /* ---- o ritmo ----
       De 10 em 10 minutos no normal. Falhando, recua: 30s, 1min, 2min, 4min… até o
       teto de 10min. Tentar de 30 em 30 segundos numa rede caída é bater na porta de
       alguém que não está em casa — e são duas fontes por tentativa.
       E busca de novo ao VOLTAR para a aba e ao a internet VOLTAR: são os dois
       momentos em que o dado está mais velho e em que alguém está olhando. */
    var RITMO_OK = 10 * 60 * 1000, RITMO_MAX = 10 * 60 * 1000;
    var falhas = 0, agenda = null, buscando = false;
    /* QUAL COORDENADA a busca no ar esta perguntando. O GPS vira este numero;
       resposta de geracao vencida e jogada fora em vez de virar grau na tela. */
    var geracao = 0;
    function agendarBusca(ms) { clearTimeout(agenda); agenda = setTimeout(buscar, ms); }

    function buscar() {
      if (!window.fetch || buscando) return;
      buscando = true;
      var minha = geracao;
      tentarTodas()
        .then(function (v) {
          if (minha !== geracao) return;
          /* a que respondeu vira a primeira da próxima vez */
          ordemFontes.sort(function (a, b) {
            return (b.nome === v.fonte) - (a.nome === v.fonte);
          });
          pintar(v.grau, v.cod, v.dia == null ? ehDia() : v.dia, v.fonte);
          falhas = 0;
          agendarBusca(RITMO_OK);
        })
        .catch(function () {
          if (minha !== geracao) return;
          falhas++;
          /* SÓ FALA SE NUNCA LEU NADA. Havendo uma leitura na tela, ela FICA: um valor
             de vinte minutos atrás é melhor que apagar o campo, e a hora do `title` diz
             de quando ele é. Número inventado é que não entra — o campo nasce em "--°"
             e continua assim até alguma fonte responder. */
          if (!ultima) {
            caixa.title = 'Nenhuma fonte de tempo respondeu. ' +
              'O local e a hora não dependem da internet.';
          }
          agendarBusca(Math.min(30000 * Math.pow(2, falhas - 1), RITMO_MAX));
        })
        .then(function () { if (minha === geracao) buscando = false; });
    }

    /* ---- passar a ler no lugar de quem está olhando ----
       Ver o bloco "O LOCAL DE VERDADE, PELO GPS" lá em cima: nada aqui pede permissão
       por conta própria, e o relógio não se mexe. */
    var elLocal = caixa.querySelector('#tempoLocal');

    function usarGPS() {
      elLocal.textContent = 'localizando…';
      return ondeEstou().then(function (p) {
        UNIDADE.lat = p.lat; UNIDADE.lon = p.lon;
        /* O GRAU QUE ESTÁ NA TELA É DE OUTRO LUGAR. Zerar `ultima` e apagar o número
           é o que impede o pior desfecho deste recurso: o rótulo trocar para a cidade
           nova enquanto o grau continua sendo o da antiga — tempo errado com etiqueta
           convincente. Volta para "--°" até a consulta nova responder. */
        ultima = null;
        elGrau.textContent = '--°';
        elT.classList.add('tempo--sem');
        /* E a busca que estiver NO AR agora responde pela coordenada velha. Sem virar
           a geração, ela chegaria depois e repintaria o grau do lugar antigo por cima
           do novo — o `buscando` sozinho só a faria ser ignorada na ida, não na volta. */
        geracao++;
        buscando = false;
        buscar();
        return nomeDoLugar(p.lat, p.lon).then(function (n) {
          UNIDADE.nome = n;
          elLocal.textContent = n;
          elLocal.classList.remove('pode-gps');
          elLocal.title = 'Pelo GPS · precisão de cerca de ' + p.prec + ' m';
          return n;
        }).catch(function () {
          /* Achou a coordenada e não achou o nome. O GRAU JÁ ESTÁ CERTO — foi buscado
             na coordenada —, então não se desfaz nada: só o rótulo cede, e diz a
             verdade sobre o que sabe. */
          UNIDADE.nome = 'sua localização';
          elLocal.textContent = UNIDADE.nome;
          elLocal.classList.remove('pode-gps');
          return null;
        });
      }).catch(function (e) {
        /* Negou, deu tempo esgotado ou o aparelho não tem GPS: volta a dizer a unidade,
           e o convite continua de pé. Nada foi trocado — a coordenada só muda DEPOIS
           de a posição chegar. */
        elLocal.textContent = UNIDADE.nome;
        elLocal.classList.add('pode-gps');
        return Promise.reject(e);
      });
    }

    function oferecerGPS() {
      elLocal.classList.add('pode-gps');
      elLocal.title = 'Tocar para usar a localização deste aparelho';
      elLocal.setAttribute('role', 'button');
      elLocal.setAttribute('tabindex', '0');
      elLocal.addEventListener('click', function () { usarGPS().catch(function () {}); });
      elLocal.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault(); usarGPS().catch(function () {});
        }
      });
    }

    if (GPS_LIGADO && navigator.geolocation) {
      /* `permissions.query` RESPONDE se já foi concedida sem pedir nada — é ele que
         permite usar o GPS de quem já disse sim sem abrir janela para quem não disse.
         Onde ele não existe, oferece o botão: é o caminho que nunca pede sozinho. */
      if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'geolocation' })
          .then(function (st) {
            if (st.state === 'granted') usarGPS().catch(oferecerGPS);
            else oferecerGPS();
          })
          .catch(oferecerGPS);
      } else {
        oferecerGPS();
      }
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) buscar();
    });
    window.addEventListener('online', buscar);
    pintarContaTopo();
    pausarEstrada();
    document.addEventListener('visibilitychange', pausarEstrada);
    agendarSaudacao();   /* a virada das 18h sem recarregar */
    buscar();   /* dali em diante quem reagenda é a própria cadeia */
    return caixa;
  }

  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function soDigitos(s) { return String(s || '').replace(/\D/g, ''); }

  function toast(msg, tipo) {
    var el = document.getElementById('toast');
    if (!el) { alert(msg); return; }
    el.textContent = msg;
    el.className = tipo || '';
    el.style.display = 'block';
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.style.display = 'none'; }, tipo === 'erro' ? 5200 : 3200);
  }

  /**
   * O cabecalho da pagina diz ONDE se esta.
   *
   * Na barra lateral o item aceso ja diz isso — mas so no desktop. No celular a barra e
   * uma gaveta fechada, e sem este titulo a tela nao tem nenhuma pista de que pagina
   * esta aberta. Por isso ele nao e enfeite: e a unica resposta no estreito.
   *
   * O texto sai do proprio botao (`data-titulo`, ou o rotulo dele). Uma fonte so — uma
   * lista a parte de titulo por pagina discordaria da navegacao no primeiro rename.
   */
  function tituloDaPagina(botao) {
    var t = document.getElementById('tituloPagina');
    if (!t || !botao) return;
    t.textContent = botao.dataset.titulo || botao.textContent.trim();
    var acima = document.getElementById('acimaPagina');
    if (acima && botao.dataset.acima) acima.textContent = botao.dataset.acima;
    /* QUAL PÁGINA ESTÁ ABERTA, num atributo que a folha de estilo enxerga. A navegação
       já tem essa informação — ela acabou de trocar o título com ela —, e escrevê-la
       aqui evita que cada tela invente o próprio jeito de descobrir onde está. É o que
       deixa uma peça do cabeçalho, que é compartilhado, aparecer só numa página. */
    document.documentElement.dataset.pagina = botao.dataset.pagina || '';
    pintarEstrada(botao.dataset.pagina);
  }

  /* ================= A ESTRADA DA LINHA DO TÍTULO =================
   *
   * VERDE PARA A DIREITA na saída, AZUL ESPELHADO no retorno. Não é enfeite: estas duas
   * telas são gêmeas — mesmos campos, mesmas travas, mesmo botão —, e a única coisa que
   * as distingue é o SENTIDO do movimento. Quem abre a errada percebe pela cor e pela
   * direção antes de ler o título, que é justamente o que ninguém lê com pressa.
   *
   * As duas cores não são escolha de estética: no sistema inteiro verde é saída e azul
   * é retorno, e o caminhão herda o significado que os cartões do painel já deram.
   *
   * SÓ NESSAS DUAS. Nas outras páginas a estrada sai da tela — uma faixa animada ao
   * lado de "Cadastros" não diria nada, e movimento que não informa é ruído. */
  var ESTRADAS = {
    pgSaida:     { volta: false, cor: 'var(--verde)', cheios: 4, diz: 'saindo' },
    pgDevolucao: { volta: true,  cor: 'var(--azul)',  cheios: 2, diz: 'voltando' }
  };

  function pintarEstrada(pagina) {
    var linha = document.querySelector('.cab-pagina__rota');
    if (!linha) return;
    var velha = linha.querySelector('.desenho');
    if (velha) velha.remove();
    var e = ESTRADAS[pagina];
    if (!e) return;
    var d = document.createElement('div');
    /* `aria-hidden`: o leitor de tela já leu o título, e "imagem" repetida a cada troca
       de página é ruído para quem depende dele. */
    /* AS DUAS CLASSES NA VOLTA, e não uma ou outra. Quem desenha o asfalto tracejado é
       o `::after` do `.desenho--pista`; o `.desenho--volta` sozinho só INVERTE a
       direção dele — e invertendo o nada dá nada. Posto como alternativa, o retorno
       ficava com o caminhão andando sobre estrada nenhuma. É assim que o painel
       sempre usou as duas: `desenho--pista desenho--volta`. */
    d.className = 'desenho desenho--titulo desenho--pista' +
      (e.volta ? ' desenho--volta' : '');
    d.setAttribute('aria-hidden', 'true');
    d.style.setProperty('--cor', e.cor);
    /* DOIS DE QUATRO no retorno, e quatro de quatro na saída: retorno quase nunca traz
       tudo de volta, e o desenho não deve prometer o contrário. */
    d.innerHTML = caminhao(e.cheios);
    linha.appendChild(d);
  }

  /* A ABA ESCONDIDA PARA A ESTRADA — bateria de aparelho de galpão. A classe LIGA a
     pausa; sem ela, anda. É a ordem certa: se este trecho nunca rodar, o desenho
     continua na tela em vez de sumir sem avisar. */
  function pausarEstrada() {
    var cab = document.querySelector('.cab-pagina');
    if (cab) cab.classList.toggle('parado', document.hidden);
  }

  function abas(seletor) {
    /* `button[data-pagina]`, e nao `button`. O titulo de modulo virou um BOTAO — e sem
       este recorte ele ganharia o mesmo tratador: apagar `.ativa` de todas as paginas e
       procurar a pagina `undefined`, que nao existe. O efeito seria a tela ficar em
       BRANCO ao clicar num titulo, sem erro nenhum no console.
       E vale para qualquer botao que nasca aqui depois — um "ver mais", um atalho:
       quem troca de pagina e quem DIZ qual pagina e. */
    document.querySelectorAll(seletor + ' button[data-pagina]').forEach(function (b) {
      b.addEventListener('click', function () {
        document.querySelectorAll(seletor + ' button').forEach(function (x) { x.classList.remove('ativa'); });
        b.classList.add('ativa');
        document.querySelectorAll('.pagina').forEach(function (p) { p.classList.remove('ativa'); });
        var alvo = document.getElementById(b.dataset.pagina);
        if (alvo) alvo.classList.add('ativa');
        tituloDaPagina(b);
        /* Trocar de pagina fecha a gaveta: no celular ela cobre a tela, e deixa-la aberta
           sobre a pagina recem-aberta esconderia justamente o que a pessoa foi buscar.
           `false` porque o foco NAO volta para o gatilho — ele volta para o conteudo. */
        fecharGaveta(false);
        window.scrollTo(0, 0);
        if (b.dataset.pagina && typeof window.aoAbrirAba === 'function') window.aoAbrirAba(b.dataset.pagina);
      });
    });
    var ativa = document.querySelector(seletor + ' button.ativa');
    if (ativa) tituloDaPagina(ativa);
  }

  /**
   * As iniciais para o circulo de quem esta logado.
   *
   * Duas letras: a primeira do primeiro nome e a primeira do ULTIMO. "Melkezedeque
   * Soares" vira MS, e nao ME — num galpao com dois Joses, o sobrenome e o que separa.
   */
  function iniciais(nome) {
    var p = String(nome || '').trim().split(/\s+/).filter(Boolean);
    if (!p.length) return '—';
    if (p.length === 1) return p[0].slice(0, 2).toUpperCase();
    return (p[0][0] + p[p.length - 1][0]).toUpperCase();
  }

  /**
   * Escreve no rodape da barra lateral quem esta logado.
   *
   * Nome e perfil em LINHAS separadas, e nao "Nome · Perfil" numa so: na barra de 236px
   * a linha unica era cortada no meio do nome, e o que sobrava era justamente a parte
   * que nao identifica ninguem.
   */
  /* O CÍRCULO: a foto quando há, as iniciais quando não há.
   *
   * A foto entra como um `<img>` POR CIMA das letras, e não no lugar delas. Duas razões:
   * o `onerror` devolve as iniciais quando o endereço quebra — arquivo apagado do balde,
   * rede fora —, coisa que uma imagem de fundo não oferece; e o ponto de estado que mora
   * dentro do círculo continua desenhado por cima de tudo, pela regra de sempre.
   */
  function pintarCirculo(el, nome, foto) {
    if (!el) return;
    /* O CIRCULO DE QUEM ESTA LOGADA E' A PORTA DA FOTO. A marca fica aqui porque aqui
       e' onde TODOS os circulos passam — o do topo, o do rodape e o da faixa do tempo —,
       e uma lista de ids escrita noutro lugar deixaria o proximo circulo de fora.
       `title` e `aria-label` porque um circulo que abre coisa sem dizer que abre e' uma
       surpresa: quem usa leitor de tela nao ouve nada, e quem usa mouse nao sabe. */
    el.dataset.trocarFoto = '1';
    if (!el.getAttribute('title')) el.setAttribute('title', 'Alterar a foto do perfil');
    el.setAttribute('role', 'button');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', 'Alterar a foto do perfil');
    var letras = iniciais(nome);
    /* `insertBefore` em vez de `textContent`: o ponto de estado e a própria foto moram
       dentro deste elemento, e escrever o texto por cima apagaria os dois. */
    if (el.firstChild && el.firstChild.nodeType === 3) el.firstChild.nodeValue = letras;
    else el.insertBefore(document.createTextNode(letras), el.firstChild);

    var img = el.querySelector('.avatar__foto');
    if (!foto) { if (img) img.remove(); return; }
    if (!img) {
      img = document.createElement('img');
      img.className = 'avatar__foto';
      img.alt = '';                       // decorativo: o nome já está escrito ao lado
      img.addEventListener('error', function () { img.remove(); });
      el.appendChild(img);
    }
    if (img.getAttribute('src') !== foto) img.src = foto;
  }

  /* O CLIQUE DO ATUALIZAR.
     `location.reload()` e nao um "recarregar os dados": a pessoa pediu ATUALIZAR A
     PAGINA, e meio-termo — buscar de novo e redesenhar — deixaria de fora justamente o
     caso em que ele e' chamado, que e' a tela ter ficado num estado que ninguem sabe
     explicar. Recarregar responde por todos.
     A FILA OFFLINE SOBREVIVE: ela mora no armazenamento do aparelho, e nao na memoria
     da pagina. Sem isso, um toque aqui com o galpao sem rede jogaria fora o que a pessoa
     acabou de lancar.
     LIGADO POR DELEGACAO, no documento: a pilula e' remontada quando a sessao muda, e um
     ouvinte preso ao botao morreria com ele na primeira remontagem. */
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('#tempoRec');
    if (!b) return;
    b.classList.add('girando');
    recarregarNaMesmaPagina();
  });

  /* ATUALIZAR NAO PODE TROCAR DE PAGINA.
   *
   * `location.reload()` devolvia a tela que abre por padrao: quem apertava o botao
   * estando em Movimentos Motoristas caia no Painel de Ativos. O botao diz "atualizar",
   * e atualizar e' ver de novo o MESMO — trocar de assunto e' outra coisa, e a pessoa
   * ainda tem de achar o caminho de volta.
   *
   * PELA `?aba=`, que ja existe e ja e' usada: a moldura do celular no painel abre a
   * pagina por ela, e o caminho e' um CLIQUE no proprio botao da navegacao — e' o clique
   * que manda a tela carregar os dados daquela pagina. Inventar um segundo jeito de
   * abrir pagina aqui daria duas portas para a mesma coisa, e uma delas sem os dados.
   *
   * `replace` E NAO `assign`: atualizar nao e' navegar. Empilhando, cada toque no botao
   * poria mais uma entrada no historico, e o Voltar do navegador passaria a desfazer
   * atualizacoes em vez de voltar de onde a pessoa veio.
   *
   * E OS OUTROS PARAMETROS FICAM: `?editar=1`, `?teste=` e o que mais houver na barra
   * continuam valendo depois do toque. Reescrever a busca inteira apagaria o modo em que
   * a pagina estava. */
  function recarregarNaMesmaPagina() {
    var pg = '';
    try { pg = document.documentElement.dataset.pagina || ''; } catch (e) {}
    if (!pg) { location.reload(); return; }
    var busca = String(location.search || '').replace(/^\?/, '');
    var partes = busca ? busca.split('&') : [];
    partes = partes.filter(function (x) { return x.slice(0, 4) !== 'aba='; });
    partes.push('aba=' + encodeURIComponent(pg));
    location.replace(location.pathname + '?' + partes.join('&') + (location.hash || ''));
  }

  /* A PAGINA PEDIDA NA URL, ABERTA PELO CLIQUE no proprio botao — e nao trocando as
     classes na mao. O clique e' quem avisa `aoAbrirAba`, e e' ele que manda a tela
     carregar os dados dela: trocado a mao, a pagina certa abriria VAZIA.
     NUM LUGAR SO' porque as duas telas precisam: o painel ja fazia isto escrito dentro
     dele, e o app de campo nao fazia — entao o botao de atualizar funcionava num e no
     outro nao. */
  function abrirAbaPedida(seletor) {
    var pedida = paramUrl('aba');
    if (!pedida) return false;
    var alvo = document.querySelector(seletor + ' button[data-pagina="' + pedida + '"]');
    if (!alvo) return false;
    alvo.click();
    return true;
  }

  /* ================= A FOTO DO PROPRIO PERFIL =================
   *
   * Clicar no circulo — na foto ou nas iniciais — abre a escolha do arquivo. Nao ha
   * tela intermediaria de propósito: "alterar foto" e' um gesto so', e um painel com um
   * botao que abre outro seletor seria um passo a mais para a mesma coisa.
   *
   * SALVA NA HORA. A pessoa escolheu a foto: perguntar "deseja salvar?" depois disso e'
   * perguntar de novo o que ela acabou de responder. E o retrato aparece antes da
   * resposta do servidor — se a gravacao falhar, o aviso diz, e a proxima carga traz o
   * que esta' gravado de verdade.
   *
   * O CAMPO DE ARQUIVO VIVE FORA DA TELA e e' reusado: criado a cada clique, o anterior
   * ficaria pendurado no documento a cada troca.
   *
   * COMPRIME ANTES DE MANDAR, com a mesma regra do cadastro: 320px e' o tamanho em que
   * esse retrato e' visto, e a foto crua de um celular moderno tem alguns megabytes —
   * ela viajaria inteira em TODA leitura de equipe depois disso.
   */
  var campoFoto = null;
  function abrirTrocaDeFoto() {
    var s = sessao();
    if (!s || !s.id) return;
    if (!campoFoto) {
      campoFoto = document.createElement('input');
      campoFoto.type = 'file';
      campoFoto.accept = 'image/png,image/jpeg,image/webp';
      campoFoto.style.display = 'none';
      campoFoto.addEventListener('change', function () {
        var f = this.files && this.files[0];
        this.value = '';
        if (!f) return;
        /* O `accept` e' dica, nao trava: o seletor do sistema deixa escolher "todos os
           arquivos" em quase todo aparelho. */
        if (!/^image\/(png|jpeg|webp)$/.test(f.type)) {
          return toast('Escolha uma imagem PNG, JPG ou WEBP.', 'erro');
        }
        trocarFoto(f);
      });
      document.body.appendChild(campoFoto);
    }
    campoFoto.click();
  }
  function trocarFoto(arquivo) {
    var s = sessao();
    toast('Preparando a imagem…');
    comprimirFoto(arquivo, 320, 0.8).then(function (dataUrl) {
      /* O RETRATO APARECE ANTES DA RESPOSTA: a pessoa ja escolheu, e esperar a rede
         para mostrar o que ela acabou de escolher faz a tela parecer travada. */
      s.foto = dataUrl;
      entrar(s);
      quemEsta(s.nome, s.perfil, dataUrl);
      return post({ acao: 'minhaFoto', usuarioId: s.id, foto: dataUrl });
    }).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.erro) || 'Não consegui salvar a foto.');
      toast('Foto atualizada.', 'ok');
    }).catch(function (e) {
      toast(e.message || 'Não consegui salvar a foto.', 'erro');
    });
  }
  /* DELEGADO NO DOCUMENTO: os circulos sao repintados quando a sessao muda, e um
     ouvinte preso a cada um morreria com ele na primeira repintura. */
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest && e.target.closest('[data-trocar-foto]');
    if (el) abrirTrocaDeFoto();
  });
  /* E PELO TECLADO: o circulo diz `role="button"`, e um botao que o Enter nao aciona
     mente sobre o que e'. */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var el = e.target && e.target.closest && e.target.closest('[data-trocar-foto]');
    if (!el) return;
    e.preventDefault();
    abrirTrocaDeFoto();
  });

  function quemEsta(nome, perfil, foto) {
    var n = document.getElementById('cabUsuario');
    /* NOME E SOBRENOME no rodape, e o inteiro no `title`. O cadastro guarda o nome
       completo — e ele que vai para o relatorio —, mas a caixa da conta tem a largura da
       lateral: 'Jose Carlos da Silva Urbano' quebra em tres linhas ou some no corte.
       PRIMEIRO E ULTIMO, que e como a pessoa assina; um nome so continua sendo ele
       mesmo. */
    if (n) {
      n.textContent = nomeESobrenome(nome) || '—';
      if (nome) n.title = nome;
    }
    var p = document.getElementById('cabPerfil');
    if (p) p.textContent = perfil || '';
    /* Os dois circulos: o da lateral e o da barra de app. O da barra e a UNICA pista de
       quem esta logado no celular com a gaveta fechada, e por isso ele leva o nome
       inteiro no `title` — duas letras identificam pouco quando ha dois Josés.

       `insertBefore` em vez de `textContent` no de cima: o ponto de estado mora dentro
       dele, e escrever o texto por cima apagaria o ponto junto. */
    /* A SAUDAÇÃO MORA NA LINHA DA SOBRANCELHA, e não na barra do app.
       Ela já esteve na barra de duas formas — escrevendo por cima do nome do sistema, e
       depois ao lado dele — e as duas obrigavam a escolher quem cortava quando faltasse
       largura. A linha da sobrancelha já existia e estava vazia do lado direito: o
       cabeçalho não cresceu um pixel, e ninguém disputa espaço com ninguém.

       O NOME INTEIRO, agora que cabe. Na barra só o primeiro cabia; aqui sobra linha, e
       o sobrenome é o que separa dois Josés no mesmo galpão. Cortando ainda assim,
       corta na ponta direita com reticências — e o `title` guarda o inteiro.

       A CONTRAPARTIDA É ASSUMIDA: esta linha rola e some. Para uma saudação está certo,
       porque se lê uma vez. Para "em qual unidade estou logado" NÃO serviria. */
    var ola = document.getElementById('olaUsuario');
    var olaN = document.getElementById('olaNome');
    if (ola && olaN) {
      olaN.textContent = nome ? String(nome).trim() : '—';
      ola.title = (nome || '') + (perfil ? ' · ' + perfil : '');
      /* Some enquanto não há nome: "Olá, —" durante o carregamento é pior do que a
         linha sem a saudação. */
      ola.hidden = !nome;
    }

    pintarCirculo(document.getElementById('avatarUsuario'), nome, foto);
    pintarContaTopo();
    var t = document.getElementById('avatarTopo');
    pintarCirculo(t, nome, foto);
    /* O de cima leva o nome inteiro no `title`: no celular com a gaveta fechada ele é a
       ÚNICA pista de quem está logado, e duas letras — ou um rosto pequeno — identificam
       pouco quando há dois Josés. */
    if (t) t.title = (nome || '—') + (perfil ? ' · ' + perfil : '');
  }


  /* ==================== A PORTA UNICA ====================
   * Uma tela de entrada so, servida pelos dois apps. Ela mora AQUI e nao em cada
   * pagina porque duas copias de uma tela de login divergem — e o dia em que uma
   * delas pedir outra coisa, a pessoa descobre isso levando uma recusa.
   *
   * Antes eram duas telas quase iguais, "Area do Usuario" e "Area Admin", cada uma
   * mandando para a outra por um link no rodape. Quem errava a porta levava
   * "usuario ou senha incorretos" — uma mensagem que nao falava do erro de verdade.
   *
   * O DESTINO e decidido pelo PAPEL, depois da autenticacao, nunca pelo endereco que
   * a pessoa abriu. Mas o PAINEL continua exigindo a SENHA: o que o PIN protege e o
   * lancamento, que fica registrado com nome e hora e pode ser corrigido; o painel ve
   * a operacao inteira e mexe em cadastro. Se o PIN abrisse o painel, a porta unica
   * teria rebaixado a tranca do escritorio a do galpao sem ninguem pedir.
   */

  /* ESTA SESSAO ENTRA NO PAINEL? UMA funcao, e ela mora aqui.
     A regra existia DUAS vezes — a conta que mostra a porta no app de campo e a
     guarda do painel — e as duas cópias divergiam num ponto: com a chave
     `acessoPainel` em `false`, o app de campo deixava o ADMIN passar ("admin entra
     sempre") e o painel o recusava ("`acessoPainel === true`"). Resultado: a porta
     aparecia e levava à tela de entrada. Porta que não abre é pior que porta nenhuma.

     Morar no `app.js` também faz elas não poderem divergir POR CACHE: o `app.js`
     carrega com o hash do conteúdo no endereço, e o HTML não. Com a regra dentro de
     cada página, um `index.html` velho no celular decide por uma regra e o
     `admin.html` novo por outra — e a pessoa fica no meio.

     A ordem é a do servidor (`podeVerPainel`): o ADMIN entra sempre, senão o
     primeiro admin com a chave desligada ficaria trancado fora do próprio painel —
     inclusive da tela onde isso se conserta. */
  function podePainel(s) {
    if (!s) return false;
    /* O PAINEL ENTRA POR SENHA. O que o PIN protege é o lançamento, que fica
       registrado com nome e hora e pode ser corrigido. `via` ausente é sessão de
       antes da porta única, e essa passa: derrubar quem já estava logado no dia do
       deploy é pior, e o próximo login corrige. */
    if (s.via === 'pin') return false;
    if (String(s.perfil).toUpperCase() === 'ADMIN') return true;
    /* `acessoPainel` ausente é sessão de antes de a chave existir: vale a regra
       antiga, por perfil, para não tirar a porta de quem já a tinha. */
    if (s.acessoPainel === undefined) {
      return ['GALPAO', 'CONFERENTE'].indexOf(String(s.perfil).toUpperCase()) >= 0;
    }
    return s.acessoPainel === true;
  }

  /** TODO LANÇAMENTO TEM O BOTÃO. O que muda não é se ele aparece, é o que ele pede.
   *
   * Antes o botão só nascia para o autor e para o ADMIN — e quem precisava consertar o
   * lançamento de um colega que já foi embora não tinha nem por onde começar: a tela
   * não dizia "peça a senha", ela simplesmente não mostrava nada.
   *
   * Quem separa o conserto livre do conserto com senha é `correcaoLivre`, logo abaixo.
   *
   * Uma sessão é o único requisito: sem ela não há quem assine a correção, e o
   * histórico ficaria com um autor vazio.
   */
  /* A LISTA DE QUEM MEXE NUMA DECLARACAO vem do SERVIDOR e pousa aqui. Escrita em cada
     tela, ela divergiria da rota no primeiro nome novo — e a tela ofereceria o que a
     rota recusa, que e a pessoa descobrir que nao pode DEPOIS de escrever o motivo.
     O REFORCO EXISTE para a resposta velha em cache: sem lista nenhuma, fechar tudo
     deixaria o escritorio sem conserto ate a proxima ida de rede. */
  var PERFIS_DECL = [];

  /* GUARDA UMA SO, e ela mora em `podeMexerEmDeclaracao`: lista vazia cai no reforco
     la. Aqui havia um `&& lista.length` a mais, e ele nao mudava resposta nenhuma —
     duas guardas sobre a mesma coisa, e a de cima parecendo decidir algo. */
  function definirPerfisDeclaracao(lista) {
    PERFIS_DECL = Array.isArray(lista) ? lista : PERFIS_DECL;
  }

  function podeMexerEmDeclaracao(s) {
    var lista = PERFIS_DECL.length ? PERFIS_DECL : ['ADMIN', 'GESTOR', 'GERENTE'];
    return !!s && lista.indexOf(String(s.perfil || '').toUpperCase()) >= 0;
  }

  /* O QUE ESTA SESSAO PODE ALTERAR NOS LANCAMENTOS: o ADMIN tudo, sempre; os demais,
     o que o admin marcou no cadastro (`acoes`). A TRANCA E' A ROTA — isto so' evita
     oferecer o botao a quem vai levar a recusa.
     SESSAO DE ANTES DA LISTA (`acoes` ausente) le as duas marcas antigas, do mesmo jeito
     que o servidor: senao a tela velha em cache esconderia o corrigir de todo mundo ate'
     a renovacao chegar. */
  function podeAcao(s, id) {
    if (!s) return false;
    if (String(s.perfil || '').toUpperCase() === 'ADMIN') return true;
    var l = s.acoes;
    if (!Array.isArray(l)) {
      l = [];
      if (s.podeCorrigir !== false) l.push('corrigir', 'corrigirCarga', 'restaurar');
      if (s.podeCancelar === true) l.push('cancelar');
    }
    return l.map(String).indexOf(String(id)) >= 0;
  }
  function podeCancelar(s) { return podeAcao(s, 'cancelar'); }

  function podeCorrigir(s, m) {
    if (!s || !m) return false;
    /* A PERMISSAO DO CADASTRO VEM PRIMEIRO, e vale para qualquer tipo de correcao:
       desligada, a pessoa nao ve o botao em lugar nenhum — nem no lancamento comum, nem
       na declaracao, nem na carga inteira. Posta DEPOIS da regra da declaracao, quem
       estivesse sem a permissao ainda veria o botao nas declaracoes se fosse Gestor. */
    if (!podeAcao(s, 'corrigir')) return false;
    /* A DECLARACAO E DE OUTRA CLASSE, e a regra e decisao de quem pediu: so Admin,
       Gestor e Gerente. O numero dela e aquele CONTRA O QUAL a conciliacao compara —
       mudado pela mao de quem o declarou, uma divergencia pode ser apagada.
       A TRANCA DE VERDADE E A DA ROTA, que le o perfil do cadastro. Isto aqui e so para
       a tela nao oferecer o que a rota vai recusar. */
    if (m.declaracao) return podeMexerEmDeclaracao(s);
    return true;
  }

  /** O conserto sai de graça, ou vai pedir a senha do escritório?
   *
   * Livre é: o PRÓPRIO autor, dentro do prazo, no mesmo dia. Fora disso, senha.
   *
   * O PRAZO NÃO ESTÁ ESCRITO AQUI. Quem o calcula é o servidor, que manda `livreAte`
   * pronto em cada lançamento — os dez minutos escritos também no navegador seriam dois
   * números sobre a mesma regra, e no dia em que discordassem a tela ofereceria o
   * conserto livre para o servidor recusar em seguida. O "mesmo dia" vem embutido: fora
   * dele o servidor manda `livreAte` vazio.
   *
   * POR ID, e não por nome: dois "João" no cadastro e a comparação por nome daria a um
   * o prazo do outro.
   *
   * ISTO É A TELA, NÃO A TRANCA: a API não tem autorização, e quem manda um POST direto
   * escapa daqui — mas não escapa do servidor, que refaz esta mesma conta antes de
   * gravar. Aqui é para a pessoa saber o que vai acontecer antes de digitar.
   */
  function correcaoLivre(s, m, agora) {
    if (!s || !m || !m.livreAte) return false;
    if (!m.usuarioId || String(m.usuarioId) !== String(s.id)) return false;
    var limite = new Date(comoUTC(m.livreAte));
    if (isNaN(limite.getTime())) return false;
    return (agora || new Date()).getTime() < limite.getTime();
  }

  /**
   * JUNTA AS LINHAS DE UMA REMESSA SÓ.
   *
   * Um toque em Enviar com cinco tipos de caixa grava cinco linhas. A lista mostrava as
   * cinco, repetindo data, origem, destino e motorista em cada uma — cinco linhas para
   * uma carga, e no celular isso vira uma tabela que só se lê arrastando de lado.
   *
   * A chave é o `lote`, que o servidor calcula do `ClientKey` do envio. Aqui não se
   * adivinha nada: linhas com o mesmo lote vieram do mesmo toque.
   *
   * O TIPO DE CAIXA REPETIDO ABRE OUTRO GRUPO. Duas linhas de CX P no mesmo lote não são
   * um envio só — são dois envios que caíram na mesma chave (acontece com as linhas
   * antigas, sem `ClientKey`, gravadas no mesmo segundo). Somadas, virariam uma
   * quantidade que ninguém lançou; separadas, no máximo aparecem dois cartões onde a
   * pessoa esperava um.
   *
   * A ORDEM DE CHEGADA É MANTIDA: quem ordena é quem monta a lista, e reordenar aqui
   * faria a tela discordar do servidor sem nenhum motivo visível.
   */
  /** A chave que junta as linhas de uma remessa — e que a tela usa para achá-las de volta.
   *
   * Mora aqui porque é usada DUAS vezes: para agrupar, e para, a partir do cartão,
   * encontrar as linhas que ele representa. Escrita nos dois lugares, a linha sem `lote`
   * era agrupada por `id:M1` e procurada por `lote`, não achava nada, e o botão de ações
   * do cartão não abria — sem erro nenhum no console.
   */
  function chaveDoLote(m) {
    return (m && m.lote) || ('id:' + (m && m.id));
  }

  function agruparLancamentos(lista) {
    var grupos = [], porChave = {};
    (lista || []).forEach(function (m) {
      var chave = chaveDoLote(m);
      var g = porChave[chave];
      if (g && g.caixas[String(m.tipoCaixaId)]) {
        /* Já tem esta caixa: fecha o grupo para novas entradas e começa outro. A chave
           velha some do índice para o próximo item desta caixa não voltar para ele. */
        g = null;
      }
      if (!g) {
        g = {
          /* O `lote` e a chave TECNICA que junta as linhas; o `registro` e o nome
             legivel da mesma carga, e e o que aparece no cartao e se dita por telefone.
             Os dois existem porque servem a leitores diferentes. */
          lote: chave, registro: m.registro || '',
          id: m.id, tipo: m.tipo, dataRef: m.dataRef, dataHora: m.dataHora,
          origem: m.origem, destino: m.destino, origemId: m.origemId,
          destinoId: m.destinoId, motorista: m.motorista, usuario: m.usuario,
          usuarioId: m.usuarioId, teste: m.teste, situacao: m.situacao,
          /* O prazo é da REMESSA: as linhas dela nascem do mesmo carimbo, então o
             `livreAte` é o mesmo em todas. Vindo da primeira, vale para o cartão. */
          livreAte: m.livreAte,
          obs: m.obs, romaneio: m.romaneio,
          itens: [], total: 0, alterado: null, caixas: {}
        };
        porChave[chave] = g;
        grupos.push(g);
      }
      g.caixas[String(m.tipoCaixaId)] = true;
      g.itens.push({
        id: m.id, tipoCaixa: m.tipoCaixa, tipoCaixaId: m.tipoCaixaId,
        qtd: Number(m.qtd) || 0, alterado: m.alterado || null
      });
      g.total += Number(m.qtd) || 0;
      /* A correção mais RECENTE do lote representa o cartão: corrigir um tipo de caixa
         corrige o lançamento aos olhos de quem olha, e o cartão é o lançamento. */
      var a = m.alterado;
      if (a && a.vezes && (!g.alterado || String(a.em) > String(g.alterado.em))) {
        g.alterado = a;
      }
    });
    return grupos;
  }

  /** Para onde esta sessao deve ir depois de autenticar.
   *
   * QUEM NÃO É ADMIN CAI NA OPERAÇÃO, sempre — a Saída, que é onde se lança. Antes
   * bastava ter a chave do painel para o login já abrir lá, e gerente, conferente e
   * promotor entravam num painel de números quando o que eles vêm fazer é registrar
   * caixa saindo e voltando. Cinco das treze pessoas cadastradas estavam nesse caso.
   *
   * Isto muda o DESTINO, não a permissão: quem tem o painel liberado continua com a
   * porta `▦ Painel` no alto da tela, e chega lá em um clique. O que deixa de
   * acontecer é ele ser o ponto de partida de quem não administra.
   *
   * O painel continua exigindo a SENHA, e não o PIN — ver `podePainel()`. */
  function destinoDa(s) {
    if (!s || s.via !== 'senha') return 'index.html';
    if (String(s.perfil).toUpperCase() !== 'ADMIN') return 'index.html';
    return podePainel(s) ? 'admin.html' : 'index.html';
  }

  /**
   * @param aqui   'campo' | 'painel' — qual app está servindo esta tela
   * @param abrir  função que abre o app desta página, já com a sessão gravada
   * @param aviso  por que a pessoa está vendo esta tela, quando ela FOI MANDADA
   *               para cá. Opcional, e vazio na visita normal.
   *
   * O `aviso` existe porque a recusa era MUDA: quem tinha o painel liberado clicava
   * na porta, via a tela de entrada aparecer e não tinha como saber o que houve —
   * parecia defeito, e o cadastro estava certo o tempo todo. Tela que recusa sem
   * dizer o motivo manda a pessoa procurar o problema no lugar errado.
   */
  /**
   * CONFERIR A SENHA DE QUEM JA ESTA DENTRO.
   *
   * Nao e login: a sessao ja existe e continua valendo. E a pergunta "e voce mesmo?",
   * feita antes de um passo que nao se quer dar por acidente nem por quem sentou na
   * cadeira de outra pessoa.
   *
   * MORA AQUI, e nao na tela que precisa: a comparacao passa pela MESMA rota do login,
   * e uma segunda copia dela divergiria da primeira no dia em que a entrada mudasse —
   * a pessoa entraria por um caminho e seria recusada pelo outro. E o painel tem uma
   * afirmacao que proibe login proprio justamente por isso.
   *
   * MANDA `segredo`, e nao `senha`: quem entra por PIN tambem precisa poder confirmar,
   * e a rota unica do servidor descobre qual dos dois e. A senha nao e guardada em
   * lugar nenhum — vai, e a resposta e um sim ou um nao.
   *
   * E CONFERE QUEM VOLTOU, e nao so que a senha serviu. O servidor acha a pessoa por
   * nome, usuario ou e-mail e devolve o PRIMEIRO que bater: dois cadastros ativos com o
   * mesmo nome fariam a senha de um confirmar a sessao do outro. Comparar o id fecha
   * isso. E o perfil volta do banco, entao quem deixou de ser admin depois de entrar e
   * pego aqui, sem precisar sair e voltar.
   */
  function conferirSenha(segredo) {
    var s = sessao() || {};
    if (!s.id) return Promise.resolve({ ok: false, erro: 'Sua sessao acabou. Entre de novo.' });
    if (!segredo) return Promise.resolve({ ok: false, erro: 'Digite sua senha.' });
    return post({ acao: 'login', identificador: s.nome, segredo: segredo })
      .then(function (r) {
        if (!r || !r.ok) return { ok: false, erro: (r && r.erro) || 'Senha incorreta.' };
        var u = r.usuario || {};
        if (String(u.id) !== String(s.id)) {
          return { ok: false, erro: 'Esta senha e de outro cadastro com o mesmo nome. ' +
                                    'Fale com o administrador.' };
        }
        return { ok: true, usuario: u, via: r.via || '' };
      });
  }

  function portaUnica(aqui, abrir, aviso) {
    var pagina = aqui === 'painel' ? 'admin.html' : 'index.html';
    var $ = function (id) { return document.getElementById(id); };

    /* ---- o erro, num lugar so ---------------------------------------------
       O cartao do topo e para o que a pessoa precisa LER COM CALMA; o toast, para
       o que ela ja sabe. Misturar os dois faz a frase importante sumir em cinco
       segundos. */
    function mostrarErro(texto) {
      var caixa = $('erroLogin');
      if (!caixa) return;
      caixa.hidden = !texto;
      var alvo = $('erroLoginTexto');
      if (alvo) alvo.textContent = texto || '';
    }

    /* Segredo errado seguido: na terceira, a tela para de repetir "incorretos" e diz
       o que fazer. Quem chega na terceira nao errou o dedo — esqueceu, ou o nome
       cadastrado nao e o que ele digita —, e daqui nao havia saida nenhuma.

       E so contagem de TELA: nao bloqueia nem grava nada. Travar o acesso por segredo
       errado pararia o lancamento no galpao, que e o que este app existe para nao
       deixar parar. E nao conta falha de rede: cair a internet nao e segredo errado. */
    var AVISA_ADMIN = 3, erros = 0, erroDe = '';
    var MSG_ADMIN = 'Entre em contato com o administrador do sistema.';

    function contarErro(id, msgServidor) {
      // Outra pessoa no mesmo aparelho comeca do zero: senao ela levaria o aviso do
      // administrador ja na primeira tentativa dela.
      if (id.toLowerCase() !== erroDe) { erros = 0; erroDe = id.toLowerCase(); }
      erros++;
      if (erros < AVISA_ADMIN) { mostrarErro(''); toast(msgServidor, 'erro'); return; }
      mostrarErro(MSG_ADMIN);
      toast(MSG_ADMIN, 'erro');
    }

    /* O OLHO VOLTOU, e agora é só um.
       Ele tinha saído porque o campo ficava com DOIS: o do app e o que o Edge desenha
       sozinho em `input type=password`. A conclusão da época foi ficar com o do
       navegador — e o erro estava aí: o Chrome não desenha nenhum, e quem entra por ele
       digitava seis números às cegas, com "usuário ou senha incorretos" como única
       resposta. Agora o do navegador é calado pela folha de estilo (`::-ms-reveal`) e
       fica o do app, igual em todo lugar.

       TODOS os campos de senha desta tela, e não só o da entrada: a de trocar pede a
       senha nova DUAS vezes, e conferir duas digitações às cegas é justamente onde a
       pessoa trava no primeiro acesso. */
    olhosDeSenha(document);
    var campo = $('inSegredo');

    /* ---- entrar ------------------------------------------------------------ */
    var trocaPendente = null;   // { id, atual, usuario, via } ate a troca terminar

    function seguir(usuario, via) {
      var sessao = {};
      Object.keys(usuario || {}).forEach(function (k) { sessao[k] = usuario[k]; });
      sessao.via = via;
      entrar(sessao);
      var destino = destinoDa(sessao);
      /* Se esta pagina nao e o destino, a pessoa vai para la. A sessao ja esta
         gravada, entao a outra pagina abre direto — sem pedir nada de novo. */
      if (destino !== pagina) { location.href = destino; return; }
      abrir(sessao);
    }

    $('btnEntrar').addEventListener('click', function () {
      var id = $('inUsuario').value.trim();
      var segredo = campo ? campo.value : '';
      if (!id) return toast('Informe seu usuário.', 'erro');
      var btn = this;
      btn.disabled = true; btn.textContent = 'Entrando…';
      post({ acao: 'login', identificador: id, segredo: segredo }).then(function (r) {
        btn.disabled = false; btn.textContent = 'Entrar';
        if (!r.ok) return contarErro(id, r.erro);
        erros = 0; erroDe = ''; mostrarErro('');
        localStorage.setItem('qdc_ultimo_usuario', id);
        /* Segredo que veio do escritorio: a pessoa nao chega ao app antes de
           escolher um dela. A sessao deste login fica guardada para depois da
           troca — refazer o login mandaria o segredo novo de volta pela rede. */
        if (r.trocarSenha) { abrirTroca(id, segredo, r.usuario, r.via); return; }
        seguir(r.usuario, r.via);
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = 'Entrar';
        toast(e.message, 'erro');
      });
    });
    if (campo) campo.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('btnEntrar').click();
    });

    /* ---- trocar o segredo provisorio -------------------------------------- */
    function abrirTroca(id, atual, usuario, via) {
      trocaPendente = { id: id, atual: atual, usuario: usuario, via: via };
      $('cardEntrar').hidden = true;
      $('cardTroca').hidden = false;
      $('inNova').value = ''; $('inNova2').value = '';
      $('inNova').focus();
    }

    $('btnTrocarSenha').addEventListener('click', function () {
      if (!trocaPendente) return;
      var nova = $('inNova').value.trim();
      var rep = $('inNova2').value.trim();
      var erro = $('erroTroca');
      function falhar(msg, cid) {
        erro.innerHTML = '<div class="aviso-box erro">' + esc(msg) + '</div>';
        var el = $(cid); if (el) el.focus();
      }
      /* A REGRA SEGUE A CREDENCIAL, e nao a pagina: quem entrou com PIN troca um PIN
         de seis numeros; quem entrou com senha troca uma senha. Fosse pela pagina, a
         mesma pessoa veria regras diferentes conforme o endereco que abriu. */
      var ehPin = trocaPendente.via === 'pin';
      if (ehPin && !/^\d{6}$/.test(nova)) return falhar('A senha do app de campo tem 6 números.', 'inNova');
      if (!ehPin && nova.length < 6) return falhar('A senha do painel tem pelo menos 6 caracteres.', 'inNova');
      if (nova !== rep) return falhar('As duas senhas não são iguais.', 'inNova2');
      if (nova === trocaPendente.atual) return falhar('Escolha uma senha diferente da que o escritório passou.', 'inNova');

      erro.innerHTML = '';
      var btn = this; btn.disabled = true; btn.textContent = 'Salvando…';
      var pedido = ehPin
        ? { acao: 'definirPin', identificador: trocaPendente.id,
            pinAtual: trocaPendente.atual, novoPin: nova }
        : { acao: 'definirSenha', identificador: trocaPendente.id,
            senhaAtual: trocaPendente.atual, novaSenha: nova };
      post(pedido).then(function (r) {
        btn.disabled = false; btn.textContent = 'Salvar e entrar';
        if (!r.ok) return falhar(r.erro || 'Não consegui trocar a senha.', 'inNova');
        var u = trocaPendente.usuario, via = trocaPendente.via;
        trocaPendente = null;
        toast('Senha trocada.', 'ok');
        seguir(u, via);
      }).catch(function (e) {
        btn.disabled = false; btn.textContent = 'Salvar e entrar';
        falhar(e.message, 'inNova');
      });
    });
    $('inNova2').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('btnTrocarSenha').click();
    });

    /* ---- primeiro acesso / esqueci ----------------------------------------
       Abre NA PROPRIA TELA, e nao num modal: o modal so existia no painel, e no
       celular um bloco que desce e melhor do que uma janela por cima do teclado. */
    /* O LINK SAIU DA PORTA, a pedido, e o OUVINTE TEM DE SOBREVIVER A ISSO.
       `addEventListener` num elemento que nao existe estoura — e um erro aqui nao
       estraga uma funcao: ele mata o resto deste bloco, e com ele o botao Entrar. Este
       projeto ja' pagou essa conta uma vez, com a tela inteira muda e sem mensagem de
       erro nenhuma.
       O CARTAO DE PRIMEIRO ACESSO CONTINUA NA PAGINA, escondido: devolver o caminho
       para ele e' uma linha de HTML, e arrancar o cartao junto tornaria a volta uma
       reconstrucao. */
    var linkPrimeiro = $('linkPrimeiroAcesso');
    if (linkPrimeiro) linkPrimeiro.addEventListener('click', function (e) {
      e.preventDefault();
      var aberto = !$('cardPrimeiro').hidden;
      $('cardPrimeiro').hidden = aberto;
      if (!aberto) {
        $('psIdent').value = $('inUsuario').value.trim();
        $('psIdent').focus();
      }
    });

    $('psSalvar').addEventListener('click', function () {
      var b = this; b.disabled = true; b.textContent = 'Salvando…';
      post({ acao: 'definirSenha',
             identificador: $('psIdent').value.trim(),
             pin: $('psPin').value,
             senhaAtual: $('psAtual').value,
             novaSenha: $('psNova').value }).then(function (r) {
        b.disabled = false; b.textContent = 'Salvar senha';
        if (!r.ok) return toast(r.erro, 'erro');
        $('cardPrimeiro').hidden = true;
        toast('Senha definida. Entre com ela agora.', 'ok');
      }).catch(function (e) {
        b.disabled = false; b.textContent = 'Salvar senha'; toast(e.message, 'erro');
      });
    });

    /* Resposta unica, exista o identificador ou nao: dizer "esse e-mail nao existe"
       entregaria a lista de quem trabalha aqui a quem estiver testando enderecos. */
    $('psPedir').addEventListener('click', function () {
      var b = this, ident = $('psIdent').value.trim();
      if (!ident) return toast('Escreva seu usuário ali em cima.', 'erro');
      b.disabled = true; b.textContent = 'Enviando…';
      post({ acao: 'pedirSenha', identificador: ident }).then(function (r) {
        b.disabled = false; b.textContent = 'Pedir ajuda ao escritório';
        if (!r || r.ok === false) return toast((r && r.erro) || 'Não consegui enviar.', 'erro');
        $('cardPrimeiro').hidden = true;
        toast('Pedido enviado. Procure o escritório para receber a senha nova.', 'ok');
      }).catch(function (e) {
        b.disabled = false; b.textContent = 'Pedir ajuda ao escritório'; toast(e.message, 'erro');
      });
    });

    /* ---- recuperar pelo e-mail --------------------------------------------- */
    /* OS OUVINTES SO' SE LIGAM SE O CARTAO EXISTE: um `addEventListener` em elemento
       ausente mata o resto deste bloco, e com ele o botao Entrar (ver acima). */
    if ($('linkEsqueci') && $('cardRecuperar')) {
      $('linkEsqueci').addEventListener('click', function () {
        var c = $('cardRecuperar');
        c.hidden = !c.hidden;
        if (!c.hidden) {
          $('rcIdent').value = $('inUsuario').value.trim();
          try { c.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) {}
          ($('rcIdent').value ? $('rcPedir') : $('rcIdent')).focus();
        }
      });
      $('rcPedir').addEventListener('click', function () {
        var b = this, ident = $('rcIdent').value.trim();
        if (!ident) { $('rcIdent').focus(); return toast('Escreva seu usuário ou e-mail.', 'erro'); }
        b.disabled = true; b.textContent = 'Enviando…';
        post({ acao: 'pedirCodigo', identificador: ident }).then(function (r) {
          b.disabled = false; b.textContent = 'Enviar outro código';
          if (!r || r.ok === false) return toast((r && r.erro) || 'Não consegui enviar.', 'erro');
          $('rcEtapa2').hidden = false;
          $('rcCodigo').focus();
          /* A MESMA FRASE para todo mundo: dizer "esse usuario nao tem e-mail" contaria a
             quem estiver testando quem trabalha aqui. */
          toast('Se houver e-mail no cadastro, o código chega em instantes — confira o spam. ' +
                'Sem e-mail, o escritório foi avisado.', 'ok');
        }).catch(function (e) {
          b.disabled = false; b.textContent = 'Enviar código'; toast(e.message, 'erro');
        });
      });
      $('rcSalvar').addEventListener('click', function () {
        var b = this;
        var pin = $('rcPin').value.trim(), nova = $('rcSenha').value;
        if (!/^\d{6}$/.test($('rcCodigo').value.trim())) { $('rcCodigo').focus(); return toast('O código tem 6 números.', 'erro'); }
        if (!pin && !nova) { $('rcPin').focus(); return toast('Escreva a senha nova.', 'erro'); }
        if (pin && !/^\d{6}$/.test(pin)) { $('rcPin').focus(); return toast('A senha do app tem 6 números.', 'erro'); }
        b.disabled = true; b.textContent = 'Salvando…';
        post({ acao: 'redefinirComCodigo', identificador: $('rcIdent').value.trim(),
               codigo: $('rcCodigo').value.trim(), novoPin: pin, novaSenha: nova }).then(function (r) {
          b.disabled = false; b.textContent = 'Salvar senha nova';
          if (!r || r.ok === false) return toast((r && r.erro) || 'Não consegui salvar.', 'erro');
          $('cardRecuperar').hidden = true;
          $('rcCodigo').value = $('rcPin').value = $('rcSenha').value = '';
          $('inUsuario').value = $('rcIdent').value.trim();
          $('inSegredo').value = '';
          $('inSegredo').focus();
          toast(r.aviso || 'Senha nova salva. Entre com ela agora.', 'ok');
        }).catch(function (e) {
          b.disabled = false; b.textContent = 'Salvar senha nova'; toast(e.message, 'erro');
        });
      });
    }

    /* ---- abertura ---------------------------------------------------------- */
    if (semApi()) {
      mostrarErro('Configure o endereço da API em config.js antes de usar.');
      return;
    }
    /* Por que a pessoa foi mandada para cá. Vem DEPOIS da guarda da API acima: se a
       configuração está faltando, esse é o problema maior e é ele que tem de aparecer. */
    if (aviso) mostrarErro(aviso);

    // A lista de usuarios nao aparece aqui: ela mostrava o nome de toda a equipe a
    // quem so abrisse o endereco. O aparelho guarda o ultimo nome, entao na pratica
    // ninguem redigita.
    var ultimo = localStorage.getItem('qdc_ultimo_usuario');
    if (ultimo) $('inUsuario').value = ultimo;
    (ultimo ? campo : $('inUsuario')).focus();
  }

  /**
   * O TÍTULO DO MÓDULO SOME COM OS ITENS DELE.
   *
   * A navegação é separada em Operação / Dados / Sistema, e as duas telas escondem
   * itens conforme a permissão de quem entrou. Sem isto, quem não pode ver nenhuma
   * página de um módulo ainda lia o cabeçalho dele — um título anunciando uma seção
   * vazia, que é a forma mais crua de mentir sobre o que a pessoa pode fazer.
   *
   * Mora AQUI e não em cada tela porque as duas peneiram do mesmo jeito, e duas
   * cópias divergem no primeiro conserto que só uma recebe.
   *
   * Lê o `display` computado, e não o atributo: o `admin.html` esconde com
   * `style.display='none'` e o `index.html` também — mas um terceiro caminho
   * (`hidden`, uma classe) passaria despercebido por uma checagem de atributo.
   */
  function gruposDaNavegacao(seletor) {
    var nav = document.querySelector(seletor || '#abas');
    if (!nav) return;
    var vivos = {};
    /* TODO ITEM DO GRUPO CONTA, e nao so' os botoes de pagina: o grupo Lancamento tem
       um `<a>` que leva para fora do painel, e contando so' botoes ele seria lido como
       grupo VAZIO — o titulo sumiria com o item logo abaixo, a vista. */
    nav.querySelectorAll('[data-grupo]:not(.nav-grupo)').forEach(function (b) {
      /* RECOLHIDO NAO E ESCONDIDO, e a diferenca decide se o titulo continua na tela.
         Quem esconde por PERMISSAO e o `style.display` que `ajustarAbasPainel` escreve;
         quem recolhe e o `data-fechado`, que e escolha de quem olha. Lidos juntos pelo
         `getComputedStyle`, um grupo recolhido pareceria um grupo vazio — e o titulo
         sumiria levando consigo o unico jeito de abrir de volta. */
      var vivo = b.dataset.fechado === '1'
        ? b.style.display !== 'none'
        : getComputedStyle(b).display !== 'none';
      if (vivo) vivos[b.dataset.grupo] = true;
    });
    nav.querySelectorAll('.nav-grupo').forEach(function (t) {
      t.style.display = vivos[t.dataset.grupo] ? '' : 'none';
    });
  }

  /* ---------------- OS GRUPOS DA NAVEGACAO RECOLHEM ----------------
   *
   * Com quinze paginas a lista passou a nascer com barra de rolagem, e quem usa duas
   * delas rolava por treze. Recolhido, o grupo vira uma linha.
   *
   * O ESTADO E DE QUEM OLHA, e mora no aparelho — como a ordem das colunas e a lateral
   * recolhida. Nao e permissao: duas pessoas com o mesmo cargo arrumam a tela de jeitos
   * diferentes, e guardar isso no cadastro seria uma escolher pela outra.
   *
   * RECOLHER NAO ESCONDE POR PERMISSAO, e por isso ele usa um interruptor SEPARADO: o
   * `data-fechado` daqui e o `style.display` de `ajustarAbasPainel` sao duas perguntas
   * diferentes sobre o mesmo item — "voce quer ver?" e "voce pode ver?". Num interruptor
   * so, abrir um grupo devolveria a quem nao pode uma pagina que ele nao tem.
   */
  var CHAVE_GRUPOS = 'qdc_grupos_v1';

  function gruposFechados() {
    try {
      var cru = JSON.parse(localStorage.getItem(CHAVE_GRUPOS) || '[]');
      return Array.isArray(cru) ? cru : [];
    } catch (e) { return []; }
  }

  function gruposRecolhiveis(seletor) {
    var nav = document.querySelector(seletor || '#abas');
    if (!nav) return;
    var fechados = gruposFechados();

    function pintar(titulo, fechado) {
      var nome = titulo.dataset.grupo;
      titulo.setAttribute('aria-expanded', fechado ? 'false' : 'true');
      titulo.title = (fechado ? 'Abrir' : 'Recolher') + ' ' + nome;
      /* TODO ITEM DO GRUPO, e nao so' os botoes de pagina: o grupo Lancamento tem um
         `<a>` que leva para fora do painel, e um recolher que deixasse esse item a vista
         faria a seta mentir — dizendo "recolhido" sobre uma linha que continua ali. */
      nav.querySelectorAll('[data-grupo="' + nome + '"]:not(.nav-grupo)')
        .forEach(function (b) {
          if (fechado) b.dataset.fechado = '1';
          else delete b.dataset.fechado;
        });
      /* O TITULO DE UM GRUPO VAZIO CONTINUA SUMINDO: recolher nao pode ressuscitar o
         cabecalho de uma secao que esta pessoa nao tem. */
      gruposDaNavegacao(seletor);
    }

    nav.querySelectorAll('.nav-grupo[data-grupo]').forEach(function (titulo) {
      pintar(titulo, fechados.indexOf(titulo.dataset.grupo) >= 0);
      titulo.addEventListener('click', function (e) {
        e.stopPropagation();   // a lateral recolhida tambem ouve clique
        var nome = titulo.dataset.grupo;
        var agora = gruposFechados();
        var i = agora.indexOf(nome);
        if (i >= 0) agora.splice(i, 1); else agora.push(nome);
        try { localStorage.setItem(CHAVE_GRUPOS, JSON.stringify(agora)); } catch (er) {}
        pintar(titulo, i < 0);
      });
    });
  }

  /* ---------------- gaveta de navegacao ----------------
     Abaixo de 1024px a barra lateral vira gaveta; acima disso ela e fixa e isto aqui
     fica inerte. Mora no `app.js`, e nao em cada tela: sao duas telas com a mesma
     gaveta, e duas copias divergem no primeiro ajuste. */
  var mqLargo = window.matchMedia('(min-width: 1024px)');

  function gavetaAberta() { return document.body.classList.contains('gaveta-aberta'); }

  var focoAntes = null;

  function abrirGaveta() {
    if (mqLargo.matches || gavetaAberta()) return;
    var barra = document.getElementById('lateral');
    var btn = document.getElementById('btnMenu');
    var veu = document.getElementById('veu');
    if (!barra) return;
    focoAntes = document.activeElement;
    document.body.classList.add('gaveta-aberta');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    if (veu) veu.hidden = false;
    /* O foco entra na gaveta. Sem isto o teclado continua no conteudo ATRAS dela, e quem
       navega sem mouse abre um painel em que nao consegue entrar. */
    var primeiro = barra.querySelector('button:not([style*="none"]), a');
    if (primeiro) primeiro.focus();
  }

  function fecharGaveta(devolveFoco) {
    if (!gavetaAberta()) return;
    var btn = document.getElementById('btnMenu');
    var veu = document.getElementById('veu');
    document.body.classList.remove('gaveta-aberta');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    if (veu) veu.hidden = true;
    if (devolveFoco !== false && focoAntes && focoAntes.focus) focoAntes.focus();
  }

  function gaveta() {
    var btn = document.getElementById('btnMenu');
    var barra = document.getElementById('lateral');
    var veu = document.getElementById('veu');
    if (!btn || !barra) return;
    btn.addEventListener('click', function () {
      if (gavetaAberta()) fecharGaveta(); else abrirGaveta();
    });
    if (veu) veu.addEventListener('click', function () { fecharGaveta(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && gavetaAberta()) fecharGaveta();
    });
    /* O foco nao escapa da gaveta enquanto ela esta aberta. */
    document.addEventListener('focusin', function (e) {
      if (gavetaAberta() && !barra.contains(e.target) && e.target !== btn) {
        var primeiro = barra.querySelector('button:not([style*="none"]), a');
        if (primeiro) primeiro.focus();
      }
    });
    /* Ao passar para o desktop a gaveta some, e o estado tem de sumir junto: a classe
       esquecida no `body` deixaria a pagina travada sem rolagem. */
    function noCorte() {
      if (mqLargo.matches) fecharGaveta(false);
      /* A espiada é coisa de mouse: descendo para a gaveta ela não faz sentido, e
         deixada acesa a lateral abriria sozinha ao voltar para o desktop. */
      barra.classList.remove('espiando');
    }
    if (mqLargo.addEventListener) mqLargo.addEventListener('change', noCorte);
    else if (mqLargo.addListener) mqLargo.addListener(noCorte);

    trilho(barra);
  }

  /* ---------------- o trilho: a lateral recolhida ----------------
     Acima de 1024px a lateral pode virar um trilho de ícones. São DOIS caminhos, e
     eles convivem:

       · CLIQUE  — no botão do topo, ou em qualquer área vazia da lateral. É decisão:
                   troca o modo e FICA, inclusive depois de recarregar.
       · ESPIADA — o mouse parado sobre o trilho por 140ms. É temporária: sai o
                   cursor, volta ao trilho.

     Por que a espiada não é `:hover` puro no CSS: (1) sem o atraso a lateral pisca a
     cada vez que o cursor atravessa a tela a caminho de outra coisa; (2) ao fechar
     pelo clique com o cursor ainda em cima, o `:hover` reabriria na mesma hora e
     pareceria que o clique não funcionou. */
  var CHAVE_TRILHO = 'qdc_lateral_v1';

  function trilho(barra) {
    var shell = document.getElementById('app');
    var btn = document.getElementById('btnLateral');
    if (!shell || !barra) return;

    var tEspiada = null;
    var espiadaLiberada = true;   // trava enquanto o cursor não sair

    function aplicar(modo) {
      shell.dataset.nav = modo;
      var recolhida = modo === 'trilho';
      if (btn) {
        btn.setAttribute('aria-pressed', String(recolhida));
        btn.setAttribute('aria-label', recolhida ? 'Abrir o menu' : 'Recolher o menu');
      }
    }

    function alternar() {
      var novo = shell.dataset.nav === 'trilho' ? 'expandida' : 'trilho';
      aplicar(novo);
      try { localStorage.setItem(CHAVE_TRILHO, novo); } catch (e) {}
      barra.classList.remove('espiando');
      clearTimeout(tEspiada);
      // Fechou com o cursor em cima: a espiada fica travada até ele sair.
      if (novo === 'trilho') espiadaLiberada = false;
    }

    if (btn) btn.addEventListener('click', function (e) {
      e.stopPropagation();
      alternar();
      /* O CLIQUE DE MOUSE NAO PODE DEIXAR FOCO AQUI DENTRO.
       *
       * Era este o defeito: o botao que recolhe mora DENTRO da lateral, e no Chrome um
       * clique deixa o foco nele. A folha tem uma regra que reabre a lateral enquanto
       * houver foco dentro dela — ela existe para quem chega de Tab, que encararia uma
       * coluna de icones sem rotulo e sem jeito de revelar. As duas coisas juntas se
       * anulavam: o modo trocava, a lateral reabria no mesmo quadro, e o clique parecia
       * nao fazer nada. Nada no console, nada quebrado — so' uma tela que nao obedece.
       *
       * `e.detail` SEPARA AS DUAS PORTAS: num clique de mouse ele conta os cliques e vem
       * maior que zero; num Enter ou Espaco sobre o botao ele vem ZERO. Entao o mouse
       * larga o foco e a lateral encolhe de verdade, e o teclado o mantem — quem navega
       * sem mouse continua com os rotulos a vista, que e o que aquela regra promete.
       *
       * AQUI, e nao tirando a regra do CSS: ela nao esta' errada, e tira-la deixaria o
       * teclado preso numa coluna de icones mudos. */
      if (e && e.detail > 0 && btn.blur) btn.blur();
    });

    function espiar(ligar) {
      if (!mqLargo.matches) return;
      if (ligar && (!espiadaLiberada || shell.dataset.nav !== 'trilho')) return;
      barra.classList.toggle('espiando', ligar);
    }

    barra.addEventListener('pointerenter', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;   // o dedo não espia
      clearTimeout(tEspiada);
      tEspiada = setTimeout(function () { espiar(true); }, 140);
    });
    barra.addEventListener('pointerleave', function () {
      clearTimeout(tEspiada);
      espiadaLiberada = true;
      espiar(false);
    });

    /* Clicar em área VAZIA da lateral também alterna. Botão, link e campo continuam
       fazendo o trabalho deles: o clique só alterna quando não caiu em nada clicável —
       senão escolher uma página fecharia o menu junto. */
    barra.addEventListener('click', function (e) {
      if (!mqLargo.matches) return;          // no celular quem manda é a gaveta
      if (e.target.closest('button, a, input, select, textarea, label')) return;
      alternar();
    });

    /* Recolher é PREFERÊNCIA de quem olha, como a ordem das colunas: uma tela por
       pessoa, no aparelho dela. Guardado aqui e não no cadastro porque não é
       permissão — e porque no galpão o mesmo usuário abre em telas de tamanhos
       diferentes, e cada uma quer a sua. */
    var guardado = null;
    try { guardado = localStorage.getItem(CHAVE_TRILHO); } catch (e) {}
    aplicar(guardado === 'trilho' ? 'trilho' : 'expandida');
  }

  /** Bloco de aging pronto para exibir (barra + legenda). */
  function barraAging(ag) {
    ag = ag || {};
    var t = (ag.d0_7 || 0) + (ag.d8_15 || 0) + (ag.d16_30 || 0) + (ag.d31 || 0);
    if (!t) return '<div class="vazio" style="padding:10px">Sem caixas pendentes.</div>';
    function p(v) { return (100 * (v || 0) / t).toFixed(1) + '%'; }
    return '<div class="barra">' +
      '<span style="width:' + p(ag.d0_7) + ';background:#2e9e54"></span>' +
      '<span style="width:' + p(ag.d8_15) + ';background:#f5b301"></span>' +
      '<span style="width:' + p(ag.d16_30) + ';background:#e07b00"></span>' +
      '<span style="width:' + p(ag.d31) + ';background:#c62828"></span>' +
      '</div><div class="legenda">' +
      '<span><i style="background:#2e9e54"></i>até 7 dias: <b>' + num(ag.d0_7) + '</b></span>' +
      '<span><i style="background:#f5b301"></i>8–15: <b>' + num(ag.d8_15) + '</b></span>' +
      '<span><i style="background:#e07b00"></i>16–30: <b>' + num(ag.d16_30) + '</b></span>' +
      '<span><i style="background:#c62828"></i>+30 dias: <b>' + num(ag.d31) + '</b></span>' +
      (ag.maisAntiga !== null && ag.maisAntiga !== undefined ? '<span>mais antiga: <b>' + ag.maisAntiga + ' dias</b></span>' : '') +
      '</div>';
  }

  /** Pad de assinatura em <canvas> (mouse + toque). */
  function assinatura(canvas) {
    var ctx = canvas.getContext('2d');
    var desenhando = false, vazio = true;
    function tamanho() {
      var r = canvas.getBoundingClientRect();
      var dpr = window.devicePixelRatio || 1;
      canvas.width = r.width * dpr; canvas.height = r.height * dpr;
      ctx.scale(dpr, dpr); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#16212b';
    }
    tamanho();
    window.addEventListener('resize', function () { var d = vazio; tamanho(); vazio = d; });
    function pos(e) {
      var r = canvas.getBoundingClientRect();
      var t = e.touches ? e.touches[0] : e;
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    }
    function inicio(e) { e.preventDefault(); desenhando = true; vazio = false; var p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); }
    function move(e) { if (!desenhando) return; e.preventDefault(); var p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); }
    function fim() { desenhando = false; }
    ['mousedown', 'touchstart'].forEach(function (ev) { canvas.addEventListener(ev, inicio, { passive: false }); });
    ['mousemove', 'touchmove'].forEach(function (ev) { canvas.addEventListener(ev, move, { passive: false }); });
    ['mouseup', 'mouseleave', 'touchend', 'touchcancel'].forEach(function (ev) { canvas.addEventListener(ev, fim); });
    return {
      limpar: function () { ctx.clearRect(0, 0, canvas.width, canvas.height); vazio = true; },
      vazio: function () { return vazio; },
      dataURL: function () { return vazio ? '' : canvas.toDataURL('image/png'); }
    };
  }

  /* ==================== O OLHO DE VER A SENHA ====================
   *
   * ELE JÁ EXISTIU E FOI TIRADO. A razão da época: o Edge desenha um olho SEU em todo
   * `input type=password`, e dois controles com a mesma função lado a lado parecem
   * defeito. A conclusão foi deixar só o do navegador, "onde o navegador o oferecer".
   *
   * O erro estava nesse "onde": o Chrome não oferece nenhum. Quem entra por ele digita
   * seis números às cegas, erra, e a única resposta é "usuário ou senha incorretos" —
   * sem jeito de conferir o que escreveu. No galpão, de luva, isso é o normal.
   *
   * Agora o olho é do app, e o do navegador é calado pela folha de estilo
   * (`::-ms-reveal`). Um controle só, em todo navegador — que era a intenção da decisão
   * antiga, e não o que ela conseguiu.
   *
   * NASCE SEMPRE OCULTO, a cada desenho: senha revelada que sobrevive a uma troca de
   * tela acaba aberta nas costas de quem foi buscar café.
   */
  function olhoDeSenha(input) {
    if (!input || input.dataset.olho) return;
    input.dataset.olho = '1';
    /* SEM MAIUSCULA AUTOMATICA, e por isto o olho e' o lugar certo: com a senha a vista o
       campo vira `type=text`, e o teclado do Android poe a PRIMEIRA LETRA em maiuscula
       sozinho. Senha que a pessoa digita certa e o teclado entrega errada e' recusada sem
       pista nenhuma — "Nvs..." no lugar de "nvs..." (28/11/2026, o admin trancado fora). */
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('spellcheck', 'false');

    var cx = document.createElement('span');
    cx.className = 'com-olho';
    input.parentNode.insertBefore(cx, input);
    cx.appendChild(input);

    var b = document.createElement('button');
    b.type = 'button';                    // dentro de um formulário, o padrão é enviar
    b.className = 'olho';
    b.tabIndex = -1;                      /* Fora da ordem do Tab: quem navega pelo
                                             teclado vai do campo para "Entrar", e uma
                                             parada no meio para um enfeite atrapalha
                                             mais do que ajuda. */
    function pintar() {
      var ver = input.type === 'text';
      b.setAttribute('aria-pressed', ver ? 'true' : 'false');
      b.setAttribute('aria-label', ver ? 'Ocultar a senha' : 'Mostrar a senha');
      b.title = b.getAttribute('aria-label');
      b.innerHTML = ver ? OLHO_FECHADO : OLHO_ABERTO;
    }
    b.addEventListener('click', function () {
      /* O FOCO E O CURSOR VOLTAM para onde estavam. Sem isto, tocar no olho no meio da
         digitação joga o cursor para o fim do campo — e quem estava corrigindo o
         terceiro número escreve o resto no lugar errado. */
      var i = input.selectionStart, f = input.selectionEnd;
      input.type = input.type === 'password' ? 'text' : 'password';
      pintar();
      input.focus();
      try { input.setSelectionRange(i, f); } catch (e) {}
    });
    pintar();
    cx.appendChild(b);
  }

  var OLHO_ABERTO =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"></path>' +
    '<circle cx="12" cy="12" r="3"></circle></svg>';
  var OLHO_FECHADO =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2 12s3.6-7 10-7c2 0 3.7.7 5.1 1.6M22 12s-3.6 7-10 7c-2 0-3.7-.7-5.1-1.6">' +
    '</path><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"></path>' +
    '<line x1="3" y1="3" x2="21" y2="21"></line></svg>';

  /** Põe o olho em TODOS os campos de senha de um pedaço da tela, de uma vez. */
  function olhosDeSenha(raiz) {
    (raiz || document).querySelectorAll('input[type="password"]').forEach(olhoDeSenha);
  }

  /** Reduz a foto no navegador antes de subir (economiza dados do celular). */
  function comprimirFoto(file, maxLado, qualidade) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        var img = new Image();
        img.onload = function () {
          var esc = Math.min(1, (maxLado || 1200) / Math.max(img.width, img.height));
          var c = document.createElement('canvas');
          c.width = Math.round(img.width * esc); c.height = Math.round(img.height * esc);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', qualidade || 0.72));
        };
        img.onerror = function () { reject(new Error('Não foi possível ler a imagem.')); };
        img.src = r.result;
      };
      r.onerror = function () { reject(new Error('Não foi possível ler o arquivo.')); };
      r.readAsDataURL(file);
    });
  }

  function csv(nomeArquivo, cabecalho, linhas) {
    var txt = [cabecalho.join(';')].concat(linhas.map(function (l) {
      return l.map(function (c) {
        var s = String(c === undefined || c === null ? '' : c);
        return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(';');
    })).join('\r\n');
    var blob = new Blob(['﻿' + txt], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nomeArquivo;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  /* ---------- busca nas listas de seleção ----------
     O <select> CONTINUA SENDO O CAMPO: quem monta as opções, limpa, marca obrigatório e lê o
     valor não muda nada. Só a lista de fábrica é trocada por uma com campo de busca, lida das
     próprias opções na hora de abrir; escolher grava o valor e dispara input e change.
     Vale a partir de 6 opções, no app de campo e no painel: com menos, a busca só atrapalha. */
  var BUSCA_MINIMO = 6;
  function buscaNasListas() {
    var aberta = null;
    function semAcento(t) {
      return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    }
    function cabe(sel) {
      if (!sel || sel.tagName !== 'SELECT' || sel.multiple || sel.disabled) return false;
      return Array.prototype.filter.call(sel.options, function (o) { return o.value !== ''; }).length >= BUSCA_MINIMO;
    }
    function fechar(devolver) {
      if (!aberta) return;
      var sel = aberta.sel;
      aberta.raiz.remove(); aberta = null;
      if (devolver) sel.focus({ preventScroll: true });
    }
    function abrir(sel, inicial) {
      fechar(false);
      var dedo = window.matchMedia('(pointer:coarse)').matches;
      var rot = sel.id && document.querySelector('label[for="' + sel.id + '"]');
      if (!rot) rot = sel.parentNode.querySelector('label');
      var nome = rot ? rot.textContent.replace(/\*/g, '').trim() : 'opção';
      var raiz = document.createElement('div');
      raiz.className = 'bl';
      raiz.innerHTML = '<div class="bl__cx" role="dialog">' +
        '<div class="bl__topo"><input type="search" class="bl__q" autocomplete="off" spellcheck="false">' +
        '<button type="button" class="bl__x" aria-label="Fechar">✕</button></div>' +
        '<div class="bl__lista" role="listbox"></div></div>';
      var cx = raiz.firstChild, q = raiz.querySelector('.bl__q'), lista = raiz.querySelector('.bl__lista');
      q.placeholder = 'Buscar ' + nome.toLowerCase() + '…';
      q.setAttribute('aria-label', q.placeholder);
      var marcado = 0, itens = [];
      function escolher(o) {
        var mudou = sel.value !== o.value;
        sel.value = o.value;
        fechar(true);
        if (mudou) {
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      function marcar(i) {
        if (!itens.length) return;
        marcado = Math.max(0, Math.min(itens.length - 1, i));
        itens.forEach(function (x, n) { x.el.classList.toggle('marcado', n === marcado); });
        itens[marcado].el.scrollIntoView({ block: 'nearest' });
      }
      function pintar() {
        var termos = semAcento(q.value).split(/\s+/).filter(Boolean);
        lista.innerHTML = ''; itens = [];
        var grupoPosto = null, atual = -1;
        Array.prototype.forEach.call(sel.options, function (o) {
          var g = o.parentNode.tagName === 'OPTGROUP' ? o.parentNode.label : '';
          var alvo = semAcento(o.textContent + ' ' + g);
          /* "Outra placa — digitar" é a saída de quem não achou: não some com a busca. */
          var fixa = o.value === '__outra';
          if (termos.length && o.value === '') return;
          if (!fixa && !termos.every(function (t) { return alvo.indexOf(t) >= 0; })) return;
          if (o.disabled) return;
          if (g && g !== grupoPosto) {
            var h = document.createElement('div'); h.className = 'bl__grupo'; h.textContent = g; lista.appendChild(h);
          }
          grupoPosto = g;
          var b = document.createElement('button');
          b.type = 'button'; b.tabIndex = -1; b.setAttribute('role', 'option');
          b.className = 'bl__item' + (o.selected ? ' atual' : '');
          b.setAttribute('aria-selected', o.selected ? 'true' : 'false');
          b.textContent = o.textContent;
          b.addEventListener('click', function () { escolher(o); });
          if (o.selected) atual = itens.length;
          itens.push({ el: b, op: o });
          lista.appendChild(b);
        });
        var achou = itens.some(function (x) { return x.op.value !== '__outra' && x.op.value !== ''; });
        if (termos.length && !achou) {
          var v = document.createElement('div'); v.className = 'bl__vazio';
          v.textContent = 'Nada encontrado com "' + q.value.trim() + '".'; lista.insertBefore(v, lista.firstChild);
        }
        marcar(termos.length ? 0 : Math.max(0, atual));
      }
      /* O que se digita na busca é só da lista: não sobe para os formulários da página. */
      q.addEventListener('input', function (e) { e.stopPropagation(); pintar(); });
      q.addEventListener('change', function (e) { e.stopPropagation(); });
      cx.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') { e.preventDefault(); marcar(marcado + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); marcar(marcado - 1); }
        else if (e.key === 'Enter') { e.preventDefault(); if (itens[marcado]) escolher(itens[marcado].op); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(true); }
        else if (e.key === 'Tab') { fechar(true); }
      });
      raiz.querySelector('.bl__x').addEventListener('click', function () { fechar(true); });
      raiz.addEventListener('click', function (e) { e.stopPropagation(); if (e.target === raiz) fechar(false); });
      document.body.appendChild(raiz);
      aberta = { raiz: raiz, cx: cx, sel: sel };
      /* Tela larga: a lista nasce colada no campo. Tela estreita: folha no alto, para o teclado
         não cobrir as opções. */
      if (window.innerWidth >= 700) {
        var r = sel.getBoundingClientRect();
        var larg = Math.max(r.width, 300), abaixo = window.innerHeight - r.bottom - 12, acima = r.top - 12;
        var sobe = abaixo < 260 && acima > abaixo;
        cx.style.width = larg + 'px';
        cx.style.left = Math.max(8, Math.min(r.left, window.innerWidth - larg - 8)) + 'px';
        cx.style.maxHeight = Math.min(420, sobe ? acima : abaixo) + 'px';
        if (sobe) cx.style.bottom = (window.innerHeight - r.top + 4) + 'px';
        else cx.style.top = (r.bottom + 4) + 'px';
      } else raiz.classList.add('bl--folha');
      if (inicial) q.value = inicial;
      pintar();
      /* No dedo o teclado só sobe se a pessoa tocar na busca: a lista inteira fica à vista. */
      if (!dedo) q.focus({ preventScroll: true });
    }
    document.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || !cabe(e.target)) return;
      e.preventDefault(); abrir(e.target);
    }, true);
    var toque = null;
    document.addEventListener('touchstart', function (e) {
      var t = e.touches[0]; toque = { x: t.clientX, y: t.clientY };
    }, { passive: true, capture: true });
    /* Só o TOQUE abre; arrastar o dedo em cima do campo continua rolando a página. */
    document.addEventListener('touchend', function (e) {
      if (!toque || !cabe(e.target)) return;
      var t = e.changedTouches[0];
      if (Math.abs(t.clientX - toque.x) > 10 || Math.abs(t.clientY - toque.y) > 10) return;
      e.preventDefault(); abrir(e.target);
    }, { passive: false, capture: true });
    document.addEventListener('keydown', function (e) {
      if (aberta || !cabe(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      var letra = e.key.length === 1 && e.key !== ' ';
      if (letra || e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); abrir(e.target, letra ? e.key : '');
      }
    }, true);
    window.addEventListener('scroll', function (e) {
      if (!aberta || aberta.raiz.classList.contains('bl--folha')) return;
      if (!aberta.raiz.contains(e.target)) fechar(false);
    }, true);
  }

  window.addEventListener('online', function () { atualizarBadge(); sincronizar().then(function (n) { if (n) toast(n + ' lançamento(s) enviado(s) da fila.', 'ok'); }); });
  window.addEventListener('offline', atualizarBadge);
  document.addEventListener('DOMContentLoaded', function () {
    atualizarBadge();
    sincronizar().then(function (n) { if (n) toast(n + ' lançamento(s) pendente(s) enviado(s).', 'ok'); });
    /* Os DOIS mandam a fila agora: o chip da lateral e o aviso da barra de app. Quem ve
       o aviso no celular e quem esta com lancamento preso, e era o unico que nao tinha
       onde tocar para tentar de novo. */
    ['chipRede', 'avisoRede'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', function () {
        sincronizar().then(function (n) { toast(n ? n + ' enviado(s).' : (fila().length
          ? (navigator.onLine ? 'Ainda na fila — o servidor não aceitou. Tenta de novo sozinho.'
                              : 'Ainda na fila — sem conexão.')
          : 'Nada pendente.'), n ? 'ok' : ''); });
      });
    });
    /* A FILA TENTA DE NOVO A CADA MINUTO enquanto houver lancamento preso. Antes ela so'
       rodava ao abrir a pagina ou ao voltar a internet — e um lancamento que o SERVIDOR
       recusou, com a internet funcionando, ficava parado ate' alguem recarregar. */
    setInterval(function () {
      if (!fila().length || !navigator.onLine) return;
      sincronizar().then(function (n) { if (n) toast(n + ' lançamento(s) da fila gravado(s).', 'ok'); });
    }, 60000);
  });

  /* ================= O CAMPO DE DATA NÃO FICA EM BRANCO NO CELULAR =================
   *
   * No computador o Chrome desenha "dd/mm/aaaa" e o ícone do calendário dentro do campo
   * vazio. No CELULAR (Android e iPhone) o campo de data vazio é um retângulo em branco:
   * sem texto, sem ícone. Quem abre os filtros não sabe que ali se escolhe uma data — foi
   * o que o escritório mandou na foto, com os dois campos marcados.
   *
   * A DICA É DESENHADA POR CIMA, e não dentro: `input type=date` não aceita placeholder
   * nem `::before`. Um <span> ao lado, com `pointer-events:none`, deixa o toque passar
   * para o campo de verdade — que é quem abre o calendário do aparelho.
   *
   * SÓ NO DEDO (`pointer:coarse`, na folha de estilo): no computador o navegador já
   * desenha a dele, e duas dicas uma por cima da outra seriam piores que nenhuma.
   *
   * O "VAZIO" PRECISA ACOMPANHAR O VALOR POSTO PELO CÓDIGO. O "Limpar" e o período padrão
   * escrevem `.value` direto, e isso não dispara evento nenhum — sem o gancho no próprio
   * `value`, a dica ficaria em cima de uma data preenchida. */
  function marcarVazio(campo) {
    if (campo.setAttribute) campo.setAttribute('data-vazio', campo.value ? '0' : '1');
  }
  function vestirData(campo) {
    if (!campo || campo.getAttribute('data-dica-data')) return;
    campo.setAttribute('data-dica-data', '1');
    var caixa = document.createElement('span');
    caixa.className = 'data-campo';
    campo.parentNode.insertBefore(caixa, campo);
    caixa.appendChild(campo);
    var dica = document.createElement('span');
    dica.className = 'data-dica';
    dica.setAttribute('aria-hidden', 'true');
    dica.innerHTML = '<span class="data-dica__t">dd/mm/aaaa</span>' +
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<rect x="3" y="5" width="18" height="16" rx="2"></rect><line x1="3" y1="10" x2="21" y2="10">' +
      '</line><line x1="8" y1="3" x2="8" y2="7"></line><line x1="16" y1="3" x2="16" y2="7"></line></svg>';
    caixa.appendChild(dica);
    var proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (proto && proto.set) {
      try {
        Object.defineProperty(campo, 'value', {
          configurable: true,
          get: function () { return proto.get.call(this); },
          set: function (v) { proto.set.call(this, v); marcarVazio(this); }
        });
      } catch (e) {}
    }
    campo.addEventListener('input', function () { marcarVazio(campo); });
    campo.addEventListener('change', function () { marcarVazio(campo); });
    marcarVazio(campo);
  }
  function datasVisiveis(raiz) {
    if (typeof document === 'undefined') return;
    var lista = (raiz || document).querySelectorAll
      ? (raiz || document).querySelectorAll('input[type=date]') : [];
    Array.prototype.forEach.call(lista, vestirData);
  }
  if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.HTMLInputElement) {
    var aoCarregar = function () {
      datasVisiveis(document);
      /* Os formulários das janelas (modais) nascem depois, e trazem data também. */
      if (window.MutationObserver) {
        new MutationObserver(function (ms) {
          ms.forEach(function (m) {
            Array.prototype.forEach.call(m.addedNodes || [], function (n) {
              if (n.nodeType !== 1) return;
              if (n.matches && n.matches('input[type=date]')) vestirData(n);
              else if (n.querySelectorAll) datasVisiveis(n);
            });
          });
        }).observe(document.body, { childList: true, subtree: true });
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', aoCarregar);
    else aoCarregar();
  }

  /* ================= A LISTA CORTADA AVISA QUE FOI CORTADA =================
   * O servidor manda no maximo N linhas por tela, e desde 06/11/2026 diz tambem o
   * `total` que o filtro casou. Quando ha' mais do que veio, a tela DIZ — antes ela
   * mostrava e somava as N calada, e o total parecia menor do que era.
   * Um aviso so', criado ao lado da lista (id `<alvo>Teto`), escondido quando nao ha
   * corte. `oQue` e `contas` dizem o que esta' cortado e o que isso afeta naquela tela. */
  function avisoDeTeto(alvoId, mostradas, total, oQue, contas, dica) {
    if (typeof document === 'undefined') return false;
    var alvo = document.getElementById(alvoId);
    if (!alvo || !alvo.parentNode) return false;
    var el = document.getElementById(alvoId + 'Teto');
    var cortou = Number(total) > Number(mostradas);
    if (!cortou) { if (el) el.hidden = true; return false; }
    if (!el) {
      el = document.createElement('div');
      el.id = alvoId + 'Teto';
      el.className = 'aviso-box aviso-teto';
      alvo.parentNode.insertBefore(el, alvo);
    }
    el.hidden = false;
    el.innerHTML = 'Mostrando <b>' + num(mostradas) + '</b> de <b>' + num(total) + '</b> ' +
      esc(oQue) + '. ' + (contas ? esc(contas) + ' ' : '') +
      esc(dica == null ? 'Para ver o resto, estreite o período.' : dica);
    return true;
  }

  /* O TEXTO DO AVISO DEPOIS DE ENVIAR, num lugar so' para as tres telas de lancamento.
     Tres frases: gravado, sem internet, e NAO GRAVADO pelo servidor — esta ultima nao
     pode parecer a de "sem internet", porque a causa e' outra e o administrador precisa
     saber. */
  function textoDoEnvio(r, total, gravado) {
    if (r && r.naoGravado) {
      return { classe: 'erro', toast: 'NÃO GRAVADO — ficou guardado neste aparelho.',
        html: '⚠ <b>NÃO GRAVADO.</b> O servidor recusou este lançamento de <b>' + num(total) +
          ' caixa(s)</b>. Ele ficou <b>guardado neste aparelho</b> e será reenviado sozinho — ' +
          '<b>não limpe o navegador</b> até o aviso de fila sumir. O administrador já foi ' +
          'avisado por e-mail.' };
    }
    if (r && r.offline) {
      return { classe: 'atencao', toast: 'Guardado na fila (offline).',
        html: '⏳ Sem conexão — <b>' + num(total) + ' caixa(s)</b> na fila. Envia sozinho quando a internet voltar.' };
    }
    return { classe: 'ok', toast: '', html: gravado };
  }

    /* SUSPEITOS DE DUPLICIDADE: o botão e a lista, os mesmos em Lançamentos (app de campo) e
       em Movimentos (painel). Uma peça só, para as duas telas não divergirem. */
  function suspeitos(botao, box, aoMudar){
      var Q = window.QDC;
      var SUSPEITOS = [];
      function carregarSuspeitos(){
        var s = Q.sessao() || {};
        return Q.get({ acao:'suspeitos', quem:s.id }).then(function(r){
          SUSPEITOS = (r.ok && r.pares) || [];
          botao.hidden = !(r.ok && r.pode);
          desenharSuspeitos();
        }).catch(function(){ botao.hidden = true; box.hidden = true; });
      }
      function desenharSuspeitos(){
        botao.textContent = SUSPEITOS.length ? '⚠ Suspeitos (' + Q.num(SUSPEITOS.length) + ')' : 'Suspeitos (0)';
        botao.classList.toggle('tem', !!SUSPEITOS.length);
        var aberto = botao.getAttribute('aria-expanded') === 'true' && !botao.hidden;
        box.hidden = !aberto;
        if (!aberto) return;
        if (!SUSPEITOS.length){
          box.innerHTML = '<p class="legenda-obrig">Nenhum lançamento repetido nos últimos 30 dias.</p>';
          return;
        }
        var s = Q.sessao() || {};
        var admin = String(s.perfil || '').trim().toUpperCase() === 'ADMIN';
        var podeCancelar = Q.podeCancelar(s);
        function lado(c, qual, n){
          var tipos = Object.keys(c.porTipo).sort().map(function(t){
            return Q.esc(t) + ': <b>' + Q.num(c.porTipo[t]) + '</b>';
          }).join(' · ');
          var hora = new Date(c.hora).toLocaleTimeString('pt-BR', { hour:'2-digit', minute:'2-digit' });
          return '<div class="susp-lado"><strong>' + Q.esc(c.registro) + ' · ' + hora + ' · ' +
            Q.num(c.total) + ' caixas</strong><small>' + tipos + '</small>' +
            '<small>Motorista: ' + Q.esc(c.motorista || '—') + '</small>' +
            '<small>Lançou: ' + Q.esc(c.quem || '—') + '</small>' +
            '<small>Fornecedor: ' + Q.esc(c.fornecedor || '—') + '</small>' +
            (podeCancelar ? '<button type="button" class="btn neutro" data-susp-cancelar="' + n +
              '" data-lado="' + qual + '">Cancelar ' + Q.esc(c.registro) + '</button>' : '') + '</div>';
        }
        box.innerHTML = SUSPEITOS.map(function(x, n){
          var meu = !admin && (x.a.quemId === String(s.id) || x.b.quemId === String(s.id));
          return '<div class="susp ' + x.nivel + '"><div class="susp-cab"><b>' +
            (x.nivel === 'muito' ? 'Muito suspeito' : 'Conferir') + '</b> · ' +
            x.a.dia.split('-').reverse().join('/') + ' · ' + Q.esc(x.a.origem) + ' → ' + Q.esc(x.a.destino) +
            '</div><div class="susp-par">' + lado(x.a, 'a', n) + lado(x.b, 'b', n) + '</div>' +
            (meu ? '<p class="legenda-obrig">Você lançou um dos dois: outra pessoa precisa liberar.</p>'
                 : '<button type="button" class="btn sec" data-susp-liberar="' + n + '">Não é duplicado</button>') +
            '</div>';
        }).join('') + (podeCancelar ? '' : '<p class="legenda-obrig">Seu cadastro não cancela lançamentos.</p>');
      }
      function depoisDoSuspeito(erro, ok){
        Q.toast(erro || ok, erro ? 'erro' : 'ok');
        aoMudar();
      }
      function cancelarSuspeito(c, outro){
        perguntar({ titulo: 'Cancelar ' + c.registro,
          texto: c.total + ' caixas. Sai da conta e fica no histórico.',
          campo: { rotulo: 'Motivo', valor: 'Duplicado de ' + outro.registro,
                   falta: 'Escreva o motivo do cancelamento.' },
          sim: 'Cancelar o lançamento', perigo: true }).then(function(resp){
          if (resp) enviarSuspeito(c, resp.texto);
        });
      }
      function enviarSuspeito(c, motivo){
        var s = Q.sessao() || {};
        var erro = null, feitas = 0;
        c.ids.reduce(function(fila, id){
          return fila.then(function(){
            if (erro) return null;
            return Q.post({ acao:'cancelar', id:id, motivo:motivo, usuarioId:s.id }).then(function(r){
              if (r.ok) feitas++; else erro = r.erro;
            });
          });
        }, Promise.resolve()).then(function(){
          depoisDoSuspeito(erro && (feitas ? feitas + ' item(ns) cancelado(s), e então: ' + erro : erro),
            c.registro + ' cancelado.');
        }).catch(function(){
          depoisDoSuspeito('Sem conexão. Confira o ' + c.registro + ': pode ter cancelado só parte.');
        });
      }
      botao.addEventListener('click', function(){
        this.setAttribute('aria-expanded', this.getAttribute('aria-expanded') === 'true' ? 'false' : 'true');
        desenharSuspeitos();
      });
      box.addEventListener('click', function(e){
        var c = e.target.closest('[data-susp-cancelar]');
        if (c){
          var par = SUSPEITOS[Number(c.getAttribute('data-susp-cancelar'))];
          var qual = c.getAttribute('data-lado');
          return cancelarSuspeito(par[qual], par[qual === 'a' ? 'b' : 'a']);
        }
        var l = e.target.closest('[data-susp-liberar]');
        if (!l) return;
        l.disabled = true;
        var s = Q.sessao() || {};
        Q.post({ acao:'liberarDuplicado', chave:SUSPEITOS[Number(l.getAttribute('data-susp-liberar'))].chave,
                 usuarioId:s.id }).then(function(r){
          depoisDoSuspeito(r.ok ? null : r.erro, 'Liberado: não é duplicado.');
        }).catch(function(){ l.disabled = false; Q.toast('Sem conexão. Tente de novo.', 'erro'); });
      });
      return carregarSuspeitos;
    }

  window.QDC = {
    get: get, post: post, enviar: enviar, sincronizar: sincronizar, fila: fila, chave: chave,
    sessao: sessao, lendo: lendo, entrar: entrar, sair: sair, ehAdmin: ehAdmin, podeConferir: podeConferir,
    podeCancelar: podeCancelar, podeAcao: podeAcao,
    cache: cache, carregarDados: carregarDados, semApi: semApi,
    precisaConfirmar: precisaConfirmar, precisaConfirmarCaixa: precisaConfirmarCaixa, perguntar: perguntar,
    avisoIncomum: avisoIncomum, textoIncomum: textoIncomum,
    ativo: ativo, ordenarLocais: ordenarLocais, semRotaGemea: semRotaGemea, ordenarPorNome: ordenarPorNome,
    temTeste: temTeste, num: num, dec: dec, dataBR: dataBR, hoje: hoje,
    LIVROS: LIVROS, nomeDoLivro: nomeDoLivro, basesDaSessao: basesDaSessao,
    credencialTrocada: credencialTrocada,
    esc: esc, soDigitos: soDigitos,
    hojeOperacao: hojeOperacao, diaOperacao: diaOperacao,
    FUSO_OPERACAO: FUSO_OPERACAO,
    UNIDADE: UNIDADE, relogioETempo: relogioETempo, caminhao: caminhao,
    ondeEstou: ondeEstou, nomeDoLugar: nomeDoLugar,
    saudacaoDe: saudacaoDe, pintarSaudacao: pintarSaudacao,
    horaBR: horaBR, dataDoCarimboBR: dataDoCarimboBR, dataHoraBR: dataHoraBR,
    buscaNasListas: buscaNasListas, toast: toast, abas: abas, gaveta: gaveta, fecharGaveta: fecharGaveta,
    portaUnica: portaUnica, destinoDa: destinoDa, podePainel: podePainel,
    conferirSenha: conferirSenha,
    aplicarTema: aplicarTema, aplicarFundo: aplicarFundo, ajustarEsquemaNativo: ajustarEsquemaNativo, datasVisiveis: datasVisiveis, avisoDeTeto: avisoDeTeto,
    textoDoEnvio: textoDoEnvio,
    aplicarAparencia: aplicarAparencia,
    temaAtual: temaAtual, fundoAtual: fundoAtual, TEMAS: TEMAS, FUNDOS: FUNDOS,
    mudarSuperficie: mudarSuperficie, aparenciaAtual: aparenciaAtual,
    SUPERFICIES: SUPERFICIES, CORES_LIVRES: CORES_LIVRES,
    TINTAS_LIVRES: TINTAS_LIVRES,
    INT_MIN: INT_MIN, INT_MAX: INT_MAX, INT_PADRAO: INT_PADRAO,
    corComIntensidade: corComIntensidade, contraste: contraste,
    ajustarTinta: ajustarTinta, TINTAS_DO_FUNDO: TINTAS_DO_FUNDO,
    tintaSobre: tintaSobre,
    paramUrl: paramUrl,
    guardarVozNarracao: guardarVozNarracao,
    abrirAbaPedida: abrirAbaPedida, recarregarNaMesmaPagina: recarregarNaMesmaPagina,
    abrirTrocaDeFoto: abrirTrocaDeFoto,
    comoChamar: comoChamar, nomeESobrenome: nomeESobrenome,
    placaLimpa: placaLimpa, placaValida: placaValida,
    sentidoDaRota: sentidoDaRota, atendeNoSentido: atendeNoSentido,
    ligarBotaoHoje: ligarBotaoHoje, marcarBotaoHoje: marcarBotaoHoje,
    podeCorrigir: podeCorrigir, correcaoLivre: correcaoLivre,
    definirPerfisDeclaracao: definirPerfisDeclaracao,
    podeMexerEmDeclaracao: podeMexerEmDeclaracao,
    agruparLancamentos: agruparLancamentos, chaveDoLote: chaveDoLote,
    gruposDaNavegacao: gruposDaNavegacao, gruposRecolhiveis: gruposRecolhiveis,
    quemEsta: quemEsta, iniciais: iniciais, pintarCirculo: pintarCirculo,
    olhoDeSenha: olhoDeSenha, olhosDeSenha: olhosDeSenha,
    barraAging: barraAging, assinatura: assinatura,
    comprimirFoto: comprimirFoto, csv: csv, atualizarBadge: atualizarBadge,
    suspeitos: suspeitos
  };
})();
