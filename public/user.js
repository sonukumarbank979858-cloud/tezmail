// Shows the signed-in Google profile photo in the header (slot #acct). Set by /premium and /account after Google sign-in.
window.tzAvatar=function(){
  var u=null;try{u=JSON.parse(localStorage.tz_user||"null")}catch(e){}
  var slot=document.getElementById("acct");if(!slot)return;
  if(!u||!u.email){if(!slot.dataset.guest){slot.dataset.guest=1;var g=document.createElement("a");g.href="/account";g.className="loginb";g.setAttribute("aria-label","Sign in");g.innerHTML="👤";slot.appendChild(g);
    var s2=document.createElement("style");s2.textContent=".loginb{display:inline-grid;place-items:center;width:40px;height:40px;border-radius:50%;border:1px solid var(--bd,#2b3042);background:var(--card,#1c2030);text-decoration:none;font-size:19px;margin-left:6px}#acct{display:inline-flex;align-items:center}";document.head.appendChild(s2)}return}
  if(document.getElementById("tzav"))return;
  var st=document.createElement("style");
  st.textContent=".avatar{position:relative;display:inline-flex;width:40px;height:40px;border-radius:50%;overflow:visible;text-decoration:none;flex:none}.avatar img,.avatar span{width:40px;height:40px;border-radius:50%;object-fit:cover;border:2px solid #f5b301;display:grid;place-items:center;background:linear-gradient(135deg,#7c5cff,#18c79a);color:#fff;font-weight:800;font-size:18px}.avatar i{position:absolute;right:-4px;bottom:-4px;font-style:normal;background:#ffd23f;color:#1a1300;border-radius:50%;width:18px;height:18px;font-size:11px;display:grid;place-items:center;border:2px solid var(--bg,#12141c)}.avatar.free img,.avatar.free span{border-color:var(--bd,#2b3042)}";
  document.head.appendChild(st);
  var esc=function(s){return String(s||"").replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})};
  var a=document.createElement("a");a.id="tzav";a.className="avatar"+(u.premium?"":" free");a.href="/account";a.title=u.email;a.setAttribute("aria-label","My account");
  a.innerHTML=(u.photo&&/^https:\/\//.test(u.photo)?'<img src="'+esc(u.photo)+'" referrerpolicy="no-referrer" alt="">':'<span>'+esc((u.name||u.email)[0].toUpperCase())+'</span>')+(u.premium?'<i>★</i>':'');
  slot.innerHTML="";slot.appendChild(a);
};
window.tzAvatar();
