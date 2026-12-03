"""Transforma um backup do painel (backup-qdelicia-AAAA-MM-DD-HHhMM.json) em arquivos SQL
para colar no SQL Editor do Supabase.

    python scripts/restaurar_backup.py backup-qdelicia-2026-12-03-13h40.json

Cria a pasta `restaurar-<nome do backup>/` com um arquivo por tabela, numerados na ordem
em que precisam rodar (`movimentos` vem partido em pedacos, para o editor aguentar).
Leia o `LEIA-ANTES.txt` que sai junto.

O QUE O SQL FAZ, E O QUE NAO FAZ
- Insere cada linha do backup com `on conflict do nothing`: o que ja existe no banco
  NAO e' sobrescrito, e o que falta volta. Rodar duas vezes nao duplica nada.
- Para VOLTAR o banco ao estado do backup (desfazer uma alteracao errada), as linhas
  alteradas precisam ser apagadas antes — o LEIA-ANTES explica, e isso so' se faz com
  certeza do que esta' fazendo.
- As colunas vem do proprio backup. Coluna que o banco tem e o backup nao tem fica com o
  padrao do banco; coluna que o backup tem e o banco nao tem faz o arquivo falhar — sinal
  de que o banco esta' mais velho que o backup, e as migracoes do app precisam rodar antes.

Sem dependencia: so' a biblioteca padrao do Python.
"""
import json
import os
import secrets
import sys

# A ORDEM IMPORTA por causa das chaves estrangeiras: quem e' apontado vem antes de quem
# aponta. `movimentos` aponta para locais, tipos e usuarios; `locais` aponta para
# usuarios (motorista da rota) e para si mesma (rota do cliente), e isso o Postgres
# resolve no fim de cada instrucao.
ORDEM = ['usuarios', 'locais', 'tipos_caixa', 'motoristas', 'veiculos', 'fornecedores',
         'locais_padrao', 'config', 'movimentos', 'pedidos_senha', 'falhas_gravacao',
         'migracoes']
PEDACO = 400  # linhas de movimentos por arquivo


def ident(nome):
    if not nome.replace('_', '').isalnum():
        raise SystemExit('Nome estranho no backup, recusado: %r' % nome)
    return '"%s"' % nome


def bloco(tabela, linhas):
    colunas = []
    for linha in linhas:
        for c in linha:
            if c not in colunas:
                colunas.append(c)
    corpo = json.dumps(linhas, ensure_ascii=False)
    tag = '$bk' + secrets.token_hex(4) + '$'
    while tag in corpo:
        tag = '$bk' + secrets.token_hex(4) + '$'
    cols = ', '.join(ident(c) for c in colunas)
    return ('insert into public.%s (%s)\nselect %s from jsonb_populate_recordset(null::public.%s, %s%s%s::jsonb)\non conflict do nothing;\n'
            % (ident(tabela), cols, cols, ident(tabela), tag, corpo, tag))


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    origem = sys.argv[1]
    with open(origem, encoding='utf-8') as f:
        bk = json.load(f)
    if bk.get('app') != 'qdelicia-caixas' or 'tabelas' not in bk:
        raise SystemExit('Este arquivo nao e um backup do Controle de Caixas.')
    tabelas = bk['tabelas']
    base = os.path.splitext(os.path.basename(origem))[0]
    pasta = os.path.join(os.path.dirname(os.path.abspath(origem)), 'restaurar-' + base)
    os.makedirs(pasta, exist_ok=True)

    nomes = [t for t in ORDEM if t in tabelas] + [t for t in tabelas if t not in ORDEM]
    n = 0
    resumo = []
    for t in nomes:
        linhas = tabelas[t] or []
        resumo.append('%-16s %6d linhas' % (t, len(linhas)))
        if not linhas:
            continue
        partes = [linhas[i:i + PEDACO] for i in range(0, len(linhas), PEDACO)] if t == 'movimentos' else [linhas]
        for k, parte in enumerate(partes, 1):
            n += 1
            sufixo = '-%02d' % k if len(partes) > 1 else ''
            nome = '%02d-%s%s.sql' % (n, t, sufixo)
            with open(os.path.join(pasta, nome), 'w', encoding='utf-8') as f:
                f.write('-- Backup de %s, tabela %s (%d linhas)\n' % (bk.get('geradoEm', '?'), t, len(parte)))
                f.write('begin;\n' + bloco(t, parte) + 'commit;\n')

    # A sequencia da tabela de falhas e' numerica: depois de inserir ids antigos, ela precisa
    # andar para frente, senao a proxima falha gravada colide com uma restaurada.
    n += 1
    with open(os.path.join(pasta, '%02d-ajustar-sequencias.sql' % n), 'w', encoding='utf-8') as f:
        f.write("select setval(pg_get_serial_sequence('public.falhas_gravacao', 'id'),\n"
                "  greatest(coalesce((select max(id) from public.falhas_gravacao), 1), 1));\n")

    with open(os.path.join(pasta, 'LEIA-ANTES.txt'), 'w', encoding='utf-8') as f:
        f.write('''RESTAURAR O BACKUP DE %s

1. No Supabase: SQL Editor. DESLIGUE a traducao automatica do navegador nesta pagina
   (o Edge ja traduziu "alter table" para "Mesa de mudanca").
2. Abra cada arquivo .sql desta pasta, NA ORDEM DOS NUMEROS, cole no editor e clique Run.
   Cada um termina em "Success". Se um falhar, pare e veja a mensagem antes de seguir.
3. Rodar de novo nao duplica nada: linha que ja existe e' ignorada.

ISTO DEVOLVE O QUE FALTA. Nao desfaz alteracoes: uma linha que existe no banco com
valores diferentes do backup continua como esta. Para voltar uma linha ao valor do
backup, apague-a antes (delete from public.movimentos where id = 'M00xxxx';) e rode o
arquivo de novo. Faca isso com calma, conferindo o id.

Conteudo do backup:
%s
''' % (bk.get('geradoEm', '?'), '\n'.join('  ' + r for r in resumo)))
    print('Pronto: %s (%d arquivos SQL)' % (pasta, n))


if __name__ == '__main__':
    main()
