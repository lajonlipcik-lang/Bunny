import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import Database from 'better-sqlite3';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bunny-smoke-'));
const file = path.join(root, 'bunny.sqlite');
try {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.exec('CREATE TABLE users (telegram_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const write = db.prepare('INSERT INTO users (telegram_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(telegram_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at');
  const writeSetting = db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at');
  db.transaction(() => write.run('123456789', JSON.stringify({ tok: 42, h: [{ r: 'u', t: 'smoke' }] }), Date.now()))();
  db.transaction(() => writeSetting.run('config', JSON.stringify({ maintenance: { on: true } }), Date.now()))();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  db.close();

  const reopened = new Database(file);
  const row = reopened.prepare('SELECT data FROM users WHERE telegram_id = ?').get('123456789');
  assert.deepEqual(JSON.parse(row.data), { tok: 42, h: [{ r: 'u', t: 'smoke' }] });
  assert.deepEqual(JSON.parse(reopened.prepare('SELECT value FROM app_settings WHERE key = ?').get('config').value), { maintenance: { on: true } });
  reopened.pragma('wal_checkpoint(TRUNCATE)');
  reopened.close();

  JSON.parse(fs.readFileSync(new URL('../railway.json', import.meta.url), 'utf8'));
  JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  // Catch syntax errors in the actual Mini App script (server-only checks miss these).
  const serverSource = fs.readFileSync(new URL('../bunny-server.js', import.meta.url), 'utf8');
  assert.match(serverSource, /function asksModelIdentity\(text\)/, 'Server must recognize questions about selected Bunny mode and API');
  assert.match(serverSource, /function selectedModelReply\(selectedName, question\)/, 'Identity replies must be based on the selected Mini App mode');
  assert.doesNotMatch(serverSource, /runtimeIdentityReply|PROVIDER_LABELS|asksRuntimeIdentity/, 'Internal provider/backend identity must not be exposed by identity replies');
  const appHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const publicHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.equal(publicHtml, appHtml, 'Root and public Mini App entry files must be identical');
  const inlineScripts = [...appHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1].trim()).filter(Boolean);
  assert.ok(inlineScripts.length, 'Mini App inline script must exist');
  inlineScripts.forEach((code, index) => new vm.Script(code, { filename: `mini-app-inline-${index + 1}.js` }));
  assert.match(appHtml, /function pullMe\(\)[\s\S]*?\/api\/me/, 'Mini App must load the live server token balance');
  assert.match(serverSource, /app\.post\('\/api\/token-notices\/ack', auth/, 'Gift notices must be acknowledged only after the Mini App displays them');
  assert.match(serverSource, /tokenNotices: u\.tokenNotices \|\| \[\]/, 'Balance reads must not consume pending gift notices');
  assert.match(appHtml, /Bunny решил сделать тебе подарок!/, 'Gift notification must use Bunny voice');
  assert.match(appHtml, /Токены уже зачислены на твой баланс/, 'Gift notification must confirm the token credit');
  assert.match(appHtml, /Теперь на балансе:/, 'Gift notification must show the updated token balance');
  assert.match(appHtml, /ackTokenGift\(notice\.id\)/, 'Gift notice must be acknowledged after its display');
  assert.match(serverSource, /app\.post\('\/api\/admin\/users\/:id\/gift-plan'/, 'Admin must have a dedicated subscription gifting endpoint');
  assert.match(serverSource, /planNotices: u\.planNotices \|\| \[\]/, 'Mini App must receive pending gifted subscription notices');
  assert.match(serverSource, /sp\.total_amount !== x\.stars/, 'Successful payments must match the server-defined Stars price');
  assert.match(serverSource, /source: 'telegram_stars', lastCharge: ch/, 'Successful plan payments must persist subscription provenance and charge id');
  assert.match(serverSource, /subscription_period: 2592000/, 'Monthly Stars plans must use Telegram recurring subscription period');
  assert.match(serverSource, /app\.post\('\/api\/subscription\/cancel', auth/, 'Users must be able to cancel Telegram Stars auto-renewal');
  assert.match(serverSource, /editUserStarSubscription/, 'Recurring subscriptions must use Telegram cancellation API');
  assert.match(appHtml, /function cancelPlan\(\)[\s\S]*?\/api\/subscription\/cancel/, 'Mini App must expose recurring subscription cancellation');
  assert.match(appHtml, /Отключить автопродление/, 'Active recurring plan must show cancellation control');
  assert.match(serverSource, /cancelPending: Boolean\(u\.plan\.pendingCancelCharge\)/, 'Mini App must be told when a previous recurring charge still needs cancellation');
  assert.match(appHtml, /S\.planCancelPending=nextCancelPending/, 'Mini App must surface pending cancellation retries');
  assert.match(serverSource, /planUpdatedAt: Number\(u\.plan\.updatedAt\) \|\| 0/, 'Server must expose monotonic plan version for payment confirmation');
  assert.match(appHtml, /Number\(d\.planUpdatedAt\)>previousVersion/, 'Checkout must wait for a new server-confirmed plan version');
  assert.match(appHtml, /function payPlan\(\)[\s\S]*?kind:'plan',tier:tier,pl:period/, 'Plan CTA must create a server-priced subscription invoice');
  assert.match(appHtml, /tgw\.openInvoice\(d\.link[\s\S]*?confirmPlan\(tier,before,12\)/, 'Paid plan invoice must wait for server-side activation');
  assert.match(appHtml, /S\.pro=nextLevel[\s\S]*?S\.planUntil=nextUntil/, 'Mini App must synchronize premium level and expiry from the server');
  assert.match(appHtml, /Bunny решил сделать тебе подарок!/, 'Gifted plans must use Bunny-branded notification');
  assert.doesNotMatch(appHtml, /Оплата через Telegram Stars пока не подключена/, 'Subscription CTA must not remain a payment placeholder');
  const adminHtml = fs.readFileSync(new URL('../public/admin.html', import.meta.url), 'utf8');
  assert.match(adminHtml, /giftPlanBtn[\s\S]*?\/gift-plan/, 'Admin UI must expose the subscription gift action');
  const adminScripts = [...adminHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map((match) => match[1].trim()).filter(Boolean);
  adminScripts.forEach((code, index) => new vm.Script(code, { filename: `admin-inline-${index + 1}.js` }));


  assert.match(appHtml, /function tokenLabel\(\)\{return S\.pro&&S\.planUntil>Date\.now\(\)\?'∞':fmt\(S\.tok\)\}/, 'Active subscriptions must display infinite tokens without destroying the stored wallet balance');
  assert.match(appHtml, /function subQuotaH\(\)[\s\S]*?Лимит на 5 часов/, 'Mini App must display the active subscription five-hour quota');
  assert.match(appHtml, /fetch\(API\+'\/api\/pay\/invoice'[\s\S]*?kind:'pack',i:index/, 'Mini App pack purchase must request a server-created invoice');
  assert.match(appHtml, /tgw\.openInvoice\(d\.link[\s\S]*?confirmPackBalance\(before,8\)/, 'Paid invoice must refresh the wallet until the server confirms credited tokens');
  assert.match(serverSource, /const SUBSCRIPTION_WINDOW_MS = 5 \* 3600e3/, 'Subscriptions must use a rolling five-hour usage window');
  assert.match(serverSource, /SUBSCRIPTION_LIMITS = \{ 1: 100, 2: 500 \}/, 'Pro and Pro Max must have separate five-hour quotas');
  assert.match(serverSource, /if \(lvl\) subHold = holdSubscriptionUsage\(u, reserve\)/, 'Subscribed requests must use quota instead of wallet tokens');
  assert.match(serverSource, /if \(level\(planUser\)\) return r\.status\(409\)/, 'Server must reject duplicate purchases while a subscription is active');
  assert.match(serverSource, /const activePlan = x\?\.kind === 'pl' && level\(U\(q\.from\.id\)\) > 0/, 'Telegram pre-checkout must reject a second active subscription');
  assert.match(serverSource, /subLimit: lvl \? subscriptionQuota\(u\)\.limit/, 'API must expose the five-hour quota to the Mini App');
  assert.match(serverSource, /app\.post\('\/api\/pay\/invoice', auth[\s\S]*?createInvoiceLink/, 'Server must expose the authenticated Telegram Stars invoice endpoint');
  assert.match(serverSource, /bot\.on\('message:successful_payment'[\s\S]*?credit\(u, x\.p\.tok, 'pack'/, 'Successful pack payment must credit tokens server-side');
  assert.match(appHtml, /if\(S\.err=='blocked'\)\{checkAccess\(true\);return\}/, 'Blocked access must be revalidated against the server');
  assert.doesNotMatch(appHtml, /closest\('\[data-er="recheck"\]'\)[\s\S]{0,180}errClear\(\)/, 'Recheck must not clear a blocked screen without server confirmation');

  assert.match(appHtml, /402:S\.pro\?'Лимит подписки на 5 часов исчерпан\./, 'Mini App must explain exhausted subscription quota separately from wallet balance');
  assert.match(appHtml, /Генерация фото и видео временно недоступна\. Токены не списываются\./, 'Image/video generation must be clearly marked unavailable and not imply a token top-up is needed');
  assert.match(appHtml, /if\(v=='ggo'\)\{toast\('Генерация фото и видео временно недоступна\. Токены не списываются\.'\);return\}/, 'Unavailable generation action must not redirect users to top-up');
  assert.match(appHtml, /Создать фото','Временно недоступно'[\s\S]*?Создать видео','Временно недоступно'/, 'Generator catalog must not advertise token prices while generation is unavailable');

  const giftedLog = serverSource.indexOf("adminLog('plan_gifted'");
  const giftedSync = serverSource.lastIndexOf('await supaSyncChain', giftedLog);
  const giftedFlush = serverSource.lastIndexOf('flush();', giftedLog);
  assert.ok(giftedFlush >= 0 && giftedSync > giftedFlush && giftedLog > giftedSync, 'Admin gifted subscriptions must flush and wait for Supabase sync before confirmation');
  assert.match(appHtml, /bunny-public-notice/);
  assert.match(appHtml, /bunny-notice-mascot/);
  assert.match(appHtml, /notice-helmet/);
  assert.match(appHtml, /BUN\(\)\.replace/);
  assert.match(appHtml, /bunnyNoticeFloat/);
  assert.match(appHtml, /ИНФОРМАЦИЯ О BUNNY/);
  assert.match(appHtml, /backdrop-filter:blur\(18px\)/);
  assert.match(appHtml, /font:700 13px\/1\.35 Onest/);
  assert.doesNotMatch(appHtml, /bunny-notice-expand|Показать сообщение полностью|textContent='⌄'/, 'Public notice banner must not show the expand arrow');
  assert.match(appHtml, /close\.textContent='×'/, 'Public notice banner must retain its close cross');
  assert.match(appHtml, /inner\.appendChild\(close\)/, 'Only the close control should be appended after the banner copy');
  assert.match(appHtml, /MAINT\.noticeDismissed=MAINT\.notice/);
  console.log('Mini App inline JavaScript syntax + token/access regression checks + mirrored entry files: PASS');
  console.log('SQLite WAL + transaction + restart persistence: PASS');
  console.log('Railway/package JSON configuration: PASS');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
