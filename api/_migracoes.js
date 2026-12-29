/**
 * Qdelícia Frutas — Controle de Caixas
 * Migrações do banco, aplicadas pelo próprio app.
 *
 * COMO FUNCIONA
 * A API compara esta lista com a tabela `migracoes` e aplica o que falta, em ordem, na
 * primeira chamada depois de um deploy. Quem executa o DDL é a função `aplicar_migracao`,
 * criada uma única vez pelo `supabase/bootstrap.sql` — o PostgREST sozinho não faz DDL.
 *
 * COMO ACRESCENTAR UMA
 * Ponha um item novo NO FIM do array, com id novo. Regras que não são negociáveis:
 *
 *   1. Nunca edite nem remova um item já publicado. Quem já aplicou não vai reaplicar,
 *      e o banco de outra pessoa ficaria diferente do seu sem ninguém perceber.
 *   2. Escreva sempre de forma repetível — `if not exists`, `on conflict do nothing`.
 *      A trava por id já evita repetição, mas um banco restaurado de backup pode
 *      reencontrar o mesmo id em outro estado.
 *   3. Nada de dado de cliente aqui. Isto é estrutura, não conteúdo.
 *
 * O `sql` vai literalmente para o banco. Ele nunca é montado com dado que veio do
 * navegador — o que chega pela API não passa por aqui em hipótese alguma.
 */
'use strict';

