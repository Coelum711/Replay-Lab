import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

const read=path=>readFile(new URL(`../${path}`,import.meta.url),'utf8');
const skinScript=await read('web/skin.js');
const skinsCss=await read('web/skins.css');
const remaps={studio:await read('web/skin-remap-studio.css'),voice:await read('web/skin-remap-voice.css')};
const studioHtml=await read('web/studio.html'),voiceHtml=await read('web/index.html');

function boot(t,{saved,html='<body></body>'}={}){
  const dom=new JSDOM(`<!doctype html><html><head></head>${html}</html>`,{url:'http://localhost/web/studio.html',runScripts:'outside-only'}),w=dom.window;
  if(saved!==undefined)w.localStorage.setItem('replaylab.skin',saved);
  w.eval(skinScript);t.after(()=>w.close());
  return w;
}
const picker='<body><div><button data-skin-choice="studio"></button><button data-skin-choice="classic"></button><button data-skin-choice="paper"></button><button data-skin-choice="stage"></button></div></body>';

test('the new look is the default skin and a saved choice is restored before paint',t=>{
  assert.equal(boot(t).document.documentElement.dataset.skin,'studio');
  assert.equal(boot(t,{saved:'paper'}).document.documentElement.dataset.skin,'paper');
  assert.equal(boot(t,{saved:'nonsense'}).document.documentElement.dataset.skin,'studio','unknown values fall back to the default');
});

test('the home picker switches, persists and marks the current skin',t=>{
  const w=boot(t,{html:picker}),doc=w.document;
  const pressed=()=>[...doc.querySelectorAll('[data-skin-choice]')].filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.dataset.skinChoice);
  assert.deepEqual(pressed(),['studio']);
  doc.querySelector('[data-skin-choice="stage"]').click();
  assert.equal(doc.documentElement.dataset.skin,'stage');
  assert.equal(w.localStorage.getItem('replaylab.skin'),'stage');
  assert.deepEqual(pressed(),['stage']);
  assert.equal(w.ReplayLabSkin.set('classic'),true);assert.deepEqual(pressed(),['classic']);
  assert.equal(w.ReplayLabSkin.set('neon'),false);assert.equal(w.ReplayLabSkin.get(),'classic');
  assert.deepEqual(Array.from(w.ReplayLabSkin.skins,s=>s.id),['studio','classic','paper','stage']);
});

test('a skin chosen in another window is followed through the storage event',t=>{
  const w=boot(t,{html:picker});
  w.localStorage.setItem('replaylab.skin','paper');
  w.dispatchEvent(new w.StorageEvent('storage',{key:'replaylab.skin'}));
  assert.equal(w.document.documentElement.dataset.skin,'paper');
  assert.equal(w.document.querySelector('[data-skin-choice="paper"]').getAttribute('aria-pressed'),'true');
});

test('Studio and the voice window load the skin before first paint, after the legacy theme',()=>{
  for(const [html,remap] of [[studioHtml,'skin-remap-studio.css'],[voiceHtml,'skin-remap-voice.css']]){
    const head=html.slice(0,html.indexOf('</head>'));
    const order=['studio-theme.css',remap,'skins.css','skin.js'].map(name=>head.indexOf(name));
    assert.ok(order.every(i=>i>0),'all skin files are linked in <head>');
    assert.deepEqual([...order].sort((a,b)=>a-b),order,'legacy theme → colour remap → skins → script');
  }
  const home=new JSDOM(studioHtml).window.document.getElementById('studioHome');
  assert.deepEqual([...home.querySelectorAll('[data-skin-choice]')].map(b=>b.dataset.skinChoice),['studio','classic','paper','stage']);
  assert.ok([...home.querySelectorAll('[data-skin-choice]')].every(b=>b.type==='button'&&b.hasAttribute('aria-pressed')));
});

