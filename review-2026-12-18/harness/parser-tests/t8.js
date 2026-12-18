const A=require('./load.js');const fs=require('fs');
for(const f of ['gnu','pax','ustar','v7']){ if(!fs.existsSync(f+'.tar'))continue; const b=new Uint8Array(fs.readFileSync(f+'.tar'));
 try{const e=A.tarEntries(b);console.log(f,'isTar',A.isTar(b),e.map(x=>x.name+':'+x.data.length).join('  '))}catch(err){console.log(f,'THROW',err.message)}}
