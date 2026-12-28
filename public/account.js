// TezMail — My Account page (Google sign-in; manage Premium addresses)
const $=id=>document.getElementById(id);
const setTheme=l=>{document.body.classList.toggle("light",l);$("theme").textContent=l?"🌙":"☀️"};
setTheme(localStorage.light==="1");$("theme").onclick=()=>{const l=!document.body.classList.contains("light");localStorage.light=l?"1":"0";setTheme(l)};
firebase.initializeApp(window.TEZMAIL_CONFIG.firebase);
const auth=firebase.auth();let me=null,info=null,openSites={},openQr={},sel=null;
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const toast=m=>{const e=$("toast");e.textContent=m;e.classList.add("on");setTimeout(()=>e.classList.remove("on"),1800)};
const fmtDate=t=>new Date(t*1000).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"});
const ago=t=>{if(!t)return "no mail yet";const s=Math.floor(Date.now()/1000-t);if(s<60)return "just now";if(s<3600)return Math.floor(s/60)+" min ago";if(s<86400)return Math.floor(s/3600)+" h ago";return fmtDate(t)};
const ERR={taken:"This name is already taken. Try another.",bad_name:"Use 3–30 characters: letters, numbers, . _ - (start with a letter or number).",login_required:"Please sign in again.",too_many:"Too many changes today. Try again tomorrow.",not_premium:"Premium isn't active. Renew to do this.",not_found:"Address not found.",network:"No internet connection.",server:"Something went wrong. Please try again."};
async function call(path,opt={},again){const u=auth.currentUser;const h={"content-type":"application/json"};if(u)h.authorization="Bearer "+await u.getIdToken(!!again);
  try{const r=await fetch(path,{...opt,headers:h});const j=await r.json().catch(()=>({error:"server"}));if(j.error==="login_required"&&u&&!again)return call(path,opt,true);return j}catch(e){return {error:"network"}}}
const post=(p,b)=>call(p,{method:"POST",body:JSON.stringify(b)});
const view=v=>{["login","loading","acc"].forEach(i=>$(i).classList.toggle("hide",i!==v))};

