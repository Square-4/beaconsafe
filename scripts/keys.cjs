const sdk = require(process.env.SDK || require('path').join(__dirname,'../cli/node_modules/@stellar/stellar-sdk')); const x=sdk.xdr, A=sdk.Address;
const dep = require(require('path').join(__dirname,'../deployments/testnet.json'));
const P=x.ContractDataDurability.persistent;
const cd=(id,key)=>x.LedgerKey.contractData(new x.LedgerKeyContractData({contract:new A(id).toScAddress(),key,durability:P}));
function allKeys(){
  const out=[];
  out.push(['controller instance', cd(dep.beaconsafeId, x.ScVal.scvLedgerKeyContractInstance())]);
  for (const t of ['canary','stable']) out.push(['ref '+t, cd(dep.beaconsafeId, x.ScVal.scvExecutableTag(t))]);
  for (const v of dep.vaults){
    out.push([v.name+' instance', cd(v.address, x.ScVal.scvLedgerKeyContractInstance())]);
    out.push([v.name+' Balance(user)', cd(v.address, x.ScVal.scvVec([x.ScVal.scvSymbol('Balance'), new A(dep.userPublicKey).toScVal()]))]);
  }
  for (const [n,h] of Object.entries(dep.wasmHashes)) out.push(['code '+n, x.LedgerKey.contractCode(new x.LedgerKeyContractCode({hash:Buffer.from(h,'hex')}))]);
  return out;
}
module.exports={allKeys,dep,sdk};
if (require.main===module) (async()=>{
  const s=new sdk.rpc.Server(dep.rpcUrl); const latest=(await s.getLatestLedger()).sequence;
  for (const [n,k] of allKeys()){ const r=await s.getLedgerEntries(k); const e=r.entries[0];
    console.log(n.padEnd(26), e? `liveUntil ${e.liveUntilLedgerSeq} (~${((e.liveUntilLedgerSeq-latest)*5/86400).toFixed(1)} d)` : 'NOT FOUND'); }
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});
