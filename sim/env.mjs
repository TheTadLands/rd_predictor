// Minimal browser environment so the game's own modules run in Node.
// Storage is purely in-memory: nothing here can write to disk.
const mem = new Map();
const storage = { getItem:k=>mem.has(k)?mem.get(k):null, setItem:(k,v)=>mem.set(k,String(v)), removeItem:k=>mem.delete(k), clear:()=>mem.clear(), key:i=>[...mem.keys()][i]??null, get length(){return mem.size} };
const noop = () => {};
const el = () => new Proxy({ style:{}, classList:{add:noop,remove:noop,contains:()=>false}, appendChild:noop, setAttribute:noop, addEventListener:noop }, { get:(t,p)=>p in t?t[p]:noop });
globalThis.window = globalThis;
globalThis.localStorage = storage; globalThis.sessionStorage = storage;
globalThis.document = { createElement: el, getElementById: el, querySelector: el, querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop, body: el(), documentElement: el(), head: el(), visibilityState:'visible', hidden:false };
globalThis.addEventListener = noop; globalThis.removeEventListener = noop;
globalThis.requestAnimationFrame = cb => setTimeout(cb, 16); globalThis.cancelAnimationFrame = clearTimeout;
try { Object.defineProperty(globalThis,'navigator',{value:{userAgent:'node',language:'en'},configurable:true}); } catch {}
export const memStorage = storage;

// Read-only stand-in for the Electron save bridge. Reads the save once into memory.
// The simulator is not expected to attempt any write; if game code ever does, the call is a
// no-op that is recorded (and reported in the output) as a safety net, never sent to disk.
import { readFileSync } from 'node:fs';
export const blockedWrites = [];
// saveText: the save's contents if already read (workers get the main process's copy, so every
// thread simulates the same save even if the game autosaves meanwhile). Returns the contents.
export function installSaveBridge(saveFilePath, slot = 1, saveText) {
  const contents = saveText ?? readFileSync(saveFilePath, 'utf8');
  const blocked = name => async (...args) => { blockedWrites.push(name); return true; };
  globalThis.electron = {
    saves: {
      readSave: async () => contents,
      writeSave: blocked('writeSave'),
      deleteSave: blocked('deleteSave'),
      writeLastSlot: blocked('writeLastSlot'),
      writeSlotName: blocked('writeSlotName'),
      readLastSlot: async () => slot,
    },
    achievements: { unlock: blocked('achievements.unlock') },
    showNotificationWhenMinimized: () => {},
  };
  return contents;
}