function saveLocal(){
  const fu=auth.currentUser;
  localStorage.tz_user=JSON.stringify({email:me.email,name:fu&&fu.displayName||"",photo:fu&&fu.photoURL||"",premium:!!me.active});
  if(me.active){const L=me.addresses||[];localStorage.tz_paddrs=L.join(",");localStorage.tz_paddr=L[0]||"";localStorage.tz_ptoken=me.token||"";
    if(localStorage.tz_cur&&localStorage.tz_cur.indexOf("@")>0&&!L.includes(localStorage.tz_cur)&&(localStorage.tz_paddrs_old||"").split(",").includes(localStorage.tz_cur))localStorage.tz_cur="";
    localStorage.tz_paddrs_old=L.join(",")}
  else{["tz_paddrs","tz_paddr","tz_ptoken"].forEach(k=>localStorage.removeItem(k))}
}
async function load(){
  me=await call("/api/p/me");
  if(me.error){view("login");return}
  saveLocal();
  const fu=auth.currentUser||{};
  $("pic").innerHTML=fu.photoURL?`<img src="${esc(fu.photoURL)}" referrerpolicy="no-referrer" alt="">`:`<div class="ph">${esc((fu.displayName||me.email)[0].toUpperCase())}</div>`;
  $("nm").textContent=fu.displayName||me.email.split("@")[0];$("em").textContent=me.email;
  const pc=$("pchip");
  if(me.active){pc.className="chip c-gold";pc.textContent=me.lifetime?"⭐ Premium · Lifetime":"⭐ Premium"}else{pc.className="chip c-red";pc.textContent=me.premium_until?"Premium expired":"Free account"}
  $("until").textContent=me.lifetime?"Your Premium never expires.":me.active?`Premium active until ${fmtDate(me.premium_until)}.`:me.premium_until?`Premium ended on ${fmtDate(me.premium_until)}. Your addresses stay reserved; mail resumes when you renew.`:"Get Premium to claim your own address.";
  $("renew").classList.toggle("hide",!!me.lifetime);
  const D=me.details||[];
  $("s1").textContent=D.length;$("s2").textContent=D.reduce((a,b)=>a+(b.msgs||0),0);$("s3").textContent=D.reduce((a,b)=>a+(b.unread||0),0);
  $("claimbtn").disabled=!me.active;$("claimnote").textContent=me.active?"Pick any free name. It's yours alone, and nobody else can ever take it.":"Premium isn't active. Renew Premium to claim new addresses.";
  render();view("acc");
  if(location.hash==="#claim"){setTimeout(()=>{$("claim").scrollIntoView({behavior:"smooth"});$("cname").focus()},200);history.replaceState(null,"","/account")}
}
function render(){
  const q=$("q").value.trim().toLowerCase();
  const D=(me.details||[]).filter(d=>!q||d.address.includes(q)||(d.label||"").toLowerCase().includes(q));
  if(!(me.details||[]).length){$("list").innerHTML=`<p class="mut">You haven't claimed any address yet.</p>`;return}
  if(!D.length){$("list").innerHTML=`<p class="mut">No address matches “${esc(q)}”.</p>`;return}
  if(!sel||!(me.details||[]).some(x=>x.address===sel))sel=null;
  $("list").innerHTML=D.map(d=>{const a=esc(d.address),on=d.address===sel;return `<div class="ac ${d.paused?"paused":""} ${on?"sel":""}">
    <div class="line" data-pick="${a}"><div style="min-width:0;flex:1"><div class="ad1">${a}</div>${d.label?`<div class="lb">🏷 ${esc(d.label)}</div>`:""}</div>${d.unread?`<span class="chip c-gold">${d.unread} new</span>`:""}${d.paused?'<span class="chip c-mut">⏸</span>':""}<span class="arr">${on?"▲":"▼"}</span></div>
    ${on?`<div class="meta" style="margin-top:8px">📨 ${d.msgs||0} emails${d.unread?` · <b>${d.unread} unread</b>`:""} · last: ${ago(d.last_at)} · 🌐 ${d.sites||0} sites · created ${fmtDate(d.created_at)} · ${d.paused?"⏸ Paused":me.active?"● Active":"Inactive"}</div>
    <div class="btns">
      <button class="open" data-act="open" data-a="${a}"><span>📥</span>Open</button>
      <button data-act="copy" data-a="${a}"><span>📋</span>Copy</button>
      <button data-act="edit" data-a="${a}"><span>✏️</span>Edit name</button>
      <button data-act="label" data-a="${a}"><span>🏷</span>Label</button>
      <button data-act="pause" data-a="${a}"><span>${d.paused?"▶️":"⏸"}</span>${d.paused?"Resume":"Pause"}</button>
      <button data-act="qr" data-a="${a}"><span>▦</span>QR</button>
      <button data-act="sites" data-a="${a}"><span>🌐</span>Sites</button>
      <button data-act="clear" data-a="${a}"><span>🧹</span>Clear inbox</button>
      <button class="danger" data-act="del" data-a="${a}" style="grid-column:span 4;flex-direction:row;justify-content:center;gap:6px"><span>🗑</span>Delete address</button>
    </div>
    ${openQr[d.address]?`<div class="qrbox"><img width="160" height="160" alt="QR" src="https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(d.address)}"></div>`:""}
    ${openSites[d.address]?`<div class="sites">${openSites[d.address]}</div>`:""}`:""}
  </div>`}).join("");
  $("list").querySelectorAll("[data-pick]").forEach(b=>b.onclick=()=>{sel=sel===b.dataset.pick?null:b.dataset.pick;render()});
  $("list").querySelectorAll("[data-act]").forEach(b=>b.onclick=()=>act(b.dataset.act,b.dataset.a));
}
function dialog(title,body,yes,onYes){$("dt").textContent=title;$("db").innerHTML=body;$("derr").textContent="";$("dyes").textContent=yes;$("dyes").className=yes==="Delete"?"gold":"pri";$("dyes").style.width="auto";
  $("dyes").onclick=async()=>{$("dyes").disabled=true;const e=await onYes();$("dyes").disabled=false;if(e)$("derr").textContent=e;else $("dlg").close()};$("dno").onclick=()=>$("dlg").close();$("dlg").showModal()}