function rules(css){
  const out=[];css=css.replace(/\/\*[\s\S]*?\*\//g,'');
  const re=/([^{}]+)\{([^{}]*)\}/g;let m;
  while((m=re.exec(css)))out.push({selector:m[1].trim().replace(/^@media[^{]*$/,''),body:m[2]});
  return out.filter(r=>r.selector&&!r.selector.startsWith('@'));
}
const splitSelectors=s=>s.split(/,(?![^(]*\))/).map(x=>x.trim());

test('the classic skin is untouched: every remapped or redesigned rule is scoped to the other skins',()=>{
  for(const [page,css] of Object.entries(remaps)){
    const all=rules(css);assert.ok(all.length>100,`${page} remap has content`);
    for(const {selector} of all)for(const sel of splitSelectors(selector))
      assert.match(sel,/^(:root|html):not\(\[data-skin="classic"\]\)/,`${page}: ${sel}`);
  }
  const picker=/^(\.home-skin|\.skin-choices|\.skin-choice|\.skin-swatch|\[data-skin-choice="[a-z]+"\] \.skin-swatch)\b/;
  for(const {selector} of rules(skinsCss))for(const sel of splitSelectors(selector))
    assert.ok(/^:root(:not\(\[data-skin="classic"\]\)|\[data-skin="(paper|stage)"\])/.test(sel)||picker.test(sel),`unscoped rule in skins.css: ${sel}`);
});

test('the colour remap keeps no legacy palette colours, only skin tokens, shadows and white',()=>{
  for(const [page,css] of Object.entries(remaps)){
    const body=css.replace(/\/\*[\s\S]*?\*\//g,'');
    const leftovers=new Set();
    for(const {body:decls} of rules(body))for(const decl of decls.split(';')){
      const [prop,value='']=decl.split(/:(.*)/s);
      for(const hex of value.match(/#[0-9a-fA-F]{3,8}\b/g)||[]){
        const shadow=/shadow/.test(prop),white=/^#f{3,8}$/i.test(hex);
        if(!shadow&&!white)leftovers.add(`${prop}:${hex}`);
      }
    }
    assert.deepEqual([...leftovers],[],`${page}`);
    const sizes=[...body.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)].map(m=>Number(m[1]));
    assert.ok(sizes.length>10&&sizes.every(size=>size>=12),`${page}: legacy text below 12px is raised to 12px`);
    for(const name of new Set([...css.matchAll(/var\(--rl-([a-z0-9-]+)\)/g)].map(m=>m[1])))
      assert.match(skinsCss,new RegExp(`:root:not\\(\\[data-skin="classic"\\]\\)\\{[^}]*--rl-${name}:`),`token --rl-${name} is defined for every skin`);
  }
});

function tokens(selector){
  const block=skinsCss.slice(skinsCss.indexOf(selector+'{')).match(/\{([^}]*)\}/)[1];
  const full=hex=>hex.length===4?'#'+[...hex.slice(1)].map(c=>c+c).join(''):hex;
  return Object.fromEntries([...block.matchAll(/--rl-([a-z0-9-]+):(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})\b/g)].map(m=>[m[1],full(m[2])]));
}
function contrast(a,b){
  const lum=hex=>{const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2];};
  const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+0.05)/(y+0.05);
}

test('every skin keeps text readable: 4.5:1 for body, secondary and button text',()=>{
  const base=tokens(':root:not([data-skin="classic"])');
  for(const [name,palette] of [['studio',base],['paper',{...base,...tokens(':root[data-skin="paper"]')}],['stage',{...base,...tokens(':root[data-skin="stage"]')}]]){
    for(const surface of ['bg','surface','surface-2','raised'])for(const text of ['text','text-2','text-3'])
      assert.ok(contrast(palette[text],palette[surface])>=4.5,`${name}: --rl-${text} on --rl-${surface} is ${contrast(palette[text],palette[surface]).toFixed(2)}:1`);
    assert.ok(contrast(palette['on-accent'],palette['accent-fill'])>=4.5,`${name}: primary button text`);
    for(const surface of ['surface','surface-2'])assert.ok(contrast(palette.accent,palette[surface])>=4.5,`${name}: accent text on --rl-${surface}`);
    for(const status of ['ok','warn','bad'])assert.ok(contrast(palette[status],palette[`${status}-soft`])>=4.5,`${name}: ${status} badge`);
  }
});

test('script rows fill exactly the slots the long-Log virtual list reserves (44px lines, 32px headings)',async()=>{
  const virtual=await read('web/virtual-script-list.js');
  assert.match(virtual,/row\.kind === 'line' \? 44 : 32/,'virtual list slot sizes');
  const rule=selector=>{const at=skinsCss.indexOf(selector+'{');assert.ok(at>=0,selector);return skinsCss.slice(at+selector.length+1,skinsCss.indexOf('}',at));};
  const scope=':root:not([data-skin="classic"]) .script-viewport ';
  assert.match(rule(scope+'.line-item'),/(^|;)height:44px/);
  assert.match(rule(scope+'.outline-head'),/(^|;)height:32px/);
  const beat=rule(scope+'.outline-head.beat');
  assert.match(beat,/height:28px/);assert.match(beat,/margin:2px \d+px 2px \d+px/,'28px + 2px + 2px margins = 32px');
});

test('chapter and scene titles get their own width instead of a 24px column',()=>{
  assert.doesNotMatch(studioHtml,/\.outline-head\{display:grid;grid-template-columns:24px /);
  assert.match(studioHtml,/\.outline-head \.head-toggle\{[^}]*text-overflow:ellipsis/);
});
