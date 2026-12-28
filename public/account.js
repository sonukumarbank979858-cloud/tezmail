// TezMail — account pages: /account (profile), /claim, /addresses (list), /address?a=… (one address, all options)
const $=id=>document.getElementById(id);
const PAGE=document.body.dataset.page;
const setTheme=l=>{document.body.classList.toggle("light",l);$("theme").textContent=l?"🌙":"☀️"};
setTheme(localStorage.light==="1");$("theme").onclick=()=>{const l=!document.body.classList.contains("light");localStorage.light=l?"1":"0";setTheme(l)};
firebase.initializeApp(window.TEZMAIL_CONFIG.firebase);
const auth=firebase.auth();let me=null,info=null,free=[],sitesHtml="",showQr=false;
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const toast=m=>{const e=$("toast");e.textContent=m;e.classList.add("on");setTimeout(()=>e.classList.remove("on"),1800)};
const fmtDate=t=>new Date(t*1000).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"});
const ago=t=>{if(!t)return "no mail yet";const s=Math.floor(Date.now()/1000-t);if(s<60)return "just now";if(s<3600)return Math.floor(s/60)+" min ago";if(s<86400)return Math.floor(s/3600)+" h ago";return fmtDate(t)};
const ERR={taken:"This name is already taken. Try another.",bad_name:"Use 3–30 characters: letters, numbers, . _ - (start with a letter or number).",login_required:"Please sign in again.",too_many:"Too many changes today. Try again tomorrow.",not_premium:"Premium isn't active. Renew to do this.",not_found:"Address not found.",network:"No internet connection.",server:"Something went wrong. Please try again."};
async function call(path,opt={},again){const u=auth.currentUser;const h={"content-type":"application/json"};if(u)h.authorization="Bearer "+await u.getIdToken(!!again);
  try{const r=await fetch(path,{...opt,headers:h});const j=await r.json().catch(()=>({error:"server"}));if(j.error==="login_required"&&u&&!again)return call(path,opt,true);return j}catch(e){return {error:"network"}}}
const post=(p,b)=>call(p,{method:"POST",body:JSON.stringify(b)});
const freeApi=async(p,opt={})=>{try{const r=await fetch(p,{...opt,headers:{"content-type":"application/json","x-token":localStorage.tz_token||""}});return r.json()}catch(e){return {error:"network"}}};
const view=v=>{["login","loading","acc"].forEach(i=>$(i).classList.toggle("hide",i!==v))};

function saveLocal(){
  const fu=auth.currentUser;
  localStorage.tz_user=JSON.stringify({email:me.email,name:fu&&fu.displayName||"",photo:fu&&fu.photoURL||"",premium:!!me.active});
  if(me.active){const L=me.addresses||[];localStorage.tz_paddrs=L.join(",");localStorage.tz_paddr=L[0]||"";localStorage.tz_ptoken=me.token||""}
  else ["tz_paddrs","tz_paddr","tz_ptoken"].forEach(k=>localStorage.removeItem(k));
}
async function load(){
  me=await call("/api/p/me");
  if(me.error){view("login");return}
  saveLocal();if(window.tzAvatar)tzAvatar();
  if(PAGE==="addresses"||PAGE==="address"){const r=await freeApi("/api/addresses");free=(r.addresses||[]).filter(a=>!(me.addresses||[]).includes(a.address))}
  ({account:pAccount,claim:pClaim,addresses:pList,address:pDetail}[PAGE])();
  view("acc");
}

