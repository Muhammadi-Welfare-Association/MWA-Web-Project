import test from 'node:test';import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {build} from 'esbuild';import path from 'node:path';import {fileURLToPath} from 'node:url';
import {adminReturnTarget} from './admin-entry-route.mjs';
const require=createRequire(import.meta.url),backend=require('../functions/moduleAccess'),catalog=require('../functions/adminModules.json');
const bundled=await build({entryPoints:[path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../shared/module-access.js')],bundle:true,write:false,platform:'node',format:'cjs'}),module={exports:{}};
new Function('module','exports',bundled.outputFiles[0].text)(module,module.exports);
const {effectiveModules,permittedModules}=module.exports;
test('all six membership permissions require explicit assignment in both catalogs and frontend guards',()=>{
 const ids=['membership-admin','membership-community','membership-drive','membership-approval','membership-finance','membership-export'];
 assert.deepEqual(catalog,require('../../Centralised Calendar/functions/adminModules.json'));
 for(const id of ids){
  assert.ok(catalog.modules.some(m=>m.id===id));assert.equal(catalog.legacyModules.includes(id),false);
  assert.equal(effectiveModules({}).includes(id),false);assert.equal(effectiveModules({modules:['members']}).includes(id),false);
  assert.equal(backend.hasModule('reviewer@example.invalid',{},id),false);
  assert.equal(backend.hasModule('reviewer@example.invalid',{modules:['members']},id),false);
  assert.equal(backend.hasModule('reviewer@example.invalid',{modules:[id]},id),true);
  assert.equal(permittedModules('reviewer@example.invalid',{modules:[id]},true).includes(id),true);
  assert.equal(permittedModules('reviewer@example.invalid',{modules:[id]},false).includes(id),false);
 }
 assert.equal(adminReturnTarget('/admin-login?module=membership'),'/admin-login?module=membership');
 assert.equal(adminReturnTarget('/admin-login?module=membership&redirect=evil'),null);
});
