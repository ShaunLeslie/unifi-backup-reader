const A=require('./load.js');const {cat,i32,i64,f64,cs,str,doc}=require('./enc.js');
const sum=m=>[...m].map(([k,v])=>k+':'+v.docs.length+' '+v.docs.map(d=>d.name).join(',')).join(' | ');
const run=(l,f)=>{try{console.log(l,'=>',sum(f()))}catch(e){console.log(l,'THROW',e.constructor.name,e.message)}};
const sel=n=>doc([[0x02,'__cmd',str('select')],[0x02,'collection',str(n)]]);
const d=(k)=>doc([[0x02,'name',str(k)]]);
const many=[];for(let i=0;i<200;i++)many.push(d('w'+i));
run('plain 4 bytes 0x07 after doc 1',()=>A.parsePlainStream(cat(sel('wlanconf'),d('w0'),Uint8Array.of(7,7,7,7),...many)));
run('plain 1 bitflip in length of doc 2',()=>{const b=cat(sel('wlanconf'),...many);const off=b.length-many.reduce((s,x)=>s+x.length,0)+many[0].length;b[off+2]=0x40;return A.parsePlainStream(b)});
run('plain random garbage 37 bytes',()=>{const g=new Uint8Array(37);for(let i=0;i<37;i++)g[i]=(i*91+5)&0xff;return A.parsePlainStream(cat(sel('wlanconf'),d('a'),g,...many.slice(0,20)))});
// false-positive resync: a plausible small doc in garbage
run('plain fp',()=>A.parsePlainStream(cat(sel('wlanconf'),d('a'),Uint8Array.of(0x99,0x05,0,0,0,0),d('b'))));
// candidate that fails parse swallowing valid docs: garbage looks like len=40 with nul at end but invalid inside
{const g=cat(i32(40),Uint8Array.of(0x14,0x41,0)); // 7 bytes; then valid docs follow; byte at pos+39 must be 0
 const tail=cat(d('b'),d('c'),d('e'));
 const all=cat(sel('wlanconf'),d('a'),Uint8Array.of(0xff),g,tail);
 run('swallow',()=>A.parsePlainStream(all));}
