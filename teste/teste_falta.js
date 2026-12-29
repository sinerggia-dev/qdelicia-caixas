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
console.log(n+' conferencias, '+bad+' falhas');
process.exit(bad?1:0);