async function act(k,a){
  const d=(me.details||[]).find(x=>x.address===a)||{};
  if(k==="open"){saveLocal();localStorage.tz_cur=a;location.href="/";return}
  if(k==="copy"){try{await navigator.clipboard.writeText(a)}catch(e){}toast("Copied "+a);return}
  if(k==="qr"){openQr[a]=!openQr[a];render();return}
  if(k==="sites"){if(openSites[a]){delete openSites[a];render();return}openSites[a]="<span class='mut'>Loading…</span>";render();
    const r=await call("/api/p/sites?address="+encodeURIComponent(a));const S=r.sites||[];
    openSites[a]=S.length?"<div class='mut'><b>Websites that sent mail here</b></div>"+S.map(s=>`<div><span>${esc(s.site)}</span><span class="mut">${s.count}× · ${ago(s.last_at)}</span></div>`).join(""):"<span class='mut'>No website has sent mail here yet.</span>";render();return}
  if(k==="edit"){const [n,dm]=a.split("@");
    dialog("Edit address name",`<p class="mut small">Your emails move to the new name. The old name <b>${esc(a)}</b> stops working and can never be used again by anyone. Update it on websites where you used it.</p><div class="row nowrap"><input id="en" value="${esc(n)}" maxlength="30" style="flex:1;min-width:0" autocapitalize="off"><span>@</span><select id="ed">${(info.domains||[dm]).map(x=>`<option ${x===dm?"selected":""}>${esc(x)}</option>`).join("")}</select></div>`,"Save",
      async()=>{if(!me.active)return ERR.not_premium;const nn=$("en").value.trim().toLowerCase();const r=await post("/api/p/rename",{address:a,name:nn,domain:$("ed").value});if(r.error)return ERR[r.error]||ERR.server;
        if(localStorage.tz_cur===a)localStorage.tz_cur=r.address;sel=r.address;toast("Renamed to "+r.address);await load()});return}
  if(k==="label"){dialog("Label",`<p class="mut small">A private note so you remember what this address is for.</p><input id="el" value="${esc(d.label||"")}" maxlength="40" placeholder="e.g. Shopping, Jobs, Games" style="width:100%">`,"Save",
      async()=>{const r=await post("/api/p/update",{address:a,label:$("el").value});if(r.error)return ERR[r.error]||ERR.server;toast("Label saved");await load()});return}
  if(k==="pause"){const r=await post("/api/p/update",{address:a,paused:!d.paused});if(r.error){toast(ERR[r.error]||ERR.server);return}toast(d.paused?"Receiving resumed":"Paused: new mail will be rejected");await load();return}
  if(k==="clear"){dialog("Clear inbox?",`<p>All emails in <b>${esc(a)}</b> will be deleted. The address stays yours.</p>`,"Clear",
      async()=>{const r=await post("/api/p/clear",{address:a});if(r.error)return ERR[r.error]||ERR.server;toast("Inbox cleared");await load()});return}
  if(k==="del"){dialog("Delete this address?",`<p><b>${esc(a)}</b> and all its emails will be deleted forever. Nobody, not even you, can use this name again.</p><p class="mut small">Type <b>DELETE</b> to confirm:</p><input id="ec" style="width:100%" autocapitalize="characters">`,"Delete",
      async()=>{if($("ec").value.trim().toUpperCase()!=="DELETE")return "Type DELETE to confirm.";const r=await post("/api/p/remove",{address:a});if(r.error)return ERR[r.error]||ERR.server;
        if(localStorage.tz_cur===a)localStorage.tz_cur="";toast("Address deleted");await load()});return}
}
$("q").oninput=render;
let chk;$("cname").oninput=()=>{clearTimeout(chk);const n=$("cname").value.trim().toLowerCase();$("avail").textContent="";if(n.length<3)return;
  chk=setTimeout(async()=>{const r=await call("/api/p/check?name="+encodeURIComponent(n)+"&domain="+encodeURIComponent($("cdom").value));if($("cname").value.trim().toLowerCase()!==n)return;
  $("avail").innerHTML=r.error==="bad_name"?`<span class="err">✗ ${ERR.bad_name}</span>`:!r.address?`<span class="err">${ERR[r.error]||ERR.server}</span>`:r.free?`<span class="ok">✓ ${esc(r.address)} is available</span>`:`<span class="err">✗ ${esc(r.address)} is already taken</span>`},400)};
$("cdom").onchange=()=>$("cname").oninput();
$("claimbtn").onclick=async()=>{const n=$("cname").value.trim().toLowerCase();if(!n)return;$("cerr").textContent="";$("claimbtn").disabled=true;
  const r=await post("/api/p/claim",{name:n,domain:$("cdom").value});
  if(r.error){$("claimbtn").disabled=false;$("cerr").textContent=ERR[r.error]||ERR.server;return}
  const lb=$("clabel").value.trim();if(lb)await post("/api/p/update",{address:r.address,label:lb});
  $("cname").value="";$("clabel").value="";$("avail").textContent="";toast("✓ "+r.address+" is yours");await load()};
$("gbtn").onclick=async()=>{try{await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider())}catch(e){$("lerr").textContent=e.message}};
$("out").onclick=async()=>{["tz_user","tz_paddrs","tz_paddr","tz_ptoken","tz_paddrs_old"].forEach(k=>localStorage.removeItem(k));await auth.signOut();location.href="/"};
(async()=>{info=await call("/api/p/info");$("cdom").innerHTML=(info.domains||[]).map(d=>`<option>${esc(d)}</option>`).join("")})();
auth.onAuthStateChanged(u=>{if(!u){localStorage.removeItem("tz_user");view("login");return}load()});