// ---- /account : profile only ----
function pAccount(){
  const fu=auth.currentUser||{};
  $("pic").innerHTML=fu.photoURL?`<img src="${esc(fu.photoURL)}" referrerpolicy="no-referrer" alt="">`:`<div class="ph">${esc((fu.displayName||me.email)[0].toUpperCase())}</div>`;
  $("nm").textContent=fu.displayName||me.email.split("@")[0];$("em").textContent=me.email;
  const pc=$("pchip");
  if(me.active){pc.className="chip c-gold";pc.textContent=me.lifetime?"⭐ Premium · Lifetime":"⭐ Premium"}else{pc.className="chip c-red";pc.textContent=me.premium_until?"Premium expired":"Free account"}
  $("until").textContent=me.lifetime?"Your Premium never expires.":me.active?`Premium active until ${fmtDate(me.premium_until)}.`:me.premium_until?`Premium ended on ${fmtDate(me.premium_until)}. Your addresses stay reserved; mail resumes when you renew.`:"Get Premium to claim your own address.";
  $("renew").classList.toggle("hide",!!me.lifetime);
  if(!me.active){$("renewtxt").textContent=me.premium_until?"Renew Premium (₹49 / 30 days)":"Upgrade to Premium (₹49 / 30 days)";$("claimtxt").textContent="Claim your own address (Premium)"}
  if(window.tzAvatar)tzAvatar();
  const D=me.details||[];$("s1").textContent=D.length;$("s2").textContent=D.reduce((a,b)=>a+(b.msgs||0),0);$("s3").textContent=D.reduce((a,b)=>a+(b.unread||0),0);
  $("out").onclick=async e=>{e.preventDefault();["tz_user","tz_paddrs","tz_paddr","tz_ptoken"].forEach(k=>localStorage.removeItem(k));await auth.signOut();location.href="/"};
}

// ---- /claim ----
async function pClaim(){
  if(!info)info=await call("/api/p/info");
  $("cdom").innerHTML=(info.domains||[]).map(d=>`<option>${esc(d)}</option>`).join("");
  $("claimbtn").disabled=!me.active;
  if(!me.active)$("claimnote").innerHTML=`Premium isn't active. <a href="/premium.html">Get Premium</a> to claim your own address.`;
  let chk;$("cname").oninput=()=>{clearTimeout(chk);const n=$("cname").value.trim().toLowerCase();$("avail").textContent="";if(n.length<3)return;
    chk=setTimeout(async()=>{const r=await call("/api/p/check?name="+encodeURIComponent(n)+"&domain="+encodeURIComponent($("cdom").value));if($("cname").value.trim().toLowerCase()!==n)return;
    $("avail").innerHTML=r.error==="bad_name"?`<span class="err">✗ ${ERR.bad_name}</span>`:!r.address?`<span class="err">${ERR[r.error]||ERR.server}</span>`:r.free?`<span class="ok">✓ ${esc(r.address)} is available</span>`:`<span class="err">✗ ${esc(r.address)} is already taken</span>`},400)};
  $("cdom").onchange=()=>$("cname").oninput();
  $("claimbtn").onclick=async()=>{const n=$("cname").value.trim().toLowerCase();if(!n)return;$("cerr").textContent="";$("claimbtn").disabled=true;
    const r=await post("/api/p/claim",{name:n,domain:$("cdom").value});
    if(r.error){$("claimbtn").disabled=false;$("cerr").textContent=ERR[r.error]||ERR.server;return}
    const lb=$("clabel").value.trim();if(lb)await post("/api/p/update",{address:r.address,label:lb});
    toast("✓ "+r.address+" is yours");setTimeout(()=>location.href="/address?a="+encodeURIComponent(r.address),700)};
}

