const A=require('./load.js');const fs=require('fs');const {cat}=require('./enc.js');
const z=new Uint8Array(fs.readFileSync('a.zip'));
const s=e=>Object.entries(e).map(([k,v])=>k+':'+v.length).join(' ');
const t=(l,f)=>{try{console.log(l,s(f()))}catch(e){console.log(l,'THROW',e.message)}};
for(const cut of [0,1,8,15,16,21,22,30]) t('cut '+cut,()=>A.unzipTolerant(z.subarray(0,z.length-cut)));
t('trailing zeros 12',()=>A.unzipTolerant(cat(z,new Uint8Array(12))));
const st=new Uint8Array(fs.readFileSync('stream.zip'));t('streamed (data descriptor, name -)',()=>A.unzipTolerant(st));
// .unf roundtrip: encrypt zip zero-padded with UNF key
const aes=A.aesjs;const p=cat(z,new Uint8Array((16-z.length%16)%16));
const ct=new aes.ModeOfOperation.cbc(A.UNF_KEY,A.UNF_IV).encrypt(p);
t('unf zero-padded',()=>A.unzipTolerant(A.decrypt(ct)));
t('unf truncated to block',()=>A.unzipTolerant(A.decrypt(ct.subarray(0,ct.length-16))));
// db.gz in subfolder and root both
