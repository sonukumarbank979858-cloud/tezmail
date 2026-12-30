// TezMail — sign in with mobile number + OTP (Firebase phone auth). Adds itself under the Google button (#gbtn).
(function(){
  function init(){
    var g=document.getElementById("gbtn");if(!g||document.getElementById("phbox")||!window.firebase||!firebase.auth)return;
    var box=document.createElement("div");box.id="phbox";box.style.marginTop="14px";
    box.innerHTML='<p class="mut" style="margin:6px 0">or sign in with mobile number</p>'+
      '<div id="phs1"><div style="display:flex;gap:6px"><select id="phcc" style="padding:10px 6px;border:1px solid #444;border-radius:10px;background:transparent;color:inherit"><option value="91">🇮🇳 +91</option><option value="1">🇺🇸 +1</option></select>'+
      '<input id="phn" type="tel" inputmode="numeric" maxlength="10" placeholder="10-digit mobile number" style="flex:1;padding:10px;border-radius:10px;border:1px solid #444;background:transparent;color:inherit"></div>'+
      '<button class="pri" id="phsend" style="margin-top:8px">Send OTP</button></div>'+
      '<div id="phs2" class="hide"><p class="mut" id="phto"></p><input id="phc" type="tel" inputmode="numeric" maxlength="6" placeholder="6-digit OTP" style="width:100%;padding:10px;border-radius:10px;border:1px solid #444;background:transparent;color:inherit;letter-spacing:4px">'+
      '<button class="pri" id="phok" style="margin-top:8px">Verify &amp; sign in</button> <a href="#" id="phback" class="mut">Change number</a></div>'+
      '<div id="phcap"></div><p class="err" id="pherr"></p>';
    g.insertAdjacentElement("afterend",box);
    var $=function(i){return document.getElementById(i)},conf=null,cap=null;
    var MSG={"auth/invalid-phone-number":"Enter a valid 10-digit mobile number (without country code).","auth/too-many-requests":"Too many attempts. Please try again later.","auth/invalid-verification-code":"Wrong OTP. Please check and try again.","auth/code-expired":"OTP expired. Send a new one.","auth/quota-exceeded":"OTP limit reached for today. Please sign in with Google.","auth/operation-not-allowed":"Mobile login is not active yet. Please sign in with Google."};
    var err=function(e){$("pherr").textContent=MSG[e&&e.code]||((e&&e.message)||"Something went wrong.")};
    $("phsend").onclick=async function(){
      $("pherr").textContent="";var n=$("phn").value.replace(/\D/g,"");
      var cc=$("phcc").value;if(cc==="91"?!/^[6-9]\d{9}$/.test(n):!/^[2-9]\d{9}$/.test(n)){$("pherr").textContent=MSG["auth/invalid-phone-number"];return}
      this.disabled=true;
      try{
        if(!cap){cap=new firebase.auth.RecaptchaVerifier("phcap",{size:"invisible"});}
        conf=await firebase.auth().signInWithPhoneNumber("+"+cc+n,cap);
        $("phto").textContent="OTP sent to +"+cc+" "+n;$("phs1").classList.add("hide");$("phs2").classList.remove("hide");$("phc").focus();
      }catch(e){err(e);try{cap.clear()}catch(_){};cap=null;$("phcap").innerHTML=""}
      this.disabled=false;
    };
    $("phok").onclick=async function(){
      $("pherr").textContent="";var c=$("phc").value.replace(/\D/g,"");
      if(c.length!==6){$("pherr").textContent="Enter the 6-digit OTP.";return}
      this.disabled=true;try{await conf.confirm(c)}catch(e){err(e)}this.disabled=false;
    };
    $("phback").onclick=function(e){e.preventDefault();$("phs2").classList.add("hide");$("phs1").classList.remove("hide");$("phc").value=""};
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
  setTimeout(init,500);
})();
