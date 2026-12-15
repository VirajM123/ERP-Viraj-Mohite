import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
const profile=await mkdtemp(tmpdir()+'/erp-width-');
const chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--remote-debugging-port=9247',`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:'ignore'});
let ws;
try{
let target; for(let i=0;i<80;i++){try{target=(await(await fetch('http://127.0.0.1:9247/json')).json()).find(x=>x.type==='page');if(target)break;}catch{}await new Promise(r=>setTimeout(r,200));}
ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);let id=0;const pending=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(m.error):p.resolve(m.result);}};
const call=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,{resolve,reject});ws.send(JSON.stringify({id:n,method,params}));});
await call('Network.enable');await call('Network.setBlockedURLs',{urls:['http://*','https://*']});
const source=await readFile('src/Dashboard.jsx','utf8');const start=source.indexOf('<table className="billing-product-table credit-product-table">');const header=source.slice(start,source.indexOf('</thead>',start)+8).replace(/className=/g,'class=');const classes=[...header.matchAll(/<th\b(?: class="([^"]*)")?[^>]*>/g)].map(m=>m[1]||'');
const values=['1','GDR','PROD-2026-00123','Synthetic long product name for realistic billing','PCS','1234.50','123.00','99999.99','99999.99'];
const body='<tbody><tr>'+classes.map((c,i)=>`<td class="${c}"><input value="${values[i]||'12345.67'}"></td>`).join('')+'</tr></tbody></table>';
const rows=[];for(const phase of ['before','after']){const css=await readFile(phase==='before'?'D:/ERP-UI-WIDTH-BACKUPS/20261210-190030/src/Dashboard.css':'src/Dashboard.css','utf8');for(const width of [1280,1366,1440,1920]){await call('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await call('Runtime.evaluate',{expression:`document.open();document.write(${JSON.stringify('<style>'+css+'</style><div class="purchase-billing-page credit-note-purchase-layout"><div class="billing-product-table-scroll">'+header+body+'</div></div>')});document.close();`});const result=await call('Runtime.evaluate',{expression:`JSON.stringify([...document.querySelectorAll('th')].map((e,i)=>({column:e.textContent.trim(),header:e.getBoundingClientRect().width,body:document.querySelectorAll('td')[i].getBoundingClientRect().width,computed:getComputedStyle(e).width})))`,returnByValue:true});rows.push({phase,width,columns:JSON.parse(result.result.value)});const shot=await call('Page.captureScreenshot',{format:'png'});await writeFile(`D:/ERP-UI-WIDTH-RESULTS/credit-${phase}-${width}.png`,Buffer.from(shot.data,'base64'));}}
await writeFile('D:/ERP-UI-WIDTH-RESULTS/rendered-credit-fixture.json',JSON.stringify(rows,null,2));console.log(JSON.stringify(rows.map(r=>({...r,columns:r.columns.slice(0,7)})),null,2));
}finally{ws?.close();chrome.kill();}
