// End-to-end: run the real firebase.js (imports mapped to npm) against the emulators.
globalThis.window = globalThis;
globalThis.SPG_EMULATOR = true;
globalThis.location = { origin: 'http://localhost', pathname: '/' };
globalThis.dispatchEvent = () => true;
await import('./fb-node.mjs'); // made by: npm run prep (maps CDN imports to npm)
const win = globalThis;
const B = win.SafePayBackend;
let pass = 0, fail = 0;
const ok = async (n, f) => { try { const r = await f(); pass++; console.log('ok   ', n, r === undefined ? '' : JSON.stringify(r)); } catch (e) { fail++; console.log('FAIL ', n, '-', e.code || '', e.message.split('\n')[0]); } };
const no = async (n, f) => { try { await f(); fail++; console.log('FAIL ', n, '- should have been refused'); } catch (e) { pass++; console.log('ok   ', n, '(refused:', e.code || e.message.slice(0, 40) + ')'); } };
const verify = async (email) => {
  const r = await fetch('http://127.0.0.1:9099/emulator/v1/projects/safepay-guard/oobCodes').then(r => r.json());
  const c = r.oobCodes.filter(o => o.email === email && o.requestType === 'VERIFY_EMAIL').pop();
  await fetch(c.oobLink.replace('localhost', '127.0.0.1'), { redirect: 'manual' });
  await B.reloadUser();
};
const wait = s => new Promise(r => setTimeout(r, s * 1000));

console.log('redact:', B.redact('Pay to scam.guy@okaxis or call +91 98765 43210, acct 1234 5678 9012 3456, OTP 482913 code'));
await ok('sign up', () => B.signUp('asha@example.com', 'secret123', { username: 'asha_k', phone: '9876543210', city: 'chennai' }).then(u => u.emailVerified));
await ok('profile saved privately', () => B.getProfile().then(p => p.username + '/' + p.city));
await no('unverified user cannot report', () => B.reportScam({ type: 'UPI fraud', risk: 90, message: 'x', city: 'chennai' }));
await ok('verify email', () => verify('asha@example.com').then(() => B.canReport()));
await ok('report with personal details (auto-redacted)', () => B.reportScam({ type: 'UPI / payment fraud', risk: 88, message: 'URGENT pay to scam.guy@okaxis, call 9876543210', city: 'chennai' }));
await no('second report inside cooldown', () => B.reportScam({ type: 'UPI', risk: 50, message: 'again', city: 'chennai' }));
await ok('my reports', () => B.myReports().then(l => l.map(r => r.message)));
await ok('stats', () => B.stats().then(s => ({ total: s.total, today: s.today, chennai: s.perCity.chennai, citiesToday: s.citiesToday })));
await wait(21);
await ok('flag a number', () => B.reportNumber('+91 90000 11122', 'kyc'));
await no('same person flags twice', () => B.reportNumber('9000011122', 'kyc'));
await ok('check number', () => B.checkNumber('09000011122').then(d => d.masked + ' x' + d.count));
await ok('check unknown number', () => B.checkNumber('9111111111').then(d => d.count));
await ok('update city', () => B.updateProfile({ city: 'bengaluru' }).then(() => B.getProfile()).then(p => p.city));
await no('bad username refused by rules', () => B.updateProfile({ username: '<script>' }));
const ids = await B.myReports();
await ok('delete own report', () => B.deleteReport(ids[0].id).then(() => B.myReports()).then(l => l.length));
await B.logout();
await ok('signed-out visitor sees stats', () => B.stats().then(s => s.numbers));
await no('signed-out visitor cannot report', () => B.reportScam({ type: 'x', risk: 1, message: '', city: 'other' }));
await ok('sign back in', () => B.signIn('asha@example.com', 'secret123').then(u => u.email));
await no('wrong password', () => B.signIn('asha@example.com', 'nope12345').catch(e => { console.log('      message shown:', B.niceError(e)); throw e; }));
await ok('delete account', () => B.deleteAccount().then(() => !!B.currentUser()));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
