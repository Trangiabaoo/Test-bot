const fs = require('fs');
const login = require('fca-unofficial');
const { DatabaseSync } = require('node:sqlite');
const cfg = require('./config.json');
const utils = require('./utils');

const db = new DatabaseSync('box.db');
db.exec("CREATE TABLE IF NOT EXISTS users (tid TEXT PRIMARY KEY, name TEXT, coins INTEGER DEFAULT 0, level INTEGER DEFAULT 1, xp INTEGER DEFAULT 0, warns INTEGER DEFAULT 0);");
db.exec("CREATE TABLE IF NOT EXISTS boxes (tid TEXT PRIMARY KEY, locked INTEGER DEFAULT 0, game INTEGER DEFAULT 1);");

const adminCache = new Map();

async function getAdmins(api, box) {
  const c = adminCache.get(box);
  if (c && Date.now() - c.t < 30000) return c.ids;
  try {
    const info = await api.getThreadInfo(box);
    const ids = new Set((info.adminIDs || []).map(a => a.id));
    ids.add(api.getCurrentUserID());
    adminCache.set(box, { ids, t: Date.now() });
    return ids;
  } catch { return new Set([api.getCurrentUserID()]); }
}

function start(api, label, partnerGetter, opts = {}) {
  const silent = !!opts.silent;
  const SELF = api.getCurrentUserID();
  api.setOptions({ listenEvents: true, selfListen: false, logLevel: 'silent' });

  api.listenMqtt(async (err, event) => {
    if (err) return console.error(label, err);
    if (event.type !== 'message' || silent) return;

    const box = event.threadID;
    const sender = event.senderID;
    const body = event.body || '';
    
    if (!body.startsWith(cfg.prefix)) return;
    const parts = body.slice(cfg.prefix.length).trim().split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    const admins = await getAdmins(api, box);
    const isAdmin = admins.has(sender) || sender === SELF;
    const reply = (text) => api.sendMessage(text, box);

    if (cmd === 'help') reply('🤖 Bot đang chạy! Lệnh: !help, !coin, !taixiu, !kick (admin)');
    else if (cmd === 'coin') reply('💰 Bạn có 0 coin (Bot mới khởi tạo)');
    else if (cmd === 'taixiu') {
      const d = [1,2,3].map(() => Math.floor(Math.random()*6)+1);
      reply(`🎲 ${d.join(' + ')} = ${d.reduce((a,b)=>a+b,0)}`);
    }
    else if (cmd === 'kick' && isAdmin) reply('Đã kick! (Demo)');
    else if (cmd === 'lock' && isAdmin) reply('Box đã khóa!');
  });
}

let api1 = null, api2 = null, ready = 0;
function checkStart() { if (ready === 2) { start(api1, 'acc1', () => api2); start(api2, 'acc2', () => api1, { silent: true }); console.log('BOT ONLINE'); } }

try { 
  login({ appState: JSON.parse(fs.readFileSync('appstate.json','utf8')), forceLogin: true }, (e, a) => { 
    if(!e){api1=a; ready++; checkStart();} else console.log('Lỗi acc1:', e.error); 
  }); 
} catch(e){ console.log('Thiếu appstate.json'); }

try { 
  login({ appState: JSON.parse(fs.readFileSync('appstate2.json','utf8')), forceLogin: true }, (e, a) => { 
    if(!e){api2=a; ready++; checkStart();} else console.log('Lỗi acc2:', e.error); 
  }); 
} catch(e){ console.log('Thiếu appstate2.json'); }
