const fs = require('fs');
const login = require('fca-unofficial');
const { DatabaseSync } = require('node:sqlite');
const { isFloodOrSpam, parseArgs, qa } = require('./utils');
const cfg = require('./config.json');

// Khởi tạo DB
const db = new DatabaseSync('box.db');
db.exec(`
CREATE TABLE IF NOT EXISTS users (tid TEXT PRIMARY KEY, name TEXT, coins INTEGER DEFAULT 0, level INTEGER DEFAULT 1, xp INTEGER DEFAULT 0, warns INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS boxes (tid TEXT PRIMARY KEY, locked INTEGER DEFAULT 0, rules TEXT DEFAULT '', welcome INTEGER DEFAULT 1, game INTEGER DEFAULT 1, gameLimit INTEGER DEFAULT 10);
CREATE TABLE IF NOT EXISTS bans (box TEXT, tid TEXT, PRIMARY KEY (box, tid));
CREATE TABLE IF NOT EXISTS mutes (box TEXT, tid TEXT, until INTEGER, PRIMARY KEY (box, tid));
`);

const q = {
  getUser: (tid, name) => { let u = db.prepare('SELECT * FROM users WHERE tid=?').get(tid); if (!u) { db.prepare('INSERT INTO users (tid,name) VALUES (?,?)').run(tid, name||''); u = db.prepare('SELECT * FROM users WHERE tid=?').get(tid); } return u; },
  addCoins: (tid, n) => db.prepare('UPDATE users SET coins=coins+? WHERE tid=?').run(n, tid),
  addXp: (tid, n) => { const u = q.getUser(tid); let xp = u.xp + n, level = u.level; while (xp >= level * 100) { xp -= level * 100; level++; } db.prepare('UPDATE users SET xp=?, level=? WHERE tid=?').run(xp, level, tid); },
  addWarn: (tid) => { q.getUser(tid); db.prepare('UPDATE users SET warns=warns+1 WHERE tid=?').run(tid); return q.getUser(tid).warns; },
  resetWarn: (tid) => db.prepare('UPDATE users SET warns=0 WHERE tid=?').run(tid),
  getBox: (tid) => { let b = db.prepare('SELECT * FROM boxes WHERE tid=?').get(tid); if (!b) { db.prepare('INSERT INTO boxes (tid) VALUES (?)').run(tid); b = db.prepare('SELECT * FROM boxes WHERE tid=?').get(tid); } return b; },
  setBox: (tid, k, v) => db.prepare(\`UPDATE boxes SET \${k}=? WHERE tid=?\`).run(v, tid),
  ban: (box, tid) => db.prepare('INSERT OR IGNORE INTO bans (box,tid) VALUES (?,?)').run(box, tid),
  unban: (box, tid) => db.prepare('DELETE FROM bans WHERE box=? AND tid=?').run(box, tid),
  isBanned: (box, tid) => !!db.prepare('SELECT 1 FROM bans WHERE box=? AND tid=?').get(box, tid),
  mute: (box, tid, until) => db.prepare('INSERT OR REPLACE INTO mutes (box,tid,until) VALUES (?,?,?)').run(box, tid, until),
  unmute: (box, tid) => db.prepare('DELETE FROM mutes WHERE box=? AND tid=?').run(box, tid),
  isMuted: (box, tid) => { const m = db.prepare('SELECT * FROM mutes WHERE box=? AND tid=?').get(box, tid); if (!m) return false; if (Date.now() > m.until) { q.unmute(box, tid); return false; } return true; },
  top: (limit = 10) => db.prepare('SELECT * FROM users ORDER BY coins DESC LIMIT ?').all(limit)
};

// Cooldowns & Cache
const adminCache = new Map(); const cooldown = new Map(); const boxMeta = new Map(); const gameCount = new Map();
async function getAdmins(api, box) { const c = adminCache.get(box); if (c && Date.now() - c.t < 30000) return c.ids; try { const info = await api.getThreadInfo(box); const ids = new Set((info.adminIDs || []).map(a => a.id)); ids.add(api.getCurrentUserID()); adminCache.set(box, { ids, t: Date.now() }); return ids; } catch { return c ? c.ids : new Set([api.getCurrentUserID()]); } }

function start(api, label, partnerGetter, opts = {}) {
  const silent = !!opts.silent; const SELF = api.getCurrentUserID();
  api.setOptions({ listenEvents: true, selfListen: false, logLevel: 'silent' });

  api.listenMqtt(async (err, event) => {
    if (err) return console.error(\`[\${label}]\`, err);

    // EVENTs
    if (event.type === 'event') {
      const box = event.threadID; const type = event.logMessageType; const partner = partnerGetter();
      if (type === 'log:subscribe') {
        if (silent || !cfg.welcome.enabled) return;
        const b = q.getBox(box); if (!b.welcome) return;
        (event.logMessageData.addedParticipants || []).forEach(p => api.sendMessage(cfg.welcome.template.replace('{name}', p.fullName).replace('{box}', boxMeta.get(box)?.name || 'box'), box));
        return;
      }
      if (type === 'log:thread-admins') {
        const meta = boxMeta.get(box); if (!meta) return;
        const target = String(event.logMessageData.TARGET_ID); const action = event.logMessageData.ADMIN_EVENT;
        if (action === 'add_admin') meta.admins.add(target);
        else if (action === 'remove_admin') {
          meta.admins.delete(target);
          if (target === SELF) { if (partner) partner.changeAdminStatus(box, SELF, true, () => {}); }
          else { api.changeAdminStatus(box, target, true, () => {}); }
          if (!silent) api.sendMessage(\`⚠️ Gỡ admin \${target} — đã set lại.\`, box);
        }
        return;
      }
      if (type === 'log:unsubscribe') {
        const left = String(event.logMessageData.leftParticipantFbId); const meta = boxMeta.get(box);
        if (meta && meta.admins.has(left) && left !== SELF) {
          api.addUserToGroup(left, box, (e2) => { if (!e2) api.changeAdminStatus(box, left, true, () => {}); });
          if (!silent) api.sendMessage(\`⚠️ Admin \${left} bị gỡ — đã add lại.\`, box);
        }
        return;
      }
      return;
    }

    // MESSAGE
    if (event.type !== 'message' || silent) return;
    const box = event.threadID; const sender = event.senderID; const body = event.body || ''; const senderName = event.senderName || sender;
    const boxData = q.getBox(box); q.getUser(sender, senderName);
    const admins = await getAdmins(api, box); const isAdmin = admins.has(sender) || sender === SELF;
    const reply = (text) => api.sendMessage(text, box);

    if (q.isBanned(box, sender)) return api.removeUserFromGroup(sender, box, () => {});
    if (q.isMuted(box, sender)) return api.unsendMessage(event.messageID, () => {});
    if (boxData.locked && !isAdmin) return api.unsendMessage(event.messageID, () => {});

    if (!isAdmin) {
      if (isFloodOrSpam(sender, body, cfg)) return api.unsendMessage(event.messageID, () => {});
      if (cfg.antiLink && /(https?:\/\/|www\.)\S+/i.test(body)) { api.unsendMessage(event.messageID, () => {}); reply('🚫 Cấm gửi link.'); return; }
    }

    if (!body.startsWith(cfg.prefix)) return;
    const { cmd, args } = parseArgs(body, cfg.prefix);
    const key = \`\${box}:\${sender}:\${cmd}\`; if (cooldown.get(key) && Date.now() - cooldown.get(key) < 1500) return; cooldown.set(key, Date.now());
    q.addXp(sender, 1);

    // MOD ROUTING
    const modCmds = ['kick','ban','unban','warn','lock','unlock','mute','unmute','setrules','game','setgamelimit','welcome'];
    if (modCmds.includes(cmd)) {
      if (!isAdmin) return reply('🚫 Lệnh này chỉ admin dùng được.');
      if (cmd === 'kick' || cmd === 'ban') {
        const target = event.mentions && Object.keys(event.mentions)[0]; if (!target) return reply('Tag người cần kick.');
        if (cmd === 'ban') q.ban(box, target); api.removeUserFromGroup(target, box, () => reply('Đã kick/ban.'));
      } else if (cmd === 'lock') { q.setBox(box, 'locked', 1); reply('Box đã khoá.'); }
      else if (cmd === 'unlock') { q.setBox(box, 'locked', 0); reply('Box đã mở.'); }
      else if (cmd === 'warn') { const target = event.mentions && Object.keys(event.mentions)[0]; if (target) { if (q.addWarn(target) >= cfg.warnLimit) { q.resetWarn(target); api.removeUserFromGroup(target, box, () => {}); reply('Đủ warn - kick.'); } else reply('Đã warn.'); } }
      else if (cmd === 'game') { q.setBox(box, 'game', args[0]==='on'?1:0); reply(\`Game \${args[0]}.\`); }
      return;
    }

    // GAME ROUTING
    const gameCmds = ['taixiu','doanso','vongquay','quiz','coin','bal','top'];
    if (gameCmds.includes(cmd)) {
      if (!boxData.game) return reply('🛑 Trò chơi đang tắt.');
      if (cmd === 'taixiu') {
        const bet = parseInt(args[0])||10; const pick = (args[1]||'').toLowerCase();
        const r = qa.taiXiu(); const win = (pick.startsWith('t') && r.result==='TÀI') || (pick.startsWith('x') && r.result==='XỈU');
        q.addCoins(sender, win?bet:-bet); reply(\`🎲 \${r.sum} \${r.result} - \${win?'Thắng':'Thua'}\`);
      } else if (cmd === 'coin' || cmd === 'bal') {
        const u = q.getUser(sender); reply(\`💰 \${u.coins} coin | Lv.\${u.level}\`);
      } else if (cmd === 'top') {
        reply('🏆 TOP:\n' + q.top(5).map((u,i)=>\`\${i+1}. \${u.name}:\${u.coins}\`).join('\n'));
      }
      return;
    }

    if (cmd === 'help') reply('Gõ !taixiu, !coin, !top, !kick, !lock...');
  });
}

// KHỞI ĐỘNG
let api1 = null, api2 = null, ready = 0;
function checkStart() { if (ready === 2) { start(api1, 'acc1', () => api2); start(api2, 'acc2', () => api1, { silent: true }); console.log('BOT ONLINE'); } }
try { login({ appState: JSON.parse(fs.readFileSync('appstate.json','utf8')) }, (e, a) => { if(!e){api1=a; ready++; checkStart();} }); } catch(e){ console.log('Thiếu appstate.json'); }
try { login({ appState: JSON.parse(fs.readFileSync('appstate2.json','utf8')) }, (e, a) => { if(!e){api2=a; ready++; checkStart();} }); } catch(e){ console.log('Thiếu appstate2.json'); }
