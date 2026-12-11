import React,{useEffect,useRef,useState} from 'react';
import {useAuth} from '@calendar/contexts/AuthContext.jsx';
import {auth} from '@calendar/firebase/firebase.js';
import AdminBackButton from '@calendar/components/AdminBackButton.jsx';
import './membership.css';
import MembershipApplications from './MembershipApplications.jsx';
import MembershipClaims from './MembershipClaims.jsx';
async function api(path,body,signal){
 const user=auth.currentUser;if(!user)throw Error('Sign in again.');
 const response=await fetch('/api/membership'+path,{method:body?'POST':'GET',cache:'no-store',signal,headers:{Authorization:'Bearer '+await user.getIdToken(),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json();if(!response.ok)throw Error(data.error||'Membership request failed.');return data;
}
const blank=()=>({firstName:'',lastName:'',preferredName:'',email:'',mobile:'',suburb:''});
export default function MembershipAdmin(){
 const session=useAuth(),community=session.isAdmin&&session.canAccess('membership-community'),register=session.isAdmin&&session.canAccess('membership-admin'),approval=session.isAdmin&&session.canAccess('membership-approval');
 const [tab,setTab]=useState(community?'community':register?'register':'applications'),[items,setItems]=useState([]),[next,setNext]=useState(null),[q,setQ]=useState(''),[search,setSearch]=useState(''),[profile,setProfile]=useState(blank),[preview,setPreview]=useState(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 const generation=useRef(0),request=useRef(null),writeId=useRef(null);
 useEffect(()=>{window.mwaPageReady?.();generation.current++;request.current?.abort();setItems([]);setNext(null);setPreview(null);setProfile(blank());setError('');setNotice('');setBusy(false);return()=>{generation.current++;request.current?.abort();};},[session.user?.uid,community,register]);
 useEffect(()=>{
  if(tab==='community'&&!community||tab==='register'&&!register||!['community','register'].includes(tab))return;
  const control=new AbortController(),epoch=++generation.current;request.current?.abort();request.current=control;setBusy(true);setError('');setItems([]);setNext(null);
  api(tab==='community'?'/people?q='+encodeURIComponent(search):'/memberships',null,control.signal).then(data=>{if(epoch===generation.current){setItems(data.items);setNext(data.next);}}).catch(e=>{if(epoch===generation.current&&e.name!=='AbortError')setError(e.message);}).finally(()=>{if(epoch===generation.current)setBusy(false);});
  return()=>control.abort();
 },[tab,search,reload,session.user?.uid,community,register]);
 async function action(fn){const epoch=generation.current;setBusy(true);setError('');setNotice('');try{await fn(epoch);}catch(e){if(epoch===generation.current)setError(e.message);}finally{if(epoch===generation.current)setBusy(false);}}
 async function more(){await action(async epoch=>{const path=tab==='community'?'/people?q='+encodeURIComponent(search)+'&after=':'/memberships?after=';const data=await api(path+encodeURIComponent(next));if(epoch===generation.current){setItems(old=>[...old,...data.items]);setNext(data.next);}});}
 async function create(event){event.preventDefault();await action(async epoch=>{
  const fingerprint=JSON.stringify(profile);if(writeId.current?.fingerprint!==fingerprint)writeId.current={fingerprint,id:crypto.randomUUID()};
  await api('/people',{profile,requestId:writeId.current.id});if(epoch===generation.current){setProfile(blank());writeId.current=null;setNotice('Community person saved. Contacts remain unverified.');setReload(n=>n+1);}
 });}
 async function upload(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;setPreview(null);await action(async epoch=>{
  if(file.size>2*1024*1024)throw Error('Choose a workbook smaller than 2 MB.');
  const {default:ExcelJS}=await import('exceljs'),workbook=new ExcelJS.Workbook();await workbook.xlsx.load(await file.arrayBuffer());
  const sheet=workbook.getWorksheet('Membership Import');if(!sheet)throw Error('Choose the versioned Membership Import worksheet.');
  const headers=['personId','membershipNumber','firstName','lastName','preferredName','email','mobile','suburb','migrationReference'];
  if(sheet.rowCount>501)throw Error('Preview up to 500 rows at a time.');
  if(headers.some((header,index)=>sheet.getRow(1).getCell(index+1).value!==header)||sheet.columnCount>headers.length)throw Error('Use the foundation template headers. Additional migration fields will be supported in the full import workflow.');
  const rows=[];for(let i=2;i<=sheet.rowCount;i++){
   const row={};for(let j=0;j<headers.length;j++){const value=sheet.getRow(i).getCell(j+1).value;if(value!=null&&typeof value!=='string')throw Error(`Row ${i}: all fields must be text. Preserve membership numbers and phones exactly; formulas are not accepted.`);row[headers[j]]=value||'';}
   if(Object.values(row).some(Boolean))rows.push(row);
  }
  const data=await api('/migration-preview',{rows});if(epoch===generation.current)setPreview(data);
 });}
 async function template(){await action(async()=>{
  const {default:ExcelJS}=await import('exceljs'),book=new ExcelJS.Workbook();
  const instructions=book.addWorksheet('Instructions');instructions.addRows([['Foundation preview schema','membership-preview-v1'],['Scope','Identity matching only; no import is committed.'],['Required','firstName, lastName. All values must be text.'],['Identifiers','Preserve leading zeros. Contacts are not verified by import.'],['Limits','500 rows, 2 MB workbook. Never put real PII in a public demo.']]);instructions.columns=[{width:24},{width:95}];
  const sheet=book.addWorksheet('Membership Import');sheet.addRow(['personId','membershipNumber','firstName','lastName','preferredName','email','mobile','suburb','migrationReference']);sheet.columns.forEach(column=>{column.width=24;column.numFmt='@';});sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];
  const bytes=await book.xlsx.writeBuffer(),url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})),link=document.createElement('a');link.href=url;link.download='MWA-membership-identity-preview-v1.xlsx';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });}
 const allowed=community||register||approval;
 return <section className="membership-admin admin-console"><AdminBackButton/><div className="eyebrow">MWA · ADMINISTRATION</div><h1>Membership Management</h1>
 {!allowed?<p>You do not have assigned membership access.</p>:<>
 <p>Maintain community identities, review applications and manage membership records.</p>
 <nav aria-label="Membership sections">{[[community,'community','Community Database'],[register,'register','Membership Register'],[community&&register,'migration','Migration preview'],[register||approval,'applications','Applications & referrals'],[community,'claims','Identity assistance']].filter(([show])=>show).map(([,id,label])=><button type="button" key={id} aria-current={tab===id?'page':undefined} onClick={()=>{generation.current++;request.current?.abort();setBusy(false);setTab(id);setPreview(null);setError('');setNotice('');}}>{label}</button>)}</nav>
 {tab==='claims'&&community&&<MembershipClaims request={api}/>}
 {tab==='applications'&&(register||approval)&&<MembershipApplications request={api} session={session}/>}
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}{busy&&<p role="status">Working…</p>}
 {tab==='community'&&community&&<><h2>Community Database</h2><form className="membership-actions" onSubmit={event=>{event.preventDefault();setSearch(q);setReload(n=>n+1);}}><label>Search name, exact email or mobile<input value={q} onChange={e=>setQ(e.target.value)} maxLength={160}/></label><button disabled={busy}>Search</button><button type="button" disabled={busy} onClick={()=>{setQ('');setSearch('');setReload(n=>n+1);}}>Clear</button></form>
 <p>Contacts shown here are not proof of account ownership.</p><div className="membership-table"><table><caption>Community people</caption><thead><tr><th>Name</th><th>Email</th><th>Mobile</th><th>Suburb</th><th>Person ID</th></tr></thead><tbody>{items.map(p=><tr key={p.personId}><td>{p.profile?.firstName} {p.profile?.lastName}{p.mergedInto?' (merged)':''}</td><td>{p.profile?.email||'—'}</td><td>{p.profile?.mobile||'—'}</td><td>{p.profile?.suburb||'—'}</td><td>{p.personId}</td></tr>)}</tbody></table></div>
 {!busy&&!items.length&&<p>No community people found.</p>}
 <details><summary>Add a community person</summary><p>Use this for an identified individual. Shared contacts require review; membership is managed separately.</p><form onSubmit={create}><div className="membership-fields">{Object.keys(blank()).map(key=><label key={key}>{({firstName:'First name',lastName:'Last name',preferredName:'Preferred name',email:'Email',mobile:'Mobile',suburb:'Suburb'})[key]}<input required={['firstName','lastName'].includes(key)} type={key==='email'?'email':'text'} value={profile[key]} maxLength={key==='email'?254:key==='mobile'?40:key==='suburb'?100:160} onChange={e=>setProfile(old=>({...old,[key]:e.target.value}))}/></label>)}</div><div className="membership-actions"><button disabled={busy}>Save person</button><button type="button" disabled={busy} onClick={()=>setProfile(blank())}>Clear</button></div></form></details></>}
 {tab==='register'&&register&&<><h2>Membership Register</h2><p>Membership status and financial eligibility are separate. No imported payment status is treated as verified.</p><div className="membership-table"><table><caption>Membership records</caption><thead><tr><th>Membership number</th><th>Name</th><th>Recorded status</th><th>Membership ID</th></tr></thead><tbody>{items.map(m=><tr key={m.membershipId}><td>{m.membershipNumber}</td><td>{m.firstName} {m.lastName}</td><td>{m.status}</td><td>{m.membershipId}</td></tr>)}</tbody></table></div>{!busy&&!items.length&&<p>No membership records yet. Production migration has not been performed.</p>}</>}
 {next&&['community','register'].includes(tab)&&<button type="button" disabled={busy} onClick={more}>Load more</button>}
 {tab==='migration'&&community&&register&&<><h2>Migration preview</h2><p>This foundation preview checks identity matches only. It cannot commit an import, merge people or establish financial membership.</p><div className="membership-actions"><button type="button" disabled={busy} onClick={template}>Download preview template</button><label>Preview workbook<input type="file" accept=".xlsx" disabled={busy} onChange={upload}/></label></div>
 {preview&&<><p role="status">{preview.notice}</p><p>Compared with {preview.scope.people} community people and {preview.scope.memberships} membership records.</p><ul>{Object.entries(preview.counts).map(([label,count])=><li key={label}>{label.replaceAll('-',' ')}: {count}</li>)}</ul><div className="membership-table"><table><caption>Identity reconciliation preview</caption><thead><tr><th>Data row</th><th>Result</th><th>Candidate person IDs</th><th>Issues</th><th>Proposed differences</th></tr></thead><tbody>{preview.items.map(row=><tr key={row.row}><td>{row.row}</td><td>{row.status}</td><td>{row.candidates.map(c=>c.personId).join(', ')||'—'}</td><td>{[...row.issues,...row.candidates.flatMap(c=>c.conflicts)].join(', ')||'—'}</td><td>{row.differences.map(d=>`${d.field}: ${d.existing||'blank'} → ${d.proposed}`).join('; ')||'—'}</td></tr>)}</tbody></table></div></>}
 </>}
 </>}
 </section>;
}
