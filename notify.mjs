// 叮 ── 雲端排程發通知（GitHub Actions 每 5 分鐘跑一次），2026-12-07
// 裝置沒插電也照樣提醒：看雲端的三餐時間，到點就發空的 Web Push，手機的 sw.js 再去看 notice.json 決定寫什麼。
// 需要兩個 GitHub secrets：BOARD_ID（板子編號）、VAPID_PRIVATE（推播私鑰 PEM）。不要把它們寫進這個檔案。
// 日誌不印任何網址或編號（公開 repo 的日誌大家都看得到）。
import crypto from 'node:crypto';

const DB = 'https://ding-jennifer-default-rtdb.asia-southeast1.firebasedatabase.app';
const ID = process.env.BOARD_ID, KEY = process.env.VAPID_PRIVATE;
if (!ID || !KEY) { console.log('缺 secrets'); process.exit(1); }
const base = `${DB}/d/${ID}`;
const 公鑰 = process.env.VAPID_PUBLIC;
const 死線 = [600, 840, 1200];          // 10:00 / 14:00 / 20:00（跟 config.js MEAL_DEADLINE 一樣）
const 晚到容忍 = 20;                     // GitHub 排程常慢幾分鐘；超過 20 分鐘就不補發了

const get = async (p) => (await fetch(`${base}/${p}.json`)).json();
const put = (p, v) => fetch(`${base}/${p}.json`, { method: 'PUT', body: JSON.stringify(v) });

const tw = new Date(Date.now() + 8 * 3600e3);            // 台灣時間
const 今天 = tw.toISOString().slice(0, 10);
const 現在 = tw.getUTCHours() * 60 + tw.getUTCMinutes();

const b = await get('board');
if ((!b || !b.flavor) && !['早餐', '午餐', '晚餐'].includes(process.env.TEST_MEAL)) { console.log('沒有小人，不提醒'); process.exit(0); }
const 時間 = b ? [b.b, b.l, b.d] : [];
// 2026-12-10 她決定「裝置發，不行再 GitHub 發」：裝置每分鐘報到一次（board.seen），3 分鐘內有報到 ＝ 裝置在線、它自己會發，這裡不重複發。
const 裝置在線 = b && typeof b.seen === 'number' && Date.now() - b.seen < 3 * 60e3;
if (裝置在線 && !['早餐', '午餐', '晚餐'].includes(process.env.TEST_MEAL)) { console.log('裝置在線，由裝置發'); process.exit(0); }
const 吃過 = (await get(`eaten/${今天}`)) || {};
// 2026-12-09 她問「提早吃飯打卡了還會通知嗎」：以前只看 eaten，但沒人寫它 → 打過卡照樣催。
// 現在三個來源任一個說吃過就不發：手機打卡寫的 eaten、手機最後一次打卡 checkin、板子回報的 ate（滑桿打卡也算）。
const 台灣日 = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
const ck = await get('checkin');
if (ck && typeof ck.meal === 'number' && ck.t && 台灣日(ck.t) === 今天) 吃過[ck.meal] = true;
if (b && typeof b.ate === 'number' && b.seen && 台灣日(b.seen) === 今天) for (let m = 0; m < 3; m++) if (b.ate & (1 << m)) 吃過[m] = true;
const 發過 = (await get(`pushed/${今天}`)) || {};

let 要發 = null;
// 2026-12-09 模擬通知：在 GitHub 按「Run workflow」時選餐別和第幾則，就馬上發一則（不管現在幾點、吃過沒）
const 測餐 = ['早餐', '午餐', '晚餐'].indexOf(process.env.TEST_MEAL || '');
const 測則 = ['1 用餐時間到', '2 過了30分鐘', '3 剩最後5分鐘'].indexOf(process.env.TEST_K || '');
if (測餐 >= 0 && 測則 >= 0) 要發 = { meal: 測餐, k: 測則, t: Date.now() };
for (let m = 0; m < 3 && !要發; m++) {
  if (吃過[m] || typeof 時間[m] !== 'number') continue;
  // 2026-12-08 她改的：用餐時間、過 30 分鐘、截止前 5 分鐘（k ＝ 0／1／2，sw.js 照 k 寫字）
  const 事件 = [[0, 時間[m]], [1, 時間[m] + 30], [2, 死線[m] - 5]];
  const 到了 = 事件.filter(([k, t]) => 現在 >= t && 現在 < t + 晚到容忍 && !發過[`${m}_${k}`]);
  if (!到了.length) continue;
  const [k] = 到了[到了.length - 1];                     // 同一餐一次到好幾個，只發最新那則
  for (const [kk, t] of 事件) if (現在 >= t) 發過[`${m}_${kk}`] = Date.now();
  要發 = { meal: m, k, t: Date.now() };
}
if (!要發) { console.log('現在不用發'); process.exit(0); }
if (測餐 < 0) await put(`pushed/${今天}`, 發過);       // 模擬的不記成「發過」，不影響今天真正的提醒
await put('notice', 要發);

// VAPID JWT（ES256）
const b64 = (x) => Buffer.from(x).toString('base64url');
const jwt = (aud) => {
  const 身 = `${b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://ding-jennifer.web.app' }))}`;
  return `${身}.${b64(crypto.sign('sha256', Buffer.from(身), { key: KEY, dsaEncoding: 'ieee-p1363' }))}`;
};
const 訂閱 = (await get('push')) || {};
let 成功 = 0, 總共 = 0;
for (const [編號, s] of Object.entries(訂閱)) {
  if (!s || !s.endpoint) continue;
  總共++;
  const r = await fetch(s.endpoint, {
    method: 'POST',
    headers: { TTL: '900', Urgency: 'high', Authorization: `vapid t=${jwt(new URL(s.endpoint).origin)}, k=${公鑰}`, 'Content-Length': '0' },
  }).catch(() => ({ status: -1 }));
  if (r.status === 201 || r.status === 200) 成功++;
  if (r.status === 404 || r.status === 410) await fetch(`${base}/push/${編號}.json`, { method: 'DELETE' });
  console.log(`第 ${總共} 支 → ${r.status}`);
}
console.log(`${測餐 >= 0 ? '【模擬】' : ''}${['早', '午', '晚'][要發.meal]}餐 第 ${要發.k + 1} 則：${成功}/${總共} 支手機收到`);
