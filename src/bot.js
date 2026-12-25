import { Bot, InlineKeyboard } from 'grammy';
import { randomBytes } from 'node:crypto';
import { pool, query } from './db.js';

const bot = new Bot(process.env.BOT_TOKEN);
const C = {
  shopping: ['🛒 خرید', 'لیست خرید'],
  home: ['🏠 خانه', 'کارهای خانه'],
  daily: ['📌 روزمره', 'کارهای روزمره'],
  notes: ['💡 یادداشت‌ها', 'یادداشت‌ها'],
};
const help = 'راهنمای DuoListo\n/shop خرید\n/home کارهای خانه\n/daily کارهای روزمره\nموردها را با «،» جدا کن: /shop شیر، نان، تخم‌مرغ\n/invite دعوت نفر دوم\n/list نمایش دسته‌ها';
const waiting = new Map(); // chat:user -> category expecting the next message
const keyOf = ctx => ctx.chat.id + ':' + ctx.from.id;

// Prices come from the unofficial API behind snapp.market, in Toman. It can change without notice.
const LAT = process.env.SNAPP_LAT || '35.7000', LONG = process.env.SNAPP_LONG || '51.3900'; // default: Tehran
const money = n => Number(n).toLocaleString('fa-IR');
const latin = t => t.replace(/[۰-۹]/g,d=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g,d=>'٠١٢٣٤٥٦٧٨٩'.indexOf(d));
const norm = t => latin(String(t)).replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ').toLowerCase();
async function snappPrice(name) {
  const url = 'https://svc.snapp.market/mobile/v3/search?' + new URLSearchParams({
    query: name, lat: LAT, long: LONG, superType: '[4]', new_search: 1, page: 0, size: 12,
    client: 'PWA', deviceType: 'PWA', appVersion: '1.403.1' });
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: {
      Accept: 'application/json', 'Accept-Language': 'fa-IR', Origin: 'https://snapp.market', Referer: 'https://snapp.market/',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const stores = (await res.json()).data?.vendor_product_variations?.items || [];
    const words = norm(name).split(/\s+/);
    // median of in-stock products whose title has every word, so one odd match does not set the price
    const prices = stores.flatMap(v => v.products || [])
      .filter(p => p.stock > 0 && words.every(w => norm(p.title).includes(w)))
      .map(p => Math.round(p.price - (p.discount || 0))).filter(n => n > 0).sort((a,b)=>a-b);
    console.log(`snapp: ${prices.length} matches`);
    return prices.length ? prices[Math.floor(prices.length/2)] : null;
  } catch (e) { console.warn('snapp:', e.message, e.cause?.code || ''); return null; }
}
// "شیر 45000" is a price typed by hand; it wins over Snapp Market
function parseItem(text) {
  const m = latin(text).match(/^(.*\S)\s+(\d{4,10})(?:\s*(?:تومان|تومن))?$/);
  return m ? { title: text.slice(0, m[1].length), price: Number(m[2]), manual: true } : { title: text, price: null, manual: false };
}
let columns;
const priceColumns = () => columns ||= query('ALTER TABLE items ADD COLUMN IF NOT EXISTS price BIGINT, ADD COLUMN IF NOT EXISTS manual BOOLEAN NOT NULL DEFAULT FALSE')
  .catch(e => { columns = null; throw e; });
