/* Falta a apurar e a marca de ver o enviado. */
'use strict';
const L = require(require('path').join(__dirname, '..', 'api', '_logica.js'));
let n=0,bad=0; function ok(c,m){ n++; if(!c){bad++;console.log('  ✗ '+m);} else console.log('  ✓ '+m); }
const locais=[{ID:'M',Nome:'Matriz',Tipo:'FILIAL'},{ID:'C',Nome:'Filial Ceasa',Tipo:'FILIAL'},{ID:'APURAR',Nome:'Falta a apurar',Tipo:'APURAR'}];
const t=new Date('2026-12-30T08:00:00-03:00'), agora=new Date('2026-12-30T10:00:00-03:00');
const envio={ID:'M000001',Registro:'R000001',Tipo:'TRANSFERENCIA',OrigemID:'C',DestinoID:'M',TipoCaixaID:'T',Qtd:100,DataHora:t,DataRef:new Date(2026,11,30),UsuarioID:'e',Motorista:'Jo',Status:'CONFIRMADO'};
function roda(contado){
  const movs=[Object.assign({},envio)];
  const r=L.montarConferenciaChegada(movs,[{id:'M000001',qtd:contado}],{locais,usuarioId:'c',agora});
  Object.assign(movs[0],r.patches[0].patch);
  const f=L.montarFaltas(movs,r.patches,{locais,usuarioId:'c',agora});
  f.novas.forEach(x=>movs.push(x));
  return movs;
}
const s=(m,l)=>(L.saldos?L.saldos(m):{})[l]?.T||0;
let m=roda(99);
ok(s(m,'C')===-100,'filial debita enviado '+s(m,'C'));
ok(s(m,'M')===99,'matriz credita contado');
ok(s(m,'APURAR')===1,'falta');
ok(L.faltasAbertas(m,locais,[],[]).length===1,'lista');
ok(L.situacaoDoEnvio(m[0],locais)==='falta','status');
let d=L.montarDesfecho(m,{id:m[1].ID,desfecho:'achada',usuarioId:'c',agora}); ok(d.ok,d.erro);
let a=m.map(x=>Object.assign({},x)); Object.assign(a[1],d.patch); a.push(d.linha);
ok(s(a,'M')===100&&s(a,'APURAR')===0&&s(a,'C')===-100,'achada fecha');
ok(!L.montarDesfecho(a,{id:m[1].ID,desfecho:'achada',agora}).ok,'nao resolve duas vezes');
ok(!L.montarDesfecho(m,{id:m[1].ID,desfecho:'perda',agora}).ok,'perda exige motivo');
d=L.montarDesfecho(m,{id:m[1].ID,desfecho:'perda',obs:'sumiu',agora}); a=m.concat([d.linha]);
ok(d.ok&&s(a,'APURAR')===0&&s(a,'M')===99&&d.linha.Tipo==='PERDA','perda sai da conta');
m=roda(101);
ok(s(m,'C')===-100&&s(m,'M')===101&&s(m,'APURAR')===-1,'sobra '+[s(m,'C'),s(m,'M'),s(m,'APURAR')]);
d=L.montarDesfecho(m,{id:m[1].ID,desfecho:'sobra',agora}); a=m.concat([d.linha]);
ok(d.ok&&s(a,'C')===-101&&s(a,'APURAR')===0,'sobra confirmada');
ok(roda(100).length===1,'sem diferenca nada novo');
const conf={ID:'c',Ativo:true,Perfil:'Conferente',Operacoes:['ENTRADA'],Saidas:['M'],Acoes:[]};
ok(L.escondeEnvio(envio,conf,locais),'esconde do conferente');
ok(!L.escondeEnvio(envio,Object.assign({},conf,{Acoes:['verEnviado']}),locais),'com marca ve');
ok(!L.escondeEnvio(envio,Object.assign({},conf,{ID:'x',Saidas:['C']}),locais),'filial ve');
ok(!L.escondeEnvio(m[0],conf,locais),'conferida aparece');
/* Tipo que a filial não lançou: enviou 100 do T001, chegaram 90 dele e 10 do T002. */
(function () {
  const L = require(require('path').join(__dirname, '..', 'api', '_logica.js'));
  const locais = [{ ID: 'M', Tipo: 'FILIAL', Nome: 'Matriz' }, { ID: 'F', Tipo: 'FILIAL', Nome: 'Filial X' }];
  const mov = { ID: 'M000001', Registro: 'R000001', Tipo: 'TRANSFERENCIA', OrigemID: 'F', DestinoID: 'M',
    TipoCaixaID: 'T001', Qtd: 100, Status: 'CONFIRMADO', Cancelado: false, UsuarioID: 'U9',
    DataHora: new Date('2026-12-29T12:00:00'), DataRef: new Date('2026-12-29T00:00:00') };
  const t = L.contagemPorTipo([mov], ['M000001'],
    [{ tipoCaixaId: 'T001', qtd: 90 }, { tipoCaixaId: 'T002', qtd: 10 }], { locais });
  ok(t.ok && t.novas.length === 1 && t.novas[0].Qtd === 0, 'tipo novo vira linha com enviado zero');
  const movs = [mov].concat(t.novas);
  const r = L.montarConferenciaChegada(movs, t.contagens, { locais, usuarioId: 'U1' });
  const f = L.montarFaltas(movs, r.patches, { locais, usuarioId: 'U1' });
  ok(r.ok && f.falta === 10 && f.sobra === 10, 'falta 10 de um tipo e sobra 10 do outro');
  r.patches.forEach(x => Object.assign(movs.find(m => m.ID === x.id), x.patch));
  const s = L.saldos(movs.concat(f.novas));
  ok(s.F.T001 === -100 && (s.F.T002 || 0) === 0, 'a filial baixa só o que enviou');
  ok(s.M.T001 === 90 && s.M.T002 === 10, 'a Matriz recebe o que contou');
  ok(!L.contagemPorTipo(movs, ['M000001'], [{ tipoCaixaId: 'T001', qtd: 1 }], { locais }).ok,
    'carga já conferida não se conta de novo');
})();
(function () {
  const L = require(require('path').join(__dirname, '..', 'api', '_logica.js'));
  const locais = [{ ID: 'M', Tipo: 'FILIAL', Nome: 'Matriz' }, { ID: 'F', Tipo: 'FILIAL', Nome: 'Filial X' }];
  const mov = { ID: 'M1', Registro: 'R1', Tipo: 'TRANSFERENCIA', OrigemID: 'F', DestinoID: 'M', Qtd: 100,
    TipoCaixaID: 'T001', UsuarioID: 'U9', Motorista: 'Nestor', DataHora: new Date('2026-12-29T12:00:00') };
  const lista = u => L.enviosACaminho([mov], locais, [], u);
  const c = lista({ ID: 'U1', Unidades: ['M'] });
  ok(c.length === 1 && c[0].registro === 'R1' && c[0].qtd === undefined, 'a Matriz é avisada, sem quantidade');
  ok(lista({ ID: 'U2' }).length === 1, 'quem não tem unidade marcada também');
  ok(lista({ ID: 'U9', Unidades: ['F'] }).length === 0, 'quem é só de filial não');
  mov.ChegadaConferidaEm = new Date();
  ok(lista({ ID: 'U1' }).length === 0, 'conferida sai do aviso');
})();
console.log(n+' conferencias, '+bad+' falhas');
process.exit(bad?1:0);
