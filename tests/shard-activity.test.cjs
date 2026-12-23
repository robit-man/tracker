const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {source}=require('./v4-helper.cjs');
const ctx=vm.createContext({Map,Math,Array,Uint8Array});
for(const name of ['bitHas','bitSet','shardContributionGroups'])vm.runInContext(source(name),ctx);
test('shards display actual sparse received indices and group distinct contributing seeders',()=>{
 const bits=new Uint8Array(2);for(const i of [0,2,4,5,7])ctx.bitSet(bits,i);
 const sources=new Map([[0,'alice'],[2,'bob'],[4,'alice'],[5,'bob']]);
 const result=ctx.shardContributionGroups(8,2,bits,false,sources);
 assert.equal(result[0].verified,2);assert.deepEqual([...result[0].peers],[['alice',1],['bob',1]]);assert.equal(result[0].unknown,0);
 assert.equal(result[1].verified,3);assert.equal(result[1].unknown,1);assert.deepEqual([...result[1].peers],[['alice',1],['bob',1]]);
});
test('historical local shards do not fabricate peer provenance',()=>{
 const result=ctx.shardContributionGroups(3,3,null,true,new Map([[1,'seed']]));
 assert.equal(result[0].verified,1);assert.equal(result[0].unknown,1);assert.equal(result[0].peers.size,0);assert.equal(result[1].peers.get('seed'),1);assert.equal(result[2].unknown,1);
});
