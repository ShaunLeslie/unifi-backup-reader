const A=require('./load.js');const {cat,i32,i64,f64,cs,str,doc}=require('./enc.js');
const sum=m=>[...m].map(([k,v])=>k+':'+v.docs.length+' '+v.docs.map(d=>d.name??JSON.stringify(d)).join(',')).join(' | ');
const sel=n=>doc([[0x02,'__cmd',str('select')],[0x02,'collection',str(n)]]);
const d=(k)=>doc([[0x02,'name',str(k)]]);
const tail=cat(d('b'),d('c'),d('e'),d('f'));
for(let L=8;L<=40;L++){const g=cat(Uint8Array.of(2,0,0,0),i32(L),Uint8Array.of(0x14,0x41,0));
 const all=cat(sel('wlanconf'),d('a'),g,tail);
 const r=sum(A.parsePlainStream(all)); console.log(L,r);}
// false positive acceptance: garbage forming a valid tiny doc
const fp=cat(Uint8Array.of(3,0,0,0), Uint8Array.of(0x0b,0,0,0,0x0a,0x7a,0,0,0,0,0)); // misalign, then len=11 doc {z:null}
console.log('fp', sum(A.parsePlainStream(cat(sel('wlanconf'),d('a'),fp,d('b')))));
