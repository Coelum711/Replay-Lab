// Interface skins. A classic (non-module) script loaded in <head>, so the saved skin
// is on <html data-skin> before the first paint and every window shares the choice.
(()=>{
  const KEY='replaylab.skin';
  const SKINS=[
    {id:'studio',label:'默认'},
    {id:'classic',label:'经典紫'},
    {id:'paper',label:'稿纸'},
    {id:'stage',label:'舞台'}
  ];
  const DEFAULT='studio';
  const root=document.documentElement;
  const known=id=>SKINS.some(skin=>skin.id===id);
  function saved(){
    try{const id=localStorage.getItem(KEY);return known(id)?id:DEFAULT;}catch{return DEFAULT;}
  }
  function sync(){
    for(const button of document.querySelectorAll('[data-skin-choice]'))
      button.setAttribute('aria-pressed',String(button.dataset.skinChoice===root.dataset.skin));
  }
  function apply(id){
    root.dataset.skin=known(id)?id:DEFAULT;
    sync();
  }
  function set(id){
    if(!known(id))return false;
    try{localStorage.setItem(KEY,id);}catch{}
    apply(id);
    return true;
  }
  apply(saved());
  // Another window (Studio, 声音, 配音) changed the skin: follow it.
  window.addEventListener('storage',event=>{if(event.key===KEY||event.key===null)apply(saved());});
  document.addEventListener('click',event=>{
    const button=event.target instanceof Element?event.target.closest('[data-skin-choice]'):null;
    if(button)set(button.dataset.skinChoice);
  });
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',sync,{once:true});
  window.ReplayLabSkin={skins:SKINS.map(skin=>({...skin})),get:()=>root.dataset.skin,set};
})();
