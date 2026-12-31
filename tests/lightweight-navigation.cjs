const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const source=html.slice(html.indexOf('function go(view,'),html.indexOf('function toggleSidebar(',html.indexOf('function go(view,')));
let frames=0,pages=0,closed=0,allowed=true,locked=false;
const elements={page:{},'page-title':{innerHTML:''},'financial-freshness':{textContent:'Balances checked'}};
const links=['dashboard','members','loans'].map(target=>({active:false,getAttribute(key){return key==='data-nav-view'?target:null},classList:{toggle(_name,value){links.find(l=>l.getAttribute('data-nav-view')===target).active=value}}}));
const state={session:{},view:'dashboard',viewCtx:null};
const context={state,document:{querySelectorAll(){return links}},sessionStorage:{setItem(){}},JSON,
  $:id=>elements[id],canView:()=>allowed,toast(){},toggleSidebar:()=>closed++,render:()=>frames++,renderPage:()=>pages++,
  isSubscriptionLocked:()=>locked,pageTitle:()=>state.view,usesScopedProductDepositPage:()=>false};
vm.createContext(context);vm.runInContext(source,context);
vm.runInContext("go('members',{member:'test'})",context);
assert.equal(frames,0);assert.equal(pages,1);assert.equal(closed,1);assert.equal(links[1].active,true);
assert.match(elements['page-title'].innerHTML,/members/);assert.equal(elements['financial-freshness'].textContent,'Balances checked');
allowed=false;vm.runInContext("go('loans')",context);assert.equal(pages,1);assert.equal(state.view,'members','permission gate unchanged');
allowed=true;locked=true;vm.runInContext("go('loans')",context);assert.equal(frames,1,'subscription lock retains full render path');
console.log('PASS: tab navigation preserves frame, updates active links/title/context, retains permission and subscription gates.');
