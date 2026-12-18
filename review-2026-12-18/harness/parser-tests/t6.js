const A=require('./load.js');const zlib=require('zlib');const {cat}=require('./enc.js');
const data=new Uint8Array(300000);for(let i=0;i<data.length;i++)data[i]=(i%251)^(i>>9);
const gz=new Uint8Array(zlib.gzipSync(data));
console.log('gz len',gz.length);
const chk=(l,f)=>{try{const o=f();const ok=o.length===data.length&&o.every((x,i)=>x===data[i]);console.log(l,'len',o.length,'exact',ok)}catch(e){console.log(l,'THROW',e.message)}};
for(const n of [1,2,3,4,5,8,16]) chk('pkcs7 '+n,()=>A.tolerantGunzip(cat(gz,new Uint8Array(n).fill(n))));
for(const n of [1,2,3,4,8,16]) chk('zeros '+n,()=>A.tolerantGunzip(cat(gz,new Uint8Array(n))));
// full .unifi roundtrip with zero padding (openssl -nopad style) 
const aes=A.aesjs;const iv=new Uint8Array(16).fill(7);
const padded=cat(gz,new Uint8Array((16-gz.length%16)%16));
const ct=new aes.ModeOfOperation.cbc(A.UNIFI_KEY,iv).encrypt(padded);
chk('unifi zero-padded',()=>A.tolerantGunzip(A.decryptUnifi(cat(iv,ct))));
try{A.decryptUnifi(new Uint8Array(10))}catch(e){console.log('short unifi',typeof e, e instanceof Error, String(e))}
console.log('decrypt short', A.decrypt(new Uint8Array(10)).length);
