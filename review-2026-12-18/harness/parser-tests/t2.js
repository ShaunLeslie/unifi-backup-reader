const A=require('./load.js');const {cat,i32,i64,f64,cs,str,doc}=require('./enc.js');
const sum=m=>[...m].map(([k,v])=>k+':'+v.docs.length+(v.docs.length?' '+JSON.stringify(v.docs.map(d=>Object.keys(d).join(','))).slice(0,80):'')).join(' | ');
const run=(l,f)=>{try{console.log(l,'=>',sum(f()))}catch(e){console.log(l,'THROW',e.constructor.name,e.message)}};
const sel=n=>doc([[0x02,'__cmd',str('select')],[0x02,'collection',str(n)]]);
const d=(k)=>doc([[0x02,'name',str(k)]]);
const bad=doc([[0x02,'name',str('weird')],[0x14,'x',i32(1)]]);
// plain stream baseline
const s1=cat(sel('wlanconf'),d('w1'),d('w2'),sel('networkconf'),d('n1'));
run('plain ok',()=>A.parsePlainStream(s1));
// select doc with an unknown type -> misattribution
const badsel=doc([[0x02,'__cmd',str('select')],[0x02,'collection',str('networkconf')],[0x14,'x',i32(1)]]);
run('select dropped',()=>A.parsePlainStream(cat(sel('wlanconf'),d('w1'),badsel,d('n1'),d('n2'))));
// doc with unknown type dropped silently
run('doc dropped',()=>A.parsePlainStream(cat(sel('wlanconf'),d('w1'),bad,d('w3'))));
// truncated final doc
const full=cat(sel('wlanconf'),d('w1'),d('w2'),d('w3'));
run('truncated',()=>A.parsePlainStream(full.subarray(0,full.length-5)));
// trailing 3 bytes garbage
run('plain trailing 3',()=>A.parsePlainStream(cat(full,Uint8Array.of(1,2,3))));
// garbage in middle -> resync false positives
const g=new Uint8Array(64);for(let i=0;i<64;i++)g[i]=(i*37+11)&0xff; g.set([0x0a,0,0,0,0x0a,0x61,0,0,0,0],20);
run('plain garbage mid',()=>A.parsePlainStream(cat(sel('wlanconf'),d('w1'),g,d('w2'))));
// archive
const MAGIC=i32(0x8199e26d|0);const T=i32(-1);
const hdr=doc([[0x10,'concurrent_collections',i32(1)],[0x02,'version',str('0.1')]]);
const meta=(c)=>doc([[0x02,'db',str('ace')],[0x02,'collection',str(c)],[0x02,'metadata',str('{}')]]);
const ns=(c,eof)=>doc([[0x02,'db',str('ace')],[0x02,'collection',str(c)],[0x08,'EOF',Uint8Array.of(eof?1:0)],[0x12,'CRC',i64(0)]]);
const arc=cat(MAGIC,hdr,meta('wlanconf'),meta('networkconf'),T, ns('wlanconf',0),d('w1'),T, ns('networkconf',0),d('n1'),T, ns('wlanconf',0),d('w2'),T, ns('wlanconf',1),T, ns('networkconf',1),T);
run('archive ok',()=>A.parseArchive(arc));
run('archive trailing 2 bytes',()=>A.parseArchive(cat(arc,Uint8Array.of(0,0))));
run('archive truncated mid',()=>A.parseArchive(arc.subarray(0,arc.length-60)));
run('archive cut inside terminator',()=>A.parseArchive(arc.subarray(0,arc.length-2)));
run('archive garbage block',()=>A.parseArchive(cat(MAGIC,hdr,meta('wlanconf'),T,ns('wlanconf',0),d('w1'),new Uint8Array([7,7,7,7,7,7,7]),d('w2'),T)));
run('db empty', ()=>A.decodeDatabase(new Uint8Array(0)));
run('parseArchive 2 bytes', ()=>A.parseArchive(new Uint8Array(2)));
// plain stream mis-detected as JSONL when first doc len low byte == 0x7b
const longname='x'.repeat(83); const s=sel(longname); console.log('sel len',s.length.toString(16));
run('0x7b misdetect',()=>A.decodeDatabase(cat(s,d('a'))).collections);
// empty doc skipped
run('empty doc',()=>A.parsePlainStream(cat(sel('c'),doc([]),d('x'))));
