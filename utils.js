const spamMap = new Map();

function isFloodOrSpam(tid, text, cfg) {
  const now = Date.now();
  const arr = (spamMap.get(tid) || []).filter(t => now - t.t < cfg.antiSpam.windowSec * 1000);
  arr.push({ t: now, text });
  spamMap.set(tid, arr);
  if (arr.length >= cfg.antiSpam.threshold) return 'spam';
  const same = arr.filter(a => a.text === text).length;
  if (same >= cfg.antiFlood.threshold) return 'flood';
  return null;
}

const qa = {
  taiXiu: () => {
    const d = [1,2,3].map(() => Math.floor(Math.random()*6)+1);
    const sum = d.reduce((a,b)=>a+b,0);
    const result = sum >= 11 ? 'TÀI' : 'XỈU';
    return { dice: d, sum, result };
  },
  doanSo: (min = 1, max = 100) => Math.floor(Math.random()*(max-min+1))+min,
  vongQuay: (prizes) => prizes[Math.floor(Math.random()*prizes.length)],
  quiz: () => {
    const qs = [
      { q: 'Thủ đô Việt Nam?', a: 'hà nội' },
      { q: '1+1=?', a: '2' },
      { q: 'Con mèo kêu gì?', a: 'meo' },
      { q: 'Mặt trời mọc hướng nào?', a: 'đông' }
    ];
    return qs[Math.floor(Math.random()*qs.length)];
  }
};

function parseArgs(body, prefix) {
  const parts = body.slice(prefix.length).trim().split(/\s+/);
  return { cmd: parts[0].toLowerCase(), args: parts.slice(1) };
}

module.exports = { isFloodOrSpam, qa, parseArgs };
