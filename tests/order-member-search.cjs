const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const extract=name=>{const start=html.indexOf('function '+name+'(');return html.slice(start,html.indexOf('\nfunction ',start+1));};
const elements={'ord-mem-search':{value:''},'ord-mem-list':{style:{},innerHTML:''}};
const members=['JACKLINE   ANYANGO  OTIENO','PAMELA   AKINYI  OTIENO','MARY   ATIENO  ABOGE'].map((full_name,i)=>({id:'m'+i,full_name,status:'active',group_id:'esther-group',national_id:12345+i}));
members.push({id:'other',full_name:'JACKLINE ANYANGO OTIENO',status:'active',group_id:'other-group'},
 {id:'inactive',full_name:'MARY ATIENO ABOGE',status:'inactive',group_id:'esther-group'});
const state={staff:{id:'esther',role:'loan_officer'},data:{members,groups:[{id:'esther-group',name:'Assigned group',officer_id:'esther'},{id:'other-group',name:'Other group',officer_id:'other'}]}};
const context={state,$:id=>elements[id]};vm.createContext(context);
vm.runInContext(extract('cleanMemberText')+'\n'+extract('filterOrderMembers'),context);
const search=q=>{elements['ord-mem-search'].value=q;vm.runInContext('filterOrderMembers()',context);return elements['ord-mem-list'].innerHTML;};
for(const [i,q] of ['Jackline Anyango Otieno',' pamela  akinyi otieno ','MARY ATIENO ABOGE'].entries()) assert(search(q).includes("selectOrderMember('m"+i+"'"));
assert(!search('Jackline Anyango Otieno').includes("selectOrderMember('other'"),'officer scope retained');
assert(!search('Mary Atieno Aboge').includes("selectOrderMember('inactive'"),'inactive profiles remain excluded');
assert(search('12345').includes("selectOrderMember('m0'"),'numeric national IDs are searchable');
assert.equal(search('No matching client'),'');assert.equal(elements['ord-mem-list'].style.display,'none');
state.staff={id:'admin',role:'admin'};assert(search('Jackline Anyango Otieno').includes("selectOrderMember('other'"));
assert.equal(members[0].full_name,'JACKLINE   ANYANGO  OTIENO','stored names unchanged');
console.log('PASS: all three reported names, mixed case/spacing, national-ID search, officer scope, inactive exclusion and unchanged records.');
