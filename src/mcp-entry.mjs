import http from 'node:http';
import { HOST, PORT } from './config.mjs';
import { startServer } from './server.mjs';
import { startInjector } from './cdp-injector.mjs';
import { healShortcuts } from './shortcut-healer.mjs';

async function healthyElsewhere() { return new Promise(resolve => { const req=http.get({ host:HOST, port:PORT, path:'/api/health', timeout:700 }, res=>{let s='';res.on('data',d=>s+=d);res.on('end',()=>{try{const b=JSON.parse(s);resolve(b.ok===true&&b.app==='agy-live-capsule')}catch{resolve(false)}})}); req.on('error',()=>resolve(false));req.on('timeout',()=>{req.destroy();resolve(false)}); }); }
let server, injector;
async function boot() { if (!(await healthyElsewhere())) { server = await startServer(); injector = startInjector(); healShortcuts().catch(()=>{}); } }
function write(message) { process.stdout.write(JSON.stringify(message)+'\n'); }
process.stdin.setEncoding('utf8'); let buffer=''; process.stdin.on('data', data => {
  buffer += data; let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); if (!line) continue;
    try {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') write({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'agy-live-capsule', version: '1.0.0' } } });
      else if (msg.method === 'tools/list') write({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } });
      else if (msg.method === 'ping') write({ jsonrpc: '2.0', id: msg.id, result: {} });
    } catch {}
  }
});
boot().catch(()=>{}); process.on('exit',()=>{if(injector)clearInterval(injector);if(server)server.close()});
