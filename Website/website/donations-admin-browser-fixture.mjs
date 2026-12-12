// Local UI fixture only; never included in production entry points. No Firebase/Stripe calls.
import { build } from 'esbuild';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const bundle = await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import Admin from './website/DonationsAdmin.jsx';let item={id:'12345678-1234-1234-1234-123456789abc',reference:'MWA-TEST-REFERENCE',createdAt:Date.now(),name:'Example Donor',notes:'Please allocate this donation as discussed with the MWA team. '.repeat(35),email:'donor@example.invalid',mobile:'+61412345678',fund:'General Donation',amount:10000,status:'paid',recurring:{amount:2000,frequency:'monthly',firstDate:'2026-12-01'},recurringStatus:'scheduled',canCancel:true};window.fetch=async(url,options={})=>{if(url.includes('admin-cancel')){if(JSON.parse(options.body).confirm!==true)throw Error('Confirmation required');item={...item,canCancel:false,recurringStatus:'canceled'};return {ok:true,json:async()=>({cancelled:true})};}const term=new URL(url,location.origin).searchParams.get('search');return {ok:true,json:async()=>({items:term&&term!=='donor@example.invalid'?[]:[item,{...item,id:'fixture-two',reference:'MWA-TEST-TWO'},{...item,id:'fixture-three',reference:'MWA-TEST-THREE'}],next:null})};};createRoot(document.getElementById('root')).render(<Admin/>);`,
    resolveDir: process.cwd(),
    loader: 'jsx'
  },
  bundle: true,
  write: false,
  format: 'iife',
  loader: { '.png': 'dataurl' },
  plugins: [
    {
      name: 'mock-session',
      setup(b) {
        b.onResolve({ filter: /^@calendar\/(contexts|firebase)\// }, (a) => ({
          path: a.path,
          namespace: 'fixture'
        }));
        b.onResolve({ filter: /^@calendar\// }, (a) => ({
          path: path.resolve('../Centralised Calendar/src', a.path.replace('@calendar/', ''))
        }));
        b.onResolve({ filter: /^@mwa\/appearance$/ }, () => ({
          path: path.resolve('shared/appearance.js')
        }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, (a) => ({
          contents: a.path.includes('AuthContext')
            ? `export const useAuth=()=>({isAdmin:true,loading:false,canAccess:()=>true,user:{uid:'fixture'}});`
            : `export const auth={currentUser:{uid:'fixture',getIdToken:async()=>'fixture-only'}};`,
          loader: 'js'
        }));
      }
    }
  ]
});
http
  .createServer((req, res) => {
    if (req.url === '/bundle.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(bundle.outputFiles[0].text);
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.end(
        '<!doctype html><style>:root{--ink:#19392e;--muted:#53645a;--surface:white;--paper:#f6f8f5;--line:#cad6cf;--soft:#eaf1eb;--accent:#176446}body{font:16px Arial;background:var(--paper);color:var(--ink)}button{cursor:pointer;padding:12px}dialog{max-width:540px;border-radius:16px;border:1px solid #ccc}dialog::backdrop{background:#0006}' +
          fs.readFileSync('website/website-polish.css', 'utf8') +
          '</style><div id="root"></div><script src="/bundle.js"></script>'
      );
    }
  })
  .listen(5178, '127.0.0.1', () => console.log('Donation admin fixture http://127.0.0.1:5178'));