// ---- /addresses : one line each ----
function pList(){
  const draw=()=>{const q=$("q").value.trim().toLowerCase();
    const P=(me.details||[]).filter(d=>!q||d.address.includes(q)||(d.label||"").toLowerCase().includes(q));
    const F=free.filter(d=>!q||d.address.includes(q));
    const row=(a,sub,badge)=>`<a class="menu-row" href="/address?a=${encodeURIComponent(a)}"><div style="min-width:0;flex:1"><div class="ad1">${esc(a)}</div>${sub?`<div class="lb">${sub}</div>`:""}</div>${badge||""}<span class="arr">›</span></a>`;
    $("plist").innerHTML=P.length?P.map(d=>row(d.address,d.label?"🏷 "+esc(d.label):"",(d.unread?`<span class="chip c-gold">${d.unread} new</span>`:"")+(d.paused?'<span class="chip c-mut">⏸</span>':""))).join(""):`<p class="mut small">${(me.details||[]).length?"No match.":"No Premium address yet."}</p>`;
    $("flist").innerHTML=F.length?F.map(d=>row(d.address,"Created "+fmtDate(d.created_at),"")).join(""):`<p class="mut small">${free.length?"No match.":"No free address on this device."}</p>`;};
  $("q").oninput=draw;draw();
}

// ---- /address?a=… : all options for one address ----
function pDetail(){
  const a=(new URLSearchParams(location.search).get("a")||"").toLowerCase();
  const d=(me.details||[]).find(x=>x.address===a), f=free.find(x=>x.address===a);
  if(!d&&!f){$("detail").innerHTML=`<p class="mut">This address isn't in your account.</p><a href="/addresses"><button class="pri">Back to my addresses</button></a>`;return}
  $("atitle").textContent=d?"⭐ Premium address":"✉️ Free address";
  const A=esc(a);
  const btn=(k,ic,t,cls="")=>`<button class="${cls}" data-act="${k}"><span>${ic}</span>${t}</button>`;
  const qr=showQr?`<div class="qrbox"><img width="170" height="170" alt="QR" src="https://api.qrserver.com/v1/create-qr-code/?size=170x170&data=${encodeURIComponent(a)}"></div>`:"";
  if(d){
    $("detail").innerHTML=`${d.label?`<div class="lb">🏷 ${esc(d.label)}</div>`:""}<div class="big">${A}</div>
      <div class="meta">📨 ${d.msgs||0} emails${d.unread?` · <b>${d.unread} unread</b>`:""} · last: ${ago(d.last_at)} · 🌐 ${d.sites||0} sites · created ${fmtDate(d.created_at)} · ${d.paused?"⏸ Paused":me.active?"● Active":"Inactive"}</div>
      <div class="btns">${btn("open","📥","Open inbox","open")}${btn("copy","📋","Copy")}${btn("edit","✏️","Edit name")}${btn("label","🏷","Label")}
      ${btn("pause",d.paused?"▶️":"⏸",d.paused?"Resume":"Pause")}${btn("qr","▦","QR")}${btn("sites","🌐","Sites")}${btn("clear","🧹","Clear inbox")}
      <button class="danger" data-act="del" style="grid-column:span 4;flex-direction:row;justify-content:center;gap:6px"><span>🗑</span>Delete address</button></div>${qr}${sitesHtml?`<div class="sites">${sitesHtml}</div>`:""}`;
  }else{
    $("detail").innerHTML=`<div class="big">${A}</div><div class="meta">Free address on this device · created ${fmtDate(f.created_at)} · mail kept 7 days</div>
      <div class="btns">${btn("open","📥","Open inbox","open")}${btn("copy","📋","Copy")}${btn("qr","▦","QR")}<button class="danger" data-act="fdel"><span>🗑</span>Delete</button></div>${qr}
      <p class="mut small" style="margin-top:12px">Want to choose the name yourself? <a href="/claim">Claim a Premium address</a>.</p>`;
  }
  $("detail").querySelectorAll("[data-act]").forEach(b=>b.onclick=()=>act(b.dataset.act,a,d));
}
function dialog(title,body,yes,onYes){$("dt").textContent=title;$("db").innerHTML=body;$("derr").textContent="";$("dyes").textContent=yes;$("dyes").className=yes==="Delete"?"gold":"pri";$("dyes").style.width="auto";
  $("dyes").onclick=async()=>{$("dyes").disabled=true;const e=await onYes();$("dyes").disabled=false;if(e)$("derr").textContent=e;else $("dlg").close()};$("dno").onclick=()=>$("dlg").close();$("dlg").showModal()}
