// R9.2 FE-1 new-user flow (flag-off). Mounts only when
// R92_FE1_ENABLED==="true"; default/unknown off = legacy Studio
// untouched. Never claims saved/published without server confirmation.
export const FE1_STEPS=["landing","brief","generating","preview","signin_save","workspace"];
export function fe1Enabled(env={}){return env?.R92_FE1_ENABLED==="true";}
export function fe1Surface(env={},state={}){
  if(!fe1Enabled(env))return{surface:"legacy_studio",mounted:false,banner:null,publishAllowed:false};
  const step=FE1_STEPS.includes(state.step)?state.step:"landing";
  return{surface:"r92_fe1",mounted:true,step,
    banner:step==="preview"?"Preview — not saved yet":step==="signin_save"?"Sign in to save — your draft comes with you":step==="workspace"&&state.saved!==true?"Not saved yet":null,
    publishAllowed:step==="workspace"&&state.saved===true&&state.dirty!==true,
    publishCopy:step==="workspace"&&state.saved===true&&state.dirty!==true?null:"Save your changes first"};
}
export function fe1Next(state={},event={}){
  const step=FE1_STEPS.includes(state.step)?state.step:"landing";
  const deny=(reason,copy)=>({step,allowed:false,reason,copy:copy??null});
  switch(event.type){
    case "submit_prompt":return step==="landing"&&typeof event.prompt==="string"&&event.prompt.trim().length>=8?{step:"brief",allowed:true}:deny("prompt_too_short","Tell us what your business does, in a sentence or two.");
    case "confirm_brief":return step==="brief"?{step:"generating",allowed:true}:deny("not_brief");
    case "generation_done":return step==="generating"?{step:"preview",allowed:true,copy:"Preview — not saved yet"}:deny("not_generating");
    case "generation_failed":return step==="generating"?{step:"brief",allowed:true,copy:"That didn't generate. Your description is kept."}:deny("not_generating");
    case "request_save":return step==="preview"?(state.signedIn?{step:"workspace",allowed:true}:{step:"signin_save",allowed:true,copy:"Sign in to save — your draft comes with you"}):deny("nothing_to_save");
    case "signed_in":return step==="signin_save"?{step:"workspace",allowed:true,claimed:true,copy:"Draft claimed to your account"}:deny("not_signin");
    case "signin_cancelled":return step==="signin_save"?{step:"preview",allowed:true,copy:"Preview — not saved yet"}:deny("not_signin");
    case "request_publish":return step==="workspace"&&state.saved===true&&state.dirty!==true?{step,allowed:true}:deny("save_first","Save your changes first");
    default:return deny("unknown_event");
  }
}
// Folds #164 (Dismiss keeps typed goal, discards staged type only;
// Add to brief applies type+goal) and #171 (Sunday Studio is
// placeholder only, field starts empty).
export function fe1BriefModal(state={}){
  const goalText=typeof state.goalText==="string"?state.goalText:"";
  const stagedType=typeof state.stagedType==="string"&&state.stagedType?state.stagedType:null;
  return{businessNameValue:"",businessNamePlaceholder:"Sunday Studio",stagedType,goalText,
    onDismiss:{stagedType:null,goalText},
    onAddToBrief:{type:stagedType,goalText}};
}
export function fe1LandingCopy({guestRemaining=null}={}){
  return{headline:"Describe your business. See your website.",cta:"Create my site",
    sub:"No account needed to preview. Sign in only when you want to save.",
    guestNote:guestRemaining===null?null:guestRemaining>0?"Guest preview available today":"Guest previews are full today — sign in to continue"};
}
// Single live-region announcement (#206 semantics): one message,
// safe focus target for compact dialog.
export function fe1Announce(step){
  const messages={preview:"Preview ready. Not saved yet.",signin_save:"Sign in to save your draft.",workspace:"Workspace. Not saved yet until confirmed."};
  return{messages:messages[step]?[messages[step]]:[],liveRegions:1,dialogInitialFocus:"keep_working"};
}