async function updatePrices(rows) {
  for (let i = 0; i < rows.length; i += 3) await Promise.all(rows.slice(i, i+3).map(async x => {
    const price = await snappPrice(x.title);
    if (price) await query('UPDATE items SET price=$1 WHERE id=$2', [price, x.id]);
  }));
}
async function userOf(from) {
  const r = await query(`INSERT INTO users(telegram_id,first_name,username) VALUES($1,$2,$3)
    ON CONFLICT(telegram_id) DO UPDATE SET first_name=EXCLUDED.first_name,username=EXCLUDED.username RETURNING *`,
  [String(from.id), from.first_name || 'کاربر', from.username || null]);
  return r.rows[0];
}
async function workspaceOfUser(uid) {
  return (await query('SELECT w.* FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE m.user_id=$1', [uid])).rows[0] || null;
}
async function workspaceOfChat(chatId, uid) {
  return (await query('SELECT w.* FROM workspaces w JOIN chat_bindings b ON b.workspace_id=w.id JOIN members m ON m.workspace_id=w.id WHERE b.chat_id=$1 AND m.user_id=$2', [String(chatId), uid])).rows[0] || null;
}
async function workspaceFor(ctx, u) {
  return ctx.chat.type === 'private' ? workspaceOfUser(u.id) : workspaceOfChat(ctx.chat.id, u.id);
}
async function bindPrivate(wid, uid, chatId) {
  await query(`INSERT INTO chat_bindings(workspace_id,chat_id,chat_type,linked_by) VALUES($1,$2,'private',$3)
    ON CONFLICT(chat_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,chat_type='private',linked_by=EXCLUDED.linked_by`, [wid, String(chatId), uid]);
}
async function createWorkspace(u, chatId) {
  const found = await workspaceOfUser(u.id);
  if (found) { await bindPrivate(found.id, u.id, chatId); return found; }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const w = (await c.query('INSERT INTO workspaces(created_by) VALUES($1) RETURNING *', [u.id])).rows[0];
    await c.query("INSERT INTO members(workspace_id,user_id,role) VALUES($1,$2,'owner')", [w.id, u.id]);
    await c.query("INSERT INTO chat_bindings(workspace_id,chat_id,chat_type,linked_by) VALUES($1,$2,'private',$3)", [w.id, String(chatId), u.id]);
    await c.query('COMMIT'); return w;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function invitation(wid, uid, purpose) {
  const code = randomBytes(6).toString('hex').toUpperCase();
  const hours = Math.max(1, Math.min(168, Number(process.env.INVITE_TTL_HOURS || 24)));
  await query("INSERT INTO invitations(code,workspace_id,created_by,purpose,expires_at) VALUES($1,$2,$3,$4,NOW()+($5 * INTERVAL '1 hour'))", [code,wid,uid,purpose,hours]);
  return code;
}
async function join(code, u, chat) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const inv = (await c.query("SELECT * FROM invitations WHERE code=$1 AND purpose='member' AND used_at IS NULL AND expires_at>NOW() FOR UPDATE", [code.toUpperCase()])).rows[0];
    if (!inv) { await c.query('ROLLBACK'); return 'کد دعوت معتبر نیست یا منقضی شده است.'; }
    if (await workspaceOfUser(u.id)) { await c.query('ROLLBACK'); return 'این حساب قبلاً عضو یک فضای مشترک است.'; }
    const n = Number((await c.query('SELECT COUNT(*)::int n FROM members WHERE workspace_id=$1', [inv.workspace_id])).rows[0].n);
    if (n >= 2) { await c.query('ROLLBACK'); return 'ظرفیت این فضای مشترک تکمیل شده است.'; }
    await c.query('INSERT INTO members(workspace_id,user_id) VALUES($1,$2)', [inv.workspace_id,u.id]);
    await c.query('UPDATE invitations SET used_at=NOW() WHERE id=$1', [inv.id]);
    if (chat.type === 'private') await c.query("INSERT INTO chat_bindings(workspace_id,chat_id,chat_type,linked_by) VALUES($1,$2,'private',$3) ON CONFLICT(chat_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,chat_type='private',linked_by=EXCLUDED.linked_by", [inv.workspace_id,String(chat.id),u.id]);
    await c.query('COMMIT'); return null;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
async function categoryList(wid, cat, uid) {
  let r = await query('SELECT * FROM lists WHERE workspace_id=$1 AND category=$2 AND archived=false', [wid,cat]);
  if (r.rows[0]) return r.rows[0];
  try { return (await query('INSERT INTO lists(workspace_id,category,title,created_by) VALUES($1,$2,$3,$4) RETURNING *', [wid,cat,C[cat][1],uid])).rows[0]; }
  catch (e) { if (e.code !== '23505') throw e; return (await query('SELECT * FROM lists WHERE workspace_id=$1 AND category=$2 AND archived=false', [wid,cat])).rows[0]; }
}
async function itemsFor(wid, cat) {
  await priceColumns();
  const r = await query('SELECT i.id,i.title,i.done,i.list_id,i.price,i.manual FROM items i JOIN lists l ON l.id=i.list_id WHERE l.workspace_id=$1 AND l.category=$2 AND l.archived=false ORDER BY i.id', [wid,cat]);
  return r.rows;
}
function textFor(cat, items) {
  if (!items.length) return C[cat][0] + '\n\nهنوز موردی اضافه نشده است.';
  let t = C[cat][0] + `\n${items.filter(x=>x.done).length} از ${items.length} مورد انجام شده`;
  if (cat !== 'shopping') return t;
  const sum = list => list.reduce((n,x)=>n+Number(x.price||0),0), missing = items.filter(x=>!x.price).length;
  t += `\n\n💰 جمع کل: ${money(sum(items))} تومان\n✅ خریده‌شده: ${money(sum(items.filter(x=>x.done)))} تومان`;
  if (missing) t += `\n⚠️ ${money(missing)} مورد بدون قیمت (در جمع نیست)`;
  if (items.some(x=>x.price && !x.manual)) t += '\n≈ قیمت حدودی از اسنپ‌مارکت';
  return t;
}
function keyboard(cat, items) {
  const k = new InlineKeyboard();
  // Telegram allows 100 buttons per message
  for (const x of items.slice(-98)) {
    const price = cat==='shopping' && x.price ? ` · ${x.manual?'':'≈ '}${money(x.price)}` : '';
    k.text((x.done?'✅ ':'⬜️ ')+x.title.slice(0,60-price.length)+price, 'toggle:'+x.id).row();
  }
  k.text('➕ افزودن', 'add:'+cat).text('🔄 بروزرسانی', 'view:'+cat);
  if (items.length) k.row().text('🗑 بستن لیست', 'close:'+items[0].list_id);
  return k;
}
async function render(chatId, wid, cat, uid, live = true) {
  let items = await itemsFor(wid,cat);
  // shopping prices are checked again every time the list is opened
  if (live && cat==='shopping') {
    const stale = items.filter(x=>!x.done && !x.manual);
    if (stale.length) { await updatePrices(stale); items = await itemsFor(wid,cat); await refresh(wid,cat); }
  }
  const sent = await bot.api.sendMessage(chatId,textFor(cat,items),{reply_markup:keyboard(cat,items)});
  await query(`INSERT INTO list_views(workspace_id,chat_id,message_id,category) VALUES($1,$2,$3,$4)
    ON CONFLICT(workspace_id,chat_id,category) DO UPDATE SET message_id=EXCLUDED.message_id,updated_at=NOW()`, [wid,String(chatId),sent.message_id,cat]);
}
async function refresh(wid,cat) {
  const items = await itemsFor(wid,cat);
  const views = (await query('SELECT chat_id,message_id FROM list_views WHERE workspace_id=$1 AND category=$2',[wid,cat])).rows;
  for (const v of views) try {
    await bot.api.editMessageText(v.chat_id,Number(v.message_id),textFor(cat,items),{reply_markup:keyboard(cat,items)});
  } catch (e) { if (!String(e.description||e.message).includes('message is not modified')) console.warn('refresh:',e.description||e.message); }
}
async function menu(ctx,u) {
  const w = await workspaceFor(ctx,u);
  const k = new InlineKeyboard().text('🛒 خرید','view:shopping').text('🏠 خانه','view:home').row()
    .text('📌 روزمره','view:daily').text('💡 یادداشت‌ها','view:notes').row()
    .text('👥 دعوت نفر دوم','invite');
  return ctx.reply(w ? 'به فضای مشترک DuoListo خوش آمدی.' : 'برای ساخت فضای مشترک، ربات را در چت خصوصی با /start راه‌اندازی کن.',{reply_markup:k});
}

bot.command('start', async ctx => {
  const u=await userOf(ctx.from);
  const payload=(ctx.match||'').trim();
  if (payload.startsWith('join_')) {
    const err=await join(payload.slice(5),u,ctx.chat);
    if (err) return ctx.reply(err);
    await ctx.reply('🎉 به فضای مشترک وصل شدی!');
  }
  if (ctx.chat.type==='private') {
    const existed=await workspaceOfUser(u.id);
    await createWorkspace(u,ctx.chat.id);
    if (!existed) await ctx.reply('فضای مشترک DuoListo ساخته شد. حالا نفر دوم را دعوت کن.');
  }
  return menu(ctx,u);
});
bot.command('help',ctx=>ctx.reply(help));
bot.command('list',async ctx=>menu(ctx,await userOf(ctx.from)));
bot.command('invite',async ctx=>{
  const u=await userOf(ctx.from), w=await workspaceFor(ctx,u);
  if (!w || ctx.chat.type!=='private') return ctx.reply('این دستور را در چت خصوصی ربات بفرست.');
  const code=await invitation(w.id,u.id,'member'), me=await bot.api.getMe();
  return ctx.reply(`لینک دعوت نفر دوم:\nhttps://t.me/${me.username}?start=join_${code}\n\nاعتبار: ۲۴ ساعت (یک‌بار مصرف).`);
});
bot.command('groupinvite',async ctx=>{
  const u=await userOf(ctx.from), w=await workspaceFor(ctx,u);
  if (!w || ctx.chat.type!=='private') return ctx.reply('این دستور را در چت خصوصی ربات بفرست.');
  const code=await invitation(w.id,u.id,'group');
  return ctx.reply(`ربات را به گروه اضافه کن و سپس در گروه بفرست:\n/connect ${code}\n\nاعتبار: ۲۴ ساعت.`);
});
bot.command('connect',async ctx=>{
  const u=await userOf(ctx.from);
  if (ctx.chat.type==='private') return ctx.reply('این دستور را داخل گروه اجرا کن.');
  const code=(ctx.match||'').trim().toUpperCase();
  const r=await query("SELECT i.* FROM invitations i JOIN members m ON m.workspace_id=i.workspace_id WHERE i.code=$1 AND i.purpose='group' AND i.used_at IS NULL AND i.expires_at>NOW() AND m.user_id=$2",[code,u.id]);
  if (!r.rows[0]) return ctx.reply('کد اتصال معتبر نیست یا اجازه اتصال این گروه را نداری.');
  await query("INSERT INTO chat_bindings(workspace_id,chat_id,chat_type,linked_by) VALUES($1,$2,$3,$4) ON CONFLICT(chat_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,chat_type=EXCLUDED.chat_type,linked_by=EXCLUDED.linked_by",[r.rows[0].workspace_id,String(ctx.chat.id),ctx.chat.type,u.id]);
  await query('UPDATE invitations SET used_at=NOW() WHERE id=$1',[r.rows[0].id]);
  return ctx.reply('✅ گروه به فضای مشترک متصل شد.');
});
async function addItems(ctx, u, w, cat, text) {
  const names = text.split(/\n|،|,/).map(s=>s.trim()).filter(Boolean).slice(0,50);
  if (names.length) {
    const list = await categoryList(w.id,cat,u.id);
    await priceColumns();
    const added = [];
    for (const name of names) {
      const x = parseItem(name);
      const r = await query('INSERT INTO items(list_id,title,created_by,price,manual) VALUES($1,$2,$3,$4,$5) RETURNING id,title,manual',[list.id,x.title.slice(0,200),u.id,x.price,x.manual]);
      added.push(r.rows[0]);
    }
    if (cat==='shopping') await updatePrices(added.filter(x=>!x.manual));
    await refresh(w.id,cat);
  }
  return render(ctx.chat.id,w.id,cat,u.id,false);
}
for (const [command, cat] of [['shop','shopping'],['home','home'],['daily','daily']]) {
  bot.command(command, async ctx => {
    const u=await userOf(ctx.from), w=await workspaceFor(ctx,u);
    if (!w) return ctx.reply('ابتدا در چت خصوصی /start را اجرا کن.');
    const text=(ctx.match||'').trim();
    if (text) { waiting.delete(keyOf(ctx)); return addItems(ctx,u,w,cat,text); }
    await render(ctx.chat.id,w.id,cat,u.id);
    waiting.set(keyOf(ctx),cat);
    return ctx.reply('برای افزودن، موردها را در یک پیام بفرست و با «،» جدا کن.');
  });
}
bot.command('cancel',ctx=>{ waiting.delete(keyOf(ctx)); return ctx.reply('عملیات لغو شد.'); });
bot.on('message:text', async ctx => {
  const cat = waiting.get(keyOf(ctx));
  if (!cat || ctx.message.text.startsWith('/')) return;
  waiting.delete(keyOf(ctx));
  const u=await userOf(ctx.from), w=await workspaceFor(ctx,u);
  if (w) return addItems(ctx,u,w,cat,ctx.message.text);
});
bot.on('callback_query:data',async ctx=>{
  const u=await userOf(ctx.from),w=await workspaceFor(ctx,u),data=ctx.callbackQuery.data;
  if (data==='invite') { await ctx.answerCallbackQuery(); return ctx.reply('برای دعوت نفر دوم /invite را بفرست.'); }
  if (!w) return ctx.answerCallbackQuery({text:'به این فضای مشترک دسترسی نداری.'});
  // close: asks first, closeok: deletes. The list id keeps old messages from closing a newer list.
  if (data.startsWith('close:')) {
    await ctx.answerCallbackQuery();
    return ctx.reply('لیست برای هر دو نفر کامل پاک شود؟',{reply_markup:new InlineKeyboard().text('✅ بله، ببند','closeok:'+data.slice(6)).text('انصراف','keep')});
  }
  if (data==='keep') { await ctx.answerCallbackQuery(); return ctx.editMessageText('لیست باز ماند.'); }
  if (data.startsWith('closeok:')) {
    const r=await query('DELETE FROM lists WHERE id=$1 AND workspace_id=$2 RETURNING category',[data.slice(8),w.id]);
    await ctx.answerCallbackQuery();
    if (!r.rowCount) return ctx.editMessageText('این لیست قبلاً بسته شده است.');
    const cat=r.rows[0].category;
    const views=(await query('DELETE FROM list_views WHERE workspace_id=$1 AND category=$2 RETURNING chat_id,message_id',[w.id,cat])).rows;
    for (const v of views) try { await bot.api.editMessageText(v.chat_id,Number(v.message_id),C[cat][0]+'\n\nلیست بسته شد.'); }
    catch (e) { console.warn('close:',e.description||e.message); }
    return ctx.editMessageText('✅ لیست بسته و پاک شد.');
  }
  if (data.startsWith('view:')) {
    const cat=data.slice(5); if (!C[cat]) return ctx.answerCallbackQuery({text:'دسته نامعتبر است.'});
    await ctx.answerCallbackQuery(); return render(ctx.chat.id,w.id,cat,u.id);
  }
  if (data.startsWith('toggle:')) {
    const id=data.slice(7);
    const r=await query('UPDATE items i SET done=NOT i.done,completed_by=CASE WHEN i.done THEN NULL ELSE $1::bigint END FROM lists l WHERE i.id=$2 AND l.id=i.list_id AND l.workspace_id=$3 RETURNING l.category',[u.id,id,w.id]);
    await ctx.answerCallbackQuery({text:r.rowCount?'وضعیت تغییر کرد.':'مورد پیدا نشد.'});
    if (r.rowCount) await refresh(w.id,r.rows[0].category);
    return;
  }
  if (data.startsWith('add:')) {
    const cat=data.slice(4); if (!C[cat]) return ctx.answerCallbackQuery({text:'دسته نامعتبر است.'});
    await ctx.answerCallbackQuery(); waiting.set(keyOf(ctx),cat);
    return ctx.reply('موردها را در یک پیام بفرست و با «،» جدا کن.');
  }
});
bot.catch(err=>console.error('Telegram update error:',err));
bot.api.setMyCommands([
  { command: 'shop', description: 'لیست خرید' },
  { command: 'home', description: 'کارهای خانه' },
  { command: 'daily', description: 'کارهای روزمره' },
  { command: 'invite', description: 'دعوت نفر دوم' },
]).catch(e => console.warn('setMyCommands:', e.message));
export { bot };