async function act(k,a,d){
  if(k==="open"){localStorage.tz_cur=a;location.href="/";return}
  if(k==="copy"){try{await navigator.clipboard.writeText(a)}catch(e){}toast("Copied "+a);return}
  if(k==="qr"){showQr=!showQr;pDetail();return}
  if(k==="sites"){if(sitesHtml){sitesHtml="";pDetail();return}const r=await call("/api/p/sites?address="+encodeURIComponent(a));const S=r.sites||[];
    sitesHtml=S.length?"<div class='mut'><b>Websites that sent mail here</b></div>"+S.map(s=>`<div><span>${esc(s.site)}</span><span class="mut">${s.count}× · ${ago(s.last_at)}</span></div>`).join(""):"<span class='mut'>No website has sent mail here yet.</span>";pDetail();return}
  if(k==="edit"){if(!info)info=await call("/api/p/info");const [n,dm]=a.split("@");
    dialog("Edit address name",`<p class="mut small">Your emails move to the new name. The old name <b>${esc(a)}</b> stops working and can never be used again. Update it on websites where you used it.</p><div class="row nowrap"><input id="en" value="${esc(n)}" maxlength="30" style="flex:1;min-width:0" autocapitalize="off"><span>@</span><select id="ed">${(info.domains||[dm]).map(x=>`<option ${x===dm?"selected":""}>${esc(x)}</option>`).join("")}</select></div>`,"Save",
      async()=>{if(!me.active)return ERR.not_premium;const r=await post("/api/p/rename",{address:a,name:$("en").value.trim().toLowerCase(),domain:$("ed").value});if(r.error)return ERR[r.error]||ERR.server;
        if(localStorage.tz_cur===a)localStorage.tz_cur=r.address;location.replace("/address?a="+encodeURIComponent(r.address))});return}
  if(k==="label"){dialog("Label",`<p class="mut small">A private note so you remember what this address is for.</p><input id="el" value="${esc(d.label||"")}" maxlength="40" placeholder="e.g. Shopping, Jobs, Games" style="width:100%">`,"Save",
      async()=>{const r=await post("/api/p/update",{address:a,label:$("el").value});if(r.error)return ERR[r.error]||ERR.server;toast("Label saved");await load()});return}
  if(k==="pause"){const r=await post("/api/p/update",{address:a,paused:!d.paused});if(r.error){toast(ERR[r.error]||ERR.server);return}toast(d.paused?"Receiving resumed":"Paused: new mail will be rejected");await load();return}
  if(k==="clear"){dialog("Clear inbox?",`<p>All emails in <b>${esc(a)}</b> will be deleted. The address stays yours.</p>`,"Clear",
      async()=>{const r=await post("/api/p/clear",{address:a});if(r.error)return ERR[r.error]||ERR.server;toast("Inbox cleared");await load()});return}
  if(k==="del"||k==="fdel"){dialog("Delete this address?",`<p><b>${esc(a)}</b> and all its emails will be deleted forever. Nobody, not even you, can use this name again.</p><p class="mut small">Type <b>DELETE</b> to confirm:</p><input id="ec" style="width:100%" autocapitalize="characters">`,"Delete",
      async()=>{if($("ec").value.trim().toUpperCase()!=="DELETE")return "Type DELETE to confirm.";
        const r=k==="del"?await post("/api/p/remove",{address:a}):await freeApi("/api/delete?address="+encodeURIComponent(a),{method:"POST"});
        if(r.error)return ERR[r.error]||ERR.server;if(localStorage.tz_cur===a)localStorage.tz_cur="";toast("Address deleted");setTimeout(()=>location.replace("/addresses"),600)});return}
}
$("gbtn").onclick=async()=>{try{await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider())}catch(e){$("lerr").textContent=e.message}};
auth.onAuthStateChanged(u=>{if(!u){localStorage.removeItem("tz_user");view("login");return}load()});
