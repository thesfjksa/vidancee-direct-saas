'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createRequire}=require('node:module');
const {customerProviderAccess}=require('../src/dope_brand');
const {visibleProviderAccess}=require('../src/provider_visibility');
const serverPath=require.resolve('../server.js'),server=fs.readFileSync(serverPath,'utf8');
const excerpt=(first,last)=>server.slice(server.indexOf(first),server.indexOf(last,server.indexOf(first)));
test('Dope and old explicit source grants cannot activate retired providers',async()=>{
  const ctx=vm.createContext({require:createRequire(serverPath),dbConfigured:()=>true,
    getPool:()=>({execute:async sql=>sql.startsWith('SELECT id FROM users')?[[{id:42}]]:[[{provider:'wxksai',enabled:2},{provider:'higgsfield',enabled:2},{provider:'api888',enabled:0}]]}),
    httpError:(statusCode,message)=>Object.assign(Error(message),{statusCode}),visibleProviderAccess});
  vm.runInContext(excerpt('const CUSTOMER_PROVIDER_KEYS=', '// Voice Studio used')+
    excerpt('async function getUserProviderAccess(', '// Video, image and upscaler models a customer can use'),ctx);
  assert.equal(ctx.defaultCustomerProviderAccess().wxksai,undefined);
  const access=await ctx.getUserProviderAccess(42);
  assert.equal(access.wxksai,undefined);assert.equal(access.higgsfield,undefined);assert.equal(access.api888,false);
  assert.equal(customerProviderAccess(access).dope,false);
  await assert.rejects(ctx.setUserProviderAccess(42,{wxksai:true}),{statusCode:400});
  assert.equal(visibleProviderAccess({wxksai:2},{wxksai:true}).wxksai,false);
});
test('retired Dope and Higgsfield grants are no longer reset on boot',()=>{
  assert.doesNotMatch(server,/await enable(?:Dope|Higgsfield)ForCustomersOnce\(\)\.catch\(/);
});