module.exports = [
  {
    id: '2026-09-01-rotas',
    nota: 'ROTA vira tipo de local; vínculo com motorista e com a rota que atende',
    sql: [
      "alter table public.locais drop constraint if exists locais_tipo_check;",
      "alter table public.locais add constraint locais_tipo_check check (tipo in ('GALPAO','FILIAL','CLIENTE','ROTA'));",
      "alter table public.locais add column if not exists motorista_id text;",
      "alter table public.locais add column if not exists rota_id text;",
      "create index if not exists locais_rota_idx on public.locais (rota_id);"
    ].join('\n')
  },
  {
    id: '2026-09-03-acesso',
    nota: 'login do escritório por e-mail ou usuário, com senha em hash',
    sql: [
      "alter table public.usuarios add column if not exists email text;",
      "alter table public.usuarios add column if not exists usuario text;",
      "alter table public.usuarios add column if not exists senha_hash text;",
      "create unique index if not exists usuarios_email_unico on public.usuarios (lower(email)) where email is not null and email <> '';",
      "create unique index if not exists usuarios_usuario_unico on public.usuarios (lower(usuario)) where usuario is not null and usuario <> '';",
      "update public.usuarios set usuario = coalesce(nullif(usuario,''),'admin') where id = 'U001';"
    ].join('\n')
  },
  {
    id: '2026-09-15-senha-provisoria',
    nota: 'senha dada pelo admin e trocada no primeiro acesso; duas marcas, uma por credencial',
    sql: [
      "alter table public.usuarios add column if not exists pin_provisorio boolean not null default false;",
      "alter table public.usuarios add column if not exists senha_provisoria boolean not null default false;"
    ].join('\n')
  },
  {
    id: '2026-09-15-limpa-senha-sem-acesso',
    nota: 'senha de painel guardada para quem nao entra no painel: hash inutil que ainda autenticava na API',
    sql: [
      "update public.usuarios set senha_hash = null, senha_provisoria = false",
      " where coalesce(acesso_painel, false) = false",
      "   and upper(coalesce(perfil, '')) <> 'ADMIN'",
      "   and senha_hash is not null;"
    ].join('\n')
  },
  {
    id: '2026-09-03-correcao-movimento',
    nota: 'histórico de correção: o livro-razão continua só acrescentando',
    sql: "alter table public.movimentos add column if not exists historico jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-03-motorista-placa',
    nota: 'quem levou a carga',
    sql: [
      "alter table public.movimentos add column if not exists motorista text;",
      "alter table public.movimentos add column if not exists placa text;"
    ].join('\n')
  },
  {
    id: '2026-09-03-peso-caixa',
    nota: 'peso do tipo de caixa; limpa o tamanho e o valor, que saíram do app',
    sql: [
      "alter table public.tipos_caixa add column if not exists kg numeric(10,3);",
      "alter table public.tipos_caixa drop constraint if exists tipos_caixa_tamanho_check;",
      "alter table public.tipos_caixa drop column if exists tamanho;",
      "alter table public.tipos_caixa drop column if exists valor_unit;"
    ].join('\n')
  },
  {
    id: '2026-09-03-rota-na-carga',
    nota: 'nome da rota em que a carga saiu',
    sql: "alter table public.movimentos add column if not exists rota text;"
  },
  {
    id: '2026-09-03-rotas-da-operacao',
    nota: 'as seis rotas, como locais com saldo próprio',
    sql: [
      "insert into public.locais (id, tipo, nome, token) values",
      "  ('L010','ROTA','Caruaru',     substr(md5(random()::text||'caruaru'),1,10)),",
      "  ('L011','ROTA','João Pessoa', substr(md5(random()::text||'joaopessoa'),1,10)),",
      "  ('L012','ROTA','Maceió',      substr(md5(random()::text||'maceio'),1,10)),",
      "  ('L013','ROTA','Natal',       substr(md5(random()::text||'natal'),1,10)),",
      "  ('L014','ROTA','Recife',      substr(md5(random()::text||'recife'),1,10)),",
      "  ('L015','ROTA','Russas',      substr(md5(random()::text||'russas'),1,10))",
      "on conflict (id) do nothing;"
    ].join('\n')
  },
  {
    id: '2026-09-04-motoristas',
    nota: 'cadastro de motorista com documento, separado de usuários',
    sql: [
      "create table if not exists public.motoristas (",
      "  id text primary key,",
      "  nome text not null,",
      "  telefone text not null default '',",
      "  cpf text not null default '',",
      "  cnh text not null default '',",
      "  cnh_categoria text not null default '',",
      "  cnh_validade date,",
      "  placa text not null default '',",
      "  obs text not null default '',",
      "  ativo boolean not null default true,",
      "  criado_em timestamptz not null default now()",
      ");",
      "alter table public.motoristas enable row level security;",
      "insert into public.motoristas (id, nome) values",
      "  ('D001','Arilson'), ('D002','Chico'),   ('D003','Dinho'),",
      "  ('D004','Isaque'),  ('D005','Paulino'), ('D006','Plínio'),",
      "  ('D007','Ramos'),   ('D008','Valcy'),   ('D009','Valcy (Jr.)'),",
      "  ('D010','Vando'),   ('D011','Welison')",
      "on conflict (id) do nothing;",
      "delete from public.config where chave = 'motoristas';"
    ].join('\n')
  },
  {
    id: '2026-09-04-locais-padrao',
    nota: 'posto de trabalho vira cadastro próprio, fora dos nós que guardam caixa',
    sql: [
      "create table if not exists public.locais_padrao (",
      "  id text primary key,",
      "  nome text not null,",
      "  ativo boolean not null default true",
      ");",
      "alter table public.locais_padrao enable row level security;",
      // Copia os galpões e filiais mantendo o id: ninguém perde o vínculo já gravado.
      "insert into public.locais_padrao (id, nome, ativo)",
      "  select id, nome, ativo from public.locais where tipo in ('GALPAO','FILIAL')",
      "on conflict (id) do nothing;",
      "alter table public.usuarios drop constraint if exists usuarios_local_padrao_fkey;"
    ].join('\n')
  },
  {
    id: '2026-09-05-pedidos-senha',
    nota: 'quem esqueceu a senha e não tem PIN pede redefinição ao escritório',
    sql: [
      "create table if not exists public.pedidos_senha (",
      "  id text primary key,",
      "  identificador text not null,",
      "  criado_em timestamptz not null default now(),",
      "  atendido boolean not null default false",
      ");",
      "alter table public.pedidos_senha enable row level security;"
    ].join('\n')
  },
  {
    id: '2026-09-05-acesso-painel',
    nota: 'acesso ao painel vira chave por usuário, não consequência do perfil',
    sql: [
      "alter table public.usuarios add column if not exists acesso_painel boolean not null default false;",
      // Quem já entrava continua entrando: o perfil era a regra até aqui.
      "update public.usuarios set acesso_painel = true where upper(perfil) in ('ADMIN','GALPAO');"
    ].join('\n')
  },
  {
    id: '2026-09-06-locais-do-usuario',
    nota: 'admin escolhe de onde e para onde cada pessoa pode lançar',
    sql: [
      "alter table public.usuarios add column if not exists saidas jsonb not null default '[]'::jsonb;",
      "alter table public.usuarios add column if not exists destinos jsonb not null default '[]'::jsonb;"
    ].join('\n')
  },
  {
    id: '2026-09-06-rotas-do-motorista',
    nota: 'quais rotas cada motorista atende; vazio = todas',
    sql: "alter table public.motoristas add column if not exists rotas jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-06-perfis',
    nota: 'GALPAO vira CONFERENTE; entram GESTOR e GERENTE',
    sql: [
      "alter table public.usuarios drop constraint if exists usuarios_perfil_check;",
      "update public.usuarios set perfil = 'CONFERENTE' where upper(perfil) = 'GALPAO';",
      "alter table public.usuarios add constraint usuarios_perfil_check check (upper(perfil) in ('ADMIN','GESTOR','GERENTE','CONFERENTE','MOTORISTA','PROMOTOR'));"
    ].join('\n')
  },
  {
    id: '2026-09-06-empresa-motorista',
    nota: 'de qual empresa é o motorista',
    sql: "alter table public.motoristas add column if not exists empresa text not null default '';"
  },
  {
    id: '2026-09-06-perfil-livre',
    nota: 'perfil deixa de ser lista fechada; a trava passa a ser da aplicação',
    sql: "alter table public.usuarios drop constraint if exists usuarios_perfil_check;"
  },
  {
    id: '2026-09-06-perfil-inicial-maiuscula',
    nota: 'desfaz o MAIÚSCULO que eu havia imposto sem ninguém pedir',
    sql: "update public.usuarios set perfil = initcap(lower(perfil)) "
       + "where perfil is not null and perfil <> initcap(lower(perfil));"
  },
  {
    id: '2026-09-07-tipo-motorista',
    nota: 'motorista fixo na rota ou volante',
    sql: "alter table public.motoristas add column if not exists tipo text not null default '';"
  },
  {
    id: '2026-09-16-motoristas-por-usuario',
    nota: 'quais motoristas a pessoa pode escolher; vazio segue querendo dizer TODOS',
    sql: "alter table public.usuarios add column if not exists motoristas jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-16-tipos-por-usuario',
    nota: 'quais tipos de caixa a pessoa pode lançar; vazio segue querendo dizer TODOS',
    sql: "alter table public.usuarios add column if not exists tipos_caixa jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-16-base-de-teste',
    nota: 'usuário de teste e lançamento de teste: ensaio não encosta no saldo real',
    sql: "alter table public.usuarios add column if not exists teste boolean not null default false;"
       + "alter table public.movimentos add column if not exists teste boolean not null default false;"
  },
  {
    id: '2026-09-16-local-fornecedor',
    nota: 'FORNECEDOR vira o quinto tipo de local: de onde a caixa vem e para onde ela volta',
    sql: "alter table public.locais drop constraint if exists locais_tipo_check;"
       + "alter table public.locais add constraint locais_tipo_check "
       + "check (tipo in ('GALPAO','FILIAL','CLIENTE','ROTA','FORNECEDOR'));"
  },
  {
    id: '2026-09-16-operacoes-por-usuario',
    nota: 'quais operações a pessoa lança no campo; vazia segue querendo dizer TODAS',
    sql: "alter table public.usuarios add column if not exists operacoes jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-17-abas-por-usuario',
    nota: 'quais abas do painel a pessoa vê; vazia segue querendo dizer TODAS',
    sql: "alter table public.usuarios add column if not exists abas jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-20-painel-so-proprios',
    nota: 'painel restrito: entra no painel, mas só enxerga os lançamentos que ela mesma fez',
    sql: "alter table public.usuarios add column if not exists so_proprios boolean not null default false;"
  },
  {
    id: '2026-09-20-ver-lancamentos',
    nota: 'se a pessoa vê lançamentos, e de quais usuários; lista vazia segue querendo dizer TODOS',
    sql: "alter table public.usuarios add column if not exists ver_lancamentos boolean not null default true;"
       + "alter table public.usuarios add column if not exists usuarios_vistos jsonb not null default '[]'::jsonb;"
       // Quem estava em "só os próprios" passa a ver só a si mesmo pela lista nova — a
       // mesma coisa, dita do jeito novo. Sem isto a escolha antiga sumiria calada.
       + "update public.usuarios set usuarios_vistos = jsonb_build_array(id) "
       + "where so_proprios = true and usuarios_vistos = '[]'::jsonb;"
  },
  {
    id: '2026-09-22-ajustes-por-local',
    nota: 'em quais locais a pessoa lança ajuste e perda; vazia segue querendo dizer TODOS',
    // Sem `update` nenhum de propósito: todo mundo nasce com a lista vazia, que quer dizer
    // TODOS, e é exatamente o que já valia antes desta coluna. Quem quiser restringir
    // marca; quem não mexer não perde nada no dia do deploy.
    sql: "alter table public.usuarios add column if not exists ajustes jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-09-22-marcar-o-que-ja-valia',
    nota: 'a convenção virou (nada marcado = nada liberado); grava em cada um o que ele já via',
    /* A CONVENÇÃO das listas de permissão passou a ser "nada marcado = nada liberado".
       Até aqui, lista vazia queria dizer TODOS — e nove dos dez cadastros estavam com
       tudo vazio. Virar a chave sem mais nada tiraria o painel, o app e o lançamento de
       praticamente toda a operação no mesmo instante.

       Então esta migração escreve, em cada pessoa, EXATAMENTE o que ela já enxergava.
       Depois dela ninguém perde nada, e daí em diante desmarcar passa a tirar.

       Só mexe em quem está com a lista VAZIA (`= '[]'::jsonb`): quem já tinha marcação
       escolheu aquilo, e sobrescrever seria desfazer uma decisão do administrador.

       O ADMIN fica de fora das abas de propósito: ele entra em todas por exceção no
       código, e gravar a lista dele aqui congelaria o conjunto de hoje — uma aba nova
       amanhã não apareceria para quem concede as abas. */
    sql:
      // Abas: todas menos as que dão poder, que é o que a regra do vazio dava a quem não
      // é admin. Escrito à mão, e não lido de uma tabela, porque o catálogo de abas mora
      // no código (`ABAS`, em `_logica.js`) e não no banco.
      "update public.usuarios set abas = " +
      "'[\"pgRetornos\",\"pgPainel\",\"pgExtrato\",\"pgMovimentos\",\"pgColunas\"]'::jsonb " +
      "where abas = '[]'::jsonb and upper(coalesce(perfil,'')) <> 'ADMIN';" +

      // Operações: as duas, ou só RETORNO para o promotor — que era o atalho por perfil
      // que existia no app de campo e saiu junto com a convenção antiga.
      "update public.usuarios set operacoes = '[\"RETORNO\"]'::jsonb " +
      "where operacoes = '[]'::jsonb and upper(coalesce(perfil,'')) like '%PROMOTOR%';" +
      "update public.usuarios set operacoes = '[\"SAIDA\",\"RETORNO\"]'::jsonb " +
      "where operacoes = '[]'::jsonb;" +

      // Locais, tipos de caixa e motoristas: tudo o que existe hoje. As listas de saída e
      // destino recebem TODOS os locais porque o filtro por tipo acontece antes delas, na
      // tela — restringir aqui mudaria o que a pessoa vê.
      "update public.usuarios set saidas = coalesce(" +
      "(select jsonb_agg(l.id order by l.id) from public.locais l), '[]'::jsonb) " +
      "where saidas = '[]'::jsonb;" +
      "update public.usuarios set destinos = coalesce(" +
      "(select jsonb_agg(l.id order by l.id) from public.locais l), '[]'::jsonb) " +
      "where destinos = '[]'::jsonb;" +
      "update public.usuarios set ajustes = coalesce(" +
      "(select jsonb_agg(l.id order by l.id) from public.locais l), '[]'::jsonb) " +
      "where ajustes = '[]'::jsonb;" +
      "update public.usuarios set tipos_caixa = coalesce(" +
      "(select jsonb_agg(t.id order by t.id) from public.tipos_caixa t), '[]'::jsonb) " +
      "where tipos_caixa = '[]'::jsonb;" +
      "update public.usuarios set motoristas = coalesce(" +
      "(select jsonb_agg(m.id order by m.id) from public.motoristas m), '[]'::jsonb) " +
      "where motoristas = '[]'::jsonb;" +

      // De quem vê os lançamentos: todo mundo, que era o que a lista vazia dava. Só para
      // quem VÊ lançamento — para os outros a lista não muda nada, e enchê-la esconderia
      // que eles estão desligados pelo interruptor.
      "update public.usuarios set usuarios_vistos = coalesce(" +
      "(select jsonb_agg(x.id order by x.id) from public.usuarios x), '[]'::jsonb) " +
      "where usuarios_vistos = '[]'::jsonb and ver_lancamentos = true;"
  },
  {
    id: '2026-09-22-lixeira-de-lancamentos',
    nota: 'excluir passa a marcar a linha em vez de apagá-la, e por isso tem volta',
    /* EXCLUIR APAGAVA DE VEZ. A tela avisava ("isto não tem volta") e pedia o nome da
       caixa escrito à mão, mas quem escreve o nome certo por engano continua sem ter
       para onde correr — e o "Apagar o que está no filtro" leva centenas de uma vez.

       Duas colunas, e o registro passa a sair de vista sem sair do banco. QUEM apagou
       fica junto de QUANDO, porque numa lixeira a primeira pergunta é essa.

       `excluido_em` nulo é o normal: a coluna nasce vazia em tudo que já existe, então
       nada desaparece por causa desta migração. O índice é para a lixeira, que pergunta
       exatamente pelo que não é nulo. */
    sql: [
      "alter table public.movimentos add column if not exists excluido_em timestamptz;",
      "alter table public.movimentos add column if not exists excluido_por text;",
      "create index if not exists movimentos_excluido_idx " +
      "on public.movimentos (excluido_em) where excluido_em is not null;",
      "comment on column public.movimentos.excluido_em is " +
      "'Quando o lançamento foi mandado para a lixeira. Nulo = está valendo. " +
      "Preenchido, ele não conta em saldo, painel, extrato nem lista.';"
    ].join('\n')
  },
  {
    id: '2026-09-23-foto-do-usuario',
    nota: 'a foto do cadastro, que aparece no lugar das iniciais',
    /* UMA COLUNA DE TEXTO, e não a imagem. O que fica aqui é o ENDEREÇO do arquivo no
       mesmo balde que já guarda canhoto e foto de lançamento; o byte da imagem não entra
       na tabela de usuários, que é lida inteira a cada visita ao painel.

       Nula é o normal: quem não tem foto continua aparecendo pelas iniciais, e nada muda
       para os cadastros que já existem. */
    sql: [
      "alter table public.usuarios add column if not exists foto text;",
      "comment on column public.usuarios.foto is " +
      "'Endereço público da foto do cadastro, no balde canhotos. " +
      "Nulo = sem foto, e a tela mostra as iniciais do nome.';"
    ].join('\n')
  },

  {
    id: '2026-09-24-veiculos',
    nota: 'a frota: placa como cadastro próprio, escolhida no lançamento',
    /* A PLACA ERA CAMPO DO MOTORISTA, e isso dizia que cada motorista tem um carro e
       cada carro um motorista. No galpão não é assim: carro quebra, alguém cobre a rota
       do outro, e a mesma placa roda com gente diferente na mesma semana.
       `motoristas.placa` continua onde está — apagá-la agora perderia o que já foi
       digitado, e ela deixa de ser lida pelas telas nesta mesma entrega.

       O MOTORISTA HABITUAL fica no veículo, e é só um PADRÃO: escolher a placa na saída
       preenche o motorista, e quem lança pode trocar. Por isso `on delete set null` —
       apagar um motorista não pode levar o veículo junto, só desfazer o hábito.

       A PLACA É ÚNICA, e comparada sem hífen, sem espaço e sem caixa: duas linhas para o
       mesmo carro fazem o relatório dividir a rota dele em duas. O índice é sobre a
       forma normalizada, e não sobre o texto cru — senão "ABC-1D23" e "abc 1d23" passam
       as duas. */
    sql: [
      "create table if not exists public.veiculos (",
      "  id text primary key,",
      "  placa text not null,",
      "  modelo text,",
      "  tipo text,",
      "  motorista_id text references public.motoristas(id) on delete set null,",
      "  obs text,",
      "  ativo boolean not null default true,",
      "  criado_em timestamptz not null default now()",
      ");",
      "create unique index if not exists veiculos_placa_unica",
      "  on public.veiculos (upper(replace(replace(placa, '-', ''), ' ', '')));",
      "alter table public.veiculos enable row level security;",
      "comment on table public.veiculos is",
      "  'A frota. A placa e escolhida no lancamento e fica gravada como TEXTO no",
      "   movimento: apagar ou repintar um veiculo nao reescreve o que ja aconteceu.';",
      "comment on column public.veiculos.motorista_id is",
      "  'Quem costuma levar este carro. E PADRAO, nao regra: a saida preenche com ele e",
      "   deixa trocar. Nulo = sem motorista habitual.';",
      "",
      "-- A PLACA NO MOVIMENTO, como TEXTO e ao lado do motorista, que ja e texto pela",
      "-- mesma razao: o historico nao pode mudar quando o cadastro muda.",
      "alter table public.movimentos add column if not exists veiculo text;",
      "comment on column public.movimentos.veiculo is",
      "  'A placa que levou esta carga, como estava no dia. Vazia nos lancamentos",
      "   anteriores a este campo, e e por isso que ela nao e obrigatoria no banco.';",
      "",
      "-- QUEM PODE ESCOLHER QUAL PLACA, na mesma forma das outras listas: vazia =",
      "-- NENHUM, e marcar e conceder.",
      "alter table public.usuarios add column if not exists veiculos jsonb;",
      "comment on column public.usuarios.veiculos is",
      "  'Ids de veiculo que esta pessoa pode escolher no lancamento. Vazia = nenhum.';"
    ].join('\n')
  },
  {
    id: '2026-09-25-base-do-usuario',
    nota: 'a base (teste ou producao) deixa de ser adivinhada pelo nome do perfil',
    sql: [
      "-- A COLUNA JA EXISTIA e ninguem a usava: quem decidia se um lancamento era ensaio",
      "-- era a palavra 'teste' dentro do PERFIL. Perfil e cargo — Motorista, Conferente —,",
      "-- e cargo nao e base. Quem cadastra uma pessoa com o cargo certo nao deveria",
      "-- precisar sujar o cargo para dizer em que base ela lanca.",
      "--",
      "-- ESTE BACKFILL NAO MUDA COMPORTAMENTO NENHUM no dia em que roda: ele copia para a",
      "-- coluna exatamente o que a regra do perfil ja dizia. Sem ele, ligar a coluna",
      "-- passaria todos os usuarios de ensaio para producao de uma vez, e os lancamentos",
      "-- do dia seguinte entrariam no saldo real sem ninguem ter pedido.",
      "update public.usuarios set teste = true",
      " where teste is distinct from true and perfil ~* 'teste';",
      "comment on column public.usuarios.teste is",
      "  'Em que base esta pessoa lanca: true = Base Teste, false = Base Producao. O",
      "   lancamento carimba a base NO MOMENTO em que e gravado; trocar isto depois nao",
      "   reescreve o que ja aconteceu.';"
    ].join('\n')
  },
  {
    id: '2026-09-26-viu-boas-vindas',
    nota: 'a tela de boas-vindas aparece uma vez por PESSOA, e nao uma vez por aparelho',
    sql: [
      "-- Guardado no cadastro, e nao no navegador: no galpao varias pessoas usam o mesmo",
      "-- tablet, e no aparelho a marca seria de quem entrou antes — a segunda pessoa",
      "-- nunca veria a apresentacao, e quem trocasse de aparelho veria de novo.",
      "--",
      "-- NASCE FALSO PARA TODO MUNDO, inclusive para quem ja usa o sistema ha meses. E de",
      "-- proposito: a tela explica o PAPEL de cada um na conta das caixas, e isso ninguem",
      "-- leu ainda. Quem ja sabe fecha em um toque; quem nao sabe descobre.",
      "alter table public.usuarios",
      "  add column if not exists viu_boas_vindas boolean not null default false;",
      "comment on column public.usuarios.viu_boas_vindas is",
      "  'Esta pessoa ja viu a apresentacao de boas-vindas. O escritorio pode voltar para",
      "   false para reapresenta-la a quem pedir.';"
    ].join('\n')
  },
  {
    id: '2026-09-26-base-producao',
    nota: 'a base deixa de ser ou-uma-ou-outra: a pessoa pode estar nas duas',
    sql: [
      "-- ATE AQUI A BASE ERA UMA COLUNA SO, `teste`, e ela respondia duas perguntas ao",
      "-- mesmo tempo: 'esta na Base Teste?' e, pela negativa, 'esta na Base Producao?'.",
      "-- Uma coluna com duas perguntas dentro nao consegue dizer 'as duas' — e quem",
      "-- valida uma rotina nova precisa disso: lancar o ensaio E o dia de trabalho.",
      "--",
      "-- `teste` FICA COMO ESTA e passa a responder so por 'Base Teste'. Renomea-la seria",
      "-- apagar e recriar dado, e aqui so se acrescenta.",
      "--",
      "-- NASCE VERDADEIRA PARA TODO MUNDO e a linha seguinte tira de quem esta no ensaio.",
      "-- Sao os dois passos que reproduzem a exclusividade de hoje: quem estava em",
      "-- Producao continua so em Producao, quem estava em Teste continua so em Teste.",
      "-- Nascendo falsa, a equipe inteira acordaria sem base nenhuma no dia da migracao.",
      "alter table public.usuarios",
      "  add column if not exists base_producao boolean not null default true;",
      "update public.usuarios set base_producao = false where teste is true;",
      "comment on column public.usuarios.base_producao is",
      "  'Esta pessoa lanca na Base Producao. Vale junto com `teste`, que diz o mesmo da",
      "   Base Teste: as duas verdadeiras querem dizer que a pessoa escolhe a base a cada",
      "   lancamento, no app de campo.';"
    ].join('\n')
  },
  {
    id: '2026-09-27-base-declaracao',
    nota: 'a terceira base: o que o motorista informa nao mexe no estoque',
    sql: [
      "-- O QUE O MOTORISTA LANCA E INFORMACAO, e nao movimento. Ele traz a carga e",
      "-- declara o total — tudo como CAIXAS DIVERSAS, porque ele nao separa por tipo —,",
      "-- e quem conta de verdade e o conferente. As duas linhas existem, e so uma vale.",
      "--",
      "-- UMA TERCEIRA BASE, e nao um tipo novo de lancamento: a Base ja sabe manter dois",
      "-- livros sem um contaminar o outro, ate em cantos que ninguem lembraria — a chave",
      "-- que casa devolucao com remessa, por exemplo, ja separa ensaio de real.",
      "--",
      "-- NASCE FALSA DOS DOIS LADOS. No cadastro, porque ninguem e declarante ate alguem",
      "-- dizer que e; na linha, porque tudo o que ja foi lancado foi lancado para valer.",
      "alter table public.usuarios",
      "  add column if not exists base_declaracao boolean not null default false;",
      "alter table public.movimentos",
      "  add column if not exists declaracao boolean not null default false;",
      "comment on column public.usuarios.base_declaracao is",
      "  'Os lancamentos desta pessoa sao DECLARACAO: informacao do que ela trouxe, para",
      "   ser conferida contra o lancamento de quem contou. Nao mexem no estoque. Exclui",
      "   a Base Producao; convive com a Base Teste, que e outra pergunta.';",
      "comment on column public.movimentos.declaracao is",
      "  'Esta linha e declaracao: existe, aparece na lista e no CSV, e nao entra em conta",
      "   nenhuma — nem saldo, nem aging, nem painel, nem extrato. Carimbada no momento do",
      "   lancamento, a partir do cadastro de quem lancou: lida do cadastro na hora de",
      "   somar, promover um motorista a conferente faria as declaracoes dele de meses",
      "   atras passarem a contar, de uma vez e em silencio.';"
    ].join('\n')
  },
  {
    id: '2026-09-27-base-teste-declaracao',
    nota: 'o ensaio da declaracao ganha livro proprio, para a virada ser so uma marca',
    sql: [
      "-- SAO QUATRO LIVROS, e nao tres: Producao, Teste Producao, Declaracao e Teste",
      "-- Declaracao. As duas perguntas que a linha responde — 'isto conta no estoque?' e",
      "-- 'isto e ensaio ou e de verdade?' — ja viviam separadas na tabela de movimentos,",
      "-- em `teste` e `declaracao`. O que faltava era o CADASTRO saber dizer a quarta.",
      "--",
      "-- POR QUE ISSO IMPORTA: no dia da virada, o escritorio quer apenas TROCAR A BASE",
      "-- das pessoas, e nao apagar meses de lancamento de ensaio. Com o ensaio da",
      "-- declaracao dentro do mesmo livro da declaracao de verdade, apagar era o unico",
      "-- jeito de separar os dois depois.",
      "--",
      "-- A TABELA DE MOVIMENTOS NAO MUDA: `teste` + `declaracao` juntos ja sao o quarto",
      "-- livro. Coluna nova ali seria um terceiro jeito de dizer a mesma coisa.",
      "alter table public.usuarios",
      "  add column if not exists base_teste_declaracao boolean not null default false;",
      "comment on column public.usuarios.base_teste_declaracao is",
      "  'Os lancamentos desta pessoa sao declaracao DE ENSAIO: nao contam no estoque, como",
      "   toda declaracao, e ficam separados da declaracao de verdade para a virada ser so",
      "   uma troca de marca no cadastro.';"
    ].join('\n')
  },
  {
    id: '2026-09-28-registro',
    nota: 'um codigo por ENVIO, que da para ditar por telefone',
    sql: [
      "-- UM TOQUE EM ENVIAR VIRA VARIAS LINHAS, uma por tipo de caixa. O codigo que a",
      "-- tela mostrava era o da LINHA: uma carga de quatro caixas aparecia como M000047,",
      "-- M000048, M000049 e M000050, e quem ligava pedindo correcao tinha de ditar os",
      "-- quatro. A carga existia, mas nao tinha nome.",
      "--",
      "-- O AGRUPAMENTO JA EXISTIA e esta certo: `loteDo` junta as linhas pelo ClientKey",
      "-- do envio. O que faltava era um nome que se dite — o lote e 'k:K1727539383-M46'.",
      "--",
      "-- O NUMERO E HERDADO DA PRIMEIRA LINHA DO ENVIO, e essa escolha tem um motivo",
      "-- forte: o id da linha e case when m.client_key is not null and position('-' in m.client_key) > 0 then left(m.client_key, length(m.client_key) - strpos(reverse(m.client_key), '-')) else 'x:' || m.id end PRIMARIA, entao dois envios simultaneos nao",
      "-- conseguem gravar o mesmo. O registro herda essa protecao de graca. Uma",
      "-- sequencia propria, lida como 'maior + 1' antes de gravar, seria o unico codigo",
      "-- do sistema sem defesa contra repeticao — e dois R000012 diferentes destroem a",
      "-- unica coisa que o codigo serve para fazer.",
      "-- O preco e que os numeros PULAM: R000047, depois R000051. Ele e um codigo, nao",
      "-- uma contagem.",
      "--",
      "-- GRAVADO, E NAO CALCULADO NA HORA. Calculado, dependeria de quem esta na lista",
      "-- no momento do desenho — o recorte por pessoa, o periodo do filtro, a lixeira —,",
      "-- e duas telas dariam dois numeros para a mesma carga. E excluida a primeira",
      "-- linha, o nome da carga mudaria: codigo que muda nao e codigo.",
      "alter table public.movimentos",
      "  add column if not exists registro text;",
      "-- AS LINHAS ANTIGAS ENTRAM JUNTO, agrupadas pelo mesmo criterio do `loteDo`: o",
      "-- ClientKey sem o ultimo pedaco. Sem isto, quem ligar citando uma carga de",
      "-- setembro nao tem o que dizer, e a coluna nasce vazia em metade da base.",
      "update public.movimentos m",
      "   set registro = g.reg",
      "  from (",
      "        select case when client_key is not null and position('-' in client_key) > 0",
      "                    then left(client_key, length(client_key) - strpos(reverse(client_key), '-'))",
      "                    else 'x:' || id end as chave,",
      "               'R' || regexp_replace(min(id), '[^0-9]', '', 'g') as reg",
      "          from public.movimentos",
      "         group by 1",
      "       ) g",
      " where m.registro is null",
      "   and g.chave = case when m.client_key is not null and position('-' in m.client_key) > 0 then left(m.client_key, length(m.client_key) - strpos(reverse(m.client_key), '-')) else 'x:' || m.id end;",
      "comment on column public.movimentos.registro is",
      "  'O codigo do ENVIO, igual em todas as linhas dele — o que se dita por telefone.",
      "   Herdado da primeira linha do envio, que e chave primaria: por isso dois envios",
      "   simultaneos nao conseguem gerar o mesmo registro.';"
    ].join('\n')
  },
  {
    id: '2026-09-29-apelido',
    nota: 'apelido do motorista; a linha passa a guardar o nome curto E o completo',
    sql: [
      "-- O APELIDO E O NOME DE TRABALHO. No galpao o motorista e 'Isaque'; no cadastro,",
      "-- na CNH e no relatorio ele e 'Isaque <sobrenome>'. Sao a mesma pessoa e os dois",
      "-- nomes sao necessarios: um para quem lanca escolher rapido numa lista de treze,",
      "-- outro para o documento.",
      "alter table public.motoristas",
      "  add column if not exists apelido text;",
      "comment on column public.motoristas.apelido is",
      "  'O nome de trabalho, curto, que aparece na lista de quem lanca e na coluna",
      "   MOTORISTA. Vazio: usa-se o nome completo.';",
      "--",
      "-- A LINHA GUARDA OS DOIS, e a divisao entre as colunas nao e arbitraria:",
      "--   `motorista`      continua sendo O QUE SE MOSTRA CURTO — hoje ja e 'Isaque',",
      "--                    'Chico', 'Arilson' em 24 linhas gravadas. Mudar o sentido",
      "--                    desta coluna faria as linhas antigas passarem a dizer outra",
      "--                    coisa do que diziam quando foram gravadas.",
      "--   `motorista_nome` e o NOME COMPLETO, que nasce agora.",
      "-- GUARDADOS NA LINHA, e nao lidos do cadastro na hora de mostrar: e a mesma regra",
      "-- que ja vale para a placa e para o proprio nome do motorista. Renomear alguem no",
      "-- cadastro nao pode reescrever o que os romaneios de meses atras dizem.",
      "alter table public.movimentos",
      "  add column if not exists motorista_nome text;",
      "-- AS LINHAS ANTIGAS recebem no completo o unico nome que existe delas. Nao e um",
      "-- palpite: e o que estava escrito na linha no dia em que foi gravada.",
      "update public.movimentos",
      "   set motorista_nome = motorista",
      " where motorista_nome is null",
      "   and motorista is not null",
      "   and motorista <> '';",
      "comment on column public.movimentos.motorista_nome is",
      "  'O nome completo de quem dirigiu, copiado no momento do lancamento. A coluna",
      "   `motorista` guarda o nome curto (apelido). As duas sao copia, e nao vinculo:",
      "   renomear o cadastro nao reescreve romaneio ja emitido.';"
    ].join('\n')
  },
  {
    id: '2026-10-01-pode-corrigir',
    nota: 'quem pode corrigir lancamento: a marca que faz o botao Corrigir sumir',
    sql: [
      "-- QUEM PODE CORRIGIR LANCAMENTO.",
      "--",
      "-- NASCE LIGADA PARA TODO MUNDO (`default true`), e e' de proposito: ate' hoje",
      "-- qualquer pessoa consertava o proprio engano de dedo dentro da janela livre, e",
      "-- nascer desligada tiraria isso da operacao inteira no instante do deploy — uma",
      "-- permissao nova que TIRA o que ja se fazia e' um apagao, nao um ajuste.",
      "-- Quem nao deve corrigir passa a ser marcado um a um, que e' a excecao.",
      "alter table public.usuarios",
      "  add column if not exists pode_corrigir boolean not null default true;",
      "comment on column public.usuarios.pode_corrigir is",
      "  'Se esta pessoa pode corrigir lancamento. Desligada, a tela nao oferece e a rota",
      "   recusa — as duas, porque esconder botao e conveniencia e um POST direto passa",
      "   por cima dela. Nao vale para a DECLARACAO, que tem regra propria por perfil.';"
    ].join('\n')
  }
,
  {
    id: '2026-10-14-retornos',
    nota: 'de onde as caixas voltam: a terceira lista de locais da pessoa',
    sql: [
      "-- DE ONDE AS CAIXAS VOLTAM.",
      "--",
      "-- Eram duas listas para QUATRO campos, e por isso elas trocavam de lado no",
      "-- retorno: a origem da devolucao lia `destinos` e o destino dela lia `saidas`.",
      "-- Funcionava e era impossivel de prever pela tela — dois rotulos que queriam dizer",
      "-- uma coisa na Saida e a oposta no Retorno. Agora cada pergunta tem a lista dela.",
      "--",
      "-- NASCE COPIANDO `destinos`, e isto nao e' conveniencia: e' o que a pessoa JA'",
      "-- podia fazer ontem. Nascendo vazia, a regra da casa — nada marcado = nada",
      "-- liberado — tiraria o retorno de TODA a operacao no instante do deploy, e a volta",
      "-- seria o administrador reabrir usuario por usuario. Uma permissao nova que TIRA o",
      "-- que ja' se fazia e' um apagao, nao um ajuste. Mesma decisao, pelo mesmo motivo,",
      "-- da migracao que criou `saidas` e `destinos` e da que criou `pode_corrigir`.",
      "alter table public.usuarios",
      "  add column if not exists retornos jsonb not null default '[]'::jsonb;",
      "update public.usuarios set retornos = destinos where retornos = '[]'::jsonb;",
      "comment on column public.usuarios.retornos is",
      "  'De onde esta pessoa pode receber caixa de volta. Governa UM campo: a origem do",
      "   Retorno no app de campo. Nasceu copiando `destinos`, que era a lista que aquele",
      "   campo lia antes de ela existir.';"
    ].join('\n')
  }
,
  {
    id: '2026-10-15-credencial-em',
    nota: 'quando a credencial foi redefinida pelo escritorio',
    sql: [
      "-- QUANDO O ESCRITORIO REDEFINIU A CREDENCIAL DESTA PESSOA.",
      "--",
      "-- Redefinir a senha de alguem nao tirava essa pessoa de dentro: ela continuava",
      "-- lancando com a sessao aberta, e a senha nova so' valia no proximo login. Quem",
      "-- redefine uma senha quase sempre quer o contrario — alguem saiu da empresa,",
      "-- perdeu o aparelho, ou o acesso vazou.",
      "--",
      "-- NASCE NULA, e e' de proposito: sessao aberta hoje nao tem carimbo guardado, e",
      "-- a tela so' expulsa quando TEM um e ele difere. Nascendo com `now()`, a equipe",
      "-- inteira seria deslogada no instante do deploy — um apagao, nao um ajuste.",
      "-- Da' proxima entrada em diante a conta passa a valer.",
      "alter table public.usuarios",
      "  add column if not exists credencial_em timestamptz;",
      "comment on column public.usuarios.credencial_em is",
      "  'Quando o escritorio redefiniu o PIN ou a senha desta pessoa. A sessao carrega o",
      "   carimbo que valia quando ela entrou; diferindo, a tela encerra a sessao. Trocar",
      "   a propria senha NAO mexe aqui: quem trocou esta dentro.';"
    ].join('\n')
  }
,
  {
    id: '2026-10-16-fornecedores',
    nota: 'cadastro de fornecedores, a marca no local e o nome no movimento',
    sql: [
      "-- O FORNECEDOR DA CARGA.",
      "--",
      "-- A operacao manda e recebe caixa de fornecedor por uma ROTA chamada Fornecedor,",
      "-- e ate aqui o lancamento guardava so isso: que foi pela rota. QUAL fornecedor",
      "-- ficava na cabeca de quem lancou, e o extrato nao tinha como responder quantas",
      "-- caixas estao com cada um — que e exatamente a pergunta deste sistema.",
      "--",
      "-- TRES PECAS, e cada uma responde uma coisa:",
      "",
      "-- 1. O CADASTRO. Lista fechada, e nao texto digitado: nome escrito a mao vira",
      "--    grafia diferente do mesmo fornecedor, e o relatorio parte um em dois. E a",
      "--    mesma licao que o cadastro de motoristas pagou — Valcy e valci.",
      "create table if not exists public.fornecedores (",
      "  id text primary key,",
      "  nome text not null,",
      "  ativo boolean not null default true,",
      "  criado_em timestamptz not null default now()",
      ");",
      "alter table public.fornecedores enable row level security;",
      "comment on table public.fornecedores is",
      "  'De quem vem, e para quem volta, a caixa que anda pela rota de fornecedor.';",

      "-- 2. A MARCA NO LOCAL, e nao um nome escrito no codigo.",
      "--    Perguntar se o local se chama Fornecedor prenderia a regra a uma palavra: o",
      "--    dia em que a rota for renomeada, ou em que nascer uma segunda, o campo some",
      "--    sem nada na tela dizendo por que. A marca e do cadastro, e quem manda nela e",
      "--    o administrador.",
      "alter table public.locais",
      "  add column if not exists pede_fornecedor boolean not null default false;",
      "comment on column public.locais.pede_fornecedor is",
      "  'Marcado, o lancamento que sai para este local ou volta dele exige dizer QUAL",
      "   fornecedor. Vale para a saida e para o retorno, e quem decide e o cadastro.';",

      "-- A ROTA QUE JA EXISTE NASCE MARCADA. Nascendo desmarcada, o deploy entregaria um",
      "-- campo que nunca aparece e a funcao pedida simplesmente nao existiria ate alguem",
      "-- descobrir sozinho que ha uma marca para ligar num outro cadastro. A regra e a",
      "-- mesma das migracoes de `retornos` e de `credencial_em`: a estrutura nova nao",
      "-- muda o que as pessoas ja faziam, e aqui ela precisa valer no primeiro dia.",
      "-- POR NOME E SO AGORA, uma vez: daqui em diante quem manda e a coluna.",
      "update public.locais set pede_fornecedor = true",
      "  where upper(tipo) = 'ROTA' and lower(trim(nome)) = 'fornecedor';",

      "-- 3. O NOME NO MOVIMENTO, como TEXTO e nao como chave.",
      "--    E a mesma decisao do motorista e da placa: o movimento guarda uma COPIA do",
      "--    nome no instante do lancamento. Renomear ou apagar um cadastro nao pode",
      "--    reescrever o que um romaneio de agosto diz.",
      "alter table public.movimentos",
      "  add column if not exists fornecedor text;",
      "comment on column public.movimentos.fornecedor is",
      "  'De qual fornecedor veio, ou para qual foi, esta carga. Copia do cadastro no",
      "   momento do lancamento, pela mesma razao do motorista e da placa.';",
      "create index if not exists movimentos_fornecedor_idx",
      "  on public.movimentos (fornecedor);"
    ].join('\n')
  }
,
  {
    id: '2026-10-16-fornecedor-apelido',
    nota: 'apelido e localidade no cadastro de fornecedores',
    sql: [
      "-- COMO A OPERACAO CHAMA ESTE FORNECEDOR, E DE ONDE ELE E.",
      "--",
      "-- O APELIDO e a mesma peca que o cadastro de motoristas ja tem, e pelo mesmo",
      "-- motivo: o nome do documento e longo, e no galpao ninguem usa ele. Sem um campo",
      "-- para o nome de trabalho, ou a lista do lancamento fica comprida demais para",
      "-- escolher no celular, ou alguem cadastra o apelido no lugar do nome e o cadastro",
      "-- perde a identificacao de quem a empresa negocia.",
      "--",
      "-- A LOCALIDADE diz de onde vem a fruta. Ela e informacao de cadastro: o lugar de",
      "-- um LANCAMENTO continua vindo do local escolhido nele, e nao daqui.",
      "--",
      "-- OS DOIS NASCEM VAZIOS, e nao nulos: sao texto que a tela mostra, e nulo",
      "-- obrigaria cada leitura a tratar os dois casos. Vazio quer dizer a mesma coisa",
      "-- aqui — nao foi informado — e se le sozinho.",
      "alter table public.fornecedores",
      "  add column if not exists apelido text not null default '';",
      "alter table public.fornecedores",
      "  add column if not exists localidade text not null default '';",
      "comment on column public.fornecedores.apelido is",
      "  'Como a operacao chama este fornecedor. E ele que aparece para escolha no",
      "   lancamento quando existe, e e ele que fica GRAVADO na linha: o que se ve e o",
      "   que se grava. Vazio, vale o nome.';",
      "comment on column public.fornecedores.localidade is",
      "  'De onde vem a fruta deste fornecedor. E informacao de cadastro: o lugar de um",
      "   lancamento continua vindo do local escolhido nele.';"
    ].join('\n')
  }
,
  {
    id: '2026-10-16-motorista-rota-sentido',
    nota: 'o sentido de cada rota que o motorista atende',
    sql: [
      "-- EM QUE SENTIDO O MOTORISTA ATENDE CADA ROTA.",
      "--",
      "-- `rotas` diz QUAIS rotas, e isso continua valendo para todo mundo. Esta coluna",
      "-- diz, para cada uma delas, se ele faz a SAIDA, a ENTRADA ou as duas. Ela nasceu",
      "-- do motorista do FORNECEDOR: o carro dele traz fruta e leva vasilhame, e os dois",
      "-- sentidos nao sao a mesma viagem nem a mesma pessoa, necessariamente.",
      "--",
      "-- UM OBJETO, e nao uma segunda lista: a chave e o id da rota e o valor e o",
      "-- sentido. Numa lista paralela, a ordem das duas teria de ser mantida igual a mao,",
      "-- e a primeira rota removida de uma e nao da outra desalinharia tudo em silencio.",
      "--",
      "-- NASCE VAZIO, e vazio quer dizer AMBOS — que e' exatamente o que o sistema faz",
      "-- hoje: a rota marcada ja' vale para a saida e para o retorno. Nascendo com um",
      "-- sentido escolhido, a migracao tiraria de alguem metade do que ja' fazia, e isso",
      "-- e' um apagao e nao um ajuste. A mesma decisao de `retornos` e de `credencial_em`.",
      "alter table public.motoristas",
      "  add column if not exists rotas_sentido jsonb not null default '{}'::jsonb;",
      "comment on column public.motoristas.rotas_sentido is",
      "  'Para cada rota de `rotas`, em que sentido este motorista atende: saida, entrada",
      "   ou ambas. Chave e o id da rota. Ausente ou vazio quer dizer AMBAS, que e o que",
      "   o sistema fazia antes desta coluna existir.';"
    ].join('\n')
  },

  {
    id: '2026-10-17-fornecedor-veiculo',
    nota: 'o carro do fornecedor: placa, modelo e tipo no cadastro dele',
    sql: [
      "-- O CARRO DO FORNECEDOR MORA NO CADASTRO DELE.",
      "--",
      "-- A tabela `veiculos` liga o carro ao MOTORISTA, por id. O fornecedor deixou de",
      "-- ser um motorista — ele tem cadastro proprio —, entao nao ha por onde amarrar o",
      "-- carro dele la. Sem estas colunas, todo lancamento pela rota de fornecedor",
      "-- obriga a DIGITAR a placa, e placa digitada a cada viagem sai com grafia",
      "-- diferente: o relatorio por veiculo lista o mesmo caminhao duas vezes, com",
      "-- metade do total em cada.",
      "--",
      "-- TRES COLUNAS, E NAO UMA TABELA NOVA: e um carro por fornecedor, que e o que a",
      "-- operacao tem hoje. Uma tabela de veiculos de fornecedor seria a forma certa",
      "-- para varios carros, e nenhum deles tem dois.",
      "--",
      "-- NASCEM VAZIAS, e vazio continua querendo dizer 'digite a placa' — que e",
      "-- exatamente o que a tela faz hoje. Nenhum lancamento muda por esta migracao.",
      "alter table public.fornecedores",
      "  add column if not exists placa  text not null default '',",
      "  add column if not exists modelo text not null default '',",
      "  add column if not exists tipo   text not null default '';",
      "comment on column public.fornecedores.placa is",
      "  'A placa do carro deste fornecedor, sem hifen e em caixa alta, como em",
      "   `veiculos`. Vazia quer dizer que a placa e digitada a cada lancamento.';"
    ].join('\n')
  },
  {
    id: '2026-10-21-usuarios-unidades',
    nota: 'de que unidades esta pessoa ve os lancamentos: a peneira de POR ONDE a carga passou',
    sql: [
      "-- O GERENTE DA FILIAL VE A OPERACAO INTEIRA, e nao devia.",
      "--",
      "-- O caso que o escritorio mandou: o gerente da matriz manda caixas para a Filial",
      "-- Maceio, e o gerente de Maceio precisa ver o que chegou para ELE. Marcando o",
      "-- gerente da matriz em 'de quem ela ve os lancamentos', ele passava a ver TUDO o",
      "-- que aquela pessoa lanca — Joao Pessoa, Ceasa, Recife, Caruaru. A peneira que",
      "-- existia era de QUEM LANCOU, e a pergunta da filial e outra: POR ONDE PASSOU.",
      "--",
      "-- VAZIA LIBERA, como `abas`, `ajustes`, `saidas` e `destinos`: a convencao do",
      "-- projeto, e a unica segura aqui. Invertida — vazia nao casando com nada —, esta",
      "-- migracao deixaria TODO usuario sem lancamento nenhum na tela no instante em que",
      "-- rodasse, e ninguem relacionaria a tela vazia com uma coluna nova.",
      "alter table public.usuarios",
      "  add column if not exists unidades text[] not null default '{}';",
      "comment on column public.usuarios.unidades is",
      "  'De que unidades esta pessoa ve os lancamentos: os ids dos locais cujo",
      "   movimento ela enxerga, casando em QUALQUER das duas pontas. Vazia quer dizer",
      "   todas. E a peneira de POR ONDE PASSOU, irma e nao substituta de",
      "   `usuarios_vistos`, que e a de QUEM LANCOU.';"
    ].join('\n')
  },
  {
    id: '2026-10-22-conferencia-na-chegada',
    nota: 'a casa que recebeu contou a carga: quando, e quem contou',
    sql: [
      "-- NINGUEM CONFERE O QUE CHEGA, e nao havia onde registrar que alguem conferiu.",
      "--",
      "-- Quando a matriz manda 500 para Maceio, o estoque da filial sobe 500 -- o numero",
      "-- que a MATRIZ disse. Chegando 480, ninguem pega: a filial fica 20 acima para",
      "-- sempre, e nao ha tela que pergunte. O Retorno tem conferencia; a chegada nao",
      "-- tinha.",
      "--",
      "-- POR QUE UMA COLUNA NOVA, e nao uma deduzida das que ha: todo lancamento nasce",
      "-- com qtd_conferida preenchida e conferido_por apontando para QUEM LANCOU -- as",
      "-- duas ja vem cheias no instante do lancamento. Deduzir que a casa contou, a",
      "-- partir delas, seria ler uma coincidencia -- e coincidencia lida como regra e o",
      "-- jeito de o erro durar.",
      "--",
      "-- NASCEM NULAS, e nulo quer dizer que ainda nao contaram. Nenhum lancamento muda",
      "-- de valor por esta migracao: ela so abre onde a resposta vai caber.",
      "alter table public.movimentos",
      "  add column if not exists chegada_conferida_em  timestamptz,",
      "  add column if not exists chegada_conferida_por text;",
      "comment on column public.movimentos.chegada_conferida_em is",
      "  'Quando a casa que RECEBEU contou esta carga. Nulo quer dizer que ainda nao",
      "   contaram, e e por este campo que a tela de Entrada sabe o que falta.';"
    ].join('\n')
  },
  {
    id: '2026-10-29-pode-cancelar',
    nota: 'quem pode cancelar lancamento: o admin libera pessoa por pessoa',
    sql: [
      "-- QUEM PODE CANCELAR LANCAMENTO, liberado pelo administrador, um a um.",
      "--",
      "-- Cancelar tira o lancamento de toda conta e o deixa no historico, com o motivo.",
      "-- NASCE DESLIGADA (`default false`), ao contrario de `pode_corrigir`, e e' de",
      "-- proposito: ate' hoje so' o ADMIN via o botao de cancelar, e o ADMIN continua",
      "-- podendo sempre, pela regra e nao pela coluna. Ninguem perde nada no deploy, e",
      "-- ninguem ganha um poder que o administrador nao deu.",
      "alter table public.usuarios",
      "  add column if not exists pode_cancelar boolean not null default false;",
      "comment on column public.usuarios.pode_cancelar is",
      "  'Se esta pessoa pode cancelar (e desfazer o cancelamento de) um lancamento. O",
      "   ADMIN pode sempre, ligada ou nao. A rota confere, lendo o cadastro.';"
    ].join('\n')
  },
  {
    id: '2026-10-29-acoes-por-usuario',
    nota: 'o que cada pessoa pode alterar nos lancamentos: uma marca por acao',
    sql: [
      "-- O QUE CADA PESSOA PODE ALTERAR NOS LANCAMENTOS, marcado pelo administrador.",
      "--",
      "-- Uma lista de acoes: corrigir, corrigirCarga, restaurar, cancelar, excluir,",
      "-- apagarFiltro, excluirCadastro, documento. Marcar e' conceder; o ADMIN pode",
      "-- tudo sempre, pela regra e nao pela lista.",
      "--",
      "-- NASCE COM O QUE A PESSOA JA' FAZIA: quem corrigia (`pode_corrigir`) ganha as",
      "-- tres de correcao, que eram governadas por aquela marca; quem cancelava",
      "-- (`pode_cancelar`) ganha cancelar. O resto nasce desmarcado, por decisao de",
      "-- quem pediu. `pode_corrigir` e `pode_cancelar` ficam, sem uso.",
      "alter table public.usuarios",
      "  add column if not exists acoes jsonb not null default '[]'::jsonb;",
      "update public.usuarios set acoes =",
      "    (case when pode_corrigir then '[\"corrigir\",\"corrigirCarga\",\"restaurar\"]'::jsonb",
      "          else '[]'::jsonb end)",
      "  || (case when pode_cancelar then '[\"cancelar\"]'::jsonb else '[]'::jsonb end)",
      "  where acoes = '[]'::jsonb;",
      "comment on column public.usuarios.acoes is",
      "  'O que esta pessoa pode alterar nos lancamentos. Marcar e conceder; o ADMIN pode",
      "   tudo sempre. A rota confere lendo esta lista, e a senha da operacao vale por cima.';"
    ].join('\n')
  },
  {
    id: '2026-11-06-arranjo-por-usuario',
    nota: 'a ordem de colunas, filtros, cartoes e graficos passa a viajar com a pessoa',
    sql: [
      "-- O ARRANJO DA TELA, guardado na pessoa e nao no navegador. Ate' aqui a ordem dos",
      "-- filtros, das colunas, dos cartoes e dos graficos morava so' no navegador, e o que",
      "-- o admin arrumava no computador nao aparecia no celular dele.",
      "-- Chave -> lista de ids. A largura das colunas fica de fora: depende da tela.",
      "alter table public.usuarios",
      "  add column if not exists preferencias jsonb not null default '{}'::jsonb;",
      "comment on column public.usuarios.preferencias is",
      "  'Arranjo da tela desta pessoa (ordem e colunas escondidas). Gravado pela rota",
      "   salvarArranjo; o cadastro de usuario nao mexe nele.';"
    ].join('\n')
  },
  {
    id: '2026-11-06-falhas-de-gravacao',
    nota: 'registro das gravacoes que o banco recusou, com o que a pessoa tentou mandar',
    sql: [
      "-- Nasceu do defeito de 04-06/11/2026: o banco recusou lancamentos por dois dias e a",
      "-- tela disse 'gravado'. Toda escrita que falha no servidor fica aqui, com o pedido",
      "-- (sem senha nem foto), e vira e-mail para o administrador. Nada aqui e' apagado.",
      "create table if not exists public.falhas_gravacao (",
      "  id            bigserial primary key,",
      "  em            timestamptz not null default now(),",
      "  acao          text,",
      "  usuario_id    text,",
      "  erro          text,",
      "  payload       jsonb not null default '{}'::jsonb,",
      "  resolvido     boolean not null default false,",
      "  resolvido_por text,",
      "  resolvido_em  timestamptz",
      ");",
      "alter table public.falhas_gravacao enable row level security;"
    ].join('\n')
  },
  {
    id: '2026-11-28-codigos-de-senha',
    nota: 'codigos de uso unico para redefinir a senha pelo e-mail',
    sql: [
      "-- So' o HASH do codigo fica aqui. Vale 30 minutos, uma vez, 5 tentativas.",
      "create table if not exists public.codigos_senha (",
      "  id          text primary key,",
      "  usuario_id  text not null,",
      "  codigo_hash text not null,",
      "  expira_em   timestamptz not null,",
      "  usado       boolean not null default false,",
      "  tentativas  integer not null default 0,",
      "  criado_em   timestamptz not null default now()",
      ");",
      "alter table public.codigos_senha enable row level security;"
    ].join('\n')
  },
  {
    id: '2026-11-28-codigo-enviado',
    nota: 'marca o codigo cujo e-mail nao saiu, para ele nao gastar a cota da hora',
    sql: [
      "alter table public.codigos_senha",
      "  add column if not exists enviado boolean not null default true;"
    ].join('\n')
  },
  {
    id: '2026-11-30-abas-vitrine-decisao',
    nota: 'o Painel Vitrine e o Painel Decisao entram na lista de abas dos administradores',
    sql: [
      "-- Aba nova nasce NEGADA para quem tem lista (marcar e conceder). Os administradores",
      "-- pediram as duas; os outros recebem quando o escritorio marcar no cadastro.",
      "-- Admin de lista VAZIA ja ve tudo e fica como esta. Repetivel: so acrescenta o que falta.",
      "update public.usuarios set abas = abas || '[\"pgVitrine\"]'::jsonb",
      "  where upper(coalesce(perfil,'')) = 'ADMIN' and jsonb_array_length(abas) > 0",
      "    and not (abas @> '[\"pgVitrine\"]'::jsonb);",
      "update public.usuarios set abas = abas || '[\"pgDecisao\"]'::jsonb",
      "  where upper(coalesce(perfil,'')) = 'ADMIN' and jsonb_array_length(abas) > 0",
      "    and not (abas @> '[\"pgDecisao\"]'::jsonb);"
    ].join('\n')
  },
  {
    id: '2026-12-03-origem-ceasa-r2170-r2190-r2192',
    nota: 'tres devolucoes de 30/11 lancadas com origem Recife passam para Filial Ceasa',
    sql: [
      "-- CORRECAO DE DADO pedida pelo administrador (Natanael Silva, 03/12/2026): as",
      "-- devolucoes R002170 (Jose Paulino, 302), R002190 (Valcy Silva Filho, 203) e",
      "-- R002192 (Alcimar Silva, 1.832) foram lancadas na chegada com origem Recife (L014),",
      "-- e as caixas vieram da Filial Ceasa (L019). So' a ORIGEM muda: quantidade, data,",
      "-- motorista e quem lancou ficam. Cada linha ganha a entrada no historico no mesmo",
      "-- formato da correcao da tela, entao o 'desfazer correcao' tambem funciona nela.",
      "-- Repetivel: so' mexe em quem ainda esta com origem Recife.",
      "update public.movimentos",
      "   set origem_id = 'L019',",
      "       historico = coalesce(historico, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(",
      "         'em', '2026-12-03T11:20:00', 'por', 'U017', 'campo', 'origem',",
      "         'motivo', 'Correção pedida pelo administrador: as caixas vieram da Filial Ceasa, e não da rota Recife.',",
      "         'de', 'Recife', 'para', 'Filial Ceasa', 'campoId', 'OrigemID', 'deCru', 'L014', 'paraCru', 'L019'))",
      " where id in ('M002170','M002171','M002172','M002190','M002191','M002192','M002193','M002194')",
      "   and origem_id = 'L014';"
    ].join('\n')
  },
  {
    id: '2026-12-03-rota-gemea-vira-filial',
    nota: 'lancamentos de gerente e conferente nas rotas Joao Pessoa, Maceio e Natal passam para a filial de mesmo nome',
    sql: [
      "-- CORRECAO DE DADO pedida pelo administrador (Natanael Silva, 03/12/2026): a rota",
      "-- e a filial de mesmo nome sao a mesma praca, e gerente e conferente lancavam ora",
      "-- numa, ora noutra -- a rota ficava negativa e a filial inchada. Daqui para a",
      "-- frente o servidor troca sozinho (trocarRotaPelaFilial); isto traz o passado.",
      "-- So' SAIDA, DEVOLUCAO e TRANSFERENCIA de perfil Gerente/Conferente. Ajuste, perda",
      "-- e lancamento de motorista ficam. Cada linha ganha a entrada no historico no",
      "-- formato da correcao da tela (o 'desfazer' funciona). Repetivel: so' mexe em quem",
      "-- ainda aponta para a rota.",
      "with par(rota, filial, nrota, nfilial) as (values",
      "  ('L011','L016','João Pessoa','Filial João Pessoa'),",
      "  ('L012','L017','Maceió','Filial Maceió'),",
      "  ('L013','L021','Natal','Filial Natal'))",
      "update public.movimentos m",
      "   set origem_id = par.filial,",
      "       historico = coalesce(m.historico, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(",
      "         'em', '2026-12-03T12:45:00', 'por', 'U017', 'campo', 'origem',",
      "         'motivo', 'Correção pedida pelo administrador: rota e filial de mesmo nome são a mesma praça; gerente e conferente lançam na filial.',",
      "         'de', par.nrota, 'para', par.nfilial, 'campoId', 'OrigemID', 'deCru', par.rota, 'paraCru', par.filial))",
      "  from par",
      " where m.origem_id = par.rota",
      "   and lower(trim(coalesce(m.perfil,''))) in ('gerente','conferente')",
      "   and upper(coalesce(m.tipo,'')) in ('SAIDA','DEVOLUCAO','TRANSFERENCIA');",
      "with par(rota, filial, nrota, nfilial) as (values",
      "  ('L011','L016','João Pessoa','Filial João Pessoa'),",
      "  ('L012','L017','Maceió','Filial Maceió'),",
      "  ('L013','L021','Natal','Filial Natal'))",
      "update public.movimentos m",
      "   set destino_id = par.filial,",
      "       historico = coalesce(m.historico, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(",
      "         'em', '2026-12-03T12:45:00', 'por', 'U017', 'campo', 'destino',",
      "         'motivo', 'Correção pedida pelo administrador: rota e filial de mesmo nome são a mesma praça; gerente e conferente lançam na filial.',",
      "         'de', par.nrota, 'para', par.nfilial, 'campoId', 'DestinoID', 'deCru', par.rota, 'paraCru', par.filial))",
      "  from par",
      " where m.destino_id = par.rota",
      "   and lower(trim(coalesce(m.perfil,''))) in ('gerente','conferente')",
      "   and upper(coalesce(m.tipo,'')) in ('SAIDA','DEVOLUCAO','TRANSFERENCIA');",
      "-- E A PERMISSAO ACOMPANHA: quem de perfil Gerente/Conferente tinha a rota marcada",
      "-- e nao a filial perderia a opcao (a rota some da tela dele). Ganha a filial.",
      "-- So' acrescenta; nada e' tirado.",
      "-- UMA INSTRUCAO POR PAR: um update com FROM de varias linhas mexe em cada",
      "-- usuario uma vez so, e quem tem duas rotas ganharia so uma filial.",
      "update public.usuarios set saidas = saidas || '[\"L016\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and saidas @> '[\"L011\"]'::jsonb and not (saidas @> '[\"L016\"]'::jsonb);",
      "update public.usuarios set destinos = destinos || '[\"L016\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and destinos @> '[\"L011\"]'::jsonb and not (destinos @> '[\"L016\"]'::jsonb);",
      "update public.usuarios set retornos = retornos || '[\"L016\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and retornos @> '[\"L011\"]'::jsonb and not (retornos @> '[\"L016\"]'::jsonb);",
      "update public.usuarios set saidas = saidas || '[\"L017\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and saidas @> '[\"L012\"]'::jsonb and not (saidas @> '[\"L017\"]'::jsonb);",
      "update public.usuarios set destinos = destinos || '[\"L017\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and destinos @> '[\"L012\"]'::jsonb and not (destinos @> '[\"L017\"]'::jsonb);",
      "update public.usuarios set retornos = retornos || '[\"L017\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and retornos @> '[\"L012\"]'::jsonb and not (retornos @> '[\"L017\"]'::jsonb);",
      "update public.usuarios set saidas = saidas || '[\"L021\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and saidas @> '[\"L013\"]'::jsonb and not (saidas @> '[\"L021\"]'::jsonb);",
      "update public.usuarios set destinos = destinos || '[\"L021\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and destinos @> '[\"L013\"]'::jsonb and not (destinos @> '[\"L021\"]'::jsonb);",
      "update public.usuarios set retornos = retornos || '[\"L021\"]'::jsonb where lower(trim(coalesce(perfil,''))) in ('gerente','conferente') and retornos @> '[\"L013\"]'::jsonb and not (retornos @> '[\"L021\"]'::jsonb);"
    ].join('\n')
  },
  {
    id: '2026-12-03-rota-gemea-vira-filial-todos',
    nota: 'todo lancamento (inclusive declaracao do motorista) nas rotas Joao Pessoa, Maceio e Natal passa para a filial',
    sql: [
      "-- CORRECAO DE DADO pedida pelo administrador (03/12/2026, 12h41): a regra da rota",
      "-- gemea passou a valer para TODOS os perfis, inclusive o motorista na Base",
      "-- Declaracao -- a carga aparecia com duas origens (Filial Joao Pessoa, Joao Pessoa).",
      "-- Mesmo formato de historico da migracao anterior. Repetivel.",
      "with par(rota, filial, nrota, nfilial) as (values",
      "  ('L011','L016','João Pessoa','Filial João Pessoa'),",
      "  ('L012','L017','Maceió','Filial Maceió'),",
      "  ('L013','L021','Natal','Filial Natal'))",
      "update public.movimentos m",
      "   set origem_id = par.filial,",
      "       historico = coalesce(m.historico, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(",
      "         'em', '2026-12-03T12:50:00', 'por', 'U017', 'campo', 'origem',",
      "         'motivo', 'Correção pedida pelo administrador: rota e filial de mesmo nome são a mesma praça; todo lançamento vai para a filial.',",
      "         'de', par.nrota, 'para', par.nfilial, 'campoId', 'OrigemID', 'deCru', par.rota, 'paraCru', par.filial))",
      "  from par",
      " where m.origem_id = par.rota",
      "   and upper(coalesce(m.tipo,'')) in ('SAIDA','DEVOLUCAO','TRANSFERENCIA');",
      "with par(rota, filial, nrota, nfilial) as (values",
      "  ('L011','L016','João Pessoa','Filial João Pessoa'),",
      "  ('L012','L017','Maceió','Filial Maceió'),",
      "  ('L013','L021','Natal','Filial Natal'))",
      "update public.movimentos m",
      "   set destino_id = par.filial,",
      "       historico = coalesce(m.historico, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(",
      "         'em', '2026-12-03T12:50:00', 'por', 'U017', 'campo', 'destino',",
      "         'motivo', 'Correção pedida pelo administrador: rota e filial de mesmo nome são a mesma praça; todo lançamento vai para a filial.',",
      "         'de', par.nrota, 'para', par.nfilial, 'campoId', 'DestinoID', 'deCru', par.rota, 'paraCru', par.filial))",
      "  from par",
      " where m.destino_id = par.rota",
      "   and upper(coalesce(m.tipo,'')) in ('SAIDA','DEVOLUCAO','TRANSFERENCIA');",
      "update public.usuarios set saidas = saidas || '[\"L016\"]'::jsonb where saidas @> '[\"L011\"]'::jsonb and not (saidas @> '[\"L016\"]'::jsonb);",
      "update public.usuarios set destinos = destinos || '[\"L016\"]'::jsonb where destinos @> '[\"L011\"]'::jsonb and not (destinos @> '[\"L016\"]'::jsonb);",
      "update public.usuarios set retornos = retornos || '[\"L016\"]'::jsonb where retornos @> '[\"L011\"]'::jsonb and not (retornos @> '[\"L016\"]'::jsonb);",
      "update public.usuarios set saidas = saidas || '[\"L017\"]'::jsonb where saidas @> '[\"L012\"]'::jsonb and not (saidas @> '[\"L017\"]'::jsonb);",
      "update public.usuarios set destinos = destinos || '[\"L017\"]'::jsonb where destinos @> '[\"L012\"]'::jsonb and not (destinos @> '[\"L017\"]'::jsonb);",
      "update public.usuarios set retornos = retornos || '[\"L017\"]'::jsonb where retornos @> '[\"L012\"]'::jsonb and not (retornos @> '[\"L017\"]'::jsonb);",
      "update public.usuarios set saidas = saidas || '[\"L021\"]'::jsonb where saidas @> '[\"L013\"]'::jsonb and not (saidas @> '[\"L021\"]'::jsonb);",
      "update public.usuarios set destinos = destinos || '[\"L021\"]'::jsonb where destinos @> '[\"L013\"]'::jsonb and not (destinos @> '[\"L021\"]'::jsonb);",
      "update public.usuarios set retornos = retornos || '[\"L021\"]'::jsonb where retornos @> '[\"L013\"]'::jsonb and not (retornos @> '[\"L021\"]'::jsonb);"
    ].join('\n')
  },
  /* COMPRA DE CAIXAS (07/12/2026, a pedido). No razão a compra é um AJUSTE — credita o
     destino, com a mesma conta de sempre —, e esta coluna diz POR QUE ele existe. Assim
     "quanto compramos" vira uma pergunta ao banco, e não uma busca no texto da observação. */
  {
    id: '2026-12-07-movimentos-motivo',
    nota: 'movimentos.motivo: separa a compra de caixas (AJUSTE com motivo COMPRA) do ajuste comum',
    sql: 'alter table public.movimentos add column if not exists motivo text;'
  },
  {
    id: '2026-12-22-locais-dados-do-cliente',
    nota: 'locais.codigo, razao_social e cidade: os campos do cadastro de clientes',
    sql: [
      'alter table public.locais add column if not exists codigo text;',
      'alter table public.locais add column if not exists razao_social text;',
      'alter table public.locais add column if not exists cidade text;'
    ].join('\n')
  },
  {
    id: '2026-12-22-motoristas-unidades',
    nota: 'motoristas.unidades: em que casa o motorista trabalha, para escolher por unidade',
    sql: "alter table public.motoristas add column if not exists unidades jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-12-22-veiculos-unidades',
    nota: 'veiculos.unidades: de que casa é o veículo, para escolher por unidade',
    sql: "alter table public.veiculos add column if not exists unidades jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-12-22-locais-unidades',
    nota: 'locais.unidades: de que casa é a rota ou o local de fornecedor',
    sql: "alter table public.locais add column if not exists unidades jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-12-23-fornecedores-unidades',
    nota: 'fornecedores.unidades: que casa trabalha com cada fornecedor, para o filtro dos cadastros',
    sql: "alter table public.fornecedores add column if not exists unidades jsonb not null default '[]'::jsonb;"
  },
  {
    id: '2026-12-23-locais-conferir-primeira-saida',
    nota: 'locais.conferir_primeira_saida: a fila de Entrada da filial começa na primeira saída a cliente',
    sql: 'alter table public.locais add column if not exists conferir_primeira_saida boolean not null default false;'
  },
  {
    id: '2026-12-23-movimentos-diferenca',
    nota: 'movimentos: contagem que não bate espera a decisão da Matriz',
    sql: [
      'alter table public.movimentos add column if not exists qtd_contada numeric;',
      'alter table public.movimentos add column if not exists diferenca text;',
      'alter table public.movimentos add column if not exists diferenca_obs text;',
      'alter table public.movimentos add column if not exists diferenca_decidida_em timestamptz;',
      'alter table public.movimentos add column if not exists diferenca_decidida_por text;',
      'alter table public.movimentos add column if not exists diferenca_decisao_obs text;'
    ].join('\n')
  },
  {
    id: '2026-12-23-entrada-por-usuario',
    nota: 'usuarios.operacoes: quem conferia a chegada pelo cargo passa a ter a marca ENTRADA',
    /* O ADMIN fica de fora: pode sempre, e acrescentar a marca a uma lista vazia dele o
       restringiria a ela. */
    sql: "update public.usuarios set operacoes = coalesce(operacoes, '[]'::jsonb) || '[\"ENTRADA\"]'::jsonb " +
         "where upper(trim(coalesce(perfil,''))) in ('GERENTE','CONFERENTE') " +
         "and not coalesce(operacoes, '[]'::jsonb) ? 'ENTRADA';"
  },
  {
    id: '2026-12-28-fornecedor-filial-por-usuario',
    nota: 'usuarios.operacoes: o campo Fornecedor Filial passa a ser marca; nasce em quem lança pela Matriz',
    /* Quem cuida só de filial fica sem. O ADMIN fica de fora: pode sempre. */
    sql: "update public.usuarios u set operacoes = u.operacoes || '[\"FORN_FILIAL\"]'::jsonb " +
         "where upper(trim(coalesce(u.perfil,''))) <> 'ADMIN' " +
         "and (u.operacoes ? 'SAIDA' or u.operacoes ? 'RETORNO') " +
         "and not u.operacoes ? 'FORN_FILIAL' " +
         "and exists (select 1 from public.locais l where l.nome ilike 'matriz%' and u.saidas ? l.id::text);"
  },
  {
    id: '2026-12-28-devolver-por-usuario',
    nota: 'usuarios.operacoes: Devolver à Matriz passa a ser marca; nasce em quem já via o item',
    /* Via o item quem tem Saida, uma filial em Saída e a Matriz em Destino. ADMIN pode sempre. */
    sql: "update public.usuarios u set operacoes = u.operacoes || '[\"DEVOLVER\"]'::jsonb " +
         "where upper(trim(coalesce(u.perfil,''))) <> 'ADMIN' " +
         "and u.operacoes ? 'SAIDA' and not u.operacoes ? 'DEVOLVER' " +
         "and exists (select 1 from public.locais l where upper(l.tipo) = 'FILIAL' " +
         "and l.nome not ilike 'matriz%' and u.saidas ? l.id::text) " +
         "and exists (select 1 from public.locais m where (upper(m.tipo) = 'GALPAO' " +
         "or m.nome ilike 'matriz%') and u.destinos ? m.id::text);"
  },
  {
    id: '2026-12-28-fornecedores-por-usuario',
    nota: 'usuarios.fornecedores: quais fornecedores cada pessoa pode escolher; quem já existe começa com todos',
    /* O ADMIN fica vazio: vazio nele quer dizer todos. */
    sql: [
      "alter table public.usuarios add column if not exists fornecedores jsonb not null default '[]'::jsonb;",
      "update public.usuarios set fornecedores = (select coalesce(jsonb_agg(f.id::text), '[]'::jsonb) from public.fornecedores f) " +
        "where upper(trim(coalesce(perfil,''))) <> 'ADMIN' and fornecedores = '[]'::jsonb;"
    ].join('\n')
  },
  {
    id: '2026-12-28-alterar-em-por-usuario',
    nota: 'usuarios.alterar_em: de quais unidades cada pessoa altera lançamentos; ninguém perde o que já podia',
    /* Sem unidades vistas, ou com a Matriz nelas: todas as casas. Os demais: as vistas.
       `usuarios.unidades` é text[], e não jsonb como as outras listas. */
    sql: [
      "alter table public.usuarios add column if not exists alterar_em jsonb not null default '[]'::jsonb;",
      "update public.usuarios set alterar_em = case " +
        "when coalesce(cardinality(usuarios.unidades), 0) = 0 or exists (select 1 from public.locais m " +
        "where (upper(m.tipo) = 'GALPAO' or m.nome ilike 'matriz%') and m.id::text = any(usuarios.unidades)) " +
        "then (select coalesce(jsonb_agg(l.id::text), '[]'::jsonb) from public.locais l where upper(l.tipo) in ('GALPAO','FILIAL')) " +
        "else to_jsonb(usuarios.unidades) end where alterar_em = '[]'::jsonb;"
    ].join('\n')
  },
  {
    id: '2026-12-29-local-falta-a-apurar',
    nota: 'local APURAR: onde fica a diferença entre o que a filial enviou e a Matriz contou',
    /* Nasce inativo de propósito: assim não aparece em nenhuma lista de seleção. */
    sql: [
      "alter table public.locais drop constraint if exists locais_tipo_check;",
      "alter table public.locais add constraint locais_tipo_check check (tipo in ('GALPAO','FILIAL','CLIENTE','ROTA','FORNECEDOR','APURAR'));",
      "insert into public.locais (id, tipo, nome, token, ativo) values ('APURAR', 'APURAR', 'Falta a apurar', md5(random()::text || clock_timestamp()::text), false) on conflict (id) do nothing;"
    ].join('\n')
  }
];
