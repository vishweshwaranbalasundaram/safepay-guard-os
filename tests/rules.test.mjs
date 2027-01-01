import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, setDoc, getDoc, updateDoc, deleteDoc, writeBatch, collection, serverTimestamp, increment, getDocs, query, where, getCountFromServer } from 'firebase/firestore';
import { readFileSync } from 'fs';

const rules = readFileSync(process.argv[2], 'utf8');
const env = await initializeTestEnvironment({ projectId: 'safepay-guard', firestore: { rules, host: '127.0.0.1', port: 8080 } });
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok   ', name); } catch (e) { fail++; console.log('FAIL ', name, '-', e.message.split('\n')[0]); } }

const alice = env.authenticatedContext('alice', { email_verified: true }).firestore();
const bob = env.authenticatedContext('bob', { email_verified: true }).firestore();
const unver = env.authenticatedContext('carol', { email_verified: false }).firestore();
const anon = env.unauthenticatedContext().firestore();
const H = 'a'.repeat(64);

function report(db, uid, extra = {}) {
  const b = writeBatch(db);
  b.update(doc(db, 'users', uid), { lastActionAt: serverTimestamp() });
  b.set(doc(collection(db, 'reports')), { uid, type: 'UPI / payment fraud', risk: 80, city: 'chennai', message: 'Your KYC expires, click [link]', createdAt: serverTimestamp(), ...extra });
  return b.commit();
}
function flag(db, uid, first) {
  const b = writeBatch(db);
  b.update(doc(db, 'users', uid), { lastActionAt: serverTimestamp() });
  if (first) b.set(doc(db, 'numbers', H), { masked: '+91 98••• ••210', reason: 'kyc', count: 1, firstAt: serverTimestamp(), updatedAt: serverTimestamp() });
  else b.update(doc(db, 'numbers', H), { count: increment(1), updatedAt: serverTimestamp() });
  b.set(doc(db, 'numbers', H, 'reporters', uid), { at: serverTimestamp() });
  return b.commit();
}
const profile = { username: 'alice_k', phone: '9876543210', city: 'chennai', photo: '', createdAt: serverTimestamp() };

await t('owner creates profile', () => assertSucceeds(setDoc(doc(alice, 'users', 'alice'), profile)));
await t('bob creates profile', () => assertSucceeds(setDoc(doc(bob, 'users', 'bob'), { ...profile, username: 'bob_r' })));
await t('carol creates profile', () => assertSucceeds(setDoc(doc(unver, 'users', 'carol'), { ...profile, username: 'carol' })));
await t('cannot create someone else profile', () => assertFails(setDoc(doc(bob, 'users', 'alice2'), profile)));
await t('profile rejects extra fields', () => assertFails(setDoc(doc(bob, 'users', 'bob'), { ...profile, role: 'admin' })));
await t('profile rejects bad phone', () => assertFails(updateDoc(doc(alice, 'users', 'alice'), { phone: '12345' })));
await t('profile rejects non-image photo', () => assertFails(updateDoc(doc(alice, 'users', 'alice'), { photo: 'javascript:alert(1)' })));
await t('other user cannot read profile', () => assertFails(getDoc(doc(bob, 'users', 'alice'))));
await t('anon cannot read profile', () => assertFails(getDoc(doc(anon, 'users', 'alice'))));
await t('owner reads profile', () => assertSucceeds(getDoc(doc(alice, 'users', 'alice'))));
await t('owner updates username', () => assertSucceeds(updateDoc(doc(alice, 'users', 'alice'), { username: 'alice_new' })));
await t('owner cannot set lastActionAt to a fake time', () => assertFails(updateDoc(doc(alice, 'users', 'alice'), { lastActionAt: new Date(0) })));

await t('verified user reports', () => assertSucceeds(report(alice, 'alice')));
await t('second report within 20s blocked (cooldown)', () => assertFails(report(alice, 'alice')));
await t('report without stamping lastActionAt blocked', () => assertFails(setDoc(doc(collection(bob, 'reports')), { uid: 'bob', type: 'x', risk: 1, city: 'chennai', message: '', createdAt: serverTimestamp() })));
await t('unverified email cannot report', () => assertFails(report(unver, 'carol')));
await t('cannot report as another uid', () => assertFails(report(bob, 'bob', { uid: 'alice' })));
await t('report with phone number rejected', () => assertFails(report(bob, 'bob', { message: 'call 98765 43210 now' })));
await t('report with UPI ID rejected', () => assertFails(report(bob, 'bob', { message: 'pay to scam.guy@okaxis' })));
await t('report with bad city rejected', () => assertFails(report(bob, 'bob', { city: 'mars' })));
await t('report risk out of range rejected', () => assertFails(report(bob, 'bob', { risk: 500 })));
await t('report with fake timestamp rejected', () => assertFails(report(bob, 'bob', { createdAt: new Date(0) })));
await t('anyone can read reports', () => assertSucceeds(getDocs(collection(anon, 'reports'))));
await t('count() works for anon', () => assertSucceeds(getCountFromServer(query(collection(anon, 'reports'), where('city', '==', 'chennai')))));
let mine; await env.withSecurityRulesDisabled(async c => { mine = (await getDocs(collection(c.firestore(), 'reports'))).docs[0].id; });
await t('nobody can edit a report', () => assertFails(updateDoc(doc(alice, 'reports', mine), { risk: 1 })));
await t('others cannot delete my report', () => assertFails(deleteDoc(doc(bob, 'reports', mine))));
await t('author deletes own report', () => assertSucceeds(deleteDoc(doc(alice, 'reports', mine))));

await t('bob flags a number first', () => assertSucceeds(flag(bob, 'bob', true)));
await t('bob cannot flag same number twice', async () => { await new Promise(r => setTimeout(r, 21000)); return assertFails(flag(bob, 'bob', false)); });
await t('alice adds +1', () => assertSucceeds(flag(alice, 'alice', false)));
await t('cannot jump count by +5', () => assertFails((async () => { const b = writeBatch(unver); return b.commit(); })().then(() => updateDoc(doc(alice, 'numbers', H), { count: 50 }))));
await t('who reported stays private', () => assertFails(getDoc(doc(alice, 'numbers', H, 'reporters', 'bob'))));
await t('anon can check a number', () => assertSucceeds(getDoc(doc(anon, 'numbers', H))));
await t('unmasked number label rejected', () => assertFails((() => { const b = writeBatch(bob); b.update(doc(bob,'users','bob'),{lastActionAt: serverTimestamp()}); b.set(doc(bob,'numbers','b'.repeat(64)),{masked:'9876543210',reason:'kyc',count:1,firstAt:serverTimestamp(),updatedAt:serverTimestamp()}); b.set(doc(bob,'numbers','b'.repeat(64),'reporters','bob'),{at:serverTimestamp()}); return b.commit(); })()));
await t('closed paths denied', () => assertFails(setDoc(doc(alice, 'admin', 'x'), { a: 1 })));
await t('owner deletes profile', () => assertSucceeds(deleteDoc(doc(alice, 'users', 'alice'))));

console.log(`\n${pass} passed, ${fail} failed`);
await env.cleanup();
process.exit(fail ? 1 : 0);
