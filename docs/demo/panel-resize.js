/* Shared resizing for every right-hand drawer, including dynamically mounted panels. */
(() => {
 const selector='dialog.wpDrawer, dialog#intakeSettingsPanel';
 const states=new WeakMap();
 function bind(panel){
  if(states.has(panel))return states.get(panel);
  const grip=panel.querySelector('#wpReviewGrip')||document.createElement('div');
  grip.classList.add('panelResizeGrip');
  grip.tabIndex=0;
  grip.setAttribute('role','separator');
  grip.setAttribute('aria-orientation','vertical');
  const title=document.getElementById(panel.getAttribute('aria-labelledby'))?.textContent?.trim()||'panel';
  grip.setAttribute('aria-label','Resize '+title);
  grip.title='Drag or use Left/Right arrows to resize; Home/End for limits';
  if(panel.id)grip.setAttribute('aria-controls',panel.id);
  panel.append(grip);
  // Evidence IDs contain record IDs: keep one preference for each panel kind.
  const kind=panel.classList.contains('wpEpicSourceDrawer')?'epic-source':
   panel.classList.contains('wpEpicEvidence')?'epic-evidence':panel.id||panel.getAttribute('aria-labelledby')||'recovery';
  const key='autopm.panel.width.'+kind;
  let preferred;
  try{const saved=Number(localStorage.getItem(key));if(saved>0&&Number.isFinite(saved))preferred=saved;}catch{}
  const limits=()=>({max:Math.min(1200,document.documentElement.clientWidth),min:Math.min(360,document.documentElement.clientWidth)});
  function refresh(){
   if(!panel.open)return;
   const {min,max}=limits();
   if(preferred!==undefined){
    const width=Math.round(Math.max(min,Math.min(max,preferred)));
    panel.style.width=width+'px';
   }
   const width=Math.round(panel.getBoundingClientRect().width);
   grip.setAttribute('aria-valuemin',min);
   grip.setAttribute('aria-valuemax',max);
   grip.setAttribute('aria-valuenow',width);
   grip.setAttribute('aria-valuetext',width+' pixels');
   grip.style.height=panel.clientHeight+'px';
   grip.style.transform='translateY('+panel.scrollTop+'px)';
  }
  function setWidth(value){
   const {min,max}=limits();
   preferred=Math.round(Math.max(min,Math.min(max,value)));
   try{localStorage.setItem(key,String(preferred));}catch{}
   refresh();
  }
  let startX,startWidth;
  grip.onpointerdown=event=>{
   if(!event.isPrimary||event.button!==0)return;
   event.preventDefault();
   startX=event.clientX;startWidth=panel.getBoundingClientRect().width;
   grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove=event=>{
   if(grip.hasPointerCapture(event.pointerId))setWidth(startWidth+startX-event.clientX);
  };
  const release=event=>{if(grip.hasPointerCapture(event.pointerId))grip.releasePointerCapture(event.pointerId);};
  grip.onpointerup=release;grip.onpointercancel=release;
  grip.onkeydown=event=>{
   const {min,max}=limits(),width=panel.getBoundingClientRect().width;
   const values={ArrowLeft:width+24,ArrowRight:width-24,Home:min,End:max};
   if(!Object.hasOwn(values,event.key))return;
   event.preventDefault();setWidth(values[event.key]);
  };
  panel.addEventListener('scroll',refresh,{passive:true});
  states.set(panel,refresh);
  return refresh;
 }
 function scan(){document.querySelectorAll(selector).forEach(panel=>bind(panel)());}
 new MutationObserver(records=>{
  if(records.some(record=>record.type==='childList'||record.attributeName==='open'||record.attributeName==='class'))scan();
 }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open','class']});
 window.addEventListener('resize',scan);
 scan();
})();
